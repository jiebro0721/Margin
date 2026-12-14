import type { TexBlock } from './model.ts'
import { displayRows, parseTex } from './tex.ts'
import { afterOptions, bracedArgument, safeMathEnv, skipSpace, tokenize, type Token } from './tex-text.ts'

export type NumberMode = 'none' | 'auto' | 'custom'
export type EquationScope = 'continuous' | 'section' | 'chapter'
export type EquationSpec = {mode: NumberMode; label: string; tag: string; star: boolean}
export type EquationEntry = EquationSpec & {
  start: number; end: number; from: number; to: number
  number: string; autoNumber: string; editable: boolean
}

interface Rule {
  start: number; end: number; from: number; to: number
  scope: EquationScope
}

/** Only recognize plain, top-level preamble declarations, never examples inside macros. */
function documentInfo(source: string, tokens: Token[]) {
  let name = '', begin = -1, amsmath = false, custom = false
  const rules: Rule[] = []
  for (let i = 0; i < tokens.length; i++) {
    const {value, start, env, close} = tokens[i]
    if (value === '\\begin' && env === 'document') {
      begin = i
      break
    }
    if (value === '{' || value === '\\begin') {
      i = close ?? i
    } else if (/^\\(?:documentclass|usepackage|RequirePackage)$/.test(value)) {
      const arg = afterOptions(tokens, i + 1)
      const end = tokens[arg]?.close
      if (tokens[arg]?.value !== '{' || end === undefined) continue
      const text = source.slice(tokens[arg].end, tokens[end].start).trim()
      if (value === '\\documentclass') name = text
      else if (text.split(',').some(pkg => /^(amsmath|mathtools)$/.test(pkg.trim()))) amsmath = true
      i = end
    } else if (/^\\(?:numberwithin|counterwithin|counterwithout)$/.test(value)) {
      const arg = afterOptions(tokens, i + 1)
      const end = tokens[arg]?.close
      if (tokens[arg]?.value !== '{' || end === undefined || source.slice(tokens[arg].end, tokens[end].start).trim() !== 'equation') continue
      const unit = bracedArgument(tokens, end)
      const level = unit && source.slice(unit.from, unit.to).trim()
      if (!unit || arg !== skipSpace(tokens, i + 1) || (level !== 'chapter' && level !== 'section')) {
        custom = true
        continue
      }
      rules.push({start, end: tokens[unit.close].end, from: unit.from, to: unit.to,
        scope: value === '\\counterwithout' ? 'continuous' : level})
      i = unit.close
    } else if (/^\\(?:(?:re)?newcommand|providecommand|[egx]?def|let)$/.test(value)) {
      let target = afterOptions(tokens, i + 1)
      if (tokens[target]?.value === '{') target = skipSpace(tokens, target + 1)
      if (tokens[target]?.value === '\\theequation') custom = true
    }
  }
  const chapters = /^(?:book|report|ctexbook|ctexrep|scrbook|scrreprt|amsbook|memoir|bxjsbook|jsbook)$/.test(name)
    || tokens.some(t => t.value === '\\chapter')
  const base: EquationScope = chapters ? 'chapter' : 'continuous'
  const scope: EquationScope = rules.at(-1)?.scope ?? base
  const complete = !!name && begin !== -1 && tokens[begin].close !== undefined
  amsmath ||= /^(?:amsart|amsbook|amsproc)$/.test(name)
  return {begin, amsmath, custom, chapters, base, rules, scope, complete}
}

interface Binding {name: string; command: string; from: number; to: number}

/** Tokens already shield escaped backslashes, verbatim blocks, \verb and comments. */
function bindings(source: string, tokens: Token[], begin: number) {
  const labels = new Map<string, number>()
  const references: Binding[] = []
  const limit = tokens[begin]?.close ?? tokens.length
  for (let i = 0; i < limit; i++) {
    const {value} = tokens[i]
    if (value === '\\string') {i++; continue}
    if (/^\\(?:url|path|nolinkurl|detokenize)$/.test(value)) {
      i = bracedArgument(tokens, i)?.close ?? i
    } else if (/^\\(?:[egx]?def|(?:re)?newcommand|providecommand|DeclareRobustCommand|(?:re)?newenvironment)$/.test(value)) {
      let arg = afterOptions(tokens, i + 1)
      if (value.endsWith('def')) {
        while (arg < limit && tokens[arg].value !== '{') arg++
      } else arg = afterOptions(tokens, (tokens[arg]?.close ?? arg) + 1)
      if (tokens[arg]?.value === '{' && tokens[arg].close !== undefined) {
        i = tokens[arg].close!
        if (value.endsWith('environment')) i = bracedArgument(tokens, i)?.close ?? i
      }
    } else if (/^\\(?:label|eqref|ref|pageref|autoref|nameref)$/.test(value)) {
      const arg = bracedArgument(tokens, i, value !== '\\label')
      if (!arg || arg.close >= limit) continue
      const name = source.slice(arg.from, arg.to).trim()
      if (value === '\\label') labels.set(name, (labels.get(name) ?? 0) + 1)
      else references.push({name, command: value, from: arg.from, to: arg.to})
      i = arg.close
    }
  }
  return {labels, references}
}

const validLabel = (name: string) => /^[\p{L}\p{N}_.:+\/-]+$/u.test(name)
const validTag = (name: string) => !!name.trim() && !/[\\{}$%#&_~^\r\n]/.test(name)

/** A row retains its exact source, including alignment tabs. Wrap it only for typesetting. */
export function displayEquation(tex: string) {
  if (!tex.includes('&') && !tex.includes('\\\\')) return tex
  const tokens = tokenize(tex)
  for (let i = 0; i < tokens.length; i++) {
    const {value, close} = tokens[i]
    if (value === '{' || value === '\\begin') i = close ?? i
    else if (value === '\\\\' || (!value.startsWith('\\') && value.includes('&'))) return `\\begin{aligned}${tex}\\end{aligned}`
  }
  return tex
}

export function equationIndex(source: string, blocks: TexBlock[]) {
  const tokens = tokenize(source)
  const {scope, begin, chapters, custom} = documentInfo(source, tokens)
  const {labels, references} = bindings(source, tokens, begin)
  const entries: EquationEntry[] = []
  const refs = new Map<string, string>()
  const issues = new Set<string>()
  if (custom) issues.add('文档含自定义公式计数规则，预览编号仅供参考。')
  let chapter = 0, section = 0, counter = 0, i = 0
  for (const block of blocks) {
    while (i < tokens.length && tokens[i].start < block.start) i++
    const open = tokens[i]
    if (!open || open.start !== block.start) continue
    if (open.value === '\\chapter' || open.value === '\\section') {
      if (tokens[skipSpace(tokens, i + 1)]?.value === '*') continue
      if (open.value === '\\chapter') {
        chapter++
        section = 0
        if (scope === 'chapter') counter = 0
      } else section++
      if (scope === 'section') counter = 0
      continue
    }
    if (block.kind !== 'equation' && block.kind !== 'raw') continue
    const env = open.env ?? ''
    const rows = displayRows(tokens, i)
    if (!rows) {
      if (open.value === '\\[' || open.value === '$$' || /^(?:equation|displaymath|subequations|align(?:at)?|[fx]align(?:at)?|gather|multline|eqnarray)\*?$/.test(env)) {
        issues.add(`复杂或未闭合的 ${env || '公式'} 已保留为源码，后续编号可能有偏差。`)
      }
      continue
    }
    const standalone = !/^(align|gather|multline)\*?$/.test(env)
    if (block.kind === 'raw') issues.add('部分公式包含注释、宏或复杂环境，已保留为源码。')
    for (const row of rows) {
      let mode: NumberMode = /^(equation|align|gather|multline)$/.test(env) ? 'auto' : 'none'
      let label = '', tag = '', star = false, editable = standalone && block.kind === 'equation'
      for (const mark of row.marks) {
        const cmd = tokens[mark].value
        if (cmd === '\\notag' || cmd === '\\nonumber') {mode = 'none'; continue}
        const arg = bracedArgument(tokens, mark, cmd === '\\tag')!
        const value = source.slice(arg.from, arg.to).trim()
        if (cmd === '\\label') label = value
        else {mode = 'custom'; tag = value; star = arg.star}
        if (!(cmd === '\\label' ? validLabel(value) : validTag(value)) || source.slice(tokens[mark].start, arg.from).includes('%')) {
          editable = false
          issues.add('公式标签或自定义编号格式复杂，请在源码中检查。')
        }
      }
      const prefix = scope === 'chapter' ? (chapter ? `${chapter}.` : '')
        : scope === 'section' ? `${chapters ? `${chapter}.` : ''}${section}.` : ''
      const next = `${prefix}${counter + 1}`
      const autoNumber = `(${next})`
      const value = mode === 'auto' ? next : mode === 'custom' ? tag : ''
      const number = value && !star ? `(${value})` : value
      if (mode === 'auto') counter++
      entries.push({start: tokens[row.begin].start, end: tokens[row.limit - 1].end,
        from: tokens[row.first].start, to: tokens[row.last].start, mode, label, tag, star, number, autoNumber, editable})
      if (label) {
        const duplicate = (labels.get(label) ?? 0) > 1
        if (duplicate) issues.add(`公式标签“${label}”重复，请在源码中消除重名。`)
        if (!value) issues.add(`公式标签“${label}”没有对应的编号。`)
        refs.set(label, duplicate || !value || !validLabel(label) || (mode === 'custom' && !validTag(tag)) ? '??' : value)
      }
    }
    i = open.close! + 1
  }
  for (const {command, name} of references) {
    if (!refs.has(name) && (command === '\\eqref' || (command === '\\ref' && /^eq:/.test(name) && !labels.has(name)))) {
      issues.add(`公式引用“${name}”未找到对应编号。`)
    }
  }
  return {entries, refs, scope, issues: [...issues]}
}

function checkedSpec(spec: EquationSpec): EquationSpec {
  const mode = spec.mode
  const label = mode === 'none' ? '' : spec.label.trim()
  const tag = mode === 'custom' ? spec.tag.trim() : ''
  if (!['auto', 'none', 'custom'].includes(mode)) throw new Error('请选择有效的公式编号方式。')
  if (label && !validLabel(label)) throw new Error('公式标签只能包含文字、数字和 _ . : + / -，不能包含空格。')
  if (mode === 'custom' && !validTag(tag)) throw new Error('请填写纯文本自定义编号，避免使用 TeX 命令和特殊符号。')
  return {mode, label, tag, star: mode === 'custom' && spec.star}
}

function checkPayload(tex: string) {
  if (!tex.trim()) throw new Error('请先填写公式内容。')
  const tokens = tokenize(tex)
  const ends: number[] = []
  for (const [i, {value, env, close}] of tokens.entries()) {
    if (value === '{' || value === '\\begin') {
      if (close === undefined || (value === '\\begin' && !safeMathEnv(env))) throw new Error('公式含未闭合分组或不支持的环境，请检查源码。')
      ends.push(close)
    } else if (value === '}' || value === '\\end') {
      if (ends.pop() !== i) throw new Error('公式分组或环境没有正确配对。')
    } else if (/^(?:%|\$|\\[()[\]]|\\(?:tag|label|notag|nonumber|verb|literal)\b)/.test(value)) {
      throw new Error('这里只填写公式内容，请移除外层定界符、编号命令和注释。')
    }
  }
}

const tagCommand = (spec: EquationSpec) => spec.tag ? `\\tag${spec.star ? '*' : ''}{${spec.tag}}` : ''
const labelCommand = (spec: EquationSpec) => spec.label ? `\\label{${spec.label}}` : ''

export function newEquation(tex: string, spec: EquationSpec): string {
  checkPayload(tex)
  const next = checkedSpec(spec)
  if (next.mode === 'none') return `\\[${tex}\\]`
  return `\\begin{equation}${tex}${tagCommand(next)}${labelCommand(next)}\\end{equation}`
}

type Patch = {from: number; to: number; text: string}

function patched(source: string, patches: Patch[]) {
  let at = 0
  const result: string[] = []
  for (const {from, to, text} of patches.sort((a,b) => a.from - b.from || a.to - b.to)) {
    result.push(source.slice(at, from), text)
    at = to
  }
  return result.join('') + source.slice(at)
}

/** Use the current index once. Numbering every display in a long thesis must
 * not run the full parser once per equation or modify any intervening text. */
export function numberUnnumbered(source:string, entries:EquationEntry[]) {
  const changes: Patch[] = []
  for (const item of entries) {
    if (!item.editable || item.mode !== 'none') continue
    const {start,end} = item, segment = source.slice(start,end)
    const local = {...item,start:0,end:end-start,from:item.from-start,to:item.to-start}
    const text = editEquation(segment,local,source.slice(item.from,item.to),{...local,mode:'auto'})
    changes.push({from:start,to:end,text})
  }
  return patched(source,changes)
}

/** A content edit must leave the entire original wrapper byte-for-byte intact. */
export function editEquation(source: string, entry: EquationEntry, tex: string, spec: EquationSpec): string {
  if (!entry.editable) throw new Error('多行或复杂公式请在源码中编辑。')
  const current = equationIndex(source, parseTex(source)).entries.find(e => e.start === entry.start)
  if (!current?.editable || current.end !== entry.end || current.from !== entry.from || current.to !== entry.to ||
      current.mode !== entry.mode || current.label !== entry.label || current.tag !== entry.tag || current.star !== entry.star) {
    throw new Error('公式位置或编号已变化，请重新打开公式。')
  }
  checkPayload(tex)
  const next = checkedSpec(spec)
  const changes: Patch[] = [{from: entry.from, to: entry.to, text: tex}]
  const labelChanged = entry.label !== next.label
  const numberChanged = entry.mode !== next.mode || entry.star !== next.star || entry.tag !== next.tag
  if (!labelChanged && !numberChanged) return patched(source, changes)

  const tokens = tokenize(source)
  const begin = tokens.findIndex(t => t.start === entry.start)
  const open = tokens[begin], close = tokens[open.close!]
  const {labels, references} = bindings(source, tokens, documentInfo(source, tokens).begin)
  if (labelChanged) {
    if (next.label && labels.has(next.label)) throw new Error(`标签“${next.label}”已存在，请换一个名称。`)
    if (entry.label && (labels.get(entry.label) ?? 0) > 1) throw new Error(`原标签“${entry.label}”重复，请先在源码中消除重名。`)
    if (entry.label && !next.label && references.some(ref => ref.name === entry.label)) {
      throw new Error(`标签“${entry.label}”仍被引用，请先移除相关引用，再删除标签或取消编号。`)
    }
  }
  if (entry.mode !== next.mode) {
    const none = next.mode === 'none'
    changes.push({from: open.start, to: open.end, text: none ? '\\[' : '\\begin{equation}'},
      {from: close.start, to: close.end, text: none ? '\\]' : '\\end{equation}'})
  }
  let addLabel = labelChanged && !!next.label, addTag = numberChanged && !!next.tag
  for (const mark of displayRows(tokens, begin)![0].marks) {
    const {value, start, end} = tokens[mark]
    if (value === '\\label' && labelChanged) {
      const arg = bracedArgument(tokens, mark)!
      changes.push(next.label ? {from: arg.from, to: arg.to, text: next.label} : {from: start, to: tokens[arg.close].end, text: ''})
      addLabel = false
    } else if (value === '\\tag' && numberChanged) {
      const arg = bracedArgument(tokens, mark, true)!
      changes.push(next.tag && next.star === arg.star ? {from: arg.from, to: arg.to, text: next.tag}
        : {from: start, to: tokens[arg.close].end, text: tagCommand(next)})
      addTag = false
    } else if ((value === '\\notag' || value === '\\nonumber') && numberChanged) {
      changes.push({from: start, to: end, text: ''})
    }
  }
  if (addLabel || addTag) changes.push({from: entry.to, to: entry.to, text: (addTag ? tagCommand(next) : '') + (addLabel ? labelCommand(next) : '')})
  let result = patched(source, changes)
  if (labelChanged && entry.label && next.label) {
    // A reference can be inside the newly edited formula. Re-scan its final ranges.
    const updated = tokenize(result)
    const refs = bindings(result, updated, documentInfo(result, updated).begin).references
    result = patched(result, refs.filter(ref => ref.name === entry.label).map(ref => ({...ref, text: next.label})))
  }
  return numberChanged && next.mode === 'custom' ? ensureAmsmath(result) : result
}

function insertDeclaration(source: string, pos: number, declaration: string) {
  const newline = source.match(/\r\n?|\n/)?.[0] ?? '\n'
  const start = Math.max(source.lastIndexOf('\n', pos - 1), source.lastIndexOf('\r', pos - 1)) + 1
  const ownLine = !source.slice(start, pos).trim()
  const at = ownLine ? start : pos
  return source.slice(0, at) + (ownLine ? '' : newline) + declaration + newline + source.slice(at)
}

export function ensureAmsmath(source: string): string {
  const tokens = tokenize(source)
  const info = documentInfo(source, tokens)
  if (!info.complete || info.amsmath) return source
  return insertDeclaration(source, info.rules[0]?.start ?? tokens[info.begin].start, '\\usepackage{amsmath}')
}

export function setEquationScope(source: string, scope: EquationScope): string {
  const tokens = tokenize(source)
  const info = documentInfo(source, tokens)
  if (scope === info.scope) return source
  if (!info.complete) throw new Error('请在含文档类和完整 document 环境的文稿中设置公式编号范围。')
  if (scope === 'chapter' && !info.chapters) throw new Error('当前文档类没有章（chapter），请使用按节编号。')
  const rule = info.rules[0]
  if (info.custom || info.rules.length > 1 || (rule && source.slice(rule.start, rule.end).includes('%'))) {
    throw new Error('导言中包含自定义公式编号规则，请在源码中调整，以保留原有设置。')
  }
  let result: string
  if (rule && rule.scope !== 'continuous' && scope !== 'continuous' && scope !== info.base) {
    result = patched(source, [{from: rule.from, to: rule.to, text: scope}])
  } else {
    const declaration = scope === info.base ? '' : scope === 'continuous'
      ? '\\counterwithout{equation}{chapter}' : `\\numberwithin{equation}{${scope}}`
    result = rule ? patched(source, [{from: rule.start, to: rule.end, text: declaration}])
      : insertDeclaration(source, tokens[info.begin].start, declaration)
  }
  return scope !== 'continuous' && scope !== info.base ? ensureAmsmath(result) : result
}
