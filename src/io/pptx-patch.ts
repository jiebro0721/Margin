import type { SlideElement } from '../core/model.ts'
import type { NativeObject } from './pptx.ts'
import { EMU, setBox } from './pptx-geometry.ts'
import { child, children, descendants } from './pptx-parts.ts'
import { plainText } from './pptx-style.ts'

function drawingNamespace(root: Element) {
  const base = root.namespaceURI
  if (base === 'http://purl.oclc.org/ooxml/presentationml/main') return 'http://purl.oclc.org/ooxml/drawingml/main'
  if (base === 'http://schemas.openxmlformats.org/presentationml/2006/main') return 'http://schemas.openxmlformats.org/drawingml/2006/main'
  return root.lookupNamespaceURI('a') ?? root.getElementsByTagNameNS('*', 'off')[0]?.namespaceURI
}

/** Insert in CT_* schema order, retaining the source's namespaces and prefixes. */
export function insert(parent: Element, name: string, before: Element | null = null, presentation = false) {
  const doc = parent.ownerDocument, root = doc.documentElement
  const ns = presentation ? root.namespaceURI : drawingNamespace(root)
  if (!ns) throw Error('无法确定演示对象的命名空间')
  const prefix = parent.lookupPrefix(ns) ?? (presentation ? 'p' : 'a')
  return parent.insertBefore(doc.createElementNS(ns, `${prefix}:${name}`), before)
}

function ensure(parent: Element, name: string, before: string[] = ['extLst'], presentation = false) {
  return child(parent, name) ?? insert(parent, name, children(parent).find(c => before.includes(c.localName)), presentation)
}

const fills = new Set(['noFill', 'solidFill', 'gradFill', 'pattFill', 'blipFill', 'grpFill'])
const afterFill = ['ln', 'effectLst', 'effectDag', 'scene3d', 'sp3d', 'highlight', 'uLnTx', 'uLn', 'uFillTx', 'uFill',
  'latin', 'ea', 'cs', 'sym', 'hlinkClick', 'hlinkMouseOver', 'rtl', 'prstDash', 'custDash', 'round', 'bevel', 'miter',
  'headEnd', 'tailEnd', 'headers', 'extLst']

function paint(parent: Element, color?: string) {
  const old = children(parent).filter(node => fills.has(node.localName))
  const noFill = !color || color === 'transparent'
  const fill = insert(parent, noFill ? 'noFill' : 'solidFill', old[0] ?? children(parent).find(c => afterFill.includes(c.localName)))
  for (const el of old) el.remove()
  if (!color || noFill) return
  if (!/^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i.test(color)) throw Error('对象色值无效')
  const rgb = color.length === 4 ? [...color.slice(1)].map(c => c + c).join('') : color.slice(1, 7)
  const value = insert(fill, 'srgbClr')
  value.setAttribute('val', rgb.toUpperCase())
  if (color.length === 9) insert(value, 'alpha').setAttribute('val', String(Math.round(parseInt(color.slice(7), 16) * 100000 / 255)))
}

export function setBackground(root: Element, color: string) {
  const common = child(root, 'cSld')
  if (!common) throw Error('缺少幻灯片公共属性')
  const bg = child(common, 'bg') ?? insert(common, 'bg', common.firstElementChild, true)
  child(bg, 'bgRef')?.remove()
  paint(ensure(bg, 'bgPr', ['extLst'], true), color)
}

function runText(run: Element) {
  return run.localName === 'tab' ? '\t' : child(run, 't')?.textContent ?? ''
}

// Preserve every run outside the edited span, including links, scripts and
// per-run styles. A change spanning runs inherits the first affected style.
function patchLine(p: Element, runs: Element[], next: string, end?: Element) {
  const old = runs.map(runText).join('')
  if (old === next) return
  if (!runs.length) {
    insert(insert(p, 'r', end ?? child(p, 'endParaRPr')), 't').textContent = next
    return
  }
  let prefix = 0, suffix = 0
  const limit = Math.min(old.length, next.length)
  while (prefix < limit && old[prefix] === next[prefix]) prefix++
  while (suffix < limit - prefix && old[old.length - suffix - 1] === next[next.length - suffix - 1]) suffix++
  const stop = old.length - suffix, replacement = next.slice(prefix, next.length - suffix)
  let start = 0, inserted = false
  for (const [i, run] of runs.entries()) {
    const value = runText(run), finish = start + value.length
    if (finish > prefix && start < stop || !inserted && prefix === stop &&
        (finish > prefix || i === runs.length - 1)) {
      if (run.localName !== 'r') throw Error('改动涉及自动字段或特殊制表符，无法安全替换')
      const text = child(run, 't') ?? insert(run, 't')
      if (text.childElementCount) throw Error('文本包含未知的内嵌对象')
      text.textContent = value.slice(0, Math.max(0, prefix - start)) + (inserted ? '' : replacement) + value.slice(Math.max(0, stop - start))
      inserted = true
    }
    start = finish
  }
}

function setText(body: Element, value: string) {
  const text = value.replace(/\r\n?/g, '\n')
  if (plainText(body) === text) return
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/.test(text)) throw Error('文字包含 XML 不支持的控制字符')
  const lines = text.split('\n')
  const paragraphs = children(body, 'p')
  const count = paragraphs.reduce((n, p) => n + 1 + children(p, 'br').length, 0)
  if (lines.length !== count) {
    // A field may be computed by PowerPoint, or an extension may own a text range.
    // Do not silently discard it when the paragraph boundaries change.
    if (['fld', 'hlinkClick', 'hlinkMouseOver', 'extLst'].some(s => descendants(body, s).length)) {
      throw Error('段落数量改变且含自动字段、超链接或扩展内容')
    }
    for (const p of paragraphs) for (const br of children(p, 'br')) br.remove()
    for (const p of paragraphs.splice(lines.length)) p.remove()
    while (paragraphs.length < lines.length) {
      const p = insert(body, 'p'), previous = paragraphs.at(-1)
      const props = child(previous, 'pPr'), style = child(previous, 'r', 'rPr')
      if (props) p.appendChild(props.cloneNode(true))
      if (style) insert(p, 'r').appendChild(style.cloneNode(true))
      paragraphs.push(p)
    }
  }
  let i = 0
  for (const p of paragraphs) {
    let runs: Element[] = []
    for (const run of children(p)) {
      if (run.localName === 'br') {
        patchLine(p, runs, lines[i++], run)
        runs = []
      } else if (['r', 'fld', 'tab'].includes(run.localName)) runs.push(run)
    }
    patchLine(p, runs, lines[i++])
  }
  if (plainText(body) !== text) throw Error('无法将文字改动完整定位到原有文本段')
}

export function setNotes(node: Element, text: string) {
  const body = ensure(node, 'txBody', ['extLst'], true)
  if (!body.childElementCount) { insert(body, 'bodyPr'); insert(body, 'lstStyle') }
  setText(body, text)
}

function updateText(node: Element, before: SlideElement, next: SlideElement) {
  const format = (['bold', 'italic', 'fontSize', 'fontFamily', 'color'] as const).some(k => before[k] !== next[k])
  if (!format && before.align === next.align && before.text === next.text) return
  const body = ensure(node, 'txBody', node.localName === 'tc' ? ['tcPr', 'extLst'] : ['extLst'], node.localName !== 'tc')
  if (!body.childElementCount) { insert(body, 'bodyPr'); insert(body, 'lstStyle') }
  if (next.text !== before.text) setText(body, next.text ?? '')
  if (!child(body, 'p')) insert(body, 'p')
  for (const p of children(body, 'p')) {
    if (before.align !== next.align) {
      const props = child(p, 'pPr') ?? insert(p, 'pPr', p.firstElementChild)
      props.setAttribute('algn', next.align === 'right' ? 'r' : next.align === 'center' ? 'ctr' : 'l')
    }
    if (!format) continue
    const props = children(p).filter(r => ['r', 'fld', 'br'].includes(r.localName))
      .map(r => child(r, 'rPr') ?? insert(r, 'rPr', r.firstElementChild))
    if (!props.length || child(p, 'endParaRPr')) props.push(ensure(p, 'endParaRPr'))
    for (const pr of props) {
      if (before.bold !== next.bold) pr.setAttribute('b', next.bold ? '1' : '0')
      if (before.italic !== next.italic) pr.setAttribute('i', next.italic ? '1' : '0')
      if (before.fontSize !== next.fontSize) {
        const size = Math.round((next.fontSize ?? 24) * 75)
        if (!(size >= 100 && size <= 400000)) throw Error('字号超出 PowerPoint 允许范围')
        pr.setAttribute('sz', String(size))
      }
      if (before.color !== next.color) paint(pr, next.color)
      if (before.fontFamily !== next.fontFamily) {
        const tail = ['cs', 'sym', 'hlinkClick', 'hlinkMouseOver', 'rtl', 'extLst']
        ensure(pr, 'latin', ['ea', ...tail]).setAttribute('typeface', next.fontFamily || 'Arial')
        ensure(pr, 'ea', tail).setAttribute('typeface', next.fontFamily || 'Arial')
      }
    }
  }
}

export function patchObject(origin: NativeObject, before: SlideElement, next: SlideElement) {
  const { node, parent, xfrm, kind } = origin
  if (before.type !== next.type) throw Error('对象类型改变')
  if (kind === 'chart') throw Error('图表预览已修改，不能据此改写原始图表和工作簿')
  if (kind === 'background') throw Error('背景图片的尺寸或位置已修改')
  for (let n = node.parentElement; n; n = n.parentElement) {
    if (n.localName === 'AlternateContent') throw Error('兼容版本和原生版本的对象无法一一对应')
  }
  if ((['x', 'y', 'width', 'height', 'rotation'] as const).some(k => before[k] !== next[k])) {
    if (!xfrm || kind === 'cell') throw Error('表格单元格或对象无法独立调整位置')
    const props = ensure(node, 'spPr', ['style', 'txBody', 'extLst'], true)
    // A moved placeholder gets its own transform. Never edit its shared layout.
    let local = child(props, 'xfrm')
    if (!local) local = props.insertBefore(node.ownerDocument.importNode(xfrm, true), props.firstChild)
    setBox(parent, local, before, next)
  }
  if (node.localName === 'pic') {
    if (['text', 'fill', 'stroke', 'strokeWidth'].some(k => before[k as keyof SlideElement] !== next[k as keyof SlideElement])) {
      throw Error('无法在原生图片中写入形状属性')
    }
    return
  }
  if (before.src !== next.src) throw Error('形状图片来源改变')
  updateText(node, before, next)
  const lineChanged = next.stroke !== before.stroke || next.strokeWidth !== before.strokeWidth
  if (before.fill === next.fill && !lineChanged) return
  const props = kind === 'cell' ? ensure(node, 'tcPr') : ensure(node, 'spPr', ['style', 'txBody', 'extLst'], true)
  if (next.fill !== before.fill) paint(props, next.fill)
  if (!lineChanged) return
  if (kind === 'cell') throw Error('单元格边框与相邻单元格共用，无法独立调整')
  const line = ensure(props, 'ln', ['effectLst', 'effectDag', 'scene3d', 'sp3d', 'extLst'])
  if (before.stroke !== next.stroke) paint(line, next.stroke)
  if (before.strokeWidth !== next.strokeWidth && next.strokeWidth != null) {
    const width = Math.round(next.strokeWidth * EMU)
    if (!(width >= 0 && width <= 20116800)) throw Error('线宽超出 PowerPoint 允许范围')
    line.setAttribute('w', String(width))
  }
}
