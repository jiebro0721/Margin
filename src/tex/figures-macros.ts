import type {Manuscript, TexFile} from '../core/model.ts'
import {afterOptions, skipSpace, tokenize, type Token} from '../core/tex-text.ts'

interface Macro {name: string; count: number; optional?: string; body: string; forward?: string}
type Directive = Macro | {paths: string[]; graphics: boolean} | {input: string; extensions: string[]} |
  {flag: string; value: boolean} | {branch: string} | {call: string; args: string[]}

const directory = (path: string) => path.slice(0, path.lastIndexOf('/') + 1)
const key = (path: string) => path.normalize('NFC').toUpperCase()
const clean = (s: string) => s.replace(/(?<!\\)%[^\r\n]*(?:\r\n?|\n)?[ \t]*/g, '').trim()

// Resolve virtual paths only. A missing parent invalidates the whole candidate,
// including paths which try to re-enter the project in a later segment.
function relative(base: string, name: string) {
  name = clean(name).replace(/^"(.*)"$/, '$1').replace(/\\([_ ])/g, '$1')
  if (!name || name.length > 240 || /^[/~]/.test(name) || /[\\:{}$%#^<>|*?"\x00-\x1f]/.test(name)) return
  const parts = base.split('/').filter(Boolean)
  for (const part of name.split('/')) {
    if (!part || part === '.') continue
    if (part !== '..') parts.push(part)
    else if (!parts.pop()) return
  }
  return parts.join('/')
}

export function group(tokens: Token[], source: string, i: number, open = '{') {
  i = skipSpace(tokens, i)
  const close = tokens[i]?.close
  if (tokens[i]?.value === open && close !== undefined) return {start: i, end: close, text: clean(source.slice(tokens[i].end, tokens[close].start))}
}

const definition = /^\\(?:(?:re)?newcommand|providecommand|DeclareRobustCommand|g?def)$/
const sourceFiles = ['tex', 'ltx', 'def', 'sty']
const sources = new Map([
  ['\\input', sourceFiles], ['\\@@input', sourceFiles], ['\\include', ['tex', 'ltx']], ['\\subfile', ['tex', 'ltx']],
  ['\\usepackage', ['sty']], ['\\RequirePackage', ['sty']], ['\\documentclass', ['cls']], ['\\LoadClass', ['cls']],
])

function readMacro(tokens: Token[], source: string, i: number) {
  let j = afterOptions(tokens, i + 1)
  const target = group(tokens, source, j)
  const name = target?.text ?? tokens[j]?.value
  if (!name || !/^\\[a-zA-Z@]+$/.test(name)) return
  j = skipSpace(tokens, (target?.end ?? j) + 1)
  let count = 0, optional: string | undefined
  if (/^\\g?def$/.test(tokens[i].value)) {
    if (tokens[j]?.value.startsWith('#')) {
      const params = tokens[j++].value
      if (params.length % 2 || !'#1#2#3#4#5#6#7#8#9'.startsWith(params)) return
      count = params.length / 2
    }
  } else {
    const arity = group(tokens, source, j, '[')
    if (arity) {
      if (!/^[0-9]$/.test(arity.text)) return
      count = Number(arity.text)
      const first = group(tokens, source, arity.end + 1, '[')
      optional = first?.text
      j = (first ?? arity).end + 1
    }
  }
  const body = group(tokens, source, j)
  if (!body) return
  // A wrapper must consist solely of the input and its literal template.
  // An input embedded in an arbitrary macro is never followed at definition time.
  const ref = /^\\(?:@@input|input|include|subfile)(?![a-zA-Z@])\s*(?:\{([^{}\\]+)\}|([^\s{}\\]+))$/.exec(body.text)
  const forward = ref?.[1] ?? ref?.[2]
  return {start: body.start, end: body.end, macro: {name, count, optional, body: body.text, forward}}
}

function pathsOf(tokens: Token[], text: string, list: {start: number; end: number}) {
  const paths: string[] = []
  for (let j = list.start + 1; j < list.end && paths.length < 96;) {
    const dir = group(tokens, text, j)
    if (!dir || dir.end >= list.end) break
    paths.push(dir.text)
    j = dir.end + 1
  }
  return paths
}

// editFile replaces just the edited TexFile. Retain small declarations rather
// than whole token streams for all the other chapters and local style files.
const declarations = new WeakMap<TexFile, Directive[]>()
function scan(file: TexFile) {
  const known = declarations.get(file)
  if (known) return known
  const result: Directive[] = [], text = file.text ?? ''
  declarations.set(file, result)
  if (text.length > 2_000_000 || !/\\[A-Za-z@]/.test(text)) return result
  // Bound dense input before allocating a token object per separator.
  const separators = /[\\%${}\[\]*<&]|\s+/g
  if (text.length > 500_000) for (let n = 0; separators.test(text);) if (++n > 500_000) return result
  const tokens = tokenize(text)
  for (let i = 0; i < tokens.length && result.length < 16384; i++) {
    const {value, close} = tokens[i]
    if (value === '{' && close !== undefined) { i = close; continue }
    if (!value.startsWith('\\')) continue
    if (value === '\\end' && tokens[i].env === 'document') break
    if (definition.test(value)) {
      const item = readMacro(tokens, text, i)
      if (item) {
        if (item.macro.name === '\\input@path') result.push({paths: pathsOf(tokens, text, item), graphics: false})
        else if (item.macro.body.length <= 8192) result.push(item.macro)
        i = item.end
      }
    } else if (value === '\\graphicspath') {
      const list = group(tokens, text, i + 1)
      if (!list) continue
      result.push({paths: pathsOf(tokens, text, list), graphics: true})
      i = list.end
    } else if (sources.has(value)) {
      const at = afterOptions(tokens, i + 1), arg = group(tokens, text, at)
      if (arg) {
        for (const input of arg.text.split(',', 96)) result.push({input, extensions: sources.get(value)!})
        i = arg.end
      } else if (sources.get(value) === sourceFiles && tokens[at]) {
        result.push({input: tokens[at].value, extensions: sourceFiles})
        i = at
      }
    } else if (value === '\\newif') {
      const at = skipSpace(tokens, i + 1), flag = tokens[at]?.value
      if (flag?.startsWith('\\if')) {
        result.push({flag, value: false})
        i = at
      }
    } else if (/^\\(?:if[A-Za-z@]*|else|fi|endinput)$/.test(value)) {
      result.push({branch: value})
    } else {
      const switcher = /^\\([a-zA-Z@]+)(true|false)$/.exec(value)
      if (switcher) result.push({flag: '\\if' + switcher[1], value: switcher[2] === 'true'})
      else if (!tokens[i].env && /^\\[a-zA-Z@]+$/.test(value)) {
        // A forwarding macro can be declared in another file. Cache short
        // candidate arguments independently of the currently selected entry.
        const args: string[] = []
        for (let j = i + 1; args.length < 9;) {
          const arg = group(tokens, text, j)
          if (!arg || arg.text.length > 240) break
          args.push(arg.text)
          j = arg.end + 1
        }
        if (args.length) result.push({call: value, args})
      }
    }
  }
  return result
}

function context(entry: TexFile, files: TexFile[]) {
  const index = new Map(files.map(file => [key(file.path), file]))
  const root = directory(entry.path)
  const macros = new Map<string, Macro>(), flags = new Map([['\\iftrue', true], ['\\iffalse', false]])
  const visited = new Set<string>()
  let graphics: string[] = [], inputs: string[] = []

  function lookup(from: string, name: string, extensions: string[], dirs: string[] = []) {
    const bases = [root, '', directory(from)]
    if (bases.every(base => relative(base, name) === undefined)) return
    for (const dir of new Set([root, ...dirs, ...inputs, ...bases])) {
      const path = relative(dir, name)
      if (!path) continue
      const exact = index.get(key(path))
      if (exact) return exact
      for (const ext of extensions) {
        const file = index.get(key(path + '.' + ext))
        if (file) return file
      }
    }
  }

  function visit(file: TexFile, depth: number) {
    if (file.text === undefined || visited.has(file.path) || depth > 64) return
    visited.add(file.path)
    const branches: {parent: boolean; yes?: boolean}[] = []
    let active = true
    for (const item of scan(file)) {
      if ('branch' in item) {
        const cmd = item.branch, top = branches.at(-1)
        if (cmd === '\\endinput' && active) break
        if (cmd === '\\fi' && top) active = branches.pop()!.parent
        else if (cmd === '\\else' && top) active = top.parent && top.yes === false
        else if (flags.has(cmd) || /^\\if(?:x|num|case|dim|defined|csname|odd)?$/.test(cmd)) {
          const yes = flags.get(cmd)
          branches.push({parent: active, yes})
          active = active && yes === true
        }
        continue
      }
      if (!active) continue
      if ('name' in item) macros.set(item.name, item)
      else if ('flag' in item) flags.set(item.flag, item.value)
      else if ('paths' in item) {
        const paths = item.paths.flatMap(path => [root, '', directory(file.path)].map(base => relative(base, path))).filter(p => p !== undefined)
        if (item.graphics) graphics = paths
        else inputs = paths
      } else if ('call' in item) {
        const macro = macros.get(item.call)
        if (!macro?.forward || macro.forward.length > 240 || macro.optional !== undefined || item.args.length < macro.count) continue
        const name = macro.forward.replace(/#([1-9])/g, (s, n) => +n <= macro.count ? item.args[+n - 1] : s)
        const child = lookup(file.path, name, sourceFiles)
        if (child) visit(child, depth + 1)
      } else {
        const child = lookup(file.path, item.input, item.extensions)
        if (child) visit(child, depth + 1)
      }
    }
  }
  visit(entry, 0)
  return {macros, flags, image: (from: string, name: string) => lookup(from, name, ['pdf', 'png', 'jpg', 'jpeg'], graphics)}
}

type Context = ReturnType<typeof context>
const contexts = new WeakMap<TexFile[], {entry: TexFile; result: Context}>()
export function figureContext(body: Manuscript) {
  if (!body.tex) return context({path: 'main.tex', text: body.source}, [])
  const {files, entry} = body.tex
  const cached = contexts.get(files)
  if (cached && cached.entry.path === entry && cached.entry.text === body.source) return cached.result
  const start = {path: entry, text: body.source}, result = context(start, files)
  contexts.set(files, {entry: start, result})
  return result
}

// Choose the literal arm before replacing parameters: in `\else#1`, an
// argument starting with a letter must not be mistaken for a control word.
function conditional(text: string, ctx: Context) {
  const test = /^(\\if[a-zA-Z@]+)([\s\S]*?)\\else(?![a-zA-Z@])([\s\S]*?)\\fi$/.exec(text)
  if (test && ctx.flags.has(test[1])) return test[ctx.flags.get(test[1]) ? 2 : 3].trim()
  return text
}

// Only substitute an entire, balanced call. No TeX execution, arbitrary text
// expansion or filename expressions. Bound both recursion and substitution size.
export function substitute(text: string, ctx: Context) {
  const macro = ctx.macros.get(/^\\[a-zA-Z@]+/.exec(text)?.[0] ?? '')
  if (!macro) return
  const tokens = tokenize(text), args: string[] = []
  let i = 1
  if (macro.optional !== undefined) {
    const first = group(tokens, text, i, '[')
    args.push(first?.text ?? macro.optional)
    if (first) i = first.end + 1
  }
  while (args.length < macro.count) {
    const arg = group(tokens, text, i)
    if (!arg) return
    args.push(arg.text)
    i = arg.end + 1
  }
  if (skipSpace(tokens, i) !== tokens.length) return
  let budget = 16384 - macro.body.length
  const value = conditional(macro.body, ctx).replace(/#([1-9])/g, (original, n) => {
    const arg = args[+n - 1] ?? original
    budget -= arg.length
    return budget >= 0 ? arg : ''
  })
  if (budget >= 0) return value
}

export function scalar(text: string, ctx: Context) {
  for (let i = 0; i < 8; i++) {
    const value = substitute(text, ctx)
    if (value === undefined) return conditional(text, ctx)
    text = value
  }
  return ''
}
