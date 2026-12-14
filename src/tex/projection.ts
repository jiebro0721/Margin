import type {Manuscript} from '../core/model.ts'
import {afterOptions, bracedArgument, skipSpace, tokenize, type Token} from '../core/tex-text.ts'

type Location = {path: string; from: number; to: number}
type Span = Location & {start: number; end: number}
export type Projection = {
  source: string
  spans: Span[]
  paths: string[]
  issues: string[]
  locate: (start: number, end?: number) => Location | undefined
  position: (path: string, from: number, to?: number, near?: number) => {from: number; to: number} | undefined
}

type File = {path: string; text: string; tokens: Token[]}
type Argument = NonNullable<ReturnType<typeof bracedArgument>>
type Mode = 'header' | 'scan' | 'body' | 'inline'
const maxDepth = 40, maxChars = 2_000_000, maxTokens = 500_000, maxVisits = 4096

/** Only copies get a mapping. Separators and the outer commands of projected
 * metadata have no editable source. In particular, never span a discarded
 * branch, even if both sides came from the same file. */
function output() {
  const chunks: string[] = [], spans: Span[] = []
  const byFile = new Map<string, Span[]>()
  const anchors = new Map<number, Location>()
  let length = 0
  function insert(text: string) {
    chunks.push(text)
    length += text.length
  }
  function copy(file: File, from: number, to: number) {
    if (from >= to) return
    const path = file.path, previous = spans.at(-1), start = length
    insert(file.text.slice(from, to))
    if (previous?.path === path && previous.to === from && previous.end === start) {
      previous.to = to
      previous.end = length
    } else {
      const span = {start, end: length, path, from, to}
      spans.push(span)
      if (!byFile.has(path)) byFile.set(path, [])
      byFile.get(path)!.push(span)
    }
  }
  // A caret just before a closing brace belongs inside the selected argument.
  // Keep that affinity even for an empty argument or an empty file.
  function anchor(file: File, at: number) {
    if (anchors.has(length)) return
    const point = {path: file.path, from: at, to: at}
    anchors.set(length, point)
    if (!byFile.has(file.path)) byFile.set(file.path, [])
    byFile.get(file.path)!.push({...point, start: length, end: length})
  }
  function locate(start: number, end = start) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > length) return
    if (start === end && anchors.has(start)) return anchors.get(start)
    let left = 0, right = spans.length
    while (left < right) {
      const mid = (left + right) >>> 1
      if (spans[mid].start <= start) left = mid + 1
      else right = mid
    }
    const span = spans[left - 1]
    if (!span || end > span.end) return
    const from = span.from + start - span.start
    return {path: span.path, from, to: from + end - start}
  }
  function position(path: string, from: number, to = from, near = 0) {
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from) return
    let best: number | undefined
    for (const span of byFile.get(path) ?? []) {
      if (from < span.from || to > span.to) continue
      const start = span.start + from - span.from
      if (from === to) {
        const caret = locate(start)
        if (caret?.path !== path || caret.from !== from) continue
      }
      if (best === undefined || Math.abs(near - start) < Math.abs(near - best)) best = start
    }
    if (best !== undefined) return {from: best, to: best + to - from}
  }
  return {insert, copy, anchor, get length() {return length},
    finish: () => ({source: chunks.join(''), spans, locate, position})}
}

const directory = (path: string) => path.slice(0, path.lastIndexOf('/') + 1)
const key = (path: string) => path.normalize('NFC').toUpperCase()
const external = /^(?:[a-z][\w+.-]*:|[\/~|]|\\\\)/i
const dynamic = /[\\{}$%#^<>|*"\x00-\x1f]/
const literal = (s: string) => s.replace(/(?<!\\)%[^\r\n]*(?:\r\n?|\n)?[ \t]*/g, '').trim().replace(/^"(.*)"$/, '$1')

// Resolve in the in-memory project only. Traversal above the project root
// invalidates a candidate, even when a subsequent component would re-enter it.
function resolve(base: string, name: string) {
  const parts = base.split('/').filter(Boolean)
  for (const part of name.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) return
      parts.pop()
    } else parts.push(part)
  }
  return parts.join('/')
}

function argumentsOf(tokens: Token[], i: number, count: number) {
  const args: Argument[] = []
  for (let n = 0; n < count; n++) {
    const arg = bracedArgument(tokens, i)
    if (!arg) return
    args.push(arg)
    i = arg.close
  }
  return args
}
const input = /^\\(?:@@input|input|include|subfile(?:include)?|(?:sub)?(?:import|inputfrom|includefrom))$/
const imports = /(?:import|from)$/
function reference(file: File, i: number) {
  const {tokens, text} = file, cmd = tokens[i].value
  const imported = imports.test(cmd), at = afterOptions(tokens, i + 1)
  const args = argumentsOf(tokens, at - 1, imported ? 2 : 1)
  if (args) {
    const names = args.map(a => literal(text.slice(a.from, a.to)))
    const name = imported && names[0] && names[1] && !external.test(names[1])
      ? names[0].replace(/\/?$/, '/') + names[1] : names.at(-1)!
    return {name, imported, end: args.at(-1)!.close + 1}
  }
  if ((cmd === '\\input' || cmd === '\\@@input') && tokens[at] && !/^[{}]/.test(tokens[at].value)) {
    let end = at + 1
    if (tokens[at].value.startsWith('"')) {
      while (end < tokens.length && !tokens[end - 1].value.endsWith('"') && !/[\r\n]/.test(tokens[end].value)) end++
    } else if (tokens[end]?.value.startsWith('\\') && !/^\\(?:relax|end|fi|else|par)$/.test(tokens[end].value)) {
      // A control sequence joined directly to a filename can compute a suffix.
      end++
    }
    return {name: literal(text.slice(tokens[at].start, tokens[end - 1].end)), imported, end}
  }
}

const definitions = /^\\(?:[egx]?def|(?:re)?newcommand|providecommand|DeclareRobustCommand|(?:re)?newenvironment|DeclareMathOperator)$/
function definition(file: File, i: number) {
  const {tokens, text} = file, cmd = tokens[i].value
  const at = afterOptions(tokens, i + 1), nameArg = bracedArgument(tokens, at - 1)
  const name = nameArg ? text.slice(nameArg.from, nameArg.to).trim() : tokens[at]?.value
  if (!name) return
  let cursor = skipSpace(tokens, (nameArg?.close ?? at) + 1), count = 0
  if (tokens[cursor]?.value === '[' && tokens[cursor].close !== undefined) {
    const end = tokens[cursor].close!
    count = Number(text.slice(tokens[cursor].end, tokens[end].start))
    cursor = skipSpace(tokens, end + 1)
    if (tokens[cursor]?.value === '[' && tokens[cursor].close !== undefined) {
      cursor = skipSpace(tokens, tokens[cursor].close! + 1)
      count = -1 // defaults can change which source range supplies a parameter
    }
  } else if (/^(?:#[1-9])+$/.test(tokens[cursor]?.value ?? '')) {
    count = tokens[cursor++].value.length / 2
  }
  const body = bracedArgument(tokens, cursor - 1)
  if (!body) return
  const last = cmd.endsWith('environment') ? bracedArgument(tokens, body.close) : undefined
  return {name, count, body, end: (last ?? body).close + 1}
}

type Macro = {
  count: number
  selector?: {flag: string; yes: number; no: number}
  forwarded?: {name: string; imported: boolean}
  metadata?: Map<number, string>
  graphic?: boolean
  paragraph?: boolean
  lead?: boolean
  layout?: boolean
}

/** Learn only literal forwarding patterns. In particular, an input inside an
 * arbitrary definition is not an instruction to read a file at definition time. */
function describe(file: File, count: number, body: Argument): Macro | undefined {
  if (!Number.isInteger(count) || count < 0 || count > 9 || body.to - body.from > 16_384) return
  const {tokens, text} = file
  const value = literal(text.slice(body.from, body.to))
  const choice = /^(\\if[A-Za-z@]*)\s*#([1-9])\s*\\else\s*#([1-9])\s*\\fi$/.exec(value)
  if (choice && +choice[2] <= count && +choice[3] <= count) {
    return {count, selector: {flag: choice[1], yes: +choice[2] - 1, no: +choice[3] - 1}}
  }
  const first = skipSpace(tokens, body.arg + 1)
  if (input.test(tokens[first]?.value)) {
    const ref = reference(file, first)
    if (ref && ref.name.length <= 240) {
      const end = skipSpace(tokens, ref.end)
      if (end === body.close || tokens[end]?.value === '\\relax' && skipSpace(tokens, end + 1) === body.close) {
        return {count, forwarded: ref}
      }
    }
  }
  if (/\\includegraphics\b/.test(value)) return {count, graphic: true}
  if (count===2 && /\\textbf\s*\{\s*#1\s*\}\s*(?:\\(?:enspace|quad)\s*)?#2\s*\}*$/.test(value)) return {count,lead:true}
  if (!count && (/^\\(?:[egx]?def|(?:re)?newcommand|setlength|setcounter|pagestyle|clear\w*styles)\b/.test(value) ||
      /^\\\w*(?:image|setup|style)\s*\{\s*[\w-]+\s*=/.test(value))) return {count, layout: true}
  const metadata = new Map<number, string>()
  for (const m of value.matchAll(/\\(title|subtitle|author|date)\s*\{\s*#([1-9])\s*\}/g)) {
    if (+m[2] <= count) metadata.set(+m[2] - 1, m[1])
  }
  if ([...metadata.values()].includes('title')) return {count, metadata}
  if (count && /^\\(?:par\b|begin\{)/.test(value) && !/\\(?:input|include|label|caption)\b/.test(value)) return {count, paragraph: true}
}

function branches(tokens: Token[], i: number, limit: number) {
  let depth = 0, other = -1
  for (let j = i + 1; j < limit; j++) {
    const {value, close} = tokens[j]
    if (value === '{' && close !== undefined) j = close
    else if (value === '\\newif') j = skipSpace(tokens, j + 1)
    else if (value.startsWith('\\if')) depth++
    else if (value === '\\else' && !depth) other = j
    else if (value === '\\fi') {
      if (!depth) return {other, end: j}
      depth--
    }
  }
}

const sizes = /^\\(?:tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|sffamily|rmfamily|ttfamily|bfseries|mdseries|itshape|raggedright)$/
const layout = /^\\(?:frontmatter|mainmatter|backmatter|tableofcontents|selectfont|begingroup|endgroup|sloppy|nobreak|makeatletter|makeatother)$/
const layoutOne = /^\\(?:[Nn]eedspace|enlargethispage|linespread|pagestyle|thispagestyle|vspace|hspace|addvspace|(?:odd|even)(?:outer|inner)?(?:head|margin|foot))$/
const layoutTwo = /^\\(?:setlength|addtolength|setcounter|pdfbookmark)$/
const styleFile = /\.(?:sty|cls|def|cfg|clo|fd|ldf)$/i
const flow = /^(?:document|itemize|enumerate|description|figure\*?|table\*?|center|flushleft|flushright|quote|quotation|columns?|frame)$/

/** Build a disposable editor view. No TeX execution, filesystem access or
 * modification of the source tree is involved. Offsets are UTF-16 throughout. */
export function projectSource(body: Manuscript): Projection {
  const entry = body.tex?.entry ?? 'main.tex', root = directory(entry)
  const files = new Map<string, {path: string; text: string}>()
  for (const {path, text} of body.tex?.files ?? []) if (text !== undefined) files.set(key(path), {path, text})
  const main = {path: entry, text: body.source}
  files.set(key(entry), main)
  const paths = new Set([entry]), issues = new Set<string>(), out = output()
  const macros = new Map<string, Macro>(), flags = new Map([['\\iftrue', true], ['\\iffalse', false]])
  const active = new Set<string>(), cache = new Map<string, File>()
  let dirs: string[] = [], imported = '', visits = 0, tokensLeft = maxTokens, charsLeft = maxChars
  function warn(text: string) {
    if (issues.size < 16) issues.add(text)
    else issues.add('还有其他内容未展开，请核对源码。')
  }
  function bases(path: string) {
    return [imported || root, root, '', directory(path)]
  }
  function searchPaths(file: File, arg: Argument) {
    const result = new Set<string>()
    for (let i = skipSpace(file.tokens, arg.arg + 1); i < arg.close;) {
      const child = bracedArgument(file.tokens, i - 1)
      if (!child || result.size >= 64) {warn('部分输入目录无法静态解析。'); break}
      const name = literal(file.text.slice(child.from, child.to))
      if (external.test(name) || dynamic.test(name) || name.length > 240) warn('已忽略动态或工程外的输入目录。')
      else for (const base of bases(file.path)) {
        const dir = resolve(base, name)
        if (dir !== undefined) result.add(dir)
      }
      i = skipSpace(file.tokens, child.close + 1)
    }
    dirs = [...result]
  }
  function lookup(path: string, name: string) {
    const label = name.slice(0, 100)
    if (external.test(name)) {warn(`无法展开工程外的文件 ${label}`); return}
    if (!name || name.length > 240 || dynamic.test(name)) {warn(`无法展开动态路径 ${label || path}`); return}
    const base = bases(path)
    if (!base.some(dir => resolve(dir, name) !== undefined)) {warn(`路径超出工程范围 ${label}`); return}
    for (const dir of new Set([base[0], root, ...dirs, ...base])) {
      const local = resolve(dir, name)
      if (!local) continue
      const candidate = key(local)
      const file = files.get(candidate) ?? files.get(candidate + '.TEX') ?? files.get(candidate + '.LTX')
      if (file) return file
    }
    warn(`未找到引用文件 ${label}`)
  }

  function visit(source: {path: string; text: string}, mode: Mode, depth: number) {
    const {path, text} = source
    if (active.has(path)) {warn(`已跳过循环引用 ${path}`); return false}
    if (depth > maxDepth) {warn(`引用层级过深，已跳过 ${path}`); return false}
    if (++visits > maxVisits || text.length > charsLeft) {
      warn('文件数量或展开内容超出上限，部分引用未展开。')
      return false
    }
    charsLeft -= text.length
    paths.add(path)
    let file = cache.get(path)
    if (!file) {
      // Bound dense inputs before allocating a token object per separator.
      const separators = /[\\%${}\[\]*<&]|\s+/g
      let count = 0
      while (separators.test(text)) if (++count > tokensLeft) {warn('文稿结构过大，部分引用未展开。'); return false}
      file = {path, text, tokens: tokenize(text)}
      cache.set(path, file)
    }
    const {tokens} = file
    if (tokens.length > tokensLeft) {warn('文稿结构过大，部分引用未展开。'); return false}
    tokensLeft -= tokens.length
    active.add(path)
    let begin = -1, end = tokens.length
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (token.value === '{') i = token.close ?? i
      else if (token.value === '\\begin' && token.env === 'document') {
        begin = i
        end = token.close ?? end
        break
      }
    }
    // The entry owns the document wrapper and metadata. A subfile can also
    // compile independently, but its private preamble is not part of this book.
    if (begin >= 0 && path === entry) {
      walk(file, 0, begin, 'header', depth)
      out.copy(file, tokens[begin].start, tokens[begin].end)
    }
    if (!text && mode !== 'scan') out.anchor(file, 0)
    walk(file, begin + 1, end, mode, depth)
    if (path === entry && end < tokens.length) out.copy(file, tokens[end].start, text.length)
    active.delete(path)
    return true
  }

  function payload(file: File, arg: Argument, mode: Mode, depth: number) {
    walk(file, arg.arg + 1, arg.close, mode, depth + 1)
    if (mode !== 'scan') out.anchor(file, arg.to)
  }

  function cover(file: File, args: Argument[], fields: Map<number, string>, depth: number) {
    const {tokens} = file
    for (const [n, arg] of args.entries()) {
      let field = fields.get(n), first = arg.arg + 1
      for (let j = first; j <= arg.close; j++) {
        if (tokens[j].value === '{' && tokens[j].close !== undefined) {j = tokens[j].close!; continue}
        if (j !== arg.close && tokens[j].value !== '\\\\') continue
        // A cover often combines author, affiliation and other fields using
        // line breaks. Each line must have its own independently mapped range.
        const command = field && field !== 'subtitle' ? field : ''
        out.insert(command ? `\n\n\\${command}{` : '\n\n')
        if (first === j) out.anchor(file, tokens[j].start)
        walk(file, first, j, 'body', depth + 1)
        if (command) out.insert('}')
        field = undefined
        first = afterOptions(tokens, j + 1)
      }
    }
    out.insert('\n\n')
  }

  function walk(file: File, first: number, last: number, mode: Mode, depth: number) {
    const {tokens, text, path} = file, visible = mode !== 'scan', header = mode === 'header'
    const offset = (i: number) => tokens[i]?.start ?? text.length
    if (depth > maxDepth) {
      warn('嵌套层级过深，部分内容保留为源码。')
      if (visible) out.copy(file, offset(first), offset(last))
      return
    }
    let i = first, cursor = first, braces = 0, protectedUntil = -1
    function flush() {
      if (visible) out.copy(file, offset(cursor), offset(i))
    }
    function omit(next: number) {
      flush()
      cursor = i = next
    }
    while (i < last) {
      const {value: cmd, env, close} = tokens[i]
      if (close !== undefined && (cmd === '\\begin' && env && !flow.test(env) || /^(?:\$\$?|\\[[(])$/.test(cmd))) {
        protectedUntil = Math.max(protectedUntil, close)
      }
      const block = mode === 'body' && !braces && i > protectedUntil
      const context = mode === 'body' && !block ? 'inline' : mode
      if (block && cmd==='\\noindent' && tokens[i+1]?.value==='{' && sizes.test(tokens[i+2]?.value)) {
        omit(i+1);out.insert('\n\n');continue
      }
      if (cmd === '{') {
        if ((!visible || header) && close !== undefined) {i = close + 1; continue}
        if (block && close !== undefined && close < last && sizes.test(tokens[i + 1]?.value) &&
            (i === first || /^\\(?:par|noindent|smallskip)$/.test(tokens[i - 1].value))) {
          const begin = i + 1
          omit(close + 1)
          walk(file, begin, close, 'body', depth + 1)
          continue
        }
        braces++
      } else if (cmd === '}') braces = Math.max(0, braces - 1)
      if (!cmd.startsWith('\\')) {i++; continue}
      if (header && /^\\(?:title|author|date)$/.test(cmd)) {
        const arg = bracedArgument(tokens, afterOptions(tokens, i + 1) - 1)
        if (arg && arg.close < last) {
          i = arg.arg + 1
          omit(arg.close)
          walk(file, arg.arg + 1, arg.close, 'inline', depth + 1)
          continue
        }
      }
      if (definitions.test(cmd)) {
        const def = definition(file, i)
        if (def && def.end <= last) {
          if (def.name === '\\input@path') searchPaths(file, def.body)
          else if (def.name.startsWith('\\')) {
            const macro = describe(file, def.count, def.body)
            if (macro) macros.set(def.name, macro)
            else macros.delete(def.name)
          }
          if (header) i = def.end
          else omit(def.end)
          continue
        }
      }
      if (cmd === '\\newif') {
        const at = skipSpace(tokens, i + 1), flag = tokens[at]?.value
        if (at < last && /^\\if[A-Za-z@]+$/.test(flag)) {
          flags.set(flag, false)
          omit(at + 1)
          continue
        }
      }
      const toggle = /^\\([A-Za-z@]+)(true|false)$/.exec(cmd)
      if (toggle && flags.has('\\if' + toggle[1])) {
        flags.set('\\if' + toggle[1], toggle[2] === 'true')
        omit(i + 1)
        continue
      }
      if (cmd.startsWith('\\if') && !macros.has(cmd)) {
        // Package conditionals such as \ifthenelse take braced branches and
        // have no closing \fi. Leave the whole invocation opaque.
        if (!flags.has(cmd) && tokens[skipSpace(tokens, i + 1)]?.value === '{') {
          warn(`无法判断条件 ${cmd}，已保留源码。`)
          let arg = bracedArgument(tokens, i)
          while (arg && arg.close < last) {i = arg.close; arg = bracedArgument(tokens, i)}
          i++
          continue
        }
        const range = branches(tokens, i, last)
        if (!range || !flags.has(cmd)) {
          warn(`无法判断条件 ${cmd}，已保留源码。`)
          i = range ? range.end + 1 : last
          continue
        }
        const yes = flags.get(cmd), split = range.other === -1 ? range.end : range.other
        const from = yes ? i + 1 : Math.min(split + 1, range.end), to = yes ? split : range.end
        omit(range.end + 1)
        walk(file, from, to, context, depth + 1)
        continue
      }
      if (cmd === '\\endinput') {omit(last); break}
      const macro = macros.get(cmd)
      const args = macro && argumentsOf(tokens, i, macro.count)
      const next = args?.length ? args.at(-1)!.close + 1 : i + 1
      if (macro && args && next <= last) {
        if (macro.selector) {
          const {flag, yes, no} = macro.selector
          if (!flags.has(flag)) {warn(`无法判断条件 ${flag}，已保留源码。`); i = next; continue}
          omit(next)
          payload(file, args[flags.get(flag) ? yes : no], context, depth)
          continue
        }
        if (block && macro.metadata) {
          omit(next)
          cover(file, args, macro.metadata, depth)
          continue
        }
        if (block && macro.lead) {
          omit(next)
          out.insert('\n\n\\textbf{')
          payload(file,args[0],'inline',depth)
          out.insert('} ')
          payload(file,args[1],'inline',depth)
          out.insert('\n\n')
          continue
        }
        if (block && macro.paragraph) {
          const arg = args.length === 1 ? args[0] : args.find(a => macros.get(tokens[skipSpace(tokens, a.arg + 1)].value)?.selector)
          if (arg) {
            omit(next)
            out.insert('\n\n')
            payload(file, arg, 'body', depth)
            out.insert('\n\n')
            continue
          }
        }
      }
      if (input.test(cmd) || macro?.forwarded) {
        const ref = macro?.forwarded && args ? {...macro.forwarded, end: next,
          name: macro.forwarded.name.replace(/#([1-9])/g, (match, n) => {
            const arg = args[+n - 1]
            return arg ? literal(text.slice(arg.from, arg.to)) : match
          })} : input.test(cmd) ? reference(file, i) : undefined
        if (!ref || ref.end > last) {warn(`无法解析 ${path} 中的 ${cmd} 引用。`); i++; continue}
        const target = lookup(path, ref.name)
        const start = i, previous = imported
        if (header) i = ref.end
        else omit(ref.end)
        if (ref.imported && target) imported = directory(target.path)
        // An unresolved call stays inspectable without absorbing nearby prose
        // into the same read-only block.
        if (block) out.insert('\n\n')
        const child = header || target && styleFile.test(target.path) ? 'scan' : context
        if ((!target || !visit(target, child, depth + 1)) && visible && !header) out.copy(file, offset(start), offset(ref.end))
        if (block) out.insert('\n\n')
        imported = previous
        continue
      }
      if (block && (macro?.graphic || cmd === '\\includegraphics')) {
        const arg = cmd === '\\includegraphics' ? bracedArgument(tokens, afterOptions(tokens, i + 1) - 1) : undefined
        const end = arg ? arg.close + 1 : next
        if (end <= last && (arg || args)) {
          const begin = i
          omit(end)
          out.insert('\n\n')
          out.copy(file, offset(begin), offset(end))
          out.insert('\n\n')
          continue
        }
      }
      if (block) {
        if (macro?.layout || sizes.test(cmd) || layout.test(cmd)) {omit(i + 1); continue}
        if (tokens[i + 1]?.value === '=' && cmd.endsWith('style')) {
          const settings = bracedArgument(tokens, i + 1)
          if (settings && settings.close < last) {omit(settings.close + 1); continue}
        }
        if (layoutOne.test(cmd) || layoutTwo.test(cmd)) {
          const args = argumentsOf(tokens, afterOptions(tokens, i + 1) - 1, layoutTwo.test(cmd) ? 2 : 1)
          if (args && args.at(-1)!.close < last) {omit(args.at(-1)!.close + 1); continue}
        }
        if (cmd === '\\let') {
          const a = skipSpace(tokens, i + 1), b = skipSpace(tokens, a + 1)
          if (b < last && tokens[a].value.startsWith('\\') && tokens[b].value.startsWith('\\')) {omit(b + 1); continue}
        }
      }
      i++
    }
    flush()
  }
  visit(main, 'body', 0)
  return {...out.finish(), paths: [...paths], issues: [...issues]}
}
