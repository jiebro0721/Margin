import assert from 'node:assert/strict'
import test from 'node:test'
import { strToU8, zipSync } from 'fflate'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { exportDocx, importDocx } from '../src/io/manuscript.ts'
import { readOffice, xml } from '../src/io/ooxml.ts'
import { readWord, type WordImage } from '../src/io/word-reader.ts'
import { Block, type PaperActions } from '../src/writer/Editable.tsx'
import { Paper } from '../src/writer/Paper.tsx'
import { paginate, structure } from '../src/writer/structure.ts'

const {DOMParser, XMLSerializer} = new JSDOM().window
Object.assign(globalThis, {DOMParser, XMLSerializer})
const doc = 'word/document.xml'
const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const picture = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVQYV2P4/w8AAgMBApWEOuYAAAAASUVORK5CYII='), c => c.charCodeAt(0))
const run = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`
const paragraph = (value: string) => `<w:p>${run(value)}</w:p>`
const item = (value: string, num = 1) => `<w:p><w:pPr><w:numPr><w:numId w:val="${num}"/></w:numPr></w:pPr>${run(value)}</w:p>`
function fixture(body: string) {
  return zipSync({
    [doc]: strToU8(`<w:document xmlns:w="${ns}" xmlns:r="urn:rel" xmlns:a="urn:drawing" xmlns:wp="urn:wp"><w:body>${body}</w:body></w:document>`),
    'word/numbering.xml': strToU8(`<w:numbering xmlns:w="${ns}">
      <w:abstractNum w:abstractNumId="10"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="（%1）"/></w:lvl></w:abstractNum>
      <w:abstractNum w:abstractNumId="20"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="10"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="3"/></w:lvlOverride></w:num>
      <w:num w:numId="2"><w:abstractNumId w:val="20"/></w:num></w:numbering>`),
    'word/_rels/document.xml.rels': strToU8('<Relationships><Relationship Id="local" Type="t/image" Target="media/pixel.png"/></Relationships>'),
    'word/media/pixel.png': picture,
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${ns}">${paragraph('仅在页眉')}</w:hdr>`),
  })
}

const drawing = '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="1905000" cy="952500"/><wp:docPr descr="示意图"/><a:blip r:embed="local"/></wp:inline></w:drawing></w:r></w:p>'
const table = `<w:tbl><w:tblGrid><w:gridCol w:w="900"/><w:gridCol w:w="1200"/><w:gridCol w:w="3900"/></w:tblGrid>
  <w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/><w:shd w:fill="CCEEFF"/></w:tcPr>
    <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>测点 &amp; 位置</w:t></w:r></w:p></w:tc>
    <w:tc><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:t>范围 ~ 90%</w:t><w:br/><w:t>次日 #2</w:t></w:r></w:p></w:tc></w:tr>
  <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:p/></w:tc></w:tr>
  <w:tr><w:tc>${paragraph('北侧')}</w:tc><w:tc>${paragraph('🌳')}</w:tc><w:tc>${paragraph('长说明'.repeat(70))}${paragraph('结束')}</w:tc></w:tr></w:tbl>`

function paper(source: string, images?: WordImage[]) {
  const {lines, slides} = structure(source)
  return new JSDOM(renderToStaticMarkup(createElement(Paper, {source, lines, slides, images, zoom: 1}))).window.document
}
function sameParts(before: Uint8Array, after: Uint8Array) {
  const a = readOffice(before), b = readOffice(after)
  assert.deepEqual(Object.keys(b), Object.keys(a))
  for (const part of Object.keys(a)) if (part !== doc) assert.deepEqual(b[part], a[part], part)
  return xml(b[doc])
}

test('paper shows the grid, original numbering, local pictures and visible text with exact UTF-16 cell offsets', async () => {
  const original = fixture(item('一') + item('[方括号] 仍是文字') + drawing + paragraph('中间') + item('二') + item('项目', 2) + table)
  const {content} = await importDocx(original)
  const {images} = readWord(original)
  const rendered = paper(content.source, images)
  assert.equal(rendered.querySelectorAll('ol>li').length, 3)
  assert.equal(rendered.querySelectorAll('ul>li').length, 1)
  assert.deepEqual([...rendered.querySelectorAll('.item-bullet')].map(n => n.textContent), ['（3）', '（4）', '（5）', '•'])
  assert.ok(rendered.body.textContent!.includes('[方括号] 仍是文字'))
  assert.ok(rendered.body.textContent!.includes('长说明'.repeat(70)))
  const img = rendered.querySelector('img')!
  assert.match(img.src, /^data:image\/png;base64,/)
  assert.deepEqual([img.width, img.height, img.alt], [200, 100, '示意图'])
  assert.equal(img.parentElement!.nextElementSibling?.textContent, '中间')
  const cells = [...rendered.querySelectorAll('td')]
  assert.equal(cells.length, 6)
  assert.deepEqual([cells[0].colSpan, cells[0].rowSpan, cells[0].style.textAlign, cells[1].style.textAlign], [2, 2, 'center', 'right'])
  assert.equal(cells[0].style.backgroundColor, 'rgb(204, 238, 255)')
  assert.equal(cells[0].querySelector('.tex-textbf')?.textContent, '测点 & 位置')
  assert.equal(cells[1].querySelectorAll('br').length, 1)
  assert.equal(cells[1].textContent, '范围 ~ 90%次日 #2')
  assert.equal(rendered.querySelectorAll('.raw-source,.rich-run').length, 0)
  assert.doesNotMatch(rendered.body.textContent!, /\\(?:begin|end|item|text|newline)|margin-|仅在页眉/)
  for (const source of [content.source, content.source.replaceAll('\n', '\r\n')]) {
    const grid = structure(source).lines.find(l => l.table)!.table!
    assert.deepEqual(grid.widths, [0.15, 0.2, 0.65])
    for (const row of grid.rows) for (const cell of row.cells) assert.equal(source.slice(cell.from, cell.to), cell.text)
    const empty = grid.rows[1].cells[0]
    assert.equal(source.slice(empty.from - 3, empty.to + 3), ' &  \\\\')
  }
})

test('cell edits through soft breaks, multiple paragraphs and empty fields patch only the original text nodes across saves', async () => {
  const original = fixture(drawing + table + item('记录'))
  const {source} = readWord(original)
  const next = source.replace('测点', '路口').replace('90\\%', '80\\%').replace('次日', '当日').replace('结束', '末段').replace('\n &  &  \\\\', '\n &  & X\\&Y \\\\')
  const first = await exportDocx(next, original)
  assert.deepEqual(first.warnings, [])
  const body = sameParts(original, first.data)
  assert.equal(body.getElementsByTagNameNS(ns, 'br').length, 1)
  assert.equal(body.getElementsByTagNameNS(ns, 'tc')[3].textContent, 'X&Y')
  assert.equal(body.getElementsByTagNameNS(ns, 'drawing').length, 1)
  assert.equal(body.getElementsByTagNameNS(ns, 'vMerge').length, 2)
  assert.equal((await importDocx(first.data)).content.source, next)
  const second = await exportDocx(next.replace('X\\&Y', '20\\%'), first.data)
  assert.deepEqual(second.warnings, [])
  assert.equal(sameParts(first.data, second.data).getElementsByTagNameNS(ns, 'tc')[3].textContent, '20%')
  assert.equal((await importDocx(original)).content.source, source)
})

test('legacy projections without metadata keep their original picture and table parts when a cell changes', async () => {
  const original = fixture(drawing + table)
  const legacy = readWord(original, true).source
  assert.doesNotMatch(legacy, /margin-/)
  const result = await exportDocx(legacy.replace('北侧', '南侧'), original)
  assert.deepEqual(result.warnings, [])
  const body = sameParts(original, result.data)
  assert.match(body.documentElement.textContent!, /南侧/)
  assert.equal(body.getElementsByTagNameNS(ns, 'drawing').length, 1)
})

test('TeX tables keep grouped cells, merged ranges and list nesting intact in paper and rebuilt DOCX', async () => {
  const source = String.raw`\begin{enumerate}[start=7]
\item 外层
\begin{itemize}\item 内层\end{itemize}
\item 再次
\end{enumerate}
\begin{tabular}{|l|c|r|}
\hline
\multicolumn{2}{c}{\multirow{2}{*}{\textbf{并列}}} & 甲\&乙 \\
\cline{3-3}
\multicolumn{2}{l}{} & $\begin{matrix}a&b\\c&d\end{matrix}$ \\
\hline
甲 & 乙 & 丙 \\
\end{tabular}`
  const rendered = paper(source)
  assert.deepEqual([...rendered.querySelectorAll('.item-bullet')].map(n => n.textContent), ['7.', '•', '8.'])
  const td = rendered.querySelector('td')!
  assert.deepEqual([td.textContent, td.colSpan, td.rowSpan, td.style.textAlign], ['并列', 2, 2, 'center'])
  assert.equal(rendered.querySelectorAll('.paper-table>tbody>tr>td').length, 6)
  assert.ok(rendered.querySelector('.paper-table .katex'))
  const out = await exportDocx(source)
  const body = xml(readOffice(out.data)[doc])
  assert.equal(body.getElementsByTagNameNS(ns, 'vMerge').length, 2)
  assert.equal(body.getElementsByTagNameNS(ns, 'gridSpan').length, 2)
  assert.equal(body.getElementsByTagNameNS(ns, 'numPr').length, 3)
  assert.doesNotMatch(body.documentElement.textContent!, /\\(?:begin|end|multi|cline|hline)/)
  const reopened = paper((await importDocx(out.data)).content.source)
  assert.equal(reopened.querySelector('td')!.rowSpan, 2)
  assert.deepEqual([...reopened.querySelectorAll('.item-bullet')].map(n => n.textContent), ['7.', '•', '8.'])
})

test('nested tables and guarded fallbacks keep visible text without code, including a filled merge continuation', async () => {
  const original = fixture(`<w:tbl><w:sdt><w:sdtContent><w:tr><w:tc>${paragraph('前')}
    <w:tbl><w:tr><w:tc>${paragraph('嵌套甲')}</w:tc><w:tc>${paragraph('嵌套乙')}</w:tc></w:tr></w:tbl>
    ${paragraph('后')}</w:tc></w:tr></w:sdtContent></w:sdt></w:tbl>`)
  const {content, warnings} = await importDocx(original)
  assert.match(warnings.join(''), /内嵌表格/)
  assert.match(paper(content.source).body.textContent!, /前.*嵌套甲.*嵌套乙.*后/)
  const changed = await exportDocx(content.source.replace('嵌套乙', '修改乙'), original)
  assert.deepEqual(changed.warnings, [])
  assert.equal(sameParts(original, changed.data).getElementsByTagNameNS(ns, 'tbl').length, 2)
  const stale = readWord(fixture(table)).source.replace(' &  & ', ' & 新内容 & ')
  assert.match(paper(stale).body.textContent!, /新内容/)
  const unsupported = String.raw`\begin{tabular}{lr}\unknown{保留甲} & \begin{tabular}{ll}内一&内二\end{tabular} \\ 余下 & 保留乙\end{tabular}`
  const text = paper(unsupported).body.textContent!
  assert.match(text, /保留甲[\s\S]*内一[\s\S]*内二[\s\S]*余下[\s\S]*保留乙/)
  assert.doesNotMatch(text, /\\|tabular|unknown/)
  const out = await exportDocx(unsupported)
  assert.match(out.warnings.join(''), /表格/)
  assert.match(xml(readOffice(out.data)[doc]).documentElement.textContent!, /保留甲[\s\S]*内二[\s\S]*保留乙/)
})

test('a forced rebuild retains supported local pictures, native table and list structures', async () => {
  const original = fixture(item('前') + table + drawing)
  const {source} = readWord(original)
  const result = await exportDocx(source.replace('\\end{document}', '新增段落\n\\end{document}'), original)
  assert.match(result.warnings.join(''), /重建/)
  const reopened = readWord(result.data)
  assert.equal(reopened.images.length, 1)
  assert.equal(reopened.doc.getElementsByTagNameNS(ns, 'numPr').length, 1)
  assert.equal(reopened.doc.getElementsByTagNameNS(ns, 'tbl').length, 1)
  assert.equal(reopened.doc.getElementsByTagNameNS(ns, 'vMerge').length, 2)
  assert.match(reopened.source, /新增段落/)
})

test('page fragments never separate a merged row group and keep each source cell exactly once', () => {
  const source = String.raw`\begin{tabular}{cc}1&2\\\multirow{2}{*}{3}&4\\ &5\\6&7\end{tabular}`
  const {lines} = structure(source)
  const pages = paginate(lines, [1400], source, [[550, 300, 300, 250]])
  assert.deepEqual(pages.map(p => p.lines[0].table!.rows.map(r => r.index)), [[0], [1, 2, 3]])
  assert.deepEqual(pages.flatMap(p => p.lines[0].table!.rows.flatMap(r => r.cells.map(cell => source.slice(cell.from, cell.to)))), ['1','2','3','4','5','6','7'])
})

test('editing a paper cell patches only its escaped content, preserving style and adjacent cells', async () => {
  const dom = new JSDOM('<div id="app"></div>')
  const document = dom.window.document
  Object.assign(globalThis, {window: dom.window, document, IS_REACT_ACT_ENVIRONMENT: true})
  const {createRoot} = await import('react-dom/client')
  const root = createRoot(document.getElementById('app')!)
  const original = fixture(table)
  const {source} = readWord(original)
  let changed = ''
  const actions: PaperActions = {
    patch: (a, b, value) => {changed = source.slice(0, a) + value + source.slice(b)},
    inspect() {}, select() {}, equation() {}, reference() {}, enter() {assert.fail()}, move() {assert.fail()},
  }
  try {
    await act(() => root.render(createElement(Block, {line: structure(source).lines[0], actions})))
    const cell = document.querySelector<HTMLElement>('td .tex-textbf [data-run]')!
    assert.equal(cell.textContent, '测点 & 位置')
    assert.equal(document.querySelectorAll('.rich-run,.raw-source').length, 0)
    await act(() => {
      cell.textContent = '甲 & 乙 50% #1'
      cell.dispatchEvent(new dom.window.InputEvent('input', {bubbles: true}))
    })
    assert.equal(changed, source.replace('测点 \\& 位置', '甲 \\& 乙 50\\% \\#1'))
    const result = await exportDocx(changed, original)
    assert.deepEqual(result.warnings, [])
    assert.equal(sameParts(original, result.data).getElementsByTagNameNS(ns, 'b').length, 1)
  } finally {
    await act(() => root.unmount())
    dom.window.close()
    for (const key of ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT']) Reflect.deleteProperty(globalThis, key)
  }
})
