import type { SlideElement } from '../core/model.ts'
import { EMU } from './pptx-geometry.ts'
import { child, children, descendants, flag, number, type XmlNode } from './pptx-parts.ts'

export function plainText(body: XmlNode) {
  return children(body, 'p').map(p => children(p).map(run => {
    if (run.localName === 'br') return '\n'
    if (run.localName === 'tab') return '\t'
    return child(run, 't')?.textContent ?? ''
  }).join('')).join('\n')
}

function directColor(node: XmlNode) {
  const value = child(node, 'srgbClr')?.getAttribute('val') ?? child(node, 'sysClr')?.getAttribute('lastClr')
  return value && /^[\da-f]{6}$/i.test(value) ? '#' + value.toUpperCase() : undefined
}

export function styles(theme: XmlNode, master: XmlNode, colorMap: XmlNode, warn: (message: string) => void,
  defaultText?: Element, legacy = false) {
  const scheme = new Map<string, string>([['dk1', '#000000'], ['lt1', '#FFFFFF']])
  const aliases = new Map([['bg1', 'lt1'], ['tx1', 'dk1'], ['bg2', 'lt2'], ['tx2', 'dk2']])
  for (const entry of children(child(theme, 'themeElements', 'clrScheme'))) {
    const color = directColor(entry)
    if (color) scheme.set(entry.localName, color)
  }
  for (const attr of Array.from(colorMap?.attributes ?? [])) aliases.set(attr.localName, attr.value)

  function color(node: XmlNode, placeholder?: string) {
    if (!node) return
    const direct = directColor(node)
    const key = child(node, 'schemeClr')?.getAttribute('val') ?? ''
    const base = direct ?? (key === 'phClr' ? placeholder : scheme.get(aliases.get(key) ?? key))
    if (!base) return
    const source = children(node).find(c => c.localName.endsWith('Clr'))
    if (number(child(source, 'alpha'), 'val', 100000) === 0) return
    if (!source?.childElementCount) return base
    if (legacy) return base
    let rgb = [1, 3, 5].map(i => parseInt(base.slice(i, i + 2), 16) / 255)
    const clamp = (v: number) => Math.max(0, Math.min(1, v))
    for (const mod of children(source)) {
      const factor = number(mod, 'val') / 100000
      const kind = mod.localName
      if (kind === 'lumMod' || kind === 'lumOff') {
        const light = (Math.min(...rgb) + Math.max(...rgb)) / 2
        const next = clamp(kind === 'lumMod' ? light * factor : light + factor)
        const scale = Math.min(next, 1 - next) / (Math.min(light, 1 - light) || 1)
        rgb = rgb.map(c => clamp(next + (c - light) * scale))
      } else if (kind === 'shade' || kind === 'tint') {
        rgb = rgb.map(c => clamp(kind === 'shade' ? c * factor : 1 - (1 - c) * factor))
      } else if (kind !== 'alpha' || factor !== 1) warn('部分颜色变换或半透明效果使用近似颜色。')
    }
    return '#' + rgb.map(c => Math.round(c * 255).toString(16).padStart(2, '0')).join('').toUpperCase()
  }

  function background(ref: XmlNode) {
    const index = number(ref, 'idx')
    const path = index > 1000 ? 'bgFillStyleLst' : 'fillStyleLst'
    const fill = children(child(theme, 'themeElements', 'fmtScheme', path))[index - (index > 1000 ? 1001 : 1)]
    const base = color(ref)
    if (fill?.localName === 'solidFill') return color(fill, base) ?? base
    if (fill?.localName === 'gradFill') {
      warn('主题渐变背景使用首个色标近似。')
      return color(child(fill, 'gsLst', 'gs'), base) ?? base
    }
    return base
  }

  function paint(node: XmlNode, ref?: Element) {
    if (child(node, 'noFill')) return
    const solid = child(node, 'solidFill')
    if (solid) return color(solid)
    const gradient = child(node, 'gradFill')
    const pattern = child(node, 'pattFill')
    if (gradient || pattern || child(node, 'blipFill')) {
      warn('渐变、图案或图片填充已简化，可能与原稿不同。')
      return color(child(gradient, 'gsLst', 'gs') ?? child(pattern, 'fgClr'))
    }
    if (number(ref, 'idx')) return color(ref)
  }

  function shape(element: SlideElement, node: Element, inherited: Element[] = []) {
    const shapes = [node, ...inherited]
    const props = child(node, 'spPr')
    const line = shapes.map(s => child(s, 'spPr', 'ln')).find(Boolean)
    function fromChain(line: boolean) {
      for (const shape of shapes) {
        const props = line ? child(shape, 'spPr', 'ln') : child(shape, 'spPr')
        const ref = child(shape, 'style', line ? 'lnRef' : 'fillRef')
        if (ref || children(props).some(c => c.localName.endsWith('Fill'))) return paint(props, ref)
      }
    }
    element.fill = fromChain(false)
    element.stroke = fromChain(true)
    if (element.type === 'line' && !child(line, 'noFill')) element.stroke ??= '#222222'
    if (element.stroke) element.strokeWidth = number(line, 'w', 12700) / EMU
    if (child(props, 'effectLst')?.childElementCount || child(props, 'sp3d')) warn('预览未显示阴影、立体或其他形状特效。')
    if (child(line, 'headEnd') || child(line, 'tailEnd') || child(line, 'custDash') ||
        (child(line, 'prstDash')?.getAttribute('val') ?? 'solid') !== 'solid') warn('箭头和虚线已简化为普通线条。')
  }

  function font(node: XmlNode, eastAsian: boolean): string | undefined {
    const ea = child(node, 'ea')?.getAttribute('typeface')
    const latin = child(node, 'latin')?.getAttribute('typeface')
    const family = eastAsian ? ea || latin : latin || ea
    if (!family || !family.startsWith('+')) return family || undefined
    const fonts = child(theme, 'themeElements', 'fontScheme', family.startsWith('+mj') ? 'majorFont' : 'minorFont')
    const hans = children(fonts, 'font').find(f => f.getAttribute('script') === 'Hans')
    return (eastAsian && (child(fonts, 'ea')?.getAttribute('typeface') || hans?.getAttribute('typeface'))) ||
      child(fonts, 'latin')?.getAttribute('typeface') || undefined
  }

  function text(element: SlideElement, node: Element, inherited: Element[] = [], role?: string) {
    const body = child(node, 'txBody')
    if (!body) return
    const content = plainText(body)
    if (!content && element.type !== 'text') return
    element.text = content
    const p = child(body, 'p'), props = child(p, 'pPr')
    const level = `lvl${number(props, 'lvl') + 1}pPr`
    const title = role === 'title' || role === 'ctrTitle'
    const list = [node, ...inherited].map(n => child(n, 'txBody', 'lstStyle', level))
    const defaults = child(master, 'txStyles', title ? 'titleStyle' : role ? 'bodyStyle' : 'otherStyle', level)
    const paragraphs = [props, ...list, defaults, child(defaultText, level), child(defaultText, 'defPPr')]
    const runs = descendants(body, 'r')
    const first = child(runs[0] ?? child(p, 'fld'), 'rPr') ?? child(p, 'endParaRPr')
    const sources = [first, ...paragraphs.map(pr => child(pr, 'defRPr'))]
    const attr = (name: string) => sources.map(pr => pr?.getAttribute(name)).find(value => value != null)
    const align = paragraphs.map(pr => pr?.getAttribute('algn')).find(Boolean)
    element.align = align === 'ctr' ? 'center' : align === 'r' ? 'right' : 'left'
    element.bold = flag(attr('b'))
    element.italic = flag(attr('i'))
    const size = Number(attr('sz')) / 75 // 1/100 pt -> canvas px
    element.fontSize = size > 0 && size < 10000 ? size : title ? 48 : 24
    const eastAsian = /[\u3040-\u9fff]/.test(content)
    element.fontFamily = sources.map(r => font(r, eastAsian)).find(Boolean)
    element.color = sources.map(r => paint(r)).find(Boolean) ?? color(child(node, 'style', 'fontRef')) ?? '#000000'

    if (runs.length > 1) {
      const alignments = new Map<Element, string>()
      const signature = (r: Element) => {
        const pr = child(r, 'rPr')
        const paragraph = r.parentElement!
        if (!alignments.has(paragraph)) alignments.set(paragraph, child(paragraph, 'pPr')?.getAttribute('algn') ?? '')
        return [pr?.getAttribute('sz'), pr?.getAttribute('b'), pr?.getAttribute('i'),
          child(pr, 'latin')?.getAttribute('typeface'), color(child(pr, 'solidFill')),
          alignments.get(paragraph)].join('|')
      }
      const firstRun = signature(runs[0])
      if (runs.some(run => signature(run) !== firstRun)) warn('同一文本框内的多种样式按首段文字预览。')
    }
    if (descendants(body, 'buChar').length || descendants(body, 'buAutoNum').length ||
        (child(body, 'bodyPr')?.getAttribute('vert') ?? 'horz') !== 'horz' ||
        first?.hasAttribute('u') || first?.hasAttribute('strike')) warn('项目符号、文字方向或特殊字体效果已简化。')
  }
  return { color, paint, shape, text, background }
}
