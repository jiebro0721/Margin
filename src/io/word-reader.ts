import { escapeTex, plainTex } from '../core/tex.ts'
import { readOffice, xml } from './ooxml.ts'

interface TextRange { from: number; to: number; node: Element }
interface Line { text: string; ranges?: TextRange[] }

const children = (node: Element, name: string) => [...node.children].filter(el => el.localName === name)
const child = (node: Element | undefined, name: string) => node && [...node.children].find(el => el.localName === name)
const attr = (el: Element | undefined, name = 'val') => el?.getAttributeNS(el.namespaceURI, name) ?? el?.getAttribute(name) ?? ''
const enabled = (el: Element | undefined) => el && !/^(?:0|off|none|false)$/i.test(attr(el))

function wrap(line: Line, before: string, after = ''): Line {
  return {
    text: before + line.text + after,
    ranges: line.ranges?.map(({ from, to, node }) => ({ from: from + before.length, to: to + before.length, node })),
  }
}

// OMML stores the operands separately; do not concatenate a fraction into e.g. “12”.
function mathText(el: Element, depth = 0): string {
  if (depth > 48) throw new Error('Word 公式嵌套过深。')
  const arg = (name: string) => {
    const node = child(el, name)
    return node ? mathText(node, depth + 1) : ''
  }
  switch (el.localName) {
    case 't': return escapeTex(el.textContent ?? '')
    case 'f': return `\\frac{${arg('num')}}{${arg('den')}}`
    case 'rad': {
      const degree = arg('deg')
      return `\\sqrt${degree ? `[${degree}]` : ''}{${arg('e')}}`
    }
    case 'sSub': return `{${arg('e')}}_{${arg('sub')}}`
    case 'sSup': return `{${arg('e')}}^{${arg('sup')}}`
    case 'sSubSup': return `{${arg('e')}}_{${arg('sub')}}^{${arg('sup')}}`
    case 'd': return `(${arg('e')})`
    default: return [...el.children].map(c => mathText(c, depth + 1)).join('')
  }
}

function paragraph(p: Element, warnings: Set<string>): Line {
  let text = ''
  const ranges: TextRange[] = []
  const simple = [...p.children].every(c => c.localName === 'pPr' || (c.localName === 'r' &&
    [...c.children].every(x => x.localName === 'rPr' || x.localName === 't')))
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
        const expr = mathText(el)
        const display = el.localName === 'oMathPara' || (el.parentElement === p && !child(p, 'r'))
        text += display ? `\\[${expr}\\]` : `$${expr}$`
        warnings.add('Word 公式已转换为可读的 LaTeX，复杂运算符和布局请对照原件核对。')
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

/** Only change a single, uniquely delimited text run per changed line. Never guess at a structural edit. */
export function patchWord(word: ReturnType<typeof readWord>, source: string): boolean {
  const lines = source.split('\n')
  if (lines.length !== word.lines.length) return false
  for (const [i, line] of word.lines.entries()) {
    const edited = lines[i]
    if (edited === line.text) continue
    let start = 0, end = line.text.length, to = edited.length
    while (start < end && line.text[start] === edited[start]) start++
    while (end > start && to > start && line.text[end - 1] === edited[to - 1]) { end--; to-- }
    const range = line.ranges?.find(r => r.from <= start && r.to >= end)
    if (!range) return false
    const payload = edited.slice(range.from, range.to + edited.length - line.text.length)
    // Only decode escaped words: plainTex on the whole run would strip spaces between styled runs.
    const value = payload.includes('\\') ? payload.replace(/\S+/g, plainTex) : payload
    if (!value || escapeTex(value) !== payload || /[\x00-\x1f]/.test(value)) return false
    range.node.textContent = value
    range.node.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
  }
  word.parts['word/document.xml'] = new TextEncoder().encode(new XMLSerializer().serializeToString(word.doc))
  return true
}
