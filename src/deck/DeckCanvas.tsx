import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { LockKeyhole, RotateCw } from 'lucide-react'
import type { Deck, Slide, SlideElement } from '../core/model.ts'
import { enclosing, intersecting, marquee, move, replaceItems, resize, scaleSelection, snap, turn,
  type Box, type Handle, type Point } from './geometry.ts'
import { canEditText, placement, SlideSurface } from './SlideView.tsx'

export function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const node = ref.current!
    const update = () => setSize({ width: node.clientWidth, height: node.clientHeight })
    update()
    const observer = new ResizeObserver(update)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return [ref, size] as const
}

interface CanvasProps {
  deck: Deck; slide: Slide; selected: string[]; zoom: number
  onZoom: (value: number) => void
  editing?: string; onEdit: (id?: string) => void
  onSelect: (ids: string[]) => void
  onCommit: (slide: Slide, label: string) => void
  onInsertText: (point: Point) => void
  onOverflow: (height: number) => void
}

interface Gesture {
  pointerId: number; start: Point; mode: Handle | 'rotate' | 'move' | 'marquee'
  slide: Slide; items: SlideElement[]; keep: string[]
}
type Preview = { source: Slide; slide: Slide; guides?: Partial<Point>; box?: Box; ids?: string[] }

const corners: Handle[] = ['nw', 'ne', 'se', 'sw']
const allHandles: Handle[] = [...corners, 'n', 's', 'e', 'w']

function Outline({ deck, items, editable }: { deck: Deck; items: SlideElement[]; editable: boolean }) {
  const single = items.length === 1 ? items[0] : undefined
  const locked = items.some(el => el.locked)
  const handles: Handle[] = single?.type === 'line' ? ['nw', 'se'] : single ? allHandles : corners
  return <div className={`mdk-outline${locked ? ' mdk-locked' : ''}`}
    style={placement(single ?? enclosing(items), deck)}>
    {locked && <LockKeyhole className="mdk-lock-flag" size={15} />}
    {editable && !locked && <>
      {handles.map(h => <span aria-hidden key={h} data-handle={h} className="mdk-handle" />)}
      {single && <span data-handle="rotate" className="mdk-handle" title="旋转 · 按住 Shift 以 15° 为步长">
        <RotateCw size={12} /></span>}
    </>}
  </div>
}

function measureGesture(g: Gesture, cursor: Point, deck: Deck, scale: number, shift: boolean, alt: boolean): Preview | undefined {
  let delta = { x: cursor.x - g.start.x, y: cursor.y - g.start.y }
  if (Math.hypot(delta.x, delta.y) * scale < 2) return
  const { slide, items, mode } = g
  if (mode === 'marquee') {
    const box = marquee(g.start, cursor)
    const ids = [...new Set([...g.keep, ...intersecting(slide.elements, box)])]
    return { source: slide, slide, box, ids }
  }
  let updated: SlideElement[]
  let guides: Partial<Point> | undefined
  if (mode === 'move') {
    const horizontal = Math.abs(delta.x) >= Math.abs(delta.y)
    if (!alt) {
      const moving = new Set(items.map(el => el.id))
      const result = snap(items, delta, deck, slide.elements.filter(el => !moving.has(el.id)), 4 / scale)
      guides = result.guides
      delta = result.offset
    }
    if (shift) {
      const axis = horizontal ? 'y' : 'x'
      delta[axis] = 0
      if (guides) delete guides[axis]
    }
    updated = move(items, delta)
  } else if (mode === 'rotate') updated = [turn(items[0], g.start, cursor, shift)]
  else if (items.length > 1) updated = scaleSelection(items, mode, delta)
  else updated = [resize(items[0], mode, delta, shift || items[0].type === 'image')]
  return { source: slide, slide: replaceItems(slide, updated), guides }
}

export function DeckCanvas({ deck, slide, selected, zoom, onZoom, editing, onEdit, onSelect, onCommit, onInsertText, onOverflow }: CanvasProps) {
  const [viewport, size] = useSize<HTMLDivElement>()
  const sheet = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const [draft, showPreview] = useState<Preview>()
  const preview = draft?.source === slide ? draft : undefined
  const page = preview?.slide ?? slide
  const ids = new Set(preview?.ids ?? selected)
  const selection = page.elements.filter(el => ids.has(el.id))
  const single = selection.length === 1 ? selection[0] : undefined
  const edit = single?.id === editing && single && !single.locked && canEditText(single) ? single : undefined
  const gutter = size.width < 480 || size.height < 340 ? 22 : 38
  const fit = Math.min((size.width - gutter * 2) / deck.width, (size.height - gutter * 2) / deck.height)
  const scale = Math.max(.001, fit * zoom)

  useLayoutEffect(() => {
    const view = viewport.current!
    const wheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.deltaY) return
      e.preventDefault()
      onZoom(Math.max(.5, Math.min(2, (Math.round(zoom * 10) - Math.sign(e.deltaY)) / 10)))
    }
    view.addEventListener('wheel', wheel, { passive: false })
    return () => view.removeEventListener('wheel', wheel)
  }, [viewport, zoom, onZoom])

  useLayoutEffect(() => {
    const view = viewport.current!
    view.scrollTop = (view.scrollHeight - view.clientHeight) / 2
    view.scrollLeft = (view.scrollWidth - view.clientWidth) / 2
  }, [slide.id, zoom, viewport])

  useLayoutEffect(() => {
    if (gesture.current) return
    const node = single && Array.from(sheet.current!.querySelectorAll<HTMLElement>('[data-object-id]'))
      .find(el => el.dataset.objectId === single.id)?.querySelector<HTMLElement>('.mdk-copy, textarea')
    onOverflow(node && node.scrollHeight > node.clientHeight + 1 ? Math.ceil((node.scrollHeight + 1) / scale) : 0)
  }, [single, scale, editing, onOverflow, preview])

  function point(e: { clientX: number; clientY: number }) {
    const r = sheet.current!.getBoundingClientRect()
    return { x: (e.clientX - r.left) * deck.width / r.width, y: (e.clientY - r.top) * deck.height / r.height }
  }

  function start(e: PointerEvent<HTMLDivElement>) {
    const target = e.target as Element
    if (!e.isPrimary || e.button !== 0 || target.closest('textarea')) return
    const handle = target.closest<HTMLElement>('[data-handle]')
    const object = target.closest<HTMLElement>('[data-object-id]')
    const id = object?.dataset.objectId
    const mode = (handle?.dataset.handle as Gesture['mode']) ?? (id ? 'move' : 'marquee')
    const additive = e.shiftKey || e.ctrlKey || e.metaKey
    let next = selected
    onEdit()
    viewport.current?.focus({ preventScroll: true })
    if (id && additive && selected.includes(id)) {
      onSelect(selected.filter(key => key !== id))
      return
    }
    if (id && !selected.includes(id)) next = additive ? [...selected, id] : [id]
    if (mode === 'marquee' && !additive) next = []
    if (next !== selected) onSelect(next)
    const picked = new Set(next)
    const items = slide.elements.filter(el => picked.has(el.id) && !el.locked)
    if (mode !== 'marquee' && (!items.length || (id && !items.some(el => el.id === id)))) return
    gesture.current = { pointerId: e.pointerId, start: point(e), mode, slide, items, keep: next }
    const surface = handle ?? object ?? e.currentTarget
    surface.setPointerCapture(e.pointerId)
  }

  function reset() {
    gesture.current = null
    showPreview(undefined)
  }

  function track(e: PointerEvent<HTMLDivElement>, finish: boolean) {
    const g = gesture.current
    if (!g || g.pointerId !== e.pointerId) return
    if (slide !== g.slide) return reset()
    const next = measureGesture(g, point(e), deck, scale, e.shiftKey, e.altKey)
    if (!finish) return showPreview(next)
    reset()
    if (!next) return
    if (next.ids) onSelect(next.ids)
    else onCommit(next.slide, g.mode === 'move' ? '移动对象' : g.mode === 'rotate' ? '旋转对象' : '调整对象大小')
  }

  return <div ref={viewport} className="mdk-viewport" tabIndex={0} role="region" aria-label="幻灯片画布"
    onKeyDown={e => {
      if (gesture.current && e.key === 'Escape') { e.stopPropagation(); reset() }
    }}>
    <div className="mdk-board" style={{ padding: gutter }} onPointerDown={start}
      onPointerMove={e => track(e, false)} onPointerUp={e => track(e, true)}
      onPointerCancel={reset} onLostPointerCapture={reset}
      onDoubleClick={e => {
        const target = e.target as Element
        if (target.closest('textarea,[data-handle]')) return
        const id = target.closest<HTMLElement>('[data-object-id]')?.dataset.objectId
        const el = slide.elements.find(el => el.id === id)
        if (el && !el.locked && canEditText(el)) { onSelect([el.id]); onEdit(el.id) }
        else if (!id) {
          const p = point(e)
          if (p.x >= 0 && p.y >= 0 && p.x <= deck.width && p.y <= deck.height) onInsertText(p)
        }
      }}>
      <div ref={sheet} className="mdk-page" style={{ width: scale * deck.width, height: scale * deck.height }}>
        <SlideSurface deck={deck} slide={page} editing={edit ? {
          id: edit.id, done: refocus => {
            onEdit()
            if (refocus) viewport.current?.focus({ preventScroll: true })
          },
          change: text => onCommit(replaceItems(slide, [{ ...edit, text }]), '编辑文字'),
        } : undefined} />
        {!page.elements.length && !preview && <div className="mdk-blank">双击添加文字</div>}
        {selection.length > 1 && selection.map(el => <div key={el.id} className="mdk-member" style={placement(el, deck)} />)}
        {selection.length > 0 && <Outline deck={deck} items={selection} editable={!preview?.box && !edit} />}
        {preview?.box && <div className="mdk-marquee" style={placement(preview.box, deck)} />}
        {preview?.guides?.x != null && <div className="mdk-guide-x" style={{ left: `${100 * preview.guides.x / deck.width}%` }} />}
        {preview?.guides?.y != null && <div className="mdk-guide-y" style={{ top: `${100 * preview.guides.y / deck.height}%` }} />}
      </div>
    </div>
  </div>
}
