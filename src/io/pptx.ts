import type { Deck, ImportResult, Slide, SlideElement } from '../core/model.ts'
import { chartData, chartPreview, type ChartData } from './pptx-charts.ts'
import { box, EMU, identity, transform, type Matrix } from './pptx-geometry.ts'
import { checkedImage, child, children, descendants, flag, number, presentationParts, relId, type XmlNode } from './pptx-parts.ts'
import { preservePptx } from './pptx-preserve.ts'
import { plainText, styles } from './pptx-style.ts'

function placeholder(node: XmlNode) {
  return child(node, 'nvSpPr', 'nvPr', 'ph') ?? child(node, 'nvPicPr', 'nvPr', 'ph')
}

function templates(root: XmlNode) {
  const byIndex = new Map<number, Element>(), byType = new Map<string, Element>()
  for (const shape of children(child(root, 'cSld', 'spTree'), 'sp')) {
    const ph = placeholder(shape)
    if (!ph) continue
    const role = ph.getAttribute('type') ?? 'obj'
    byIndex.set(number(ph, 'idx'), shape)
    if (!byType.has(role)) byType.set(role, shape)
  }
  return { byIndex, byType }
}

function noteShapes(root: XmlNode) {
  return descendants(root, 'sp').filter(sp => {
    const ph = placeholder(sp)
    return !ph || ph.getAttribute('type') === 'body'
  })
}

export interface NativeObject {
  source: string
  node: Element
  parent: Matrix
  xfrm?: Element
  kind: 'shape' | 'cell' | 'background' | 'chart'
}

export interface NativeSlide {
  slide: Slide
  ref: Element
  path: string
  root: Element
  layoutPath?: string
  masterPath?: string
  themePath?: string
  notesPath?: string
  noteShapes: Element[]
  objects: NativeObject[]
  charts: { node: Element; path?: string; data?: ChartData }[]
}

/** Recreate the relationship and node map from the original, including elements
 * projected from tables, groups and masters. Never trust XML paths from a project. */
export async function readPptxSource(data: Uint8Array, legacy = false) {
  const warnings = new Set<string>()
  const parts = presentationParts(data, message => warnings.add(message))
  const main = parts.related('', 'officeDocument') ?? 'ppt/presentation.xml'
  const presentation = parts.root(main)
  if (presentation?.localName !== 'presentation') throw new Error('未找到有效的 PPTX 演示文稿。')
  const size = child(presentation, 'sldSz')
  const width = number(size, 'cx', 1280 * EMU) / EMU, height = number(size, 'cy', 720 * EMU) / EMU
  if (width <= 0 || height <= 0 || width > 1e5 || height > 1e5) throw new Error('演示页面尺寸无效。')
  const slides: Slide[] = []
  const pages: NativeSlide[] = []
  const charts = new Map<string, ChartData | undefined>()
  const refs = children(child(presentation, 'sldIdLst'), 'sldId')
  if (!refs.length || refs.length > 1000) throw new Error('演示文稿为空或超过 1000 页。')
  // Prefix every imported object's identity with its package digest. This survives
  // JSON, history and reorder operations without another persisted project field.
  const digest = legacy ? '' : '-' + Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
    data.buffer instanceof ArrayBuffer ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : Uint8Array.from(data))),
  byte => byte.toString(16).padStart(2, '0')).join('')
  const seenSlides = new Set<string>()
  let visited = 0, chars = 0
  const limit = () => { if (++visited > 25000) throw new Error('演示文稿对象数量超过安全上限。') }
  // A small ZIP may reference the same large image, notes or master object thousands of times.
  function account(count: number) {
    chars += count
    if (chars > 200 * 1024 * 1024) throw new Error('演示文稿展开后的媒体和文本内容过大。')
  }
  for (const [index, ref] of refs.entries()) {
    const warn = (message: string) => warnings.add(`第 ${index + 1} 页：${message}`)
    const id = relId(ref)
    const path = id && parts.related(main, 'slide', id)
    const root = parts.root(path)
    if (!path || root?.localName !== 'sld') throw new Error(`第 ${index + 1} 页引用无效或缺失，无法完整导入。`)
    if (seenSlides.has(path)) throw new Error('演示文稿含有重复的幻灯片引用。')
    seenSlides.add(path)
    const layoutPath = parts.related(path, 'slideLayout')
    const layout = parts.root(layoutPath)
    const masterPath = layoutPath && parts.related(layoutPath, 'slideMaster')
    const master = parts.root(masterPath)
    const themePath = (masterPath && parts.related(masterPath, 'theme')) ?? parts.related(main, 'theme')
    const theme = parts.root(themePath)
    const mapping = child(root, 'clrMapOvr', 'overrideClrMapping') ?? child(layout, 'clrMapOvr', 'overrideClrMapping') ?? child(master, 'clrMap')
    const style = styles(theme, master, mapping, warn, legacy ? undefined : child(presentation, 'defaultTextStyle'), legacy)
    const placeholders = templates(layout), defaults = templates(master)
    const notesPath = parts.related(path, 'notesSlide')
    const bodies = noteShapes(parts.root(notesPath))
    const notes = bodies.map(n => plainText(child(n, 'txBody'))).filter(Boolean).join('\n') || undefined
    const slide: Slide = { id: `slide-${index + 1}${digest}`, background: '#FFFFFF', elements: [], notes }
    const page: NativeSlide = { slide, ref, path, root, layoutPath, masterPath, themePath, notesPath, noteShapes: bodies,
      objects: [], charts: [] }
    account(slide.notes?.length ?? 0)
    function add(element: SlideElement, origin: NativeObject) {
      if (slide.elements.length >= 10000) throw new Error('单页演示对象超过 10000 个。')
      if ((element.fontFamily?.length ?? 0) > 512) { element.fontFamily = undefined; warn('无效的字体名称已忽略。') }
      if (element.strokeWidth != null && !(element.strokeWidth >= 0 && element.strokeWidth <= 1e6)) {
        element.strokeWidth = 1
        warn('无效的描边粗细已使用默认值。')
      }
      account((element.src?.length ?? 0) + (element.text?.length ?? 0))
      if (!legacy && (origin.source !== path || origin.kind === 'background')) element.locked = true
      element.id = `${slide.id}-object-${slide.elements.length + 1}`
      slide.elements.push(element)
      page.objects.push(origin)
    }

    for (const source of [path, layoutPath, masterPath]) {
      if (!source) continue
      const bg = child(parts.root(source), 'cSld', 'bg')
      if (!bg) continue
      const bgProps = child(bg, 'bgPr')
      const blip = child(bgProps, 'blipFill', 'blip')
      if (blip) {
        const src = parts.image(source, blip)
        if (src) {
          add({ id: '', type: 'image', x: 0, y: 0, width, height, src }, { node: bg, source, parent: identity, kind: 'background' })
          warn('背景图片在编辑器中显示为锁定的底层图片。')
        } else warn('未导入外部、缺失或不支持的背景图片。')
      } else slide.background = style.paint(bgProps) ?? (legacy ? style.color : style.background)(child(bg, 'bgRef')) ?? '#FFFFFF'
      break
    }
    if (child(root, 'timing') || child(root, 'transition')) warn('编辑器不播放原稿中的动画、放映计时和切换效果。')
    if (descendants(root, 'hlinkClick').length || descendants(root, 'hlinkHover').length) warn('编辑器不会触发交互动作和超链接。')
    if (root.getAttribute('show') === '0') warn('原稿中的隐藏页已按普通页面导入。')

    function table(tbl: Element, bounds: NonNullable<ReturnType<typeof box>>, source: string, parent: Matrix) {
      const cols = children(child(tbl, 'tblGrid'), 'gridCol').map(col => number(col, 'w'))
      const rows = children(tbl, 'tr')
      const totalW = cols.reduce((sum, n) => sum + n, 0), totalH = rows.reduce((sum, tr) => sum + number(tr, 'h'), 0)
      if (!totalW || !totalH || !Number.isFinite(totalW + totalH) || cols.some(w => w < 0) || rows.some(row => number(row, 'h') < 0)) {
        warn('表格尺寸无效，未导入此表格。')
        return
      }
      warn('表格已拆为独立文字矩形；表格样式、合并单元格和旋转可能不完整。')
      let y = bounds.y
      for (const row of rows) {
        const h = bounds.height * (number(row, 'h') / totalH)
        let x = bounds.x
        for (const [i, cell] of children(row, 'tc').entries()) {
          limit()
          const w = bounds.width * ((cols[i] ?? 0) / totalW)
          if (w > 0 && h > 0) {
            const element: SlideElement = { id: '', type: 'rect', x, y, width: w, height: h,
              fill: style.paint(child(cell, 'tcPr')), stroke: '#B0B0B0', strokeWidth: 1 }
            style.text(element, cell)
            add(element, { node: cell, source, parent, kind: 'cell' })
          }
          x += w
        }
        y += h
      }
    }

    function objects(tree: XmlNode, source: string, parent: Matrix, depth = 0) {
      if (depth > 32) throw new Error('演示对象嵌套过深。')
      for (const node of children(tree)) {
        const tag = node.localName
        if (['nvGrpSpPr', 'grpSpPr', 'extLst'].includes(tag)) continue
        limit()
        if (tag === 'grpSp') {
          warn('组合中的子对象可以单独编辑。局部回填时保留原有组合层级。')
          objects(node, source, transform(parent, child(node, 'grpSpPr', 'xfrm')), depth + 1)
          continue
        }
        if (tag === 'AlternateContent') {
          warn('扩展对象已尝试使用兼容版本。')
          objects(child(node, 'Fallback') ?? child(node, 'Choice'), source, parent, depth + 1)
          continue
        }
        const ph = placeholder(node)
        if (source !== path && ph) continue // Do not import placeholder prompts as slide content.
        const role = ph?.getAttribute('type') ?? (ph ? 'obj' : undefined)
        const inherited = ph && (placeholders.byIndex.get(number(ph, 'idx')) ?? placeholders.byType.get(role!))
        const baseRole = placeholder(inherited)?.getAttribute('type') ?? role
        const base = baseRole && defaults.byType.get(baseRole === 'ctrTitle' ? 'title' : baseRole === 'obj' ? 'body' : baseRole)
        const chain = [inherited, base].filter((n): n is Element => !!n)
        const props = child(node, 'spPr')
        const preset = child(props, 'prstGeom')?.getAttribute('prst')
        const line = tag === 'cxnSp' || preset === 'line' || preset === 'straightConnector1'
        const xfrm = child(props, 'xfrm') ?? child(node, 'xfrm') ?? chain.map(n => child(n, 'spPr', 'xfrm')).find(Boolean)
        const bounds = xfrm && box(parent, xfrm, line, warn)
        if (tag === 'graphicFrame') {
          const frame = child(node, 'graphic', 'graphicData')
          const tbl = child(frame, 'tbl'), chart = child(frame, 'chart')
          if (tbl && bounds) table(tbl, bounds, source, parent)
          else if (chart && !legacy) {
            const id = relId(chart), target = id && parts.related(source, 'chart', id)
            if (target && !charts.has(target)) {
              try { charts.set(target, chartData(parts.root(target))) }
              catch { charts.set(target, undefined) }
            }
            const data = target ? charts.get(target) : undefined
            page.charts.push({ node, path: target, data })
            if (data && bounds) {
              const items = chartPreview(data, bounds)
              if (items.length && slide.elements.length + items.length < 9500 && visited + items.length < 24000) {
                for (const item of items) { limit(); add(item, { node, source, parent, xfrm, kind: 'chart' }) }
                warn('图表使用缓存数据生成锁定预览，最多显示前 4 个系列和 12 个类别。复杂类型简化为柱形图。')
              } else warn('此图表的预览超过页面限制。')
            } else warn('无法读取此图表的内嵌缓存或位置。局部回填仍可保留图表原件。')
          }
          else warn('未导入图表、SmartArt、嵌入对象或无法定位的表格。')
          continue
        }
        if (!['pic', 'sp', 'cxnSp'].includes(tag)) { warn('未导入无法识别的绘图对象。'); continue }
        if (!bounds) { warn('部分对象缺少有效的坐标或尺寸，未导入。'); continue }
        if (tag === 'pic') {
          const fill = child(node, 'blipFill')
          const src = parts.image(source, child(fill, 'blip'))
          if (!src) { warn('已跳过外链、缺失或不支持的图片（仅支持 PNG、JPEG、WebP）。'); continue }
          if (child(fill, 'srcRect')?.attributes.length || child(fill, 'tile') || (preset && preset !== 'rect')) warn('图片裁切、蒙版或平铺已简化为原图。')
          if (descendants(node, 'videoFile').length || descendants(node, 'audioFile').length) warn('音视频仅保留预览图。')
          add({ id: '', type: 'image', ...bounds, src }, { node, source, parent, xfrm, kind: 'shape' })
          continue
        }
        const textBox = flag(child(node, 'nvSpPr', 'cNvSpPr')?.getAttribute('txBox'))
        const type = line ? 'line' : preset === 'ellipse' ? 'ellipse' : textBox || ph ? 'text' : 'rect'
        const element: SlideElement = { id: '', type, ...bounds }
        style.shape(element, node, legacy ? [] : chain)
        style.text(element, node, chain, baseRole)
        const name = child(node, 'nvSpPr', 'cNvPr')?.getAttribute('name') ?? ''
        // Some generators encode a text box as an invisible rect named “Text N” without txBox.
        if (type === 'rect' && element.text && !element.stroke && !element.fill &&
            (!preset || /^Text \d+$/.test(name))) element.type = 'text'
        if (child(props, 'custGeom') || (preset && !['line', 'straightConnector1', 'rect', 'ellipse'].includes(preset))) {
          warn('部分自定义形状或连接线已简化为矩形或直线。')
        }
        if (line && element.text) warn('线条上的文字可能无法显示或导出。')
        add(element, { node, source, parent, xfrm, kind: 'shape' })
      }
    }
    if (root.getAttribute('showMasterSp') !== '0') {
      const count = slide.elements.length
      if (masterPath && layout?.getAttribute('showMasterSp') !== '0') objects(child(master, 'cSld', 'spTree'), masterPath, identity)
      if (layoutPath) objects(child(layout, 'cSld', 'spTree'), layoutPath, identity)
      if (slide.elements.length > count) {
        warn('母版或版式中的装饰对象在编辑器中默认锁定。')
      }
    }
    objects(child(root, 'cSld', 'spTree'), path, identity)
    slides.push(slide)
    pages.push(page)
  }
  const content: Deck = { kind: 'deck', width, height, slides }
  return { content, warnings: Array.from(warnings), parts, main, pages }
}

export type PptxSource = Awaited<ReturnType<typeof readPptxSource>>

/** Read native slide objects without running active content or visiting links. */
export async function importPptx(data: Uint8Array): Promise<ImportResult<Deck>> {
  const { content, warnings } = await readPptxSource(data)
  return { content, warnings }
}

function hex(value: string | undefined, fallback = '000000') {
  return value && /^#[\da-f]{6}$/i.test(value) ? value.slice(1).toUpperCase() : fallback
}

function xmlText(value: string) {
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '')
}

// Unlike text and notes, PptxGenJS 4 directly interpolates fontFace into XML attributes.
function fontAttribute(value: string) {
  return xmlText(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/** Build a new macro-free presentation from editable objects, never copying arbitrary source XML. */
export async function exportPptx(deck: Deck): Promise<Uint8Array> {
  if (!deck.slides.length || ![deck.width, deck.height].every(n => n > 0 && n <= 1e5)) throw new Error('演示文稿为空或页面尺寸无效。')
  const { default: PptxGenJS } = await import('pptxgenjs')
  const pptx = new PptxGenJS()
  pptx.defineLayout({ name: 'Margin', width: deck.width / 96, height: deck.height / 96 })
  pptx.layout = 'Margin'
  pptx.author = 'Margin'
  for (const page of deck.slides) {
    const slide = pptx.addSlide()
    slide.background = { color: hex(page.background, 'FFFFFF') }
    for (const [index, el] of page.elements.entries()) {
      if (![el.x, el.y, el.width, el.height, el.rotation ?? 0].every(Number.isFinite) || el.width < 0 || el.height < 0) {
        throw new Error('演示对象的坐标或尺寸无效。')
      }
      const position = { x: el.x / 96, y: el.y / 96, w: el.width / 96, h: el.height / 96, rotate: el.rotation ?? 0 }
      if (el.type === 'image') {
        slide.addImage({ ...position, data: checkedImage(el.src) })
        continue
      }
      const fill = el.fill ? { color: hex(el.fill) } : { type: 'none' as const }
      const line = el.stroke || el.type === 'line'
        ? { color: hex(el.stroke, '222222'), width: (el.strokeWidth ?? 1) * 0.75 } : { type: 'none' as const }
      const shape = el.type === 'ellipse' ? 'ellipse' : el.type === 'line' ? 'line' : 'rect'
      if (el.type === 'text' || (el.text && shape !== 'line')) {
        slide.addText(xmlText(el.text ?? ''), {
          ...position, shape, isTextBox: el.type === 'text', line, fill, margin: 0, valign: 'middle',
          objectName: el.type === 'rect' ? `Rectangle ${index + 1}` : undefined,
          fontSize: (el.fontSize ?? 24) * 0.75, fontFace: fontAttribute(el.fontFamily || 'Arial'),
          color: hex(el.color), bold: !!el.bold, italic: !!el.italic, align: el.align ?? 'left',
        })
      } else slide.addShape(shape, { ...position, fill, line })
    }
    if (page.notes) slide.addNotes(xmlText(page.notes))
  }
  const bytes = await pptx.write({ outputType: 'uint8array', compression: true })
  if (!(bytes instanceof Uint8Array)) throw new Error('无法生成演示文稿。')
  return bytes
}

/** Preserve the original package whenever every edit has a verified mapping.
 * The caller must display non-empty warnings before saving the prepared copy. */
export async function exportPptxCopy(deck: Deck, original?: Uint8Array): Promise<{ data: Uint8Array; warnings: string[] }> {
  if (!original) return { data: await exportPptx(deck), warnings: [] }
  try {
    const legacy = deck.slides.every(s => /^slide-\d+$/.test(s.id))
    return preservePptx(deck, await readPptxSource(original, legacy), original, legacy)
  } catch (error) {
    return { data: await exportPptx(deck), warnings: [
      `无法安全回填原件，副本将按当前画布重建。原因是 ${(error as Error).message}。`,
      '重建后不保留原生图表及嵌入数据、动画与切换、母版与版式、组合层级、SmartArt 和未识别的对象。',
      '图表预览和表格会转成普通图形及文字。多种文字样式、图片裁剪和主题效果可能简化。宏、外部链接、交互、签名及原稿批注会移除。',
    ] }
  }
}
