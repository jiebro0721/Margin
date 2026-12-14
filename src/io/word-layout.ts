import { wordParts } from '../word/parts.ts'
import { alignment, layoutStyles, rgb, twips, type WordFont, type WordParagraphStyle } from '../word/styles.ts'
import { tableGrid } from '../word/table.ts'
import { attr, child, children, enabled, wordDocument } from '../word/xml.ts'
import { xml } from './ooxml.ts'
import { wordMathExpression } from './word-reader.ts'

export type WordRun = {kind: 'text'; text: string; font: WordFont}
  | {kind: 'math'; tex: string; display: boolean}
  | {kind: 'note'; text: string}
  | {kind: 'image'; src: string; alt: string; width?: number; height?: number}

export interface WordParagraph extends WordParagraphStyle {
  kind: 'paragraph'
  runs: WordRun[]
}
export interface WordCell {
  colSpan: number
  rowSpan: number
  blocks: WordBlock[]
  fill?: string
  vertical: 'top' | 'middle' | 'bottom'
}
export interface WordTable {
  kind: 'table'
  align: ReturnType<typeof alignment>
  width?: number | string
  grid: number[]
  rows: {height: number; before: number; cells: WordCell[]}[]
  border?: string
}
export type WordBlock = WordParagraph | WordTable | {kind: 'break'; source: 'page' | 'rendered' | 'before'}
type Stories = Partial<Record<'default' | 'first' | 'even', WordBlock[]>>
export interface WordSection {
  width: number
  height: number
  margins: {top: number; bottom: number; left: number; right: number; header: number; footer: number}
  header: Stories
  footer: Stories
  titlePage: boolean
  blocks: WordBlock[]
}
export interface WordLayout {sections: WordSection[]; evenAndOdd: boolean; warnings: string[]}
export interface WordPage {
  section: WordSection
  header: WordBlock[]
  footer: WordBlock[]
  blocks: WordBlock[]
  origin: 'section' | 'page' | 'rendered' | 'before' | 'measured'
}

/** Prefer saved page boundaries. When none were saved, heights measured at the original
 * line width can suggest additional breaks. Never cut a paragraph or merged table in two. */
export function paginateWord(layout: WordLayout, heights?: Map<WordBlock, number>) {
  const pages: WordPage[] = []
  for (const section of layout.sections) {
    const limit = section.height - section.margins.top - section.margins.bottom
    const saved = section.blocks.some(b => b.kind === 'break' && b.source === 'rendered')
    let height = 0, first = true
    function page(origin: WordPage['origin']) {
      const which = first && section.titlePage ? 'first' : layout.evenAndOdd && pages.length % 2 ? 'even' : 'default'
      const result: WordPage = {origin, section, blocks: [], header: section.header[which] ?? [], footer: section.footer[which] ?? []}
      pages.push(result)
      first = false
      height = 0
      return result
    }
    let current = page('section')
    for (const [i, block] of section.blocks.entries()) {
      if (block.kind === 'break') {
        if (block.source === 'page' || current.blocks.length) current = page(block.source)
        continue
      }
      const size = heights?.get(block) ?? 0
      const next = block.kind === 'paragraph' && block.keepNext ? heights?.get(section.blocks[i + 1]) ?? 0 : 0
      if (!saved && current.blocks.length && height + (size + next <= limit ? size + next : size) > limit) current = page('measured')
      current.blocks.push(block)
      height += size
    }
  }
  return pages
}

const main = 'word/document.xml'
const objectWarning = '外链、图表、文本框、嵌入对象和无法安全读取的图片以提示代替。'

/** Project the package directly into inert layout data. Do not attach source DOM nodes to the page. */
export function readWordLayout(data: Uint8Array): WordLayout {
  const {parts, body} = wordDocument(data)
  const warnings = new Set<string>()
  const {related, image} = wordParts(parts, warnings)
  const styles = layoutStyles(parts, warnings)
  const sections: WordSection[] = []
  const bodyBlocks: WordBlock[] = []
  const stories = new Map<string, WordBlock[]>()
  const settings = parts['word/settings.xml'] && xml(parts['word/settings.xml']).documentElement
  const evenAndOdd = enabled(child(settings, 'evenAndOddHeaders'))
  let elements = 0
  function check(depth: number) {
    if (++elements > 180000 || depth > 48) throw new Error('Word 原件过大或嵌套过深，无法生成版式预览。')
  }
  function paragraph(el: Element, owner: string, depth: number, blocks: WordBlock[]) {
    const style = styles.paragraph(child(el, 'pPr'))
    const make = (): WordParagraph => ({kind: 'paragraph', ...style, runs: []})
    let p = make(), split = false
    if (style.pageBreakBefore && blocks === bodyBlocks) blocks.push({kind: 'break', source: 'before'})
    function visit(node: Element, level: number, font: WordFont, display = false) {
      check(level)
      const nested = () => { for (const item of node.children) visit(item, level + 1, font, display) }
      const text = (value: string) => { if (value) p.runs.push({kind: 'text', font, text: value}) }
      switch (node.localName) {
        case 'p': case 'sdt': case 'sdtContent': case 'customXml': case 'smartTag': case 'hyperlink': nested(); break
        case 'r':
          font = styles.runFont(font, child(node, 'rPr'))
          if (!font.hidden) nested()
          break
        case 't': text(node.textContent ?? ''); break
        case 'noBreakHyphen': text('‑'); break
        case 'softHyphen': text('\u00ad'); break
        case 'tab': text('\t'); break
        case 'cr': text('\n'); break
        case 'br': case 'lastRenderedPageBreak': {
          const cached = node.localName === 'lastRenderedPageBreak'
          if (!cached && attr(node, 'type') !== 'page') {text('\n'); break}
          if (blocks !== bodyBlocks) {
            warnings.add('表格或页眉页脚内的分页按换行显示。')
            text('\n')
            break
          }
          if (p.runs.length) {
            p.after = 0
            blocks.push(p)
            p = {...make(), before: 0, firstLine: 0, marker: undefined}
          }
          blocks.push({kind: 'break', source: cached ? 'rendered' : 'page'})
          split = true
          if (cached) warnings.add('保留了上次在 Word 中排版时记录的分页位置，可能已过期。')
          break
        }
        case 'oMathPara': display = true; nested(); break
        case 'oMath':
          try {p.runs.push({kind: 'math', tex: wordMathExpression(node, display), display})}
          catch {
            p.runs.push({kind: 'note', text: '公式请在 Word 中查看'})
            warnings.add('部分原生公式无法安全转换。')
          }
          break
        case 'drawing': case 'pict': {
          const embedded = image(owner, node)
          if (embedded) {p.runs.push({kind: 'image', ...embedded}); break}
          warnings.add(objectWarning)
          p.runs.push({kind: 'note', text: '图片或图形未显示'})
          break
        }
        case 'object': case 'AlternateContent':
          warnings.add(objectWarning)
          p.runs.push({kind: 'note', text: '对象未显示'})
          break
        case 'fldSimple': case 'fldChar': case 'instrText':
          warnings.add('域和页码只显示文件保存的值，未重新计算。')
          if (node.localName === 'fldSimple') nested()
          break
        case 'ins': case 'del': case 'moveFrom': case 'moveTo':
          warnings.add('修订按接受后的内容显示。')
          if (node.localName === 'ins' || node.localName === 'moveTo') nested()
          break
        case 'footnoteReference': case 'endnoteReference': case 'commentReference':
          warnings.add('批注、脚注和尾注请在 Word 中查看。')
          break
      }
    }
    visit(el, depth, style.font)
    if (!split || p.runs.length) blocks.push(p)
  }

  function table(el: Element, owner: string, depth: number): WordTable {
    const props = child(el, 'tblPr'), width = child(props, 'tblW')
    const size = attr(width, 'w'), type = attr(width, 'type')
    const {grid, rows} = tableGrid(el, warnings)
    const rule = child(child(props, 'tblBorders'), 'top')
    if (!rule || child(props, 'tblStyle')) warnings.add('表格边框按可读取的线条近似显示，缺少边框定义时使用浅色网格。')
    const border = rule && (enabled(rule) && attr(rule) !== 'nil'
      ? `${Math.min(12, Number(attr(rule, 'sz')) / 6 || 1)}px solid ${rgb(attr(rule, 'color')) ?? '#000'}` : 'none')
    return {
      kind: 'table', align: alignment(attr(child(props, 'jc'))), border,
      width: type === 'dxa' && +size > 0 ? twips(size) : type === 'pct' && +size > 0 ? `${Math.min(100, +size / 50)}%` : undefined,
      grid: grid.map(col => twips(attr(col, 'w'))),
      rows: rows.map(row => ({
        before: row.before, height: twips(attr(child(row.props, 'trHeight'))),
        cells: row.cells.map(({node, colSpan, rowSpan}) => {
          const tc = child(node, 'tcPr'), align = attr(child(tc, 'vAlign'))
          const blocks: WordBlock[] = []
          collect(node, owner, depth + 1, blocks)
          return {colSpan, rowSpan, blocks, fill: rgb(attr(child(tc, 'shd'), 'fill')),
            vertical: align === 'center' ? 'middle' : align === 'bottom' ? 'bottom' : 'top'}
        }),
      })),
    }
  }

  function story(props: Element | undefined, type: 'header' | 'footer') {
    const result: Stories = {...sections.at(-1)?.[type]}
    for (const ref of children(props, `${type}Reference`)) {
      const variant = attr(ref, 'type') || 'default'
      if (variant !== 'first' && variant !== 'default' && variant !== 'even') continue
      const path = related(main, type, ref)
      if (!path) {
        warnings.add('部分页眉或页脚引用缺失，未访问外部资源。')
        delete result[variant]
        continue
      }
      if (!stories.has(path)) {
        const blocks: WordBlock[] = []
        const root = xml(parts[path]).documentElement
        if (root.localName === (type === 'header' ? 'hdr' : 'ftr')) collect(root, path, 0, blocks)
        stories.set(path, blocks)
      }
      result[variant] = stories.get(path)
    }
    return result
  }

  // A paragraph sectPr terminates the preceding section, including that paragraph.
  // The final section's properties usually live directly under body.
  function section(props: Element | undefined, blocks: WordBlock[]) {
    const paper = child(props, 'pgSz'), margin = child(props, 'pgMar')
    const landscape = attr(paper, 'orient') === 'landscape'
    const width = twips(attr(paper, 'w'), landscape ? 1056 : 816)
    const height = twips(attr(paper, 'h'), landscape ? 816 : 1056)
    const distance = (key: string, fallback = 96) => Math.abs(twips(attr(margin, key), fallback))
    const margins = {top: distance('top'), bottom: distance('bottom'), left: distance('left') + distance('gutter', 0),
      right: distance('right'), header: distance('header', 48), footer: distance('footer', 48)}
    if (!paper || !margin) warnings.add('部分纸张尺寸或页边距缺失，已采用常用默认值。')
    if (width < 64 || height < 64 || margins.left + margins.right >= width || margins.top + margins.bottom >= height) {
      throw new Error('Word 纸张尺寸或页边距无效。')
    }
    if (+attr(child(props, 'cols'), 'num') > 1) warnings.add('多栏内容已按单栏顺序显示。')
    if (sections.length && /^(continuous|evenPage|oddPage|nextColumn)$/.test(attr(child(props, 'type')))) {
      warnings.add('连续分节、分栏或奇偶页分节按新页显示。')
    }
    sections.push({width, height, margins, blocks: blocks.splice(0), titlePage: enabled(child(props, 'titlePg')),
      header: story(props, 'header'), footer: story(props, 'footer')})
  }

  function collect(container: Element, owner: string, depth: number, blocks: WordBlock[]) {
    check(depth)
    for (const el of container.children) {
      switch (el.localName) {
        case 'sdt': case 'sdtContent': case 'customXml': collect(el, owner, depth + 1, blocks); break
        case 'p': case 'oMathPara': case 'oMath': {
          paragraph(el, owner, depth, blocks)
          const end = child(child(el, 'pPr'), 'sectPr')
          if (blocks === bodyBlocks && end) section(end, blocks)
          break
        }
        case 'tbl': blocks.push(table(el, owner, depth)); break
        case 'altChunk': case 'AlternateContent': warnings.add(objectWarning); break
      }
    }
  }
  collect(body, main, 0, bodyBlocks)
  if (bodyBlocks.length || !sections.length || child(body, 'sectPr')) section(child(body, 'sectPr'), bodyBlocks)
  return {sections, warnings: [...warnings], evenAndOdd}
}
