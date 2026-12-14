import { attr, child, children } from './xml.ts'

interface GridCell {node: Element; col: number; colSpan: number; rowSpan: number}

// Word can wrap a row or cell in a content control. Do not descend into nested
// tables when looking for grid entries in the parent table.
function gridChildren(node: Element, name: string, depth = 0) {
  if (depth > 48) throw new Error('Word 表格嵌套过深。')
  const result: Element[] = []
  for (const el of node.children) {
    if (el.localName === name) result.push(el)
    else if (['sdt', 'sdtContent', 'customXml', 'ins', 'moveTo'].includes(el.localName)) {
      for (const nested of gridChildren(el, name, depth + 1)) result.push(nested)
    }
  }
  return result
}

// vMerge refers to the grid column, not the index in <tr>. A horizontal span in the
// preceding row can otherwise hide an unrelated cell and shift the rest of the row.
export function tableGrid(table: Element, warnings: Set<string>) {
  const grid = children(child(table, 'tblGrid'), 'gridCol')
  let columns = grid.length
  let previous = new Map<number, GridCell>()
  function count(node: Element | undefined, fallback: number) {
    const n = Number(attr(node))
    if (n > 128) throw new Error('Word 表格过大。')
    return Number.isInteger(n) && n > 0 ? n : fallback
  }
  const rows = gridChildren(table, 'tr').map(row => {
    const cells: GridCell[] = []
    const current = new Map<number, GridCell>()
    const props = child(row, 'trPr')
    const before = count(child(props, 'gridBefore'), 0)
    let col = before, horizontal: GridCell | undefined
    for (const node of gridChildren(row, 'tc')) {
      const tc = child(node, 'tcPr')
      const colSpan = count(child(tc, 'gridSpan'), 1)
      const vertical = child(tc, 'vMerge'), merge = child(tc, 'hMerge')
      const above = previous.get(col)
      const continuation = (el?: Element) => el && (!attr(el) || attr(el) === 'continue')
      const occupied = !!node.textContent?.trim() || !!child(node, 'tbl') || !!node.getElementsByTagNameNS('*', 'drawing').length
      if (!occupied && continuation(vertical) && above?.colSpan === colSpan) {
        above.rowSpan++
        current.set(col, above)
      } else if (!occupied && continuation(merge) && horizontal && !vertical) {
        horizontal.colSpan += colSpan
      } else {
        if (continuation(vertical) || continuation(merge)) warnings.add('部分合并单元格的范围不明确，已单独保留其内容。')
        const cell = {node, col, colSpan, rowSpan: 1}
        if (attr(vertical) === 'restart') current.set(col, cell)
        horizontal = attr(merge) === 'restart' ? cell : undefined
        cells.push(cell)
      }
      col += colSpan
    }
    columns = Math.max(columns, col + count(child(props, 'gridAfter'), 0))
    previous = current
    return {cells, before, props}
  })
  if (columns > 128 || columns * rows.length > 50000) throw new Error('Word 表格过大。')
  return {grid, columns, rows}
}
