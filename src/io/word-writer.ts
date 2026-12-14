import {
  AlignmentType, BuilderElement, createMathBase, Document, HeadingLevel, LevelFormat, Math as WordMath, MathAngledBrackets, MathCurlyBrackets,
  MathFraction, MathFunction, MathIntegral, MathLimitLower, MathRadical, MathRoundBrackets, MathRun, MathSquareBrackets,
  MathSubScript, MathSubSuperScript, MathSum, MathSuperScript, Packer, PageBreak, Paragraph, Table,
  TableCell, TableRow, TextRun, WidthType, type IRunPropertiesOptions, type MathComponent, type ParagraphChild,
} from 'docx'
import { renderToString } from 'katex'
import { parseTex, plainTex } from '../core/tex.ts'
import { afterOptions, tokenize } from '../core/tex-text.ts'
import { readOffice, xml } from './ooxml.ts'

const brackets = new Map([['()', MathRoundBrackets], ['[]', MathSquareBrackets],
  ['{}', MathCurlyBrackets], ['⟨⟩', MathAngledBrackets]])
const mathProperty = (name: string, value: string) => new BuilderElement({name: `m:${name}`, attributes: {val: {key: 'm:val', value}}})

// KaTeX places the operand next to a large operator, not inside the script node. Consume only
// the next atom (a group for imported OMML), leaving subsequent relations and terms intact.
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
    const operand = nodes[i + (plain ? 2 : 1)]
    if (fn && /^(sin|cos|tan|ln|log|lim)$/.test(fn) && operand && operand.localName !== 'mo' && (plain || kind === 'msub' || kind === 'munder')) {
      const run = new MathRun({text: fn, style: 'plain'})
      const name = plain ? run : kind === 'munder'
        ? new MathLimitLower({children: [run], limit: components(item.children[1], depth + 1)})
        : new MathSubScript({children: [run], subScript: components(item.children[1], depth + 1)})
      output.push(new MathFunction({name: [name], children: components(operand, depth + 1)}))
      i += plain ? 2 : 1
    } else if ((op === '∑' || op === '∫') && next && !['mo', 'mspace'].includes(next.localName)) {
      const lower = ['msub', 'msubsup', 'munder', 'munderover'].includes(kind)
      const upper = ['msup', 'msubsup', 'mover', 'munderover'].includes(kind)
      const Operator = op === '∑' ? MathSum : MathIntegral
      output.push(new Operator({
        children: components(next, depth + 1),
        subScript: lower ? components(item.children[1], depth + 1) : undefined,
        superScript: upper ? components(item.children[lower ? 2 : 1], depth + 1) : undefined,
        limits: !scripted ? undefined : kind.startsWith('ms') ? 'side' : 'aboveBelow',
      }))
      i++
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
    case 'math': case 'mrow': case 'mstyle': {
      const nodes = [...node.children]
      const first = nodes[0], last = nodes.at(-1)
      if (first?.getAttribute('fence') === 'true' && last?.getAttribute('fence') === 'true') {
        const pair = `${first.textContent}${last.textContent}`
        if (pair === '∣∣' || pair === '||') return [new BuilderElement({name:'m:d', children: [
          new BuilderElement({name:'m:dPr', children: [mathProperty('begChr', '|'), mathProperty('endChr', '|')]}),
          createMathBase({children: row(nodes.slice(1, -1), depth)}),
        ]})]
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
    case 'mover':
      if (node.getAttribute('accent') !== 'true' || node.children[1]?.textContent !== 'ˉ') throw new Error('Unsupported accent')
      return [new BuilderElement({name: 'm:bar', children: [
        new BuilderElement({name: 'm:barPr', children: [mathProperty('pos', 'top')]}), createMathBase({children: part(0)}),
      ]})]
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
    const markup = renderToString(expr, { output: 'mathml', displayMode, trust: false, maxExpand: 200,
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

function runs(text: string, warnings: Set<string>) {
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
      } else if (['$', '$$', '\\(', '\\['].includes(value) && close !== undefined && close < last) {
        flush(start)
        output.push(equation(text.slice(end, tokens[close].start), warnings))
        i = close
      } else if (value === '\\\\' || value === '\\newline' || value === '\\linebreak' || value === '\\newpage') {
        flush(start)
        output.push(value === '\\newpage' ? new PageBreak() : new TextRun({ break: 1 }))
      } else continue
      from = tokens[i].end
    }
    flush(tokens[last]?.start ?? text.length)
  }
  visit(0, tokens.length, {}, 0)
  return output
}

function simpleTable(text: string, warnings: Set<string>) {
  const match = /^\\begin\{tabular\}\s*\{[lcr|\s]+\}([\s\S]*?)\\end\{tabular\}$/.exec(text.trim())
  if (!match || /\\(?:multicolumn|multirow|begin|end)\b/.test(match[1])) return
  const rows: string[][] = []
  let cells: string[] = [], cell = ''
  for (const token of match[1].replace(/\\(?:hline|toprule|midrule|bottomrule)\b/g, '').matchAll(/\\[\s\S]|&|[^\\&]+|\\/g)) {
    if (token[0] === '&' || token[0] === '\\\\') {
      cells.push(cell.trim())
      cell = ''
      if (token[0] === '\\\\') { rows.push(cells); cells = [] }
    } else cell += token[0]
  }
  if (cell.trim() || cells.length) rows.push([...cells, cell.trim()])
  if (!rows.length || rows[0].length > 128 || rows.length * rows[0].length > 50000 || rows.some(row => row.length !== rows[0].length)) return
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: rows.map(row => new TableRow({ children: row.map(value => new TableCell({
      children: [new Paragraph({ children: runs(value, warnings) })],
    })) })),
  })
}

const heading = new Map([
  ['title', HeadingLevel.TITLE], ['section', HeadingLevel.HEADING_1],
  ['subsection', HeadingLevel.HEADING_2], ['subsubsection', HeadingLevel.HEADING_3],
])

export async function buildWord(source: string, warnings: Set<string>) {
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(source)) throw new Error('文稿含有 Word 不支持的控制字符，请清理后再导出。')
  const children: (Paragraph | Table)[] = []
  let last = 0, ordered = false, instance = 0
  for (const block of parseTex(source)) {
    const { kind, text } = block
    for (const token of tokenize(source.slice(last, block.start))) {
      if (token.value === '\\begin' && (token.env === 'enumerate' || token.env === 'itemize')) {
        ordered = token.env === 'enumerate'
        instance++
      }
      if (token.value === '\\newpage' || token.value === '\\clearpage') {
        children.push(new Paragraph({ children: [new PageBreak()] }))
      }
    }
    last = block.end
    if (!text.trim()) continue
    if (kind === 'raw') {
      const table = simpleTable(text, warnings)
      if (table) { children.push(table); continue }
      warnings.add('暂不支持的 LaTeX 命令或环境已按源码保留，未执行宏或访问链接。')
      children.push(new Paragraph({ children: [new TextRun({ text, font: 'Consolas' })] }))
      continue
    }
    children.push(new Paragraph({
      heading: heading.get(kind),
      alignment: ['title', 'author', 'date', 'equation'].includes(kind) ? AlignmentType.CENTER : undefined,
      bullet: kind === 'item' && !ordered ? { level: 0 } : undefined,
      numbering: kind === 'item' && ordered ? { reference: 'ordered', level: 0, instance } : undefined,
      children: kind === 'equation' ? [equation(text, warnings, true)] : runs(text, warnings),
    }))
  }
  const doc = new Document({
    creator: 'Margin',
    numbering: { config: [{ reference: 'ordered', levels: [{
      level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.START,
    }] }] },
    sections: [{ children: children.length ? children : [new Paragraph('')] }],
  })
  return new Uint8Array(await Packer.toArrayBuffer(doc))
}
