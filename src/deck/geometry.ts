import type { Deck, Slide, SlideElement } from '../core/model.ts'

export type Point = { x: number; y: number }
export type Box = Point & { width: number; height: number }
export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
export type Alignment = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom' | 'horizontal' | 'vertical'
export type Order = 'back' | 'down' | 'up' | 'front'

export const center = (r: Box) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
const radians = (degrees: number) => degrees * Math.PI / 180
const shift = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y })

function rotate({ x, y }: Point, angle: number) {
  const c = Math.cos(radians(angle)), s = Math.sin(radians(angle))
  return { x: x * c - y * s, y: x * s + y * c }
}

/** Axis-aligned visual bounds, not the original unrotated properties. */
export function bounds(el: SlideElement): Box {
  const { x, y } = center(el)
  const u = rotate({ x: el.width, y: 0 }, el.rotation ?? 0)
  const v = rotate({ x: 0, y: el.height }, el.rotation ?? 0)
  const width = el.type === 'line' ? Math.abs(u.x + v.x) : Math.abs(u.x) + Math.abs(v.x)
  const height = el.type === 'line' ? Math.abs(u.y + v.y) : Math.abs(u.y) + Math.abs(v.y)
  return { x: x - width / 2, y: y - height / 2, width, height }
}

export function enclosing(items: SlideElement[]): Box {
  const boxes = items.map(bounds)
  const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y))
  return { x, y, width: Math.max(...boxes.map(b => b.x + b.width)) - x,
    height: Math.max(...boxes.map(b => b.y + b.height)) - y }
}

export function marquee(start: Point, end: Point): Box {
  return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) }
}

export function intersecting(items: SlideElement[], box: Box) {
  return items.filter(item => {
    const b = bounds(item)
    return b.x <= box.x + box.width && b.x + b.width >= box.x &&
      b.y <= box.y + box.height && b.y + b.height >= box.y
  }).map(item => item.id)
}

export function replaceItems(slide: Slide, items: SlideElement[]): Slide {
  const updated = new Map(items.map(el => [el.id, el]))
  return { ...slide, elements: slide.elements.map(el => updated.get(el.id) ?? el) }
}

export function move(items: SlideElement[], offset: Point) {
  return items.map(el => el.locked ? el : { ...el, x: el.x + offset.x, y: el.y + offset.y })
}

/** Compare left/center/right and top/center/bottom using a constant on-screen tolerance. */
export function snap(items: SlideElement[], delta: Point, deck: Deck, others: SlideElement[], tolerance: number) {
  const box = enclosing(items)
  const targets = [{ x: 0, y: 0, width: deck.width, height: deck.height }, ...others.map(bounds)]
  const guides: Partial<Point> = {}
  const offset = { ...delta }
  for (const axis of ['x', 'y'] as const) {
    const size = axis === 'x' ? 'width' : 'height'
    const marks = (r: Box) => [r[axis], r[axis] + r[size] / 2, r[axis] + r[size]]
    const edges = marks(box)
    let nearest = tolerance
    for (const target of targets) {
      for (const ref of marks(target)) {
        for (const edge of edges) {
          const gap = Math.abs(ref - edge - delta[axis])
          if (gap < nearest) {
            nearest = gap
            guides[axis] = ref
            offset[axis] = ref - edge
          }
        }
      }
    }
  }
  return { offset, guides }
}

/** Resize in the object's local axes so that the opposite handle remains fixed. */
export function resize(el: SlideElement, handle: Handle, delta: Point, proportional: boolean): SlideElement {
  if (el.locked) return el
  if (el.type === 'line') {
    // A line may pass through its fixed endpoint or slope upwards. Use rotation
    // for its direction so no negative size reaches the document or exporter.
    const d = rotate({ x: el.width, y: el.height }, el.rotation ?? 0)
    const sign = handle === 'nw' ? -1 : 1
    const x = d.x + sign * delta.x, y = d.y + sign * delta.y
    const length = Math.hypot(x, y)
    const mid = center(el)
    return { ...el, x: mid.x + delta.x / 2 - length / 2, y: mid.y + delta.y / 2,
      width: length, height: 0, rotation: Math.atan2(y, x) * 180 / Math.PI }
  }
  const sx = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0
  const sy = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0
  const angle = el.rotation ?? 0
  const local = rotate(delta, -angle)
  const min = 4
  let width = sx ? Math.max(min, el.width + sx * local.x) : el.width
  let height = sy ? Math.max(min, el.height + sy * local.y) : el.height
  if (proportional && sx && sy && el.width && el.height) {
    const factor = Math.max(min / Math.min(el.width, el.height),
      (width * el.width + height * el.height) / (el.width ** 2 + el.height ** 2))
    width = el.width * factor
    height = el.height * factor
  }
  const pivot = center(el)
  const offset = rotate({ x: sx * (width - el.width) / 2, y: sy * (height - el.height) / 2 }, angle)
  return { ...el, x: pivot.x + offset.x - width / 2, y: pivot.y + offset.y - height / 2, width, height }
}

export function scaleSelection(items: SlideElement[], handle: Handle, delta: Point) {
  const box = enclosing(items)
  const anchor = { x: box.x + (handle.includes('w') ? box.width : 0),
    y: box.y + (handle.includes('n') ? box.height : 0) }
  const dx = handle.includes('w') ? -box.width : box.width
  const dy = handle.includes('n') ? -box.height : box.height
  const scale = Math.max(.05, 1 + (delta.x * dx + delta.y * dy) / (dx * dx + dy * dy || 1))
  return items.map(el => el.locked ? el : {
    ...el, x: anchor.x + (el.x - anchor.x) * scale, y: anchor.y + (el.y - anchor.y) * scale,
    width: el.width * scale, height: el.height * scale,
    fontSize: el.fontSize && el.fontSize * scale, strokeWidth: el.strokeWidth && el.strokeWidth * scale,
  })
}

export function turn(el: SlideElement, start: Point, cursor: Point, stepped: boolean) {
  if (el.locked) return el
  const angle = ({ x, y }: Point) => Math.atan2(y, x) * 180 / Math.PI
  const value = (el.rotation ?? 0) + angle(shift(cursor, center(el))) - angle(shift(start, center(el)))
  const step = stepped ? 15 : 1
  return { ...el, rotation: (Math.round(value / step) * step % 360 + 360) % 360 }
}

/** Distribute by equal gaps between visual edges; the first and last objects stay put. */
export function align(items: SlideElement[], kind: Alignment): SlideElement[] {
  const free = items.filter(el => !el.locked)
  if (free.length < 2) return items
  const axis = ['left', 'center', 'right', 'horizontal'].includes(kind) ? 'x' : 'y'
  const size = axis === 'x' ? 'width' : 'height'
  const outer = enclosing(free)
  const result = new Map<string, number>()
  if (kind === 'horizontal' || kind === 'vertical') {
    const sorted = free.map(el => ({ el, box: bounds(el) })).sort((a, b) => a.box[axis] - b.box[axis])
    const last = sorted[sorted.length - 1].box
    const span = last[axis] + last[size] - outer[axis]
    const gap = (span - sorted.reduce((n, { box }) => n + box[size], 0)) / (sorted.length - 1)
    let next = outer[axis]
    for (const { el, box } of sorted) {
      result.set(el.id, next - box[axis])
      next += box[size] + gap
    }
  } else {
    const fraction = ['left', 'top'].includes(kind) ? 0 : ['right', 'bottom'].includes(kind) ? 1 : .5
    for (const el of free) {
      const box = bounds(el)
      result.set(el.id, outer[axis] - box[axis] + (outer[size] - box[size]) * fraction)
    }
  }
  return items.map(el => result.has(el.id) ? { ...el, [axis]: el[axis] + result.get(el.id)! } : el)
}

/** Elements are stored back to front. Adjacent selected runs move as one. */
export function reorder(items: SlideElement[], ids: string[], order: Order) {
  const picked = new Set(ids)
  const active = (el: SlideElement) => !el.locked && picked.has(el.id)
  const result = [...items]
  const forward = order === 'front' || order === 'up'
  if (forward) result.reverse()
  if (order === 'front' || order === 'back') {
    result.sort((a, b) => Number(active(b)) - Number(active(a)))
  } else {
    for (let i = 1; i < result.length; i++) {
      if (active(result[i]) && !active(result[i - 1])) {
        ;[result[i - 1], result[i]] = [result[i], result[i - 1]]
      }
    }
  }
  return forward ? result.reverse() : result
}

export function moveSlide(slides: Slide[], from: number, to: number) {
  if (from === to || from < 0 || to < 0 || from >= slides.length || to >= slides.length) return slides
  const next = slides.slice()
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

export const copySlide = (slide: Slide): Slide => ({ ...slide, id: crypto.randomUUID(),
  elements: slide.elements.map(el => ({ ...el, id: crypto.randomUUID() })) })
