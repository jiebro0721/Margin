import { escapeTex } from '../core/tex-text.ts'
import type { Rules, Word } from './areas.ts'

export interface Span { row: number; col: number; rows: number; cols: number }
export interface Grid { cells: string[][]; spans: Span[] }
export type Axis = 'row' | 'col'

function checkSize(rows: number, cols: number) {
  if (rows < 1 || cols < 1) throw Error('至少保留一行一列。')
  if (rows > 150 || cols > 32 || rows*cols > 1500) throw Error('单表限 150 行、32 列、1500 格，请分块校对。')
}

export function parseTsv(text: string): Grid {
  if (text.length > 200_000) throw Error('单表限 20 万字符，请分块校对。')
  const lines = text.split(/\r\n?|\n/)
  checkSize(lines.length,1)
  const cells = lines.map(line => line.split('\t'))
  const width = Math.max(...cells.map(row => row.length))
  checkSize(cells.length,width)
  for (const row of cells) while (row.length < width) row.push('')
  return {cells, spans:[]}
}

export const toTsv = (grid: Grid) => grid.cells.map(row => row.join('\t')).join('\n')

/** Infer a grid from baselines and gaps. Keep ambiguous runs together so the
 * user can adjust boundaries without losing punctuation or reordering digits. */
export function tableCandidate(words: Word[], rules?:Rules): string {
  if (!words.length) return ''
  const sorted = [...words].sort((a,b) => a.y+a.h/2-b.y-b.h/2)
  if (rules && rules.rows.length >= 2 && rules.cols.length >= 2 &&
      rules.rows.length <= 151 && rules.cols.length <= 33 && (rules.rows.length-1)*(rules.cols.length-1) <= 1500) {
    const cells = rules.rows.slice(1).map(() => rules.cols.slice(1).map(() => [] as Word[]))
    const inside = sorted.every(word => {
      const row = rules.rows.findIndex(y => y > word.y+word.h/2)-1
      const col = rules.cols.findIndex(x => x > word.x+word.w/2)-1
      if (!cells[row]?.[col]) return false
      cells[row][col].push(word)
      return true
    })
    if (inside) return cells.map(row => row.map(items => tableCandidate(items).replace(/[\n\t]/g,' ')).join('\t')).join('\n')
  }
  const lines: Word[][] = []
  for (const word of sorted) {
    const line = lines.at(-1), first = line?.[0]
    if (line && first && word.y+word.h/2-first.y-first.h/2 < Math.max(first.h,word.h)*0.55) line.push(word)
    else lines.push([word])
  }
  const widths = sorted.map(word => word.w/Math.max(1,word.text.trim().length)).sort((a,b) => a-b)
  const gap = widths[Math.floor(widths.length/2)]*1.4
  const rows = lines.map(line => {
    const cells: Array<{left:number; right:number; text:string}> = []
    for (const word of line.sort((a,b) => a.x-b.x)) {
      const last = cells.at(-1), text = word.text.trim()
      if (!text) continue
      if (last && word.x-last.right < gap) {
        const space = word.x-last.right > gap*0.1 && !/\p{Script=Han}$/u.test(last.text) && !/^\p{Script=Han}/u.test(text)
        last.text += (space ? ' ' : '') + text
        last.right = Math.max(last.right,word.x+word.w)
      } else cells.push({left:word.x, right:word.x+word.w, text})
    }
    return cells
  })
  const anchors = rows.reduce((best,row) => row.length > best.length ? row : best)
  // Keep empty cells when a row skips a column in the middle of the table.
  return rows.map(row => {
    const values = Array<string>(anchors.length).fill('')
    let col = 0
    for (const [i,cell] of row.entries()) {
      while (col+row.length-i < anchors.length && cell.left > (anchors[col].right+anchors[col+1].left)/2) col++
      values[col++] = cell.text
    }
    return values.join('\t')
  }).join('\n')
}

export function coverage(grid: Grid) {
  const result = grid.cells.map((line,row) => line.map((_,col) => ({row,col,rows:1,cols:1})))
  for (const span of grid.spans) {
    const {row,col,rows,cols} = span
    if (rows < 1 || cols < 1 || row < 0 || col < 0 || row+rows > result.length || col+cols > result[0].length) {
      throw Error('合并范围超出表格。')
    }
    for (let i = row; i < row+rows; i++) for (let j = col; j < col+cols; j++) {
      if (result[i][j].rows*result[i][j].cols > 1) throw Error('合并范围重叠，请先拆分。')
      result[i][j] = span
    }
  }
  return result
}

// Preserve the underlying values until the user actually edits a merged cell.
export function cellText(grid: Grid, span: Span) {
  const {row,col,rows,cols} = span
  return grid.cells.slice(row,row+rows).flatMap(line => line.slice(col,col+cols)).filter(Boolean).join(' ')
}

export function setCell(grid: Grid, span: Span, text: string): Grid {
  const {row,col,rows,cols} = span
  const cells = grid.cells.map(line => [...line])
  for (let i = row; i < row+rows; i++) cells[i].fill('',col,col+cols)
  cells[row][col] = text.replace(/[\r\n\t]/g,' ')
  return {...grid,cells}
}

export function merge(grid: Grid, span: Span, axis: Axis): Grid {
  const map = coverage(grid), {row,col,rows,cols} = span
  const next = axis === 'col' ? map[row]?.[col+cols] : map[row+rows]?.[col]
  if (!next) throw Error('该方向没有相邻单元格。')
  const merged = {row,col,rows:rows+(axis === 'row' ? next.rows : 0), cols:cols+(axis === 'col' ? next.cols : 0)}
  const spans = grid.spans.filter(cell => cell.row < row || cell.col < col ||
    cell.row+cell.rows > row+merged.rows || cell.col+cell.cols > col+merged.cols)
  const result = {...grid, spans:[...spans,merged]}
  coverage(result)
  return result
}

export function split(grid: Grid, span: Span): Grid {
  return {...grid,spans:grid.spans.filter(item => item.row !== span.row || item.col !== span.col)}
}

export function resize(grid: Grid, axis: Axis, at: number, delta: 1 | -1): Grid {
  const size = axis === 'row' ? 'rows' : 'cols'
  const rows = grid.cells.length + (axis === 'row' ? delta : 0)
  const cols = grid.cells[0].length + (axis === 'col' ? delta : 0)
  checkSize(rows,cols)
  if (!Number.isInteger(at) || at < 0 || at >= (axis === 'row' ? rows : cols) + Number(delta < 0)) throw Error('行列位置无效。')
  const cells = grid.cells.map(line => [...line])
  if (axis === 'row') cells.splice(at, delta < 0 ? 1 : 0, ...delta > 0 ? [Array<string>(cols).fill('')] : [])
  else for (const line of cells) line.splice(at, delta < 0 ? 1 : 0, ...delta > 0 ? [''] : [])
  const spans: Span[] = []
  for (const original of grid.spans) {
    const span = {...original}
    if (at < span[axis] || (at === span[axis] && delta > 0)) span[axis] += delta
    else if (at < span[axis]+span[size]) {
      span[size] += delta
      if (delta < 0 && at === span[axis] && span[size] > 0) {
        // Deleting the anchor row/column must not drop the visible heading.
        const {row,col} = span
        cells[row][col] = [grid.cells[row][col], cells[row][col]].filter(Boolean).join(' ')
      }
    }
    if (span.rows*span.cols > 1) spans.push(span)
  }
  return {cells,spans}
}

export function tableTex(grid: Grid) {
  const map = coverage(grid)
  const lines = [`\\begin{tabular}{|${'l|'.repeat(map[0].length)}}`, '\\hline']
  for (const [i,row] of map.entries()) {
    const cells: string[] = []
    for (const [j,cell] of row.entries()) {
      if (cell.col !== j) continue
      let text = i === cell.row ? escapeTex(cellText(grid,cell)) : ''
      if (cell.rows > 1 && i === cell.row) text = `\\multirow{${cell.rows}}{*}{${text}}`
      if (cell.cols > 1) text = `\\multicolumn{${cell.cols}}{${j ? 'l|' : '|l|'}}{${text}}`
      cells.push(text)
    }
    lines.push(cells.join(' & ')+' \\\\')
    // Draw only through cells that end here, never through a multi-row label.
    const border = row.map(cell => cell.row+cell.rows === i+1 ? '1' : '0').join('')
    if (!border.includes('0')) lines.push('\\hline')
    else for (const match of border.matchAll(/1+/g)) lines.push(`\\cline{${match.index+1}-${match.index+match[0].length}}`)
  }
  return [...lines, '\\end{tabular}'].join('\n')
}

/** Re-open only our own generated grammar. Splitting escaped text into cells
 * is unambiguous here because a literal ampersand always has a backslash. */
export function restoreGrid(text: string, tex: string) {
  const grid = parseTsv(text)
  const lines = tex.split('\n').filter(line => line.endsWith(' \\\\'))
  if (lines.length !== grid.cells.length) throw Error('原表行数无法核实，已保留原 TeX。')
  for (const [row,line] of lines.entries()) {
    let col = 0
    for (const field of line.slice(0,-3).split(' & ')) {
      const multi = /^\\multicolumn\{(\d{1,2})\}\{\|?l\|\}\{/.exec(field)
      const cols = Number(multi?.[1] ?? 1)
      const rows = Number(/^\\multirow\{(\d{1,3})\}/.exec(field.slice(multi?.[0].length ?? 0))?.[1] ?? 1)
      if (cols < 1 || rows < 1 || col+cols > grid.cells[0].length) throw Error('原表列数无法核实，已保留原 TeX。')
      if (cols*rows > 1 && !grid.spans.some(s => s.col === col && s.row+s.rows > row)) grid.spans.push({row,col,rows,cols})
      col += cols
    }
  }
  if (tableTex(grid) !== tex) throw Error('无法核实原表结构，已保留原 TeX。')
  return grid
}
