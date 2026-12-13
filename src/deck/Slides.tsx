import { memo, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Copy, GalleryVerticalEnd, Plus, Trash2, X } from 'lucide-react'
import type { Deck, Slide } from '../core/model.ts'
import { Tool } from './Inspector.tsx'
import { SlideView } from './SlideView.tsx'

const Thumbnail = memo(function Thumbnail({ slide, width, height }: Pick<Deck, 'width' | 'height'> & { slide: Slide }) {
  return <div className="mdk-thumbnail" style={{ aspectRatio: `${width}/${height}` }} aria-hidden>
    <SlideView deck={{ kind: 'deck', width, height, slides: [slide] }} slide={slide} />
  </div>
})

interface SlidesProps {
  deck: Deck; index: number; go: (index: number) => void
  add: (duplicate?: boolean) => void; remove: () => void; sort: (from: number, to: number) => void
}

export function Slides({ deck, index, go, add, remove, sort }: SlidesProps) {
  const list = useRef<HTMLDivElement>(null)
  const dragFrom = useRef<number | null>(null)
  const [drop, setDrop] = useState<number>()
  const count = deck.slides.length
  useLayoutEffect(() => {
    const current = list.current?.children[index] as HTMLElement | undefined
    if (list.current?.contains(document.activeElement)) current?.focus({ preventScroll: true })
    current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [index, count])

  return <aside className="mdk-sidebar" aria-label="幻灯片导航">
    <div className="mdk-heading"><GalleryVerticalEnd size={16} />幻灯片<small>{count}</small>
      <Tool icon={Plus} label="新建幻灯片" hint="Ctrl+M" onClick={() => add()} />
    </div>
    <div className="mdk-filmstrip" ref={list}>
      {deck.slides.map((slide, i) => <button type="button" key={slide.id} draggable
        className={`mdk-preview${drop === i ? ' mdk-drop-before' : drop === count && i === count - 1 ? ' mdk-drop-after' : ''}`}
        title={`第 ${i + 1} 页 · 拖动调整顺序`} aria-label={`第 ${i + 1} 页`} aria-current={i === index ? 'page' : undefined}
        onClick={() => go(i)}
        onDragStart={e => {
          dragFrom.current = i
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('application/x-margin-slide', slide.id)
        }}
        onDragOver={e => {
          if (dragFrom.current == null) return
          e.preventDefault()
          const r = e.currentTarget.getBoundingClientRect()
          setDrop(e.clientY < r.top + r.height / 2 ? i : i + 1)
        }}
        onDrop={e => {
          const from = dragFrom.current
          if (from == null || drop == null) return
          e.preventDefault(); e.stopPropagation()
          sort(from, drop > from ? drop - 1 : drop)
          dragFrom.current = null; setDrop(undefined)
        }}
        onDragEnd={() => { dragFrom.current = null; setDrop(undefined) }}
        onKeyDown={e => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            const next = i + (e.key === 'ArrowDown' ? 1 : -1)
            if (next >= 0 && next < count) {
              if (e.altKey) sort(i, next)
              else { go(next); (list.current?.children[next] as HTMLElement)?.focus() }
            }
          } else if (e.key === 'Delete' || e.key === 'Backspace') remove()
          else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') add(true)
          else return
          e.preventDefault(); e.stopPropagation()
        }}>
        <span>{i + 1}</span>
        <Thumbnail width={deck.width} height={deck.height} slide={slide} />
      </button>)}
    </div>
    <div className="mdk-slide-ops">
      <Tool icon={ArrowUp} label="上移幻灯片" disabled={!index} onClick={() => sort(index, index - 1)} />
      <Tool icon={ArrowDown} label="下移幻灯片" disabled={index === count - 1} onClick={() => sort(index, index + 1)} />
      <i />
      <Tool icon={Copy} label="复制幻灯片" onClick={() => add(true)} />
      <Tool icon={Trash2} label="删除幻灯片" disabled={count === 1} onClick={remove} />
    </div>
  </aside>
}

export function Slideshow({ deck, index, close }: { deck: Deck; index: number; close: () => void }) {
  const modal = useRef<HTMLDialogElement>(null)
  const [current, setCurrent] = useState(index)
  const last = deck.slides.length - 1
  const back = () => setCurrent(i => Math.max(0, i - 1))
  const next = () => setCurrent(i => Math.min(last, i + 1))
  useLayoutEffect(() => {
    const popup = modal.current!
    popup.showModal()
    popup.focus()
    return () => popup.close()
  }, [])
  return <dialog ref={modal} className="mdk-show" aria-label="幻灯片放映" onCancel={close}
    onKeyDown={e => {
      e.stopPropagation()
      if (e.key === 'Escape') close()
      else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) back()
      else if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(e.key)) next()
      else if (e.key === 'Home') setCurrent(0)
      else if (e.key === 'End') setCurrent(last)
      else return
      e.preventDefault()
    }}>
    <div className="mdk-projection" onClick={next} style={{ width: `min(100vw, calc((100vh - 58px) * ${deck.width / deck.height}))`,
      aspectRatio: `${deck.width}/${deck.height}` }}>
      <SlideView deck={deck} slide={deck.slides[Math.min(last, current)]} />
    </div>
    <div className="mdk-playback">
      <Tool icon={ChevronLeft} label="放映上一页" disabled={current === 0} onClick={back} />
      <span>{current + 1} / {deck.slides.length}</span>
      <Tool icon={ChevronRight} label="放映下一页" disabled={current === last} onClick={next} />
      <Tool icon={X} label="结束放映" text="结束放映" hint="Esc" onClick={close} />
    </div>
  </dialog>
}
