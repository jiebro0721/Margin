import { useMemo, useState } from 'react'
import { Columns2, Merge, Split, Rows2, Undo2 } from 'lucide-react'
import { IconButton } from '../ui.tsx'
import { cellText, coverage, merge, resize, setCell, split, type Grid } from './grid.ts'

export function GridEditor({grid, disabled, change}: {grid: Grid; disabled: boolean; change: (grid: Grid) => void}) {
  const [pos,setPos] = useState([0,0])
  const [history,setHistory] = useState<Grid[]>([])
  const [error,setError] = useState('')
  const map = useMemo(() => coverage(grid),[grid])
  const rows = map.length, cols = map[0].length
  const active = map[Math.min(pos[0],rows-1)][Math.min(pos[1],cols-1)]
  const {row,col} = active
  function edit(make: () => Grid) {
    try {
      const next = make()
      setHistory(list => [...list.slice(-29),grid])
      setError('')
      change(next)
    } catch (e) { setError((e as Error).message) }
  }
  return <div className="proof-grid-editor">
    <div className="proof-row proof-grid-tools">
      <strong>{rows} 行 × {cols} 列</strong>
      <button className="secondary" disabled={disabled || col+active.cols >= cols} onClick={() => edit(() => merge(grid,active,'col'))}>
        <Merge size={14}/>向右合并</button>
      <button className="secondary" disabled={disabled || row+active.rows >= rows} onClick={() => edit(() => merge(grid,active,'row'))}>向下合并</button>
      <button className="secondary" disabled={disabled || active.cols*active.rows === 1} onClick={() => edit(() => split(grid,active))}>
        <Split size={14}/>拆分单元格</button>
      <IconButton icon={Undo2} label="撤销表格修改" disabled={disabled || !history.length} onClick={() => {
        change(history.at(-1)!);setHistory(history.slice(0,-1));setError('')
      }}/>
    </div>
    <div className="proof-grid-scroll">
      <table aria-label="表格校对"><tbody>{map.map((line,i) => <tr key={i}>{line.map((cell,j) => {
        if (i !== cell.row || j !== cell.col) return null
        return <td key={j} rowSpan={cell.rows} colSpan={cell.cols} className={cell === active ? 'current' : ''}>
          <input readOnly={disabled} aria-label={`第 ${i+1} 行第 ${j+1} 列`} value={cellText(grid,cell)} onFocus={() => setPos([i,j])}
            onChange={event => edit(() => setCell(grid,cell,event.target.value))}/>
        </td>
      })}</tr>)}</tbody></table>
    </div>
    <div className="proof-row proof-grid-tools">
      <Rows2 size={14}/>
      <button className="secondary" disabled={disabled} onClick={() => edit(() => resize(grid,'row',row,1))}>上插行</button>
      <button className="secondary" disabled={disabled} onClick={() => edit(() => resize(grid,'row',row+active.rows,1))}>下插行</button>
      <button className="secondary" disabled={disabled || rows <= 1} onClick={() => edit(() => resize(grid,'row',row,-1))}>删除行</button>
      <Columns2 size={14}/>
      <button className="secondary" disabled={disabled} onClick={() => edit(() => resize(grid,'col',col,1))}>左插列</button>
      <button className="secondary" disabled={disabled} onClick={() => edit(() => resize(grid,'col',col+active.cols,1))}>右插列</button>
      <button className="secondary" disabled={disabled || cols <= 1} onClick={() => edit(() => resize(grid,'col',col,-1))}>删除列</button>
    </div>
    {error && <p className="proof-warning" role="alert">{error}</p>}
    {grid.spans.length > 0 && <p className="proof-note">拆分可还原未改过的内容。修改合并格后，拆分时保留在首格。</p>}
  </div>
}
