import { xml } from '../io/ooxml.ts'
import { attr, child, children, enabled } from './xml.ts'

// All lengths in the layout model are CSS pixels at 96 dpi, including font size.
export function twips(value: string, fallback = 0) {
  return /^-?\d{1,6}$/.test(value) ? Math.max(-4096, Math.min(4096, Number(value) / 15)) : fallback
}
export const rgb = (value: string) => /^[a-f0-9]{6}$/i.test(value) ? `#${value}` : undefined
export const alignment = (value: string) => {
  switch (value) {
    case 'both': case 'distribute': return 'justify'
    case 'center': return 'center'
    case 'right': case 'end': return 'right'
    default: return 'left'
  }
}

export interface WordFont {
  latin?: string
  eastAsia?: string
  size: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  hidden?: boolean
  color?: string
  fill?: string
  position?: 'super' | 'sub'
  tracking?: number
}

export interface WordParagraphStyle {
  font: WordFont
  align: ReturnType<typeof alignment>
  before: number
  after: number
  left: number
  right: number
  firstLine: number
  lineHeight: number | string
  pageBreakBefore?: boolean
  keepNext?: boolean
  fill?: string
  marker?: string
  tabs?: {align: 'left' | 'right' | 'center'; position: number}[]
}

export function wordStyles(parts: Record<string, Uint8Array>) {
  const root = parts['word/styles.xml'] && xml(parts['word/styles.xml']).documentElement
  const styles = new Map<string, Element>()
  let defaultId = ''
  for (const style of children(root, 'style')) {
    const id = attr(style, 'styleId')
    if (attr(style, 'type') === 'paragraph' && /^(1|true|on)$/.test(attr(style, 'default'))) defaultId = id
    styles.set(id, style)
  }
  const cache = new Map<string, Element[]>()
  const chain = (id: string) => {
    if (!id || !styles.has(id)) return []
    if (cache.has(id)) return cache.get(id)!
    const result: Element[] = []
    let style = styles.get(id)
    while (style && result.length < 32 && !result.includes(style)) {
      result.unshift(style)
      style = styles.get(attr(child(style, 'basedOn')))
    }
    cache.set(id, result)
    return result
  }
  function paragraphStyle(props?: Element) {
    const id = attr(child(props, 'pStyle')) || defaultId
    const hierarchy = chain(id)
    const layers = [...hierarchy.map(s => child(s, 'pPr')), props]
    let num: Element | undefined, outline = '', pageBreakBefore = false
    for (const layer of layers) {
      num = child(layer, 'numPr') ?? num
      outline = attr(child(layer, 'outlineLvl')) || outline
      const marker = child(layer, 'pageBreakBefore')
      if (marker) pageBreakBefore = enabled(marker)
    }
    return {id, name: attr(child(styles.get(id), 'name')), num, outline, hierarchy, pageBreakBefore}
  }
  const numbers = new Map<string, Element>()
  const levels = new Map<string, Element>()
  if (parts['word/numbering.xml']) {
    const numbering = xml(parts['word/numbering.xml']).documentElement
    for (const el of children(numbering, 'num')) numbers.set(attr(el, 'numId'), el)
    for (const el of children(numbering, 'abstractNum')) {
      for (const level of children(el, 'lvl')) levels.set(`${attr(el, 'abstractNumId')}:${attr(level, 'ilvl')}`, level)
    }
  }
  function numbering(id: string, index: string) {
    const num = numbers.get(id)
    const override = children(num, 'lvlOverride').find(o => attr(o, 'ilvl') === index)
    const level = child(override, 'lvl') ?? levels.get(`${attr(child(num, 'abstractNumId'))}:${index}`)
    const start = attr(child(override, 'startOverride')) || attr(child(level, 'start')) || '1'
    return {level, start, format: attr(child(level, 'numFmt'))}
  }
  return {chain, paragraphStyle, numbering, defaults: child(root, 'docDefaults')}
}

// Word names local fonts, never a CSS font stack or an embedded/external font resource.
const fontName = (name: string) => /^[\p{L}\p{N} ._@()+-]{1,96}$/u.test(name) ? name : undefined

export function layoutStyles(parts: Record<string, Uint8Array>, warnings: Set<string>) {
  const {chain, paragraphStyle, numbering, defaults} = wordStyles(parts)
  const theme = parts['word/theme/theme1.xml'] && xml(parts['word/theme/theme1.xml']).documentElement
  const fonts = child(child(theme, 'themeElements'), 'fontScheme')
  function face(node: Element, key: string) {
    const ref = attr(node, key + 'Theme')
    const group = child(fonts, ref.startsWith('major') ? 'majorFont' : 'minorFont')
    const script = key === 'eastAsia' ? 'ea' : 'latin'
    return fontName(ref && attr(child(group, script), 'typeface')) ?? fontName(attr(node, key))
  }
  function applyFont(style: WordFont, props?: Element) {
    if (!props) return
    for (const node of props.children) {
      const value = attr(node)
      switch (node.localName) {
        case 'rFonts':
          style.latin = face(node, 'ascii') ?? face(node, 'hAnsi') ?? style.latin
          style.eastAsia = face(node, 'eastAsia') ?? style.eastAsia
          break
        case 'sz': if (+value > 0 && +value <= 800) style.size = +value * 2 / 3; break
        case 'color': style.color = rgb(value); break
        case 'shd': style.fill = rgb(attr(node, 'fill')); break
        case 'highlight': style.fill = /^(?:black|blue|cyan|green|magenta|red|yellow|white|dark(?:Blue|Cyan|Green|Magenta|Red|Gray)|lightGray)$/.test(value) ? value : undefined; break
        case 'b': style.bold = enabled(node); break
        case 'i': style.italic = enabled(node); break
        case 'u': style.underline = enabled(node); break
        case 'strike': case 'dstrike': style.strike = enabled(node); break
        case 'vanish': style.hidden = enabled(node); break
        case 'spacing': style.tracking = Math.max(-10, Math.min(60, twips(value))); break
        case 'vertAlign': style.position = value === 'superscript' ? 'super' : value === 'subscript' ? 'sub' : undefined; break
      }
    }
  }
  function runFont(base: WordFont, props?: Element) {
    if (!props) return base
    const style = {...base}
    for (const styleNode of chain(attr(child(props, 'rStyle')))) applyFont(style, child(styleNode, 'rPr'))
    applyFont(style, props)
    return style
  }
  function applyParagraph(style: WordParagraphStyle, props?: Element) {
    if (!props) return
    for (const node of props.children) {
      switch (node.localName) {
        case 'ind': {
          const indent = (key: string, prev: number) => {
            const chars = attr(node, key + 'Chars')
            return /^-?\d{1,4}$/.test(chars) ? +chars * style.font.size / 100 : twips(attr(node, key), prev)
          }
          style.left = indent('start', indent('left', style.left))
          style.right = indent('end', indent('right', style.right))
          style.firstLine = -indent('hanging', -indent('firstLine', style.firstLine))
          break
        }
        case 'spacing': {
          style.before = twips(attr(node, 'before'), style.before)
          style.after = twips(attr(node, 'after'), style.after)
          const line = attr(node, 'line'), rule = attr(node, 'lineRule')
          if (!/^\d{1,5}$/.test(line) || !+line) break
          if (rule === 'exact') style.lineHeight = `${twips(line)}px`
          else if (rule === 'atLeast') style.lineHeight = `max(1.15em, ${twips(line)}px)`
          else style.lineHeight = Math.max(0.5, Math.min(10, +line / 240 * 1.15))
          break
        }
        case 'jc': style.align = alignment(attr(node)); break
        case 'pageBreakBefore': style.pageBreakBefore = enabled(node); break
        case 'keepNext': style.keepNext = enabled(node); break
        case 'shd': style.fill = rgb(attr(node, 'fill')); break
        case 'tabs':
          style.tabs = children(node, 'tab').flatMap(tab => {
            const align = alignment(attr(tab))
            return align === 'justify' ? [] : [{align, position: twips(attr(tab, 'pos'))}]
          })
          break
      }
    }
  }
  const baseFont: WordFont = {size: 11 * 4 / 3}
  applyFont(baseFont, child(child(defaults, 'rPrDefault'), 'rPr'))
  const counts = new Map<string, number[]>()
  function paragraph(props?: Element): WordParagraphStyle {
    const {hierarchy, num} = paragraphStyle(props)
    const font = {...baseFont}
    for (const layer of hierarchy) applyFont(font, child(layer, 'rPr'))
    const style: WordParagraphStyle = {font, align: 'left', before: 0, after: 0, left: 0, right: 0, firstLine: 0, lineHeight: 1.15}
    applyParagraph(style, child(child(defaults, 'pPrDefault'), 'pPr'))
    const id = attr(child(num, 'numId')), index = attr(child(num, 'ilvl')) || '0'
    if (id && id !== '0' && /^[0-8]$/.test(index)) {
      const {level, start, format} = numbering(id, index)
      applyParagraph(style, child(level, 'pPr'))
      const list = counts.get(id) ?? []
      list.length = +index + 1
      list[+index] = (list[+index] ?? (/^\d{1,8}$/.test(start) ? +start : 1) - 1) + 1
      counts.set(id, list)
      const pattern = attr(child(level, 'lvlText')).slice(0, 100)
      if (format === 'bullet') style.marker = pattern && !/[\uF000-\uF8FF]/.test(pattern) ? pattern : '•'
      else if (format === 'decimal') style.marker = (pattern || `%${+index + 1}.`).replace(/%([1-9])/g, (_, n) => String(list[+n-1] ?? 1))
      else if (format !== 'none') warnings.add('部分自定义列表编号无法还原。')
    }
    for (const layer of hierarchy) applyParagraph(style, child(layer, 'pPr'))
    applyParagraph(style, props)
    return style
  }
  return {paragraph, runFont}
}
