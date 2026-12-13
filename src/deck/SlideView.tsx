import { useRef, useState, type CSSProperties, type TextareaHTMLAttributes } from 'react'
import type { Deck, Slide, SlideElement } from '../core/model.ts'
import type { Box } from './geometry.ts'
import './deck.css'

export function placement(box: Box & { rotation?: number }, deck: Deck): CSSProperties {
  return {
    left: `${100 * box.x / deck.width}%`, top: `${100 * box.y / deck.height}%`,
    width: `${100 * box.width / deck.width}%`, height: `${100 * box.height / deck.height}%`,
    transform: box.rotation ? `rotate(${box.rotation}deg)` : undefined,
  }
}

export function canEditText(el: SlideElement) {
  return el.type === 'text' || el.type === 'rect' || el.type === 'ellipse'
}

/** Keep IME candidates local; only a completed composition becomes document history. */
export function TextInput({ value, onInputText, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & {
  value: string; onInputText: (text: string) => void
}) {
  const composing = useRef(false)
  const [draft, setDraft] = useState<string>()
  return <textarea {...props} value={draft ?? value}
    onCompositionStart={() => { composing.current = true }}
    onCompositionEnd={e => {
      composing.current = false
      setDraft(undefined)
      if (e.currentTarget.value !== value) onInputText(e.currentTarget.value)
    }}
    onChange={e => {
      if (composing.current) setDraft(e.currentTarget.value)
      else if (e.currentTarget.value !== value) onInputText(e.currentTarget.value)
    }} />
}

const color = (value?: string) => /^(?:#(?:[a-f0-9]{3}|[a-f0-9]{6}|[a-f0-9]{8})|transparent)$/i.test(value ?? '') ? value : undefined

function Shape({ el }: { el: SlideElement }) {
  const { width, height, type } = el
  const stroke = color(el.stroke) ?? (el.type === 'line' ? '#222222' : undefined)
  if (type !== 'line' && !stroke && !el.fill) return null
  return <svg aria-hidden="true" className="mdk-shape" viewBox={`0 0 ${width || 1} ${height || 1}`}
    fill={color(el.fill) ?? 'none'} stroke={stroke ?? 'none'} strokeWidth={el.strokeWidth ?? 1}
    preserveAspectRatio="none">
    {type === 'line' ? <>
      <line x2={width} y2={height} />
      <line className="mdk-line-target" x2={width} y2={height} stroke="transparent" strokeWidth={14}
        vectorEffect="non-scaling-stroke" />
    </> : type === 'ellipse'
      ? <ellipse cx={width / 2} cy={height / 2} rx={width / 2} ry={height / 2} />
      : <rect width={width} height={height} />}
  </svg>
}

type Editing = { id: string; change: (text: string) => void; done: (refocus?: boolean) => void }

/** Editor, thumbnails, slideshow and print share the same layout and clipping. */
export function SlideSurface({ deck, slide, editing }: { deck: Deck; slide: Slide; editing?: Editing }) {
  return <div className="mdk-slide" style={{ backgroundColor: color(slide.background) ?? '#fff' }}>
    {slide.elements.map(el => {
      const active = editing?.id === el.id
      const style: CSSProperties = {
        ...placement(el, deck),
        fontFamily: el.fontFamily ? `${JSON.stringify(el.fontFamily)}, sans-serif` : 'Arial, sans-serif',
        fontSize: `${100 * (el.fontSize ?? 24) / deck.width}cqw`, fontWeight: el.bold ? 700 : 400,
        fontStyle: el.italic ? 'italic' : 'normal', textAlign: el.align ?? 'left', color: color(el.color) ?? '#000000',
      }
      return <div key={el.id} data-object-id={el.id} data-type={el.type} data-locked={el.locked || undefined}
        className={`mdk-object${active ? ' mdk-editing' : ''}`} style={style}>
        {el.type === 'image' && el.src && /^data:image\/(?:png|jpeg|webp);base64,/i.test(el.src) &&
          <img draggable={false} src={el.src} alt="" />}
        <Shape el={el} />
        {canEditText(el) && (active ? <TextInput key={el.id} rows={1} autoFocus spellCheck={false}
          aria-label="编辑幻灯片文字" value={el.text ?? ''} onInputText={editing.change}
          onFocus={e => e.currentTarget.select()} onBlur={() => editing.done()}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
              e.preventDefault()
              e.stopPropagation()
              editing.done(true)
            }
          }} /> : el.text && <div className="mdk-copy">{el.text}{el.text.endsWith('\n') && '\u200b'}</div>)}
      </div>
    })}
  </div>
}

export function SlideView({ deck, slide }: { deck: Deck; slide: Slide }) {
  return <SlideSurface deck={deck} slide={slide} />
}
