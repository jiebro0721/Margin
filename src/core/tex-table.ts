import { bracedArgument, plainTex, skipSpace, tokenize, type Token } from './tex-text.ts'

type Align = 'left' | 'center' | 'right' | 'justify'
export interface TableCell {
  from: number; to: number; text: string
  col: number; colSpan: number; rowSpan: number; align: Align
  fill?: string; readonly?: boolean
}
export interface TableRow {index: number; cells: TableCell[]}
export interface TexTable {rows: TableRow[]; widths: number[]; approximate?: boolean; header?: boolean}

// Word's imported tabular rows have one field per grid position, including empty
// continuations. A TeX comment keeps geometry independent of editable text offsets.
export interface TableLayout {
  widths: number[]
  cells: [row: number, col: number, across: number, down: number, align: Align, fill: string][]
  header?: boolean
}

const math = new Set(['$', '$$', '\\(', '\\['])
const rule = /^\\(?:hline|toprule|midrule|bottomrule|addlinespace|endhead|endfirsthead|endfoot|endlastfoot)$/
const withArg = /^\\(?:cline|cmidrule|rowcolor|arrayrulecolor|noalign)$/
const environments = /^(?:tabular\*?|tabularx|longtable)$/

/** True only for the subset that the paper can split into reversible runs. */
export function inlineSupported(text: string) {
  if (!/[\\{}$%]/.test(text)) return true
  const tokens = tokenize(text)
  const ends: number[] = []
  for (let i = 0; i < tokens.length; i++) {
    const {value, close} = tokens[i]
    if (math.has(value)) {
      if (close === undefined || close >= (ends.at(-1) ?? tokens.length)) return false
      i = close
    } else if (/^\\(?:textbf|textit|emph|underline)$/.test(value)) {
      const arg = tokens[++i]
      if (arg?.value !== '{' || arg.close === undefined || ends.length >= 24) return false
      ends.push(arg.close)
    } else if (value === '}') {
      if (ends.pop() !== i) return false
    } else if (/^\\(?:textbackslash|textasciitilde|textasciicircum|mbox)$/.test(value)) {
      if (tokens[i + 1]?.value !== '{' || tokens[i + 1].close !== i + 2) return false
      i += 2
    } else if (value === '\\ref' || value === '\\eqref') {
      const arg = bracedArgument(tokens, i, true)
      if (!arg) return false
      i = arg.close
    } else if (value === '{' || value.startsWith('%') || value.startsWith('\\') && !/^\\(?:newline|linebreak|par|[\\{}#$%&_])$/.test(value)) return false
  }
  return !ends.length
}

/** Readable fallback for an unfamiliar cell. Never expand commands, resolve links
 * or expose the source panel inside a printed table. Keep argument text in order. */
export function readableText(text: string) {
  const tokens = tokenize(text), parts: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i], v = t.value
    if (v.startsWith('%') || v === '{' || v === '}' || rule.test(v) || math.has(v) || v === '\\)' || v === '\\]') continue
    if (v === '\\begin' || v === '\\end') {
      if (v === '\\begin' && environments.test(t.env ?? '')) i = bracedArgument(tokens, i)?.close ?? i
      parts.push('\n')
    } else if (v === '&') parts.push('  ')
    else if (/^\\(?:\\|newline|linebreak|par|tabularnewline|cr|newpage)$/.test(v)) parts.push('\n')
    else if (v === '\\item') parts.push('\n• ')
    else if (v === '\\verb') parts.push(plainTex(text.slice(t.start, t.end)))
    else if (v === '\\literal') parts.push(text.slice(t.start, t.end).replace(/^\\begin\{[^}]+\}|\\end\{[^}]+\}$/g, ''))
    else if (withArg.test(v) || /^\\(?:textcolor|cellcolor|href|label)$/.test(v)) i = bracedArgument(tokens, i)?.close ?? i
    else if (v === '\\multirow' || v === '\\multicolumn') {
      for (let j = 0; j < 2; j++) i = bracedArgument(tokens, i)?.close ?? i
    } else if (v.startsWith('\\')) {
      const symbol = plainTex(v)
      if (symbol !== v) parts.push(symbol)
      else if (v === '\\quad' || v === '\\qquad') parts.push('　')
    } else parts.push(/^\s/.test(v) ? ' ' : v.replaceAll('~', ' '))
  }
  return parts.join('').trim()
}

// Separators in groups, matrices, math and escaped text are data, not grid edges.
function* boundaries(tokens: Token[], first: number, last: number) {
  for (let i = first; i < last; i++) {
    const {value, close} = tokens[i]
    if (value === '&' || value === '\\\\' || value === '\\tabularnewline' || value === '\\cr') yield i
    else if ((value === '{' || value === '\\begin' || math.has(value)) && close !== undefined && close < last) i = close
  }
}

/** Require the exact Word projection delimiters before a patch. Empty cells have
 * an insertion point *between* the two spaces in ` &  & `, never on a separator. */
export function wordFields(row: string) {
  if (!row.endsWith(' \\\\')) return
  const tokens = tokenize(row), fields: string[] = []
  let start = 0
  for (const i of boundaries(tokens, 0, tokens.length)) {
    const t = tokens[i]
    if (t.start <= start || row[t.start - 1] !== ' ') return
    fields.push(row.slice(start, t.start - 1))
    if (t.value === '\\\\' && t.end === row.length) return fields
    if (t.value !== '&' || row[t.end] !== ' ') return
    start = t.end + 1
  }
}

function columns(spec: string) {
  const result: Align[] = []
  for (const part of spec.matchAll(/[!@><]\s*\{[^{}]*\}|[pmb]\s*\{[^{}]*\}|[lcrXS]/g)) {
    const key = part[0][0]
    if ('!@><'.includes(key)) continue
    result.push(key === 'c' ? 'center' : key === 'r' || key === 'S' ? 'right' : 'left')
    if (result.length > 128) break
  }
  return result
}

function skipRules(tokens: Token[], i: number, last: number) {
  while (i < last) {
    const {value, close} = tokens[i]
    if (/^[\s%]/.test(value) || rule.test(value)) i++
    else if (withArg.test(value)) i = (bracedArgument(tokens, i)?.close ?? i) + 1
    else if (value === '[' && close !== undefined && close < last && /^\s*[-+.\d]+(?:pt|em|ex|cm|mm|in)$/.test(tokens[i + 1]?.value)) i = close + 1
    else break
  }
  return i
}

function unwrap(text: string, cell: TableCell, base: number) {
  if (!/^\\multi(?:column|row)\b/.test(cell.text)) return
  const tokens = tokenize(cell.text)
  let first = 0, last = tokens.length
  for (let depth = 0; depth < 2; depth++) {
    const op = tokens[first]?.value
    if (op !== '\\multicolumn' && op !== '\\multirow') break
    const n = bracedArgument(tokens, first), spec = n && bracedArgument(tokens, n.close)
    const body = spec && bracedArgument(tokens, spec.close)
    if (!n || !spec || !body || body.close !== last - 1) break
    const count = Number(cell.text.slice(n.from, n.to))
    if (!Number.isInteger(count) || count < 1 || count > (op === '\\multirow' ? 50000 : 128)) break
    if (op === '\\multirow') cell.rowSpan = count
    else {
      cell.colSpan = count
      cell.align = columns(cell.text.slice(spec.from, spec.to))[0] ?? cell.align
    }
    first = body.arg + 1
    last = body.close
  }
  const from = cell.from
  cell.from = from + tokens[first].start
  cell.to = from + (tokens[last]?.start ?? cell.text.length)
  cell.text = text.slice(cell.from - base, cell.to - base)
}

// A forged or stale hint must never turn a non-empty cell into a continuation.
function applySpans(rows: TableRow[], count: number) {
  const byCol = rows.map(row => new Map(row.cells.map(c => [c.col, c])))
  const covered = new Set<TableCell>()
  let approximate = false, budget = 100000
  for (const {index, cells} of rows) for (const cell of cells) {
    const {col, colSpan, rowSpan} = cell
    if (colSpan === 1 && rowSpan === 1 || covered.has(cell)) continue
    let valid = index + rowSpan <= rows.length && col + colSpan <= count && (budget -= colSpan * rowSpan) >= 0
    const blanks: TableCell[] = []
    for (let r = index; valid && r < index + rowSpan; r++) for (let c = col; c < col + colSpan; c++) {
      const next = byCol[r].get(c)
      if (!next || next === cell) continue
      if (next.text.trim() || covered.has(next) || next.col + next.colSpan > col + colSpan) {valid = false; break}
      blanks.push(next)
    }
    if (valid) for (const next of blanks) covered.add(next)
    else {cell.colSpan = cell.rowSpan = 1; approximate = true}
  }
  for (const row of rows) row.cells = row.cells.filter(cell => !covered.has(cell))
  return approximate
}

export function parseTable(text: string, base = 0): TexTable | undefined {
  if (!/^\\begin\s*\{\s*(?:tabular\*?|tabularx|longtable)\s*\}/.test(text)) return
  const tokens = tokenize(text), end = tokens[0].close ?? tokens.length
  let arg = skipSpace(tokens, 1)
  if (['tabular*', 'tabularx'].includes(tokens[0].env ?? '') && tokens[arg]?.value === '{') arg = skipSpace(tokens, (tokens[arg].close ?? arg) + 1)
  if (tokens[arg]?.value === '[') arg = skipSpace(tokens, (tokens[arg].close ?? arg) + 1)
  const close = tokens[arg]?.value === '{' ? tokens[arg].close : undefined
  const aligns = close === undefined ? [] : columns(text.slice(tokens[arg].end, tokens[close].start))
  const first = close === undefined ? arg : close + 1
  let layout: Partial<TableLayout> | undefined
  const hint = tokens[first]?.value.match(/^% margin-table:(\{.*\})$/)
  if (hint) {
    try { layout = JSON.parse(hint[1]) } catch { /* Layout hints are optional. */ }
  }
  const rows: TableRow[] = []
  let cells: TableCell[] = [], col = 0, count = aligns.length, start = first
  let approximate = close === undefined || tokens[0].close === undefined
  const offset = (i: number) => tokens[i]?.start ?? text.length
  function add(stop: number, rowEnd: boolean) {
    let a = cells.length ? start : skipRules(tokens, start, stop), b = stop
    if (stop === end && a >= b && !cells.length) return
    const left = offset(start), right = offset(stop)
    let from = offset(a), to = right
    if (layout) {
      // Keep user-entered edge spaces, consuming exactly the importer's padding.
      from = left + (cells.length ? Number(text[left] === ' ') : text.slice(left, right).match(/^(?:\r\n?|\n)/)?.[0].length ?? 0)
      to = Math.max(from, right - Number(text[right - 1] === ' '))
    } else {
      while (a < b && /^\s/.test(tokens[a].value)) a++
      while (b > a && /^\s/.test(tokens[b - 1].value)) b--
      from = offset(a); to = offset(b)
      if (a === b && from > left && text[from - 1] === ' ') from = to = from - 1
    }
    const cell: TableCell = {from: base + from, to: base + to, text: text.slice(from, to), col, colSpan: 1, rowSpan: 1, align: aligns[col] ?? 'left'}
    unwrap(text, cell, base)
    if (!inlineSupported(cell.text)) {cell.readonly = true; approximate = true}
    cells.push(cell)
    col += cell.colSpan
    count = Math.max(count, col)
    if (rowEnd) {
      rows.push({index: rows.length, cells})
      cells = []; col = 0
    }
  }
  if (hint) start++
  for (const i of boundaries(tokens, start, end)) {
    add(i, tokens[i].value !== '&')
    start = i + 1
    if (count > 128 || count * rows.length > 50000) break
  }
  add(end, true)
  if (!rows.length || count > 128 || count * rows.length > 50000) {
    const from = offset(first), to = offset(end)
    return {widths: [1], approximate: true, rows: [{index: 0, cells: [{from: base + from, to: base + to,
      text: text.slice(from, to), col: 0, colSpan: 1, rowSpan: 1, align: 'left', readonly: true}]}]}
  }
  if (Array.isArray(layout?.cells)) for (const entry of layout.cells) {
    if (!Array.isArray(entry)) continue
    const [r, c, across, down, align, fill] = entry
    if (![r, c, across, down].every(Number.isSafeInteger) || across < 1 || down < 1) continue
    const cell = rows[r]?.cells[c]
    if (!cell || cell.col !== c) continue
    if (['left', 'right', 'center', 'justify'].includes(align)) cell.align = align
    if (typeof fill === 'string' && /^#[a-f\d]{6}$/i.test(fill)) cell.fill = fill
    cell.colSpan = across; cell.rowSpan = down
  }
  approximate = applySpans(rows, count) || approximate
  const widths = Array.isArray(layout?.widths) && layout.widths.length === count && layout.widths.every(n => Number.isFinite(n) && n > 0 && n < 1e7)
    ? layout.widths : Array<number>(count).fill(1)
  const sum = widths.reduce((n, w) => n + w, 0)
  return {rows, widths: widths.map(w => w / sum), approximate, header: layout?.header === true}
}
