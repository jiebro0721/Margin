import type { SlideElement } from '../core/model.ts'
import { child, flag, number, type XmlNode } from './pptx-parts.ts'

// DrawingML units: 914400 EMU/in, 96 canvas px/in, 60000 angle units/degree.
export const EMU = 9525
const DEG = Math.PI / 180
export const identity = { a: 1, b: 0, c: 0, d: 1, x: 0, y: 0 }
export type Matrix = typeof identity

/** Map a group's child coordinates (chOff, chExt) into its rotated parent frame. */
export function transform(parent: Matrix, node: XmlNode) {
  if (!node) return parent
  const off = child(node, 'off'), ext = child(node, 'ext')
  const chOff = child(node, 'chOff'), chExt = child(node, 'chExt')
  const w = number(ext, 'cx'), h = number(ext, 'cy')
  const cw = number(chExt, 'cx') || w, ch = number(chExt, 'cy') || h
  const cx = number(off, 'x') + w / 2, cy = number(off, 'y') + h / 2
  const ox = number(chOff, 'x') + cw / 2, oy = number(chOff, 'y') + ch / 2
  const angle = number(node, 'rot') / 60000 * DEG
  const cos = Math.cos(angle), sin = Math.sin(angle)
  const sx = (flag(node.getAttribute('flipH')) ? -1 : 1) * (cw ? w / cw : 1)
  const sy = (flag(node.getAttribute('flipV')) ? -1 : 1) * (ch ? h / ch : 1)
  const { a, b, c, d, x, y } = parent
  const m = {
    a: (a * cos + c * sin) * sx, b: (b * cos + d * sin) * sx,
    c: (c * cos - a * sin) * sy, d: (d * cos - b * sin) * sy,
    x: x + a * cx + c * cy, y: y + b * cx + d * cy,
  }
  m.x -= m.a * ox + m.c * oy
  m.y -= m.b * ox + m.d * oy
  return m
}

export function box(parent: Matrix, node: Element, line: boolean, warn: (message: string) => void) {
  const { a, b, c, d, x, y } = transform(parent, node)
  const ext = child(node, 'ext')
  const w = number(ext, 'cx'), h = number(ext, 'cy')
  const cx = x + (a * w + c * h) / 2, cy = y + (b * w + d * h) / 2
  let width = w * Math.hypot(a, b), height = h * Math.hypot(c, d)
  let angle = Math.atan2(b, a)
  if (line) {
    // A reflected connector must still meet its original endpoints, even in a scaled group.
    const dx = a * w + c * h, dy = b * w + d * h
    const scale = Math.hypot(dx, dy) / (Math.hypot(width, height) || 1)
    angle = Math.atan2(dy, dx) - Math.atan2(height, width)
    width *= scale
    height *= scale
  } else {
    if (Math.abs(a * c + b * d) > 1e-6) warn('非等比缩放后的倾斜形状已近似为旋转对象。')
    if (a * d - b * c < 0) {
      warn('镜像对象已保留位置和尺寸，未保留镜像效果。')
      if (flag(node.getAttribute('flipH'))) angle += Math.PI
    }
  }
  const px = (value: number) => Math.round(value / EMU * 1e6) / 1e6
  const result = {
    x: px(cx - width / 2), y: px(cy - height / 2), width: px(width), height: px(height),
    rotation: Math.round(((angle / DEG + 540) % 360 - 180) * 1e6) / 1e6,
  }
  if (width < 0 || height < 0 || (!line && (!width || !height)) ||
      Object.values(result).some(n => !Number.isFinite(n) || Math.abs(n) > 1e6)) return
  return result
}

/** Invert the complete group transform. Only update the leaf, then project it
 * back through the importer to check position, dimensions and direction. */
export function setBox(parent: Matrix, node: Element, before: SlideElement, next: SlideElement) {
  const { a, b, c, d, x, y } = parent
  const det = a * d - b * c
  const off = child(node, 'off'), ext = child(node, 'ext')
  if (!off || !ext || !det || child(node, 'chExt') || child(node, 'chOff')) throw Error('组合变换缺少有效坐标或不可逆')
  const inverse = (x: number, y: number) => [(d * x - c * y) / det, (a * y - b * x) / det]
  const [cx, cy] = inverse((next.x + next.width / 2) * EMU - x, (next.y + next.height / 2) * EMU - y)
  const rotated = (next.rotation ?? 0) !== (before.rotation ?? 0)
  const resize = next.width !== before.width || next.height !== before.height
  const angle = (next.rotation ?? 0) * DEG
  const line = before.type === 'line'
  const flipX = flag(node.getAttribute('flipH')) ? -1 : 1, flipY = flag(node.getAttribute('flipV')) ? -1 : 1
  function setInt(part: Element, name: string, n: number) {
    const value = Math.round(n)
    if (!Number.isSafeInteger(value) || Math.abs(value) > 27273042329600) throw Error('回填坐标超出 DrawingML 允许范围')
    if (number(part, name, NaN) !== value) part.setAttribute(name, String(value))
  }
  if (rotated || resize) {
    if (line) {
      const scale = Math.hypot(a, b)
      if (Math.abs(a * c + b * d) > 1e-7 || Math.abs(scale - Math.hypot(c, d)) > 1e-7) {
        throw Error('非等比缩放组合内的连接线仅支持平移')
      }
      const direction = angle + Math.atan2(next.height, next.width)
      const [u, v] = inverse(Math.cos(direction), Math.sin(direction))
      const local = Math.atan2(v, u) - Math.atan2(flipY * next.height, flipX * next.width)
      setInt(node, 'rot', local / DEG * 60000)
    } else if (rotated) {
      const [u, v] = inverse(Math.cos(angle), Math.sin(angle))
      // box() compensates an x-flip when the final transform is reflected.
      const sign = det * flipX * flipY < 0 ? 1 : flipX
      setInt(node, 'rot', Math.atan2(v * sign, u * sign) / DEG * 60000)
    }
    const m = transform(parent, node)
    setInt(ext, 'cx', next.width * EMU / Math.hypot(m.a, m.b))
    setInt(ext, 'cy', next.height * EMU / Math.hypot(m.c, m.d))
  }
  setInt(off, 'x', cx - number(ext, 'cx') / 2)
  setInt(off, 'y', cy - number(ext, 'cy') / 2)
  const check = box(parent, node, line, () => {})
  if (!check || (['x', 'y', 'width', 'height'] as const).some(k => Math.abs(check[k] - next[k]) > .01) ||
      Math.abs(Math.sin((check.rotation - (next.rotation ?? 0)) * DEG / 2)) > 1e-5) {
    throw Error('组合内对象的坐标或角度无法精确还原')
  }
}
