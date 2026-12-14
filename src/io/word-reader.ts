import { escapeTex, plainTex } from '../core/tex.ts'
import { tokenize } from '../core/tex-text.ts'
import { readOffice, xml } from './ooxml.ts'

interface TextRange { from: number; to: number; node: Element; display?: boolean }
interface Line { text: string; ranges?: TextRange[] }

const children = (node: Element, name: string) => [...node.children].filter(el => el.localName === name)
const child = (node: Element | undefined, name: string) => node && [...node.children].find(el => el.localName === name)
const attr = (el: Element | undefined, name = 'val') => el?.getAttributeNS(el.namespaceURI, name) ?? el?.getAttribute(name) ?? ''
const enabled = (el: Element | undefined) => el && !/^(?:0|off|none|false)$/i.test(attr(el))

function wrap(line: Line, before: string, after = ''): Line {
  return {
    text: before + line.text + after,
    ranges: line.ranges?.map(r => ({...r, from: r.from + before.length, to: r.to + before.length})),
  }
}

// Only generate control words from known symbols, never from a Word run or attribute.
const mathSymbols: Record<string, string> = {
  α: 'alpha', β: 'beta', γ: 'gamma', δ: 'delta', ϵ: 'epsilon', ε: 'varepsilon', ζ: 'zeta', η: 'eta',
  θ: 'theta', ϑ: 'vartheta', ι: 'iota', κ: 'kappa', λ: 'lambda', μ: 'mu', ν: 'nu', ξ: 'xi', π: 'pi',
  ϖ: 'varpi', ρ: 'rho', ϱ: 'varrho', σ: 'sigma', ς: 'varsigma', τ: 'tau', υ: 'upsilon', ϕ: 'phi',
  φ: 'varphi', χ: 'chi', ψ: 'psi', ω: 'omega', Γ: 'Gamma', Δ: 'Delta', Θ: 'Theta', Λ: 'Lambda',
  Ξ: 'Xi', Π: 'Pi', Σ: 'Sigma', Υ: 'Upsilon', Φ: 'Phi', Ψ: 'Psi', Ω: 'Omega',
  '∞': 'infty', '∂': 'partial', '∇': 'nabla', '∑': 'sum', '∫': 'int', '∏': 'prod', '±': 'pm',
  '×': 'times', '÷': 'div', '⋅': 'cdot', '≤': 'le', '≥': 'ge', '≠': 'ne', '≈': 'approx', '→': 'to',
  '\\': 'backslash',
}

function mathRun(text: string) {
  return text.replace(/./gu, c => {
    if (mathSymbols[c]) return `\\${mathSymbols[c]} ` // Separate e.g. α and x even across two runs.
    if (c === '−') return '-'
    if (c === '\u2009') return '\\,'
    if (c === '^' || c === '~') return `\\text{${escapeTex(c)}}`
    return escapeTex(c)
  })
}

// An unrecognised mathematical structure must not be flattened into a different equation.
function mathText(el: Element, display: boolean, depth = 0): string {
  if (depth > 48) throw new Error('Word 公式嵌套过深。')
  const convert = (item: Element) => mathText(item, display, depth + 1)
  const arg = (name: string, optional = false) => {
    const nodes = children(el, name)
    const value = nodes.length ? convert(nodes[0]).trim() : ''
    if (nodes.length > 1 || (!value && !optional)) throw new Error('Word 公式参数不完整。')
    return value
  }
  switch (el.localName) {
    case 'oMath': case 'e': case 'num': case 'den': case 'sub': case 'sup': case 'deg': case 'r': case 'fName': case 'lim':
      return [...el.children].map(convert).join('')
    case 'rPr': case 'argPr': case 'ctrlPr': return ''
    case 't': {
      const text = (el.textContent ?? '').replace(/[\r\n\t]/g, ' ')
      if (enabled(child(child(el.parentElement!, 'rPr'), 'nor'))) return `\\text{${escapeTex(text)}}`
      return mathRun(text)
    }
    case 'f': {
      const type = attr(child(child(el, 'fPr'), 'type'))
      if (type && type !== 'bar') throw new Error('非标准分式。')
      return `\\frac{${arg('num')}}{${arg('den')}}`
    }
    case 'bar': {
      const pos = attr(child(child(el, 'barPr'), 'pos'))
      return `\\${pos === 'top' ? 'bar' : 'underline'}{${arg('e')}}`
    }
    case 'limLow': {
      if (arg('e') !== 'lim') throw new Error('不支持的极限结构。')
      return `\\lim_{${arg('lim')}}`
    }
    case 'func': {
      const name = arg('fName').replace(/^\{(log|lim)\}_/, '$1_').replace(/^(sin|cos|tan|ln|log|lim)(?=_|$)/, '\\$1')
      if (!/^\\(?:sin|cos|tan|ln|log|lim)(?:_|$)/.test(name)) throw new Error('不支持的函数。')
      const operand = arg('e')
      return name + (operand.startsWith('\\left') ? operand : `{${operand}}`)
    }
    case 'rad': {
      const degree = enabled(child(child(el, 'radPr'), 'degHide')) ? '' : arg('deg', true)
      const index = degree.includes(']') ? `{${degree}}` : degree
      return `\\sqrt${index ? `[${index}]` : ''}{${arg('e')}}`
    }
    case 'sSub': case 'sSup': case 'sSubSup': {
      const base = arg('e')
      const sub = el.localName === 'sSup' ? '' : `_{${arg('sub')}}`
      const sup = el.localName === 'sSub' ? '' : `^{${arg('sup')}}`
      return (/^(?:[a-zA-Z0-9]|\\[A-Za-z]+)$/.test(base) ? base : `{${base}}`) + sub + sup
    }
    case 'd': {
      const props = child(el, 'dPr')
      const begin = child(props, 'begChr'), end = child(props, 'endChr')
      const pair = (begin ? attr(begin) : '(') + (end ? attr(end) : ')')
      const fences: Record<string, [string, string]> = {
        '()': ['(', ')'], '[]': ['[', ']'], '{}': ['\\{', '\\}'], '⟨⟩': ['\\langle ', '\\rangle '], '||': ['|', '|'],
      }
      if (!Object.hasOwn(fences, pair)) throw new Error('不支持的括号。')
      return `\\left${fences[pair][0]}${arg('e')}\\right${fences[pair][1]}`
    }
    case 'nary': {
      const props = child(el, 'naryPr')
      const chr = child(props, 'chr')
      const op = chr ? attr(chr) : '∫'
      if (op !== '∑' && op !== '∫') throw new Error('不支持的多元运算符。')
      const sub = enabled(child(props, 'subHide')) ? '' : arg('sub', true)
      const sup = enabled(child(props, 'supHide')) ? '' : arg('sup', true)
      const loc = attr(child(props, 'limLoc'))
      const below = op === '∑' && display
      const limits = loc === 'undOvr' && !below ? '\\limits' : loc === 'subSup' && below ? '\\nolimits' : ''
      return `\\${mathSymbols[op]}${limits}${sub ? `_{${sub}}` : ''}${sup ? `^{${sup}}` : ''}{${arg('e')}}`
    }
    default: throw new Error('不支持的 Word 公式结构。')
  }
}

function formula(el: Element, warnings: Set<string>, display: boolean, preceding = '', ranges?: TextRange[]): string {
  if (el.localName === 'oMathPara') {
    const equations = children(el, 'oMath')
    if (equations.length) {
      let text = ''
      for (const eq of equations) text += formula(eq, warnings, true, preceding + text, ranges)
      return text
    }
  }
  try {
    if ((el.textContent?.length ?? 0) > 8192) throw new Error('Word 公式过长。')
    const expr = mathText(el, display).trim()
    if (!expr || expr.length > 8192) throw new Error('Word 公式为空或过长。')
    warnings.add('Word 公式已转换为可编辑的 LaTeX，字体、间距与布局请对照原件核对。')
    const [left, right] = display ? ['\\[', '\\]'] : preceding.endsWith('$') ? ['\\(', '\\)'] : ['$', '$']
    const from = preceding.length + left.length
    ranges?.push({from, to: from + expr.length, node: el, display})
    return left + expr + right
  } catch {
    warnings.add('部分 Word 公式的结构暂不支持或不完整，正文中已标记并仅摘录文字，完整公式请查看原件。')
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
    const excerpt = text.length > 256 ? `${text.slice(0, 256)}…` : text
    return `【Word 公式请查看原件${excerpt ? `：${escapeTex(excerpt)}` : ''}】`
  }
}

function paragraph(p: Element, warnings: Set<string>): Line {
  let text = ''
  const ranges: TextRange[] = []
  const simple = [...p.children].every(c => c.localName === 'pPr' || c.localName === 'oMath' || c.localName === 'oMathPara' || (c.localName === 'r' &&
    [...c.children].every(x => x.localName === 'rPr' || x.localName === 't')))
  const mathOnly = [...p.children].every(c => c.localName === 'pPr' || c.localName === 'oMath' ||
    (c.localName === 'r' && !c.textContent?.trim()))
  const visit = (el: Element, depth: number) => {
    if (depth > 48) throw new Error('Word 段落嵌套过深。')
    const nested = () => { for (const c of el.children) visit(c, depth + 1) }
    switch (el.localName) {
      case 'r': {
        const props = child(el, 'rPr')
        if (enabled(child(props, 'vanish'))) return
        const styles = [['b', 'textbf'], ['i', 'textit'], ['u', 'underline']]
          .filter(([prop]) => enabled(child(props, prop)))
        for (const [, style] of styles) text += `\\${style}{`
        nested()
        text += '}'.repeat(styles.length)
        return
      }
      case 't': {
        const from = text.length
        text += escapeTex(el.textContent ?? '').replace(/\r?\n/g, '\\\\ ')
        if (simple && from < text.length) ranges.push({ node: el, from, to: text.length })
        return
      }
      case 'br': case 'cr': text += attr(el, 'type') === 'page' ? '\\newpage ' : '\\\\ '; return
      case 'tab': text += '    '; return
      case 'noBreakHyphen': text += '‑'; return
      case 'oMath': case 'oMathPara': {
        text += formula(el, warnings, mathOnly || el.localName === 'oMathPara', text, simple ? ranges : undefined)
        return
      }
      case 'drawing': case 'pict': case 'object': case 'AlternateContent':
        warnings.add('图片、图表、文本框及嵌入对象仅保留在原件中。')
        return
      case 'ins': case 'moveTo': case 'del': case 'moveFrom':
        warnings.add('修订按接受后的正文读取，不在编辑区重现修订历史。')
        if (el.localName === 'ins' || el.localName === 'moveTo') nested()
        return
      case 'hyperlink': case 'fldSimple': case 'fldChar': case 'instrText':
        warnings.add('链接与域只读取可见文字，不访问外部资源。')
        if (el.localName === 'hyperlink' || el.localName === 'fldSimple') nested()
        return
      case 'sdt': case 'sdtContent': case 'smartTag': case 'customXml': nested(); return
    }
  }
  for (const el of p.children) visit(el, 0)
  return { text, ranges }
}

function table(el: Element, warnings: Set<string>): string {
  warnings.add('表格按行列提取；合并单元格、内嵌表格与边框样式请对照原件核对。')
  const rows = children(el, 'tr').map(row => children(row, 'tc').map(cell =>
    children(cell, 'p').map(p => paragraph(p, warnings).text.replaceAll('\\\\ ', ' ')).join(' ')))
  const columns = rows.reduce((n, row) => Math.max(n, row.length), 0)
  if (!columns) return ''
  if (columns > 128 || columns * rows.length > 50000) throw new Error('Word 表格过大。')
  return [`\\begin{tabular}{${'l'.repeat(columns)}}`, ...rows.map(row => {
    while (row.length < columns) row.push('')
    return `${row.join(' & ')} \\\\`
  }), '\\end{tabular}'].join('\n')
}

function wordStyles(parts: Record<string, Uint8Array>) {
  const styles = new Map<string, { name: string; num?: Element; outline: string }>()
  if (parts['word/styles.xml']) {
    for (const el of children(xml(parts['word/styles.xml']).documentElement, 'style')) {
      const props = child(el, 'pPr')
      styles.set(attr(el, 'styleId'), {
        name: attr(child(el, 'name')), num: child(props, 'numPr'), outline: attr(child(props, 'outlineLvl')),
      })
    }
  }
  const numbers = new Map<string, string>()
  const formats = new Map<string, string>()
  if (parts['word/numbering.xml']) {
    const root = xml(parts['word/numbering.xml']).documentElement
    for (const el of children(root, 'num')) numbers.set(attr(el, 'numId'), attr(child(el, 'abstractNumId')))
    for (const el of children(root, 'abstractNum')) {
      for (const level of children(el, 'lvl')) {
        formats.set(`${attr(el, 'abstractNumId')}:${attr(level, 'ilvl')}`, attr(child(level, 'numFmt')))
      }
    }
  }
  return { styles, numbers, formats }
}

export function readWord(data: Uint8Array) {
  const parts = readOffice(data)
  if (!parts['word/document.xml']) throw new Error('未找到 Word 正文，请选择有效的 DOCX 文件。')
  const doc = xml(parts['word/document.xml'])
  const body = child(doc.documentElement, 'body')
  if (!body || doc.documentElement.localName !== 'document') throw new Error('Word 正文结构无效。')
  const warnings = new Set<string>()
  const files = Object.keys(parts)
  if (files.some(file => /^word\/(?:header|footer|comments|footnotes|endnotes).*\.xml$/i.test(file) &&
     xml(parts[file]).getElementsByTagNameNS('*', 't').length)) {
    warnings.add('页眉、页脚、脚注、尾注和批注不合并到正文，请在原件中查看。')
  }
  const active = files.some(file => /(?:vbaProject|activeX\/|embeddings\/|_xmlsignatures\/)/i.test(file) ||
    (file.endsWith('.rels') && [...xml(parts[file]).documentElement.children].some(el =>
      el.getAttribute('TargetMode')?.toLowerCase() === 'external' && !el.getAttribute('Type')?.endsWith('/hyperlink')))) ||
    !!doc.getElementsByTagNameNS('*', 'altChunk').length ||
    [...doc.getElementsByTagNameNS('*', 'instrText')].some(el => /\b(?:DDE(?:AUTO)?|INCLUDETEXT|INCLUDEPICTURE|LINK)\b/i.test(el.textContent ?? ''))
  if (active) warnings.add('文件包含嵌入内容、外部依赖或签名；不执行这些内容，导出时将重建文档。')
  const { styles, numbers, formats } = wordStyles(parts)
  const head: Line[] = [{ text: '\\documentclass{ctexart}' }, { text: '\\usepackage{amsmath}' }]
  const lines: Line[] = []
  let list = ''
  let listId = ''
  function endList() {
    if (list) lines.push({ text: `\\end{${list}}` }, { text: '' })
    list = ''
  }
  function collect(container: Element, depth = 0) {
    if (depth > 48) throw new Error('Word 正文嵌套过深。')
    for (const el of container.children) {
      if (el.localName === 'sdt' || el.localName === 'sdtContent' || el.localName === 'customXml') {
        collect(el, depth + 1)
        continue
      }
      if (el.localName === 'tbl') {
        endList()
        for (const text of table(el, warnings).split('\n')) lines.push({ text })
        lines.push({ text: '' })
        continue
      }
      if (el.localName === 'oMath' || el.localName === 'oMathPara') {
        endList()
        const ranges: TextRange[] = []
        lines.push({text: formula(el, warnings, true, '', ranges), ranges}, { text: '' })
        continue
      }
      if (el.localName !== 'p') continue
      let line = paragraph(el, warnings)
      if (!line.text.trim()) continue
      const props = child(el, 'pPr')
      const id = attr(child(props, 'pStyle'))
      const definition = styles.get(id)
      const style = (definition?.name || id).replace(/\s/g, '').toLowerCase()
      const outline = attr(child(props, 'outlineLvl')) || definition?.outline || ''
      const level = /^(?:heading|标题)([1-9])$/.exec(style)?.[1] || (/^[0-8]$/.test(outline) ? +outline + 1 : 0)
      const num = child(props, 'numPr') ?? definition?.num
      const numId = attr(child(num, 'numId'))
      if (lines.length && enabled(child(props, 'pageBreakBefore'))) {
        endList()
        lines.push({ text: '\\newpage' })
      }
      if (!level && numId && numId !== '0') {
        const index = attr(child(num, 'ilvl')) || '0'
        const format = formats.get(`${numbers.get(numId)}:${index}`)
        const next = format && format !== 'bullet' ? 'enumerate' : 'itemize'
        if (index !== '0') warnings.add('多级列表已展开为单级，编号与缩进请核对。')
        if (list !== next || listId !== numId) {
          endList()
          list = next
          listId = numId
          lines.push({ text: `\\begin{${list}}` })
        }
        lines.push(wrap(line, '\\item '))
        continue
      }
      endList()
      if (!lines.length && (style === 'title' || style === '标题')) {
        head.push(wrap(line, '\\title{', '}'), { text: '\\date{}' })
        lines.push({ text: '\\maketitle' }, { text: '' })
        continue
      }
      if (level) {
        if (+level > 3) warnings.add('三级以下标题已合并到第三级。')
        const command = ['section', 'subsection', 'subsubsection'][Math.min(3, +level) - 1]
        line = wrap(line, `\\${command}{`, '}')
      }
      lines.push(line, { text: '' })
    }
  }
  collect(body)
  endList()
  if (!lines.length) warnings.add('未找到可编辑的 Word 正文，请检查原件是否只有图片或嵌入内容。')
  const all = [...head, { text: '\\begin{document}' }, ...lines, { text: '\\end{document}' }, { text: '' }]
  if (all.reduce((n, row) => n + row.text.length + 1, 0) > 2_000_000) throw new Error('Word 转换后的正文超过 200 万字符，请拆分后导入。')
  return { source: all.map(l => l.text).join('\n'), lines: all, warnings: [...warnings], active, parts, doc }
}

/** Replace at most one known text run or math object per line, preserving all other package parts. */
export async function patchWord(word: ReturnType<typeof readWord>, source: string): Promise<boolean> {
  const lines = source.split('\n')
  if (lines.length !== word.lines.length) return false
  const math: {node: Element; expr: string; display: boolean}[] = []
  for (const [i, line] of word.lines.entries()) {
    const edited = lines[i]
    if (edited === line.text) continue
    let start = 0, end = line.text.length, to = edited.length
    while (start < end && line.text[start] === edited[start]) start++
    while (end > start && to > start && line.text[end - 1] === edited[to - 1]) { end--; to-- }
    const range = line.ranges?.find(r => r.from <= start && r.to >= end)
    if (!range) return false
    const payload = edited.slice(range.from, range.to + edited.length - line.text.length)
    if (range.display !== undefined) {
      if (!payload.trim() || payload.length > 8192 || tokenize(payload).some(t =>
        t.value.startsWith('%') || ['$', '$$', '\\[', '\\]', '\\(', '\\)', '\\begin', '\\end'].includes(t.value))) return false
      math.push({node: range.node, expr: payload, display: range.display})
      continue
    }
    // Only decode escaped words: plainTex on the whole run would strip spaces between styled runs.
    const value = payload.includes('\\') ? payload.replace(/\S+/g, plainTex) : payload
    if (!value || escapeTex(value) !== payload || /[\x00-\x1f]/.test(value)) return false
    range.node.textContent = value
    range.node.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
  }
  if (math.length) {
    const { buildEquations } = await import('./word-writer.ts')
    const replacements = await buildEquations(math)
    if (!replacements || replacements.some((el, i) => el.namespaceURI !== math[i].node.namespaceURI)) return false
    replacements.forEach((el, i) => math[i].node.replaceWith(word.doc.importNode(el, true)))
  }
  word.parts['word/document.xml'] = new TextEncoder().encode(new XMLSerializer().serializeToString(word.doc))
  return true
}
