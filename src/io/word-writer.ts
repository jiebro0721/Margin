import {
  AlignmentType, Bookmark, BuilderElement, createMathBase, Document, HeadingLevel, ImageRun, LevelFormat, Math as WordMath, MathAngledBrackets, MathCurlyBrackets,
  MathFraction, MathFunction, MathIntegral, MathLimitLower, MathRadical, MathRoundBrackets, MathRun, MathSquareBrackets,
  MathSubScript, MathSubSuperScript, MathSum, MathSuperScript, Packer, PageBreak, Paragraph, SectionProperties, SimpleField, Tab, TabStopType, Table,
  TableCell, TableRow, TextRun, WidthType, type INumberingOptions, type IRunPropertiesOptions, type MathComponent, type ParagraphChild,
} from 'docx'
import { renderToString } from 'katex'
import { displayEquation, equationIndex, type EquationEntry } from '../core/equations.ts'
import { parseTex, plainTex } from '../core/tex.ts'
import { afterOptions, bracedArgument, tokenize } from '../core/tex-text.ts'
import { flowBlocks, type ListItem } from '../core/tex-flow.ts'
import { readableText, type TexTable } from '../core/tex-table.ts'
import { fromBase64 } from '../core/project.ts'
import type { WordImage } from './word-reader.ts'
import { readOffice, xml } from './ooxml.ts'
import { wordAccents } from '../word/accents.ts'

const brackets = new Map([['()', MathRoundBrackets], ['[]', MathSquareBrackets],
  ['{}', MathCurlyBrackets], ['⟨⟩', MathAngledBrackets]])
const mathProperty = (name: string, value: string) => new BuilderElement({name: `m:${name}`, attributes: {val: {key: 'm:val', value}}})

function matrix(node: Element, depth: number) {
  const rows = [...node.children]
  const width = rows[0]?.children.length
  if (!width || width > 64 || width * rows.length > 1024 || node.hasAttribute('columnlines') || node.hasAttribute('rowlines') ||
      rows.some(r => r.localName !== 'mtr' || r.children.length !== width || [...r.children].some(c => c.localName !== 'mtd'))) {
    throw new Error('Unsupported matrix layout')
  }
  const align = node.getAttribute('columnalign')?.split(/\s+/) ?? Array<string>(width).fill('center')
  if (align.length !== width || align.some(v => !['left', 'center', 'right'].includes(v))) throw new Error('Unsupported matrix alignment')
  const columns: BuilderElement[] = []
  for (let start = 0; start < width;) {
    let end = start + 1
    while (end < width && align[start] === align[end]) end++
    columns.push(new BuilderElement({name: 'm:mc', children: [new BuilderElement({name: 'm:mcPr', children: [
      mathProperty('count', String(end - start)), mathProperty('mcJc', align[start]),
    ]})]}))
    start = end
  }
  return new BuilderElement({name: 'm:m', children: [
    new BuilderElement({name: 'm:mPr', children: [mathProperty('plcHide', '1'), new BuilderElement({name: 'm:mcs', children: columns})]}),
    ...rows.map(r => new BuilderElement({name: 'm:mr', children: [...r.children].map(c =>
      createMathBase({children: row([...c.children], depth + 1)}))})),
  ]})
}

function delimiter(left: string, right: string, content: MathComponent[]) {
  return new BuilderElement({name: 'm:d', children: [
    new BuilderElement({name: 'm:dPr', children: [mathProperty('begChr', left), mathProperty('endChr', right)]}),
    createMathBase({children: content}),
  ]})
}

// With plain parentheses KaTeX can put a superscript on the closing delimiter
// alone. Keep the entire balanced operand in m:e and apply the script to it.
function operandAt(nodes: Element[], start: number, depth: number) {
  const first = nodes[start]
  if (!first || first.localName === 'mspace') return
  if (first.localName !== 'mo') return {content:components(first,depth+1),end:start}
  const left=first.textContent, right=left==='('?')':left==='['?']':''
  if (!right || depth>48) return
  let level=1
  for(let end=start+1;end<nodes.length;end++) {
    const last=nodes[end], kind=last.localName
    const base=/^(msup|msub|msubsup)$/.test(kind)?last.children[0]:last
    if (base?.localName!=='mo') continue
    if (base.textContent===left) level++
    if (base.textContent!==right || --level) continue
    if (end===start+1) return
    const children=[delimiter(left,right,row(nodes.slice(start+1,end),depth+1))]
    const part=(n:number)=>components(last.children[n],depth+1)
    const content=kind==='msup'?[new MathSuperScript({children,superScript:part(1)})]:
      kind==='msub'?[new MathSubScript({children,subScript:part(1)})]:
      kind==='msubsup'?[new MathSubSuperScript({children,subScript:part(1),superScript:part(2)})]:children
    return {content,end}
  }
}

// KaTeX places the operand next to the operator. Leave subsequent terms intact.
function row(nodes: Element[], depth: number): MathComponent[] {
  const output: MathComponent[] = []
  for (let i = 0; i < nodes.length; i++) {
    const item = nodes[i]
    const kind = item.localName
    const scripted = /^(msub|msup|msubsup|munder|mover|munderover)$/.test(kind)
    const base = scripted ? item.children[0] : item
    const op = base?.localName === 'mo' ? base.textContent : ''
    const next = nodes[i + 1]
    // U+2061 is MathML's invisible function application marker. A subscripted
    // function groups it with the name, while a plain function leaves it adjacent.
    const plain = kind === 'mi' && next?.textContent === '\u2061'
    const fn = plain ? item.textContent : scripted && base?.localName === 'mrow' && base.children[1]?.textContent === '\u2061'
      ? base.children[0].textContent : undefined
    const isFunction = !!fn && /^(sin|cos|tan|ln|log|lim)$/.test(fn) && (plain || kind === 'msub' || kind === 'munder')
    const large = op === '∑' || op === '∫'
    const operand = isFunction || large ? operandAt(nodes,i+(plain?2:1),depth) : undefined
    if (isFunction && operand) {
      const run = new MathRun({text: fn, style: 'plain'})
      const name = plain ? run : kind === 'munder'
        ? new MathLimitLower({children: [run], limit: components(item.children[1], depth + 1)})
        : new MathSubScript({children: [run], subScript: components(item.children[1], depth + 1)})
      output.push(new MathFunction({name: [name], children: operand.content}))
      i = operand.end
    } else if (large && operand) {
      const lower = ['msub', 'msubsup', 'munder', 'munderover'].includes(kind)
      const upper = ['msup', 'msubsup', 'mover', 'munderover'].includes(kind)
      const Operator = op === '∑' ? MathSum : MathIntegral
      output.push(new Operator({
        children: operand.content,
        subScript: lower ? components(item.children[1], depth + 1) : undefined,
        superScript: upper ? components(item.children[lower ? 2 : 1], depth + 1) : undefined,
        limits: !scripted ? undefined : kind.startsWith('ms') ? 'side' : 'aboveBelow',
      }))
      i=operand.end
    } else output.push(...components(item, depth + 1))
  }
  return output
}

// KaTeX's public MathML representation keeps grouping and operator precedence intact.
function components(node: Element, depth = 0): MathComponent[] {
  if (!node || depth > 48) throw new Error('Invalid formula')
  const part = (index: number) => components(node.children[index], depth + 1)
  switch (node.localName) {
    case 'semantics': return part(0) // Ignore the secondary annotation containing the TeX source.
    case 'mtable': return [matrix(node, depth)]
    case 'math': case 'mrow': case 'mstyle': {
      const nodes = [...node.children]
      const first = nodes[0], last = nodes.at(-1)
      if (nodes.length === 2 && first.getAttribute('fence') === 'true' && first.textContent === '{' && last?.localName === 'mtable') {
        return [delimiter('{', '', part(1))]
      }
      if (first?.getAttribute('fence') === 'true' && last?.getAttribute('fence') === 'true') {
        const pair = `${first.textContent}${last.textContent}`
        if (pair === '∣∣' || pair === '||') return [delimiter('|', '|', row(nodes.slice(1, -1), depth))]
        if (pair === '∥∥' || pair === '‖‖') return [delimiter('‖', '‖', row(nodes.slice(1, -1), depth))]
        const Brackets = brackets.get(pair)
        if (Brackets) return [new Brackets({ children: row(nodes.slice(1, -1), depth) })]
      }
      return row(nodes, depth)
    }
    case 'mi': case 'mn': case 'mo': return [new MathRun(node.textContent ?? '')]
    case 'mtext': {
      const text = node.textContent ?? ''
      return [new MathRun({ text, normalText: !!text.trim() })]
    }
    case 'mspace': return [new MathRun(' ')]
    case 'mover': case 'munder': {
      const top=node.localName==='mover',mark=node.children[1]
      if(node.getAttribute(top?'accent':'accentunder')!=='true' || mark?.localName!=='mo') throw new Error('Unsupported accent')
      if(mark.textContent==='‾' || (top && mark.textContent==='ˉ')) return [new BuilderElement({name: 'm:bar', children: [
        new BuilderElement({name: 'm:barPr', children: [mathProperty('pos', top?'top':'bot')]}), createMathBase({children: part(0)}),
      ]})]
      const chr=top && wordAccents.get(mark.textContent)
      if(!chr) throw new Error('Unsupported accent')
      return [new BuilderElement({name:'m:acc',children:[
        new BuilderElement({name:'m:accPr',children:[mathProperty('chr',chr)]}),createMathBase({children:part(0)}),
      ]})]
    }
    case 'mfrac':
      if (node.hasAttribute('linethickness')) throw new Error('Unsupported fraction layout')
      return [new MathFraction({ numerator: part(0), denominator: part(1) })]
    case 'msqrt': return [new MathRadical({ children: row([...node.children], depth) })]
    case 'mroot': return [new MathRadical({ children: part(0), degree: part(1) })]
    case 'msup': return [new MathSuperScript({ children: part(0), superScript: part(1) })]
    case 'msub': return [new MathSubScript({ children: part(0), subScript: part(1) })]
    case 'msubsup': return [new MathSubSuperScript({ children: part(0), subScript: part(1), superScript: part(2) })]
    default: throw new Error('Unsupported MathML')
  }
}

function equation(expr: string, warnings: Set<string>, displayMode = false): ParagraphChild {
  try {
    if (expr.length > 8192) throw new Error('Formula too large')
    const markup = renderToString(displayMode ? displayEquation(expr) : expr, { output: 'mathml', displayMode, trust: false, maxExpand: 200,
      maxSize: 18, strict: 'ignore', throwOnError: true })
    const math = new DOMParser().parseFromString(markup, 'application/xml').getElementsByTagNameNS('*', 'math')[0]
    return new WordMath({ children: components(math) })
  } catch {
    warnings.add('部分复杂或不完整的公式未能转为 Word 公式，已按 LaTeX 文本保留。')
    return new TextRun({ text: expr, font: 'Cambria Math' })
  }
}

// Generate native OMML in a single batch with the same converter as a full Word export.
// If any conversion would produce plain text, let the caller show the rebuild warning.
export async function buildEquations(edits: {expr: string; display: boolean}[]) {
  const warnings = new Set<string>()
  const children = edits.map(({expr, display}) => new Paragraph({children: [equation(expr, warnings, display)]}))
  if (warnings.size) return
  const bytes = await Packer.toArrayBuffer(new Document({sections: [{children}]}))
  const doc = xml(readOffice(new Uint8Array(bytes))['word/document.xml'])
  const equations = [...doc.getElementsByTagNameNS('*', 'oMath')]
  if (equations.length === edits.length) return equations
}

const styles = new Map<string, IRunPropertiesOptions>([
  ['\\textbf', { bold: true }], ['\\textit', { italics: true }], ['\\emph', { italics: true }],
  ['\\underline', { underline: {} }], ['\\texttt', { font: 'Consolas' }], ['\\sout', { strike: true }],
])

type References = Map<string, { bookmark: string; value: string }>
type WordEquation = {entry: EquationEntry; bookmark: string}
const textWidth = new SectionProperties().AvailableTextWidth

// Keep the parentheses outside the bookmark. A single REF target then works for
// both \ref (bare number) and \eqref (parenthesised even for a starred tag).
function equationParagraph(math: ParagraphChild, item?: WordEquation) {
  if (!item?.entry.number) {
    const content = item?.entry.label ? new Bookmark({id: item.bookmark, children: [math]}) : math
    return new Paragraph({alignment: AlignmentType.CENTER, children: [content]})
  }
  const {entry, bookmark} = item
  const tab = () => new TextRun({children: [new Tab()]})
  const number: ParagraphChild[] = []
  if (entry.mode === 'auto') {
    const value = entry.number.slice(1, -1)
    const prefix = value.slice(0, value.lastIndexOf('.') + 1)
    const counter = value.slice(prefix.length)
    if (prefix) number.push(new TextRun(prefix))
    const reset = prefix && counter === '1' ? ' \\r 1' : ''
    number.push(new SimpleField(`SEQ Equation${reset} \\* ARABIC`, counter))
  } else number.push(new TextRun(entry.tag))
  const target = new Bookmark({id: bookmark, children: number})
  return new Paragraph({
    tabStops: [{type: TabStopType.CENTER, position: Math.round(textWidth / 2)}, {type: TabStopType.RIGHT, position: textWidth}],
    children: [tab(), math, tab(), ...(entry.star ? [target] : [new TextRun('('), target, new TextRun(')')])],
  })
}

function runs(text: string, warnings: Set<string>, refs: References) {
  const tokens = tokenize(text)
  const output: ParagraphChild[] = []
  function visit(first: number, last: number, style: IRunPropertiesOptions, depth: number) {
    let from = tokens[first]?.start ?? text.length
    const flush = (to: number) => {
      if (to <= from) return
      const raw = text.slice(from, to)
      const value = plainTex(raw)
      // plainTex trims both ends, but whitespace next to a styled run can be significant.
      const spaced = (/^\s/.test(raw) ? ' ' : '') + value + (value && /\s$/.test(raw) ? ' ' : '')
      if (spaced) output.push(new TextRun({ ...style, text: spaced }))
    }
    for (let i = first; i < last; i++) {
      const { value, start, end, close } = tokens[i]
      const format = styles.get(value)
      if (format && depth < 32) {
        const arg = afterOptions(tokens, i + 1)
        const stop = tokens[arg]?.close
        if (tokens[arg]?.value !== '{' || stop === undefined || stop >= last) continue
        flush(start)
        visit(arg + 1, stop, { ...style, ...format }, depth + 1)
        i = stop
      } else if (value === '\\ref' || value === '\\eqref') {
        const arg = bracedArgument(tokens, i, true)
        if (!arg || arg.close >= last) continue
        const target = refs.get(text.slice(arg.from, arg.to).trim())
        flush(start)
        if (target) {
          if (value === '\\eqref') output.push(new TextRun({...style, text: '('}))
          const field = new SimpleField(`REF ${target.bookmark}${arg.star ? '' : ' \\h'}`)
          field.addChildElement(new TextRun({...style, text: target.value}))
          output.push(field)
          if (value === '\\eqref') output.push(new TextRun({...style, text: ')'}))
        } else {
          warnings.add('部分引用未能对应到有编号的公式，已按 LaTeX 文本保留。')
          output.push(new TextRun({...style, text: text.slice(start, tokens[arg.close].end)}))
        }
        i = arg.close
      } else if (['$', '$$', '\\(', '\\['].includes(value) && close !== undefined && close < last) {
        flush(start)
        output.push(equation(text.slice(end, tokens[close].start), warnings))
        i = close
      } else if (value === '\\\\' || value === '\\newline' || value === '\\linebreak' || value === '\\par' || value === '\\newpage') {
        flush(start)
        output.push(value === '\\newpage' ? new PageBreak() : new TextRun({ break: 1 }))
        if (tokens[i + 1]?.value === ' ') i++
      } else continue
      from = tokens[i].end
    }
    flush(tokens[last]?.start ?? text.length)
  }
  visit(0, tokens.length, {}, 0)
  return output
}

function wordTable(table: TexTable, warnings: Set<string>, refs: References) {
  if (table.approximate) warnings.add('部分表格格式无法精确还原，已按可见文字重建，请核对合并区域和单元格。')
  const align = {center: AlignmentType.CENTER, left: AlignmentType.LEFT, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED}
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    columnWidths: table.widths.map(w => Math.max(1, Math.round(w * textWidth))),
    rows: table.rows.map(row => new TableRow({
      tableHeader: !!table.header && !row.index,
      children: row.cells.map(cell => new TableCell({
        columnSpan: cell.colSpan > 1 ? cell.colSpan : undefined,
        rowSpan: cell.rowSpan > 1 ? cell.rowSpan : undefined,
        shading: cell.fill ? {fill: cell.fill.slice(1)} : undefined,
        children: cell.readonly ? [new Paragraph({alignment: align[cell.align], text: readableText(cell.text)})] :
          cell.text.split('\\par ').map(text => new Paragraph({alignment: align[cell.align], children: runs(text, warnings, refs)})),
      })),
    })),
  })
}

function wordPicture(image: WordImage) {
  const mime = /^data:image\/(png|jpeg|gif);base64,/.exec(image.src)
  if (!mime) return
  const width = image.width ?? 240, height = image.height ?? width
  const scale = Math.min(1, textWidth / 15 / width, 900 / height)
  return new Paragraph({alignment: AlignmentType.CENTER, children: [new ImageRun({
    type: mime[1] === 'jpeg' ? 'jpg' : mime[1] === 'gif' ? 'gif' : 'png', data: fromBase64(image.src.slice(mime[0].length)),
    transformation: {width: width * scale, height: height * scale},
    altText: {name: image.alt, description: image.alt, title: image.alt},
  })]})
}

const heading = new Map([
  ['title', HeadingLevel.TITLE], ['section', HeadingLevel.HEADING_1],
  ['subsection', HeadingLevel.HEADING_2], ['subsubsection', HeadingLevel.HEADING_3],
])
// These headings all look like Heading 1, but they affect equation counters
// differently. A paragraph style follows the heading when it is moved in Word.
const scopeStyles = new Map([['chapter', 'MarginChapter'], ['chapter*', 'MarginChapterStar'], ['section*', 'MarginSectionStar']])

export async function buildWord(source: string, warnings: Set<string>, images?: WordImage[]) {
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(source)) throw new Error('文稿含有 Word 不支持的控制字符，请清理后再导出。')
  const children: (Paragraph | Table)[] = []
  const blocks = parseTex(source)
  const index = equationIndex(source, blocks)
  const equations = new Map<number, WordEquation>()
  const displays = new Set(blocks.filter(b => b.kind === 'equation' && b.text.trim()).map(b => b.start))
  const refs: References = new Map()
  const customProperties: {name: string; value: string}[] = []
  const scoped = index.scope !== 'continuous' && index.entries.length > 0
  if (scoped) {
    const chapterSection = index.scope === 'section' && index.entries.some(e => /^\(\d+\.\d+\./.test(e.autoNumber))
    customProperties.push({name: 'MarginEqScope', value: chapterSection ? 'chapter-section' : index.scope})
  }
  // Field instructions contain only generated Word identifiers. The original
  // TeX label (which may contain ':' or '-') travels as an inert document property.
  for (const entry of index.entries) {
    if (!displays.has(entry.start)) continue
    const bookmark = `Margin${entry.label ? 'Eq' : 'Num'}${equations.size + 1}`
    equations.set(entry.start, {entry, bookmark})
    if (!entry.label) continue
    customProperties.push({name: bookmark, value: entry.label})
    const value = index.refs.get(entry.label)
    if (value && value !== '??') refs.set(entry.label, {bookmark, value})
  }
  const definitions = new Map<number, INumberingOptions['config'][number]>()
  function numbering(item: ListItem) {
    const reference = `list-${item.instance}`, level = Math.min(item.depth, 8)
    if (!definitions.has(item.instance)) definitions.set(item.instance, {reference, levels: [{
      level, format: item.ordered ? LevelFormat.DECIMAL : LevelFormat.BULLET,
      text: item.pattern.replaceAll('%1', `%${level + 1}`), start: item.start, alignment: AlignmentType.START,
      style: {paragraph: {indent: {left: (level + 1) * 720, hanging: 360}}},
    }]})
    return {reference, level}
  }
  const usedImages = new Set<number>()
  let last = 0
  for (const block of flowBlocks(source, blocks)) {
    const { kind, text } = block
    for (const token of tokenize(source.slice(last, block.start))) {
      if (token.value === '\\newpage' || token.value === '\\clearpage') {
        children.push(new Paragraph({ children: [new PageBreak()] }))
      }
    }
    last = block.end
    if (block.image !== undefined) {
      const image = images?.[block.image]
      const picture = image && !usedImages.has(block.image) && wordPicture(image)
      if (picture) {usedImages.add(block.image); children.push(picture)}
      else warnings.add('部分原件图片无法重建，请对照原件核对。')
      continue
    }
    if (block.table) {children.push(wordTable(block.table, warnings, refs)); continue}
    if (!text.trim()) continue
    if (kind === 'equation') {
      children.push(equationParagraph(equation(text, warnings, true), equations.get(block.start)))
      continue
    }
    if (kind === 'raw') {
      warnings.add('暂不支持的 LaTeX 命令或环境已按源码保留，未执行宏或访问链接。')
      children.push(new Paragraph({ children: [new TextRun({ text, font: 'Consolas' })] }))
      continue
    }
    const command = scoped && kind === 'section' ? /^\\(chapter|section)\s*(\*)?/.exec(source.slice(block.start, block.from)) : undefined
    const style = command ? scopeStyles.get(command[1] + (command[2] ?? '')) : undefined
    const prefix = block.item?.explicit ? block.item.marker : block.marker
    const content = block.readonly ? [new TextRun(readableText(text))] : runs(text, warnings, refs)
    if (prefix) content.unshift(new TextRun(`${prefix} `))
    if (block.readonly) warnings.add('部分列表项已按可见文字重建，请核对原件。')
    children.push(new Paragraph({
      style,
      heading: style ? undefined : heading.get(kind),
      alignment: ['title', 'author', 'date'].includes(kind) ? AlignmentType.CENTER : undefined,
      numbering: block.item && !block.item.explicit ? numbering(block.item) : undefined,
      children: content,
    }))
  }
  const doc = new Document({
    creator: 'Margin',
    customProperties,
    styles: scoped ? {paragraphStyles: [...scopeStyles.values()].map(id => ({id, name: id, basedOn: HeadingLevel.HEADING_1, next: 'Normal'}))} : undefined,
    numbering: {config: [...definitions.values()]},
    sections: [{ children: children.length ? children : [new Paragraph('')] }],
  })
  return new Uint8Array(await Packer.toArrayBuffer(doc))
}
