import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { ChevronLeft, ChevronRight, LockKeyhole, RotateCw, Scan, ZoomIn, ZoomOut } from 'lucide-react'
import type { ProofRegion } from '../core/model.ts'
import { renderProofPage } from '../io/pdf.ts'
import { Dialog, IconButton } from '../ui.tsx'
import { contains, rotateBox, whole, type Box, type Layer } from './areas.ts'
import { Revision } from './Revision.tsx'
import { located } from './write.ts'
import './proof.css'

interface Props {
  data: Uint8Array
  source: string
  regions?: ProofRegion[]
  apply: (next: string, regions: ProofRegion[]) => void
  close: () => void
}
interface Page { number: number; image: HTMLCanvasElement; layer: Layer }
interface Selection { page: number; box: Box; editing?: number; sequence: number }

function position({x,y,w,h}: Box) {
  return {left:`${x*100}%`, top:`${y*100}%`, width:`${w*100}%`, height:`${h*100}%`}
}
function point(event: PointerEvent<HTMLDivElement>) {
  const bounds = event.currentTarget.getBoundingClientRect()
  const clamp = (v: number) => Math.min(1,Math.max(0,v))
  return {x:clamp((event.clientX-bounds.left)/bounds.width), y:clamp((event.clientY-bounds.top)/bounds.height)}
}
function rectangle(start: {x:number; y:number}, end: {x:number; y:number}): Box {
  return { x:Math.min(start.x,end.x), y:Math.min(start.y,end.y), w:Math.abs(start.x-end.x), h:Math.abs(start.y-end.y) }
}
function pageRecord(regions:ProofRegion[], page:number) {
  const index = regions.findIndex(r => r.page === page && r.x === 0 && r.y === 0 && r.w === 1 && r.h === 1)
  return index >= 0 ? index : undefined
}
function savedTurns(regions:ProofRegion[], index?:number) {
  return index === undefined ? 0 : Number(/ · (90|180|270)°/.exec(regions[index].method)?.[1] ?? 0)/90
}

export function PdfProof({data,source,regions = [],apply,close}: Props) {
  const [selection,select] = useState<Selection>(() => ({page:1, box:whole, editing:pageRecord(regions,1), sequence:0}))
  const {page,box,editing,sequence} = selection
  const [count,setCount] = useState(1), [loaded,setLoaded] = useState<Page>()
  const [turns,rotate] = useState(() => savedTurns(regions,editing)), [scale,zoom] = useState(1)
  const [error,setError] = useState('')
  const [drag,setDrag] = useState<Box>(), [highlight,mark] = useState<Box>()
  const start = useRef<{x:number; y:number; id:number}>(undefined)
  const dirty = useRef(false), canvas = useRef<HTMLCanvasElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const visible = loaded?.number === page ? loaded : undefined
  const onPage = regions.map((region,index) => ({region,index})).filter(item => item.region.page === page)
  function mayDiscard() { return !dirty.current || window.confirm('这块还有未写入的修订，放弃这些改动吗？') }
  function choose(next: number, area = whole, index?: number) {
    if (next < 1 || next > count || !mayDiscard()) return
    dirty.current = false
    start.current = undefined
    mark(undefined);setDrag(undefined)
    const record = index ?? (area === whole ? pageRecord(regions,next) : undefined)
    if (next !== page) {zoom(1);setError('')}
    if (next !== page || (record !== undefined && (area === whole || area === regions[record]))) rotate(savedTurns(regions,record))
    select({page:next,box:rotateBox(area,0),editing:record,sequence:sequence+1})
  }
  useEffect(() => {
    // Keep the native <dialog> open if the user declines to discard edits.
    const dialog = sheet.current?.closest('dialog')
    const prevent = (event: Event) => event.preventDefault()
    dialog?.addEventListener('cancel',prevent)
    return () => dialog?.removeEventListener('cancel',prevent)
  },[])
  useEffect(() => {
    let cancelled = false
    const image = document.createElement('canvas')
    setLoaded(undefined)
    renderProofPage(data,page,image).then(result => {
      if (cancelled) return
      setCount(result.count)
      setLoaded({number:page,image,layer:result.layer})
    }).catch(e => {if (!cancelled) setError((e as Error).message)})
    return () => { cancelled = true }
  },[data,page])
  useLayoutEffect(() => {
    const screen = canvas.current
    if (!visible || !screen) return
    const {image} = visible
    screen.width = turns % 2 ? image.height : image.width
    screen.height = turns % 2 ? image.width : image.height
    const context = screen.getContext('2d')!
    context.translate(screen.width/2,screen.height/2)
    context.rotate(turns*Math.PI/2)
    context.drawImage(image,-image.width/2,-image.height/2)
    sheet.current?.scrollTo(0,0)
  },[visible,turns])
  useLayoutEffect(() => {
    if (editing === undefined || !visible || !sheet.current || !canvas.current) return
    const view = rotateBox(box,turns)
    sheet.current.scrollTo((view.x+view.w/2)*canvas.current.clientWidth-sheet.current.clientWidth/2,
      (view.y+view.h/2)*canvas.current.clientHeight-sheet.current.clientHeight/2)
  },[sequence,visible,turns,scale,box,editing])
  useLayoutEffect(() => {
    const word = sheet.current?.querySelector<HTMLElement>('.proof-box.word')
    word?.scrollIntoView({block:'nearest',inline:'nearest'})
  },[highlight])

  function finish(event: PointerEvent<HTMLDivElement>) {
    if (!start.current || start.current.id !== event.pointerId) return
    const end = point(event), rect = rectangle(start.current,end)
    setDrag(undefined);start.current = undefined
    if (rect.w < 0.004 || rect.h < 0.004) {
      const hit = onPage.find(({region}) => contains(rotateBox(region,turns),end.x,end.y))
      if (hit) choose(page,hit.region,hit.index)
      return
    }
    const area = rotateBox(rect,-turns)
    // A smaller crop within an existing record is a local re-recognition.
    // Keep the parent mapping, so a fragment cannot replace the entire block.
    const hit = onPage.find(({region:r}) => contains(r,area.x,area.y) && contains(r,area.x+area.w,area.y+area.h))
    choose(page,area,hit?.index)
  }

  return <Dialog wide title="PDF 校对" close={() => {if (mayDiscard()) close()}} tools={<div className="proof-row proof-records">
    <LockKeyhole size={14}/><select aria-label="校对记录" value={editing ?? ''} onChange={e => {
      if (e.target.value === '') {choose(page);return}
      const i = Number(e.target.value), record = regions[i]
      choose(record.page,record,i)
    }}>
      <option value="">校对记录 · {regions.length}</option>
      {regions.map((region,i) => <option key={i} value={i} disabled={region.page > count}>
        第 {region.page} 页 · {located(source,region) ? region.locked ? '已锁定' : '已确认' : '位置待核'} · {region.text.slice(0,28)}
      </option>)}
    </select>
  </div>}>
    <div className="proof-workspace">
      <section className="proof-original" aria-label="PDF 原页">
        <div className="proof-row proof-bar">
          <IconButton icon={ChevronLeft} label="校对上一页" disabled={page <= 1} onClick={() => choose(page-1)}/>
          <select aria-label="原件页码" value={page} onChange={e => choose(Number(e.target.value))}>
            {Array.from({length:count}, (_,i) => <option key={i} value={i+1}>第 {i+1} 页</option>)}
          </select><span>/ {count}</span>
          <IconButton icon={ChevronRight} label="校对下一页" disabled={page >= count} onClick={() => choose(page+1)}/>
          <button className="secondary" onClick={() => choose(page)}><Scan size={15}/>整页</button>
          <span className="grow"/>
          <IconButton icon={RotateCw} label="原页顺时针旋转 90°" onClick={() => {mark(undefined);rotate((turns+1)%4)}}/>
          <IconButton icon={ZoomOut} label="缩小原页" disabled={scale <= 0.5} onClick={() => zoom(scale-0.25)}/>
          <button onClick={() => zoom(1)} title="适应宽度">{scale*100}%</button>
          <IconButton icon={ZoomIn} label="放大原页" disabled={scale >= 3} onClick={() => zoom(scale+0.25)}/>
        </div>
        <div className="proof-paper" ref={sheet}>
          {!visible && <p role="status">{error || '正在读取原页…'}</p>}
          <div className="proof-canvas" hidden={!visible} style={{width:`${scale*100}%`}}
            onPointerDown={e => {
              if (!e.isPrimary || e.button !== 0) return
              e.currentTarget.setPointerCapture(e.pointerId)
              start.current = {...point(e),id:e.pointerId}
            }}
            onPointerMove={e => {if (start.current?.id === e.pointerId) setDrag(rectangle(start.current,point(e)))}}
            onPointerUp={finish} onPointerCancel={() => {start.current = undefined;setDrag(undefined)}}>
            <canvas ref={canvas} aria-label={`原件第 ${page} 页，拖动框选`}/>
            {onPage.map(({region,index}) => <span key={index} className="proof-box stored" style={position(rotateBox(region,turns))}>
              <b>{index+1}</b></span>)}
            <span className={`proof-box active${!drag && box.w === 1 && box.h === 1 ? ' whole' : ''}`} style={position(drag ?? rotateBox(box,turns))}/>
            {highlight && <span className="proof-box word" style={position(highlight)}/>}
          </div>
        </div>
        <p className="proof-note">拖动框选一块，点击编号回看已校对区域。{turns !== 0 && `已旋转 ${turns*90}°。`}</p>
      </section>
      {visible && <Revision key={sequence} page={page} box={box} turns={turns} layer={visible.layer} canvas={canvas}
        source={source} regions={regions} editing={editing} mark={mark} touch={() => {dirty.current = true}}
        commit={(next,updated) => {
          apply(next,updated)
          dirty.current = false
          const index = editing ?? updated.length-1
          choose(page,updated[index],index)
        }}/>}
    </div>
  </Dialog>
}
