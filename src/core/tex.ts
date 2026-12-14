import type { Deck, ImportResult, TexBlock } from './model.ts'
import { buildDeck, type Frame } from './tex-deck.ts'
import { afterOptions, bracedArgument, inlineCommand, plainTex, safeMathEnv, skipSpace, tokenize, type Token } from './tex-text.ts'

export { escapeTex, plainTex } from './tex-text.ts'

const titles = new Map<string, TexBlock['kind']>([
  ['\\title', 'title'], ['\\author', 'author'], ['\\date', 'date'], ['\\abstract', 'abstract'],
  ['\\chapter', 'section'], ['\\section', 'section'], ['\\subsection', 'subsection'],
  ['\\subsubsection', 'subsubsection'], ['\\paragraph', 'subsubsection'],
  ['\\caption', 'caption'], ['\\captionof', 'caption'], ['\\frametitle', 'frame'],
  ['\\framesubtitle', 'subsection'],
])
const metadata = new Set(['\\title', '\\author', '\\date'])
const containers = new Set([
  'document', 'itemize', 'enumerate', 'description', 'figure', 'figure*', 'table', 'table*',
  'center', 'flushleft', 'flushright', 'quote', 'quotation', 'columns', 'column',
])
const equations = /^(?:equation|align|gather|multline)\*?$|^displaymath$/
const layout = new Set([
  '\\par', '\\maketitle', '\\titlepage', '\\centering', '\\noindent', '\\indent', '\\newpage',
  '\\clearpage', '\\bigskip', '\\medskip', '\\smallskip', '\\pause', '\\label',
])
const paragraphGap = /(?:\r\n|\r(?!\n)|\n)[ \t]*[\r\n]/

function groupEnd(tokens: Token[], i: number) {
  return tokens[i]?.value === '{' ? tokens[i].close : undefined
}

interface DisplayRow {
  begin: number
  limit: number
  first: number
  last: number
  marks: number[]
}

/** Keep delimiters, row spacing, comments and numbering outside each payload.
 * A marker embedded in the middle of a formula cannot be edited as a single range. */
export function displayRows(tokens: Token[], begin: number): DisplayRow[] | undefined {
  const {value, env, close} = tokens[begin]
  if (close === undefined || !(value === '\\[' || value === '$$' || (value === '\\begin' && env && equations.test(env)))) return
  const multi = /^(align|gather)\*?$/.test(env ?? '')
  const rows: DisplayRow[] = []
  let start = begin, first = -1, last = -1
  let marks: number[] = []
  for (let i = begin + 1; i < close; i++) {
    const {value: v, close: end} = tokens[i]
    if (/^[\s%]/.test(v)) continue
    if (v === '\\\\' && multi) {
      if (first < 0) return
      if (tokens[i + 1]?.value === '*') i++
      const opt = skipSpace(tokens, i + 1)
      if (tokens[opt]?.value === '[') {
        const stop = tokens[opt].close
        if (stop === undefined || stop >= close) return
        i = stop
      }
      rows.push({begin: start, limit: i + 1, first, last, marks})
      start = i + 1
      marks = []
      first = last = -1
    } else if (/^\\(?:label|tag|notag|nonumber)$/.test(v)) {
      const conflict = (cmd: string) => cmd === '\\label' ? cmd : 'number'
      if (marks.some(mark => conflict(tokens[mark].value) === conflict(v))) return
      marks.push(i)
      if (v === '\\tag' || v === '\\label') {
        const arg = bracedArgument(tokens, i, v === '\\tag')
        if (!arg || arg.close >= close) return
        i = arg.close
      }
    } else {
      if (/^\\(?:intertext|shortintertext|displaybreak|cr|omit|noalign)$/.test(v)) return
      if (first < 0) first = i
      else if (marks.at(-1)! >= last) return
      if (v === '{' || v === '\\begin') {
        if (end === undefined || end >= close) return
        i = end
      }
      last = i + 1
    }
  }
  if (first < 0 && rows.length) {
    if (marks.length) return
    rows.at(-1)!.limit = close + 1
  } else {
    if (first < 0) first = last = close
    rows.push({begin: start, limit: close + 1, first, last, marks})
  }
  return rows
}

function preamble(tokens: Token[], source: string) {
  let documentClass = ''
  const macros = new Set<string>()
  let start = 0
  for (let i = 0; i < tokens.length; i++) {
    const { value, env } = tokens[i]
    if (value === '\\begin' && env === 'document') {
      start = i + 1
      break
    }
    if (value === '\\documentclass') {
      const arg = afterOptions(tokens, i + 1)
      const end = groupEnd(tokens, arg)
      if (end !== undefined) documentClass = source.slice(tokens[arg].end, tokens[end].start).trim()
    } else if (/^\\(?:[egx]?def|(?:re)?newcommand|providecommand|DeclareMathOperator)$/.test(value)) {
      let arg = afterOptions(tokens, i + 1)
      if (tokens[arg]?.value === '{') arg = skipSpace(tokens, arg + 1)
      if (tokens[arg]?.value.startsWith('\\')) macros.add(tokens[arg].value)
    }
    i = groupEnd(tokens, i) ?? i
  }
  return { start, documentClass, macros }
}

/** Never present a comment, an unbalanced group or a macro expansion as directly editable text. */
function editable(tokens: Token[], first: number, limit: number, equation: boolean, macros: Set<string>) {
  let mathEnd = -1
  let depth = 0
  const environments: number[] = []
  for (let i = first; i < limit; i++) {
    const { value, close, env } = tokens[i]
    if (value.startsWith('%') || macros.has(value) || /^\\(?:label|tag|notag|nonumber|verb|literal)$/.test(value)) return false
    if (value === '\\begin' || value === '\\end') {
      if (!(equation || i < mathEnd) || !safeMathEnv(env)) return false
      if (value === '\\begin') {
        if (close === undefined || close >= (equation ? limit : mathEnd)) return false
        environments.push(close)
      } else if (environments.pop() !== i) return false
    }
    if (value === '\\ref' || value === '\\eqref') {
      const arg = bracedArgument(tokens, i, true)
      if (!arg || arg.close >= limit) return false
    }
    if (value === '{') depth++
    if (value === '}' && --depth < 0) return false
    if (i === mathEnd) continue
    if (value === '$' || value === '\\(') {
      if (close === undefined || close >= limit) return false
      mathEnd = close
    } else if (value.startsWith('\\') && !inlineCommand(value) && !equation && i > mathEnd) return false
  }
  return depth === 0 && environments.length === 0
}

/** A structural estimate, not the number of pages produced by a TeX compiler. */
function overlaySteps(tokens: Token[], first: number, limit: number) {
  let steps = 1
  let pause = 1
  let automaticItems = false
  for (let i = first; i < limit; i++) {
    const { value, env } = tokens[i]
    if (value === '\\pause') {
      const opt = skipSpace(tokens, i + 1)
      const n = tokens[opt]?.value === '[' ? Number(tokens[opt + 1]?.value) : NaN
      pause = Number.isSafeInteger(n) && n > 0 ? n : pause + 1
      steps = Math.max(steps, pause)
    } else if (value === '\\begin' && (env === 'itemize' || env === 'enumerate')) {
      const opt = skipSpace(tokens, i + 1)
      automaticItems = tokens[opt]?.value === '[' && tokens[opt + 1]?.value === '<+->'
    } else if (value.startsWith('\\')) {
      const next = tokens[skipSpace(tokens, i + 1)]?.value ?? ''
      const spec = next.startsWith('<') ? next : value === '\\item' && automaticItems ? '<+->' : ''
      if (spec.includes('+')) steps = Math.max(steps, pause++)
      for (const n of spec.match(/\d+/g) ?? []) {
        const step = Number(n)
        if (Number.isSafeInteger(step)) steps = Math.max(steps, step)
      }
    }
  }
  return steps
}

function analyze(source: string) {
  const tokens = tokenize(source)
  const { start: body, documentClass, macros } = preamble(tokens, source)
  const blocks: TexBlock[] = []
  const frames: Frame[] = []
  const offset = (i: number) => tokens[i]?.start ?? source.length
  let frameEnd = -1
  let title = ''

  function add(kind: TexBlock['kind'], begin: number, limit: number, first = begin, last = limit) {
    if (begin >= limit) return
    if (kind !== 'raw') {
      while (first < last && /^[\s%]/.test(tokens[first].value)) first++
      while (last > first && /^[\s%]/.test(tokens[last - 1].value)) last--
      // Display markers have already been separated by displayRows.
      if (kind !== 'equation' && tokens[last - 1]?.value === '}') {
        for (let i = first; i < last; i++) {
          if (tokens[i].value === '\\label' && groupEnd(tokens, skipSpace(tokens, i + 1)) === last - 1) {
            last = i
            while (last > first && /^\s/.test(tokens[last - 1].value)) last--
          }
          i = groupEnd(tokens, i) ?? i
        }
      }
      if (first > last) first = last
      if (!editable(tokens, first, last, kind === 'equation', macros)) kind = 'raw'
    }
    const start = offset(begin)
    const end = offset(limit)
    const from = kind === 'raw' ? start : offset(first)
    const to = kind === 'raw' ? end : offset(last)
    const text = source.slice(from, to)
    blocks.push({ kind, start, end, from, to, text })
    if (kind === 'title') title = plainTex(text)
    if (kind === 'frame' && begin < frameEnd) frames.at(-1)!.title = plainTex(text)
  }

  let first = -1
  let item = -1
  function flush(end: number) {
    while (end > first && end > 0 && /^\s/.test(tokens[end - 1].value)) end--
    if (first >= 0 && first < end) add(item < 0 ? 'paragraph' : 'item', item < 0 ? first : item, end, first)
    first = item = -1
  }

  for (let i = 0; i < tokens.length;) {
    const { value: v, close, env } = tokens[i]
    const header = titles.get(v)
    if (i < body && !metadata.has(v)) {
      i = (groupEnd(tokens, i) ?? i) + 1
    } else if (i === frameEnd || v === '\\end') {
      flush(i)
      if (env === 'document') break
      i++
    } else if (v.startsWith('%') || /^\s/.test(v)) {
      if (v.startsWith('%') || paragraphGap.test(v)) flush(i)
      i++
    } else if (header) {
      flush(i)
      let arg = afterOptions(tokens, i + 1)
      if (v === '\\captionof') arg = afterOptions(tokens, (groupEnd(tokens, arg) ?? arg) + 1)
      const end = groupEnd(tokens, arg)
      if (end !== undefined) {
        add(header, i, end + 1, arg + 1, end)
        i = end + 1
      } else {
        first = i++
      }
    } else if ((v === '\\begin' && env === 'frame' || v === '\\frame') && i > frameEnd) {
      flush(i)
      const arg = afterOptions(tokens, i + 1)
      frameEnd = (v === '\\frame' ? groupEnd(tokens, arg) : close) ?? tokens.length
      frames.push({ title: `第 ${frames.length + 1} 帧`, start: offset(i), end: offset(frameEnd + 1),
        steps: overlaySteps(tokens, i, frameEnd) })
      const end = groupEnd(tokens, arg)
      if (v === '\\frame') i = end === undefined ? i + 1 : arg + 1
      else if (end !== undefined) {
        add('frame', i, end + 1, arg + 1, end)
        i = end + 1
        if (tokens[i]?.value === '{' && tokens[i].close !== undefined) {
          add('subsection', i, tokens[i].close! + 1, i + 1, tokens[i].close!)
          i = tokens[i].close! + 1
        }
      } else i = arg
    } else if (v === '\\begin' && env && containers.has(env)) {
      flush(i)
      i = env === 'document' ? i + 1 : afterOptions(tokens, i + 1)
      if (env === 'column') i = (groupEnd(tokens, i) ?? i - 1) + 1
    } else if (v === '\\begin' && env || v === '\\[' || v === '$$' || v === '\\literal') {
      flush(i)
      if (close !== undefined) {
        const rows = displayRows(tokens, i)
        if (rows && rows.every(row => editable(tokens, row.first, row.last, true, macros))) {
          for (const row of rows) add('equation', row.begin, row.limit, row.first, row.last)
        } else add(env === 'abstract' ? 'abstract' : 'raw', i, close + 1, i + 1, close)
        i = close + 1
      } else {
        const end = env && v === '\\begin' ? tokens.length : i + 1
        add('raw', i, end)
        i = end
      }
    } else if (v === '\\item') {
      flush(i)
      item = i
      i = afterOptions(tokens, i + 1)
    } else if (layout.has(v) || v === '\\documentclass' || v === '\\usepackage') {
      flush(i)
      if ((v === '\\titlepage' || v === '\\maketitle') && i < frameEnd) {
        if (title) frames.at(-1)!.title = title
        // Generated text has no local payload. Keep the command visible for source navigation.
        add('raw', i, i + 1)
      }
      if (v === '\\pause') i = afterOptions(tokens, i + 1)
      else if (v === '\\label' || v === '\\documentclass' || v === '\\usepackage') {
        i = (groupEnd(tokens, afterOptions(tokens, i + 1)) ?? i) + 1
      } else i++
    } else {
      if (first < 0) first = i
      i = (v === '{' || v === '$' || v === '\\(' ? close ?? i : i) + 1
    }
  }
  flush(tokens.length)
  const beamer = documentClass ? /^(?:ctex)?beamer$/.test(documentClass) : frames.length > 0
  return { blocks, frames, beamer }
}

export function parseTex(source: string): TexBlock[] {
  return analyze(source).blocks
}

export function isBeamer(source: string): boolean {
  return /beamer|frame/.test(source) && analyze(source).beamer
}

export function beamerFrames(source: string): Frame[] {
  return analyze(source).frames
}

export function deriveDeck(source: string): ImportResult<Deck> {
  const { blocks, frames, beamer } = analyze(source)
  return buildDeck(blocks, beamer ? frames : [])
}
