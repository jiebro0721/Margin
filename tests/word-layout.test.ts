import assert from 'node:assert/strict'
import test from 'node:test'
import { strToU8, zipSync } from 'fflate'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { exportDocx, importDocx } from '../src/io/manuscript.ts'
import { readOffice, xml } from '../src/io/ooxml.ts'
import { paginateWord, readWordLayout, type WordBlock } from '../src/io/word-layout.ts'
import { patchWord, readWord } from '../src/io/word-reader.ts'
import { WordPreview } from '../src/word/WordPreview.tsx'

const {DOMParser, XMLSerializer} = new JSDOM().window
Object.assign(globalThis, {DOMParser, XMLSerializer})
const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const declarations = `xmlns:w="${ns}" xmlns:r="urn:rel" xmlns:a="urn:drawing" xmlns:wp="urn:wp" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"`
const doc = 'word/document.xml'
const image = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVQYV2P4/w8AAgMBApWEOuYAAAAASUVORK5CYII='), c => c.charCodeAt(0))
const fixture = (body: string, files: Record<string, string | Uint8Array> = {}) => zipSync({
  [doc]: strToU8(`<w:document ${declarations}><w:body>${body}</w:body></w:document>`),
  ...Object.fromEntries(Object.entries(files).map(([key, bytes]) => [key, typeof bytes === 'string' ? strToU8(bytes) : bytes])),
})
const run = (text: string, props = '') => `<w:r>${props && `<w:rPr>${props}</w:rPr>`}<w:t>${text}</w:t></w:r>`
const p = (text: string) => `<w:p>${run(text)}</w:p>`
const text = (b: WordBlock[]) => b.flatMap(b => b.kind === 'paragraph' ? b.runs.flatMap(r => r.kind === 'text' ? r.text : []) : []).join('')
const paper = '<w:pgSz w:w="12000" w:h="15000"/><w:pgMar w:left="1500" w:right="1200" w:top="1350" w:bottom="900" w:header="450" w:footer="600"/>'
const draw = (id: string) => `<w:r><w:drawing><wp:inline><wp:extent cx="1905000" cy="952500"/><wp:docPr descr="插图"/><a:blip r:embed="${id}"/></wp:inline></w:drawing></w:r>`
const preview = (data: Uint8Array) => renderToStaticMarkup(createElement(WordPreview, {data}))

test('Word layout resolves defaults, local styles, character overrides and lengths in CSS pixels', async () => {
  const bytes = fixture(`<w:p><w:pPr><w:pStyle w:val="derived"/><w:ind w:hanging="360"/></w:pPr>
    ${run('标本', '<w:rStyle w:val="emphasis"/><w:b w:val="0"/><w:u w:val="single"/>')}
    ${run('隐藏', '<w:vanish/>')}<w:del>${run('删除')}</w:del><w:ins>${run('B')}</w:ins></w:p>`, {
    'word/styles.xml': `<w:styles ${declarations}>
      <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Georgia" w:eastAsia="宋体"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:styleId="base"><w:pPr><w:jc w:val="right"/><w:ind w:left="720"/><w:outlineLvl w:val="1"/>
        <w:spacing w:before="120" w:after="240" w:line="360" w:lineRule="exact"/></w:pPr><w:rPr><w:b/></w:rPr></w:style>
      <w:style w:styleId="derived"><w:basedOn w:val="base"/><w:pPr><w:jc w:val="center"/></w:pPr></w:style>
      <w:style w:styleId="emphasis"><w:rPr><w:i/><w:color w:val="13579B"/></w:rPr></w:style>
    </w:styles>`,
  })
  const {blocks} = readWordLayout(bytes).sections[0]
  const b = blocks[0]
  assert.equal(b.kind, 'paragraph')
  assert.equal(text(blocks), '标本B')
  assert.deepEqual([b.align, b.left, b.firstLine, b.before, b.after, b.lineHeight], ['center', 48, -24, 8, 16, '24px'])
  const r = b.runs[0]
  assert.equal(r.kind, 'text')
  assert.deepEqual(r.font, {latin: 'Georgia', eastAsia: '宋体', size: 16, bold: false, italic: true, underline: true, color: '#13579B'})
  assert.equal(b.font.bold, true)
  assert.match((await importDocx(bytes)).content.source, /\\subsection\{/)
})

test('section-ending paragraph uses preceding paper, first/even stories and part-scoped image relationships', () => {
  const bytes = fixture(`<w:p><w:pPr><w:sectPr>${paper}<w:titlePg/>
      <w:headerReference w:type="first" r:id="h1"/><w:headerReference w:type="default" r:id="h2"/>
      <w:headerReference w:type="even" r:id="h3"/><w:footerReference w:type="default" r:id="f"/>
    </w:sectPr></w:pPr><w:r><w:t>一</w:t><w:br w:type="page"/><w:lastRenderedPageBreak/><w:t>二</w:t></w:r></w:p>
    ${p('三')}<w:sectPr><w:pgSz w:w="16800" w:h="12000" w:orient="landscape"/><w:pgMar w:left="900"/></w:sectPr>`, {
    'word/settings.xml': `<w:settings ${declarations}><w:evenAndOddHeaders/></w:settings>`,
    'word/_rels/document.xml.rels': `<Relationships>
      <Relationship Id="h1" Type="t/header" Target="headers/first.xml"/><Relationship Id="h2" Type="t/header" Target="header2.xml"/>
      <Relationship Id="h3" Type="t/header" Target="header3.xml"/><Relationship Id="f" Type="t/footer" Target="/word/footer.xml"/>
    </Relationships>`,
    'word/headers/first.xml': `<w:hdr ${declarations}><w:p>${run('封面')}${draw('h2')}</w:p></w:hdr>`,
    'word/headers/_rels/first.xml.rels': '<Relationships><Relationship Id="h2" Type="t/image" Target="../media/icon.png"/></Relationships>',
    'word/media/icon.png': image,
    'word/header2.xml': `<w:hdr ${declarations}>${p('默认')}</w:hdr>`,
    'word/header3.xml': `<w:hdr ${declarations}>${p('偶数')}</w:hdr>`,
    'word/footer.xml': `<w:ftr ${declarations}>${p('页脚')}</w:ftr>`,
  })
  const layout = readWordLayout(bytes), pages = paginateWord(layout)
  assert.equal(layout.sections.length, 2)
  assert.deepEqual(pages.map(p => [p.section.width, p.section.height, text(p.header), text(p.blocks), text(p.footer)]), [
    [800, 1000, '封面', '一', ''], [800, 1000, '偶数', '二', ''], [1120, 800, '默认', '三', '页脚'],
  ])
  assert.deepEqual(pages[0].section.margins, {top: 90, bottom: 60, left: 100, right: 80, header: 30, footer: 40})
  const header = pages[0].header[0]
  assert.equal(header.kind, 'paragraph')
  const pic = header.runs[1]
  assert.equal(pic.kind, 'image')
  assert.equal(pic.width, 200)
  assert.equal(pic.height, 100)
  assert.match(pic.src, /^data:image\/png;base64,/)
  assert.match(preview(bytes), /原件下一页/)
})

test('pagination prefers saved and hard breaks and measures only absent automatic boundaries', () => {
  const layout = readWordLayout(fixture(`${p('一')}${p('二')}<w:p><w:pPr><w:pageBreakBefore/></w:pPr>${run('三')}</w:p><w:sectPr>${paper}</w:sectPr>`))
  const heights = new Map(layout.sections[0].blocks.map(block => [block, 500]))
  assert.deepEqual(paginateWord(layout).map(p => p.origin), ['section', 'before'])
  assert.deepEqual(paginateWord(layout, heights).map(p => p.origin), ['section', 'measured', 'before'])
  const saved = readWordLayout(fixture(`${p('一')}${p('二')}<w:p><w:r><w:lastRenderedPageBreak/><w:t>三</w:t></w:r></w:p>`))
  assert.deepEqual(paginateWord(saved, new Map(saved.sections[0].blocks.map(block => [block, 800]))).map(p => p.origin), ['section', 'rendered'])
})

test('read-only preview emits only local raster data and inert text, never relationships, field code, SVG or raw markup', () => {
  const data = fixture(`<w:p>${draw('remote')}${draw('svg')}${draw('png')}${draw('bad')}
    <w:hyperlink r:id="link">${run('&lt;script&gt;unsafe()&lt;/script&gt;', '<w:rFonts w:ascii="url(https://bad)"/>')}</w:hyperlink>
    <w:fldSimple w:instr="INCLUDETEXT secret">${run('本地缓存')}</w:fldSimple>
    <m:oMath><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>x</m:t></m:r></m:den></m:f></m:oMath>
    <w:object><w:t>对象内部</w:t></w:object></w:p>`, {
    'word/_rels/document.xml.rels': `<Relationships>
      <Relationship Id="remote" Type="t/image" TargetMode="External" Target="media/local.png"/>
      <Relationship Id="svg" Type="t/image" Target="media/fake.png"/>
      <Relationship Id="png" Type="t/image" Target="media/local.png"/>
      <Relationship Id="bad" Type="t/image" Target="https://bad"/>
      <Relationship Id="link" Type="t/hyperlink" Target="https://bad" TargetMode="External"/>
    </Relationships>`,
    'word/media/local.png': image,
    'word/media/fake.png': '<svg onload="alert()"/>',
  })
  const html = preview(data)
  assert.match(html, /只读近似排版/)
  assert.match(html, /放大原件/)
  assert.match(html, /本地缓存/)
  assert.match(html, /katex/)
  assert.match(html, /&lt;script&gt;/)
  assert.doesNotMatch(html, /<script|<a\b|<iframe|<object|onload=|https:\/\/bad|对象内部|INCLUDETEXT|secret/)
  const rendered = new JSDOM(html).window.document
  assert.equal(rendered.querySelectorAll('article img').length, 1)
  assert.match(rendered.querySelector('img')!.src, /^data:image\/png;/)
  assert.match(preview(fixture('<w:p/>', {'word/styles.xml': '<!DOCTYPE s><s/>'})), /DTD/)
})

function sameParts(before: Uint8Array, after: Uint8Array) {
  const parts = readOffice(before), updated = readOffice(after)
  assert.deepEqual(Object.keys(updated), Object.keys(parts))
  for (const [key, bytes] of Object.entries(parts)) if (key !== doc) assert.deepEqual(updated[key], bytes, key)
  return xml(updated[doc])
}

test('merged grid positions map back to their original cells, including escaped separators and empty cells', async () => {
  const original = fixture(`<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/></w:tblPr>
    <w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="2250"/><w:gridCol w:w="3000"/></w:tblGrid>
    <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/><w:shd w:fill="FFBB99"/></w:tcPr>${p('组别')}</w:tc>
      <w:tc><w:p>${run('A&amp;B', '<w:b/>')}</w:p></w:tc></w:tr>
    <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:p/></w:tc></w:tr>
    </w:tbl><w:sectPr>${paper}</w:sectPr>`, {'word/media/icon.png': image, 'word/comments.xml': `<w:comments ${declarations}/>`})
  const table = readWordLayout(original).sections[0].blocks[0]
  assert.equal(table.kind, 'table')
  assert.deepEqual(table.grid, [100, 150, 200])
  assert.equal(table.rows[1].cells.length, 1)
  const cell = table.rows[0].cells[0]
  assert.deepEqual([cell.rowSpan, cell.colSpan, cell.fill], [2, 2, '#FFBB99'])
  const rendered = new JSDOM(preview(original)).window.document.querySelector('td')!
  assert.equal(rendered.colSpan, 2)
  assert.equal(rendered.rowSpan, 2)
  const source = (await importDocx(original)).content.source
  assert.ok(source.includes('组别 &  & \\textbf{A\\&B}'))
  const edited = source.replace('组别', '分组').replace('A\\&B', '甲\\&乙').replace('\n &  &  \\\\', '\n &  & 20\\% \\\\')
  assert.ok(edited.includes('20\\%'))
  const result = await exportDocx(edited, original)
  assert.deepEqual(result.warnings, [])
  const body = sameParts(original, result.data)
  assert.equal(body.getElementsByTagNameNS(ns, 'vMerge').length, 2)
  assert.equal(body.getElementsByTagNameNS(ns, 'tc')[3].textContent, '20%')
  assert.equal((await importDocx(result.data)).content.source, edited)
  const cleared = edited.replace('\\textbf{甲\\&乙}', '')
  const empty = await exportDocx(cleared, result.data)
  assert.deepEqual(empty.warnings, [])
  assert.equal((await importDocx(empty.data)).content.source, cleared)
  assert.equal(sameParts(result.data, empty.data).getElementsByTagNameNS(ns, 'b').length, 1)
  const stale = await exportDocx(edited.replace('分组 &  &', '分组 & 多余 &'), original)
  assert.match(stale.warnings.join(''), /重建/)
})

test('multiple formatted runs and local style splits keep untouched XML, color, image and header', async () => {
  const original = fixture(`<w:p><w:pPr><w:jc w:val="right"/></w:pPr>
    ${run('甲 ', '<w:color w:val="112233"/>')}${run('12%', '<w:b/><w:sz w:val="32"/>')}${run(' 乙', '<w:i/>')}</w:p>
    <w:p><w:bookmarkStart w:id="6" w:name="example"/>${run('前后文字😄', '<w:rFonts w:eastAsia="微软雅黑"/><w:color w:val="AB1234"/>')}<w:bookmarkEnd w:id="6"/></w:p>
    <w:p>${draw('pic')}${run('配图说明')}</w:p>${p('不动')}`, {
    'word/header1.xml': `<w:hdr ${declarations}>${p('页眉')}</w:hdr>`,
    'word/_rels/document.xml.rels': '<Relationships><Relationship Id="pic" Type="t/image" Target="media/a.png"/></Relationships>',
    'word/media/a.png': image,
  })
  const source = (await importDocx(original)).content.source
  const edited = source.replace('甲 ', '数值  ').replace('12\\%', '37\\%').replace(' 乙', '  结束')
    .replace('前后文字😄', '前\\textbf{\\underline{后文}}字😄').replace('配图说明', '图示')
  const result = await exportDocx(edited, original)
  assert.deepEqual(result.warnings, [])
  const body = sameParts(original, result.data)
  assert.equal(body.getElementsByTagNameNS(ns, 'b').length, 2)
  assert.equal(body.getElementsByTagNameNS(ns, 'u').length, 1)
  assert.equal(body.getElementsByTagNameNS(ns, 'rFonts').length, 3)
  assert.equal(body.getElementsByTagNameNS(ns, 'drawing').length, 1)
  assert.equal(body.getElementsByTagNameNS(ns, 'bookmarkStart')[0].nextElementSibling?.textContent, '前')
  assert.equal(body.getElementsByTagNameNS(ns, 'bookmarkEnd')[0].previousElementSibling?.textContent, '字😄')
  assert.equal(body.getElementsByTagNameNS(ns, 'jc')[0].getAttributeNS(ns, 'val'), 'right')
  assert.equal(body.getElementsByTagNameNS(ns, 'p')[3].isEqualNode(xml(readOffice(original)[doc]).getElementsByTagNameNS(ns, 'p')[3]), true)
  assert.equal((await importDocx(result.data)).content.source, edited)
  const cleared = edited.replace('\\textbf{\\underline{后文}}', '后文').replace('\\textbf{37\\%}', '\\textit{37\\%}')
  const second = await exportDocx(cleared, result.data)
  assert.deepEqual(second.warnings, [])
  assert.equal((await importDocx(second.data)).content.source, cleared)
  assert.equal((await importDocx(original)).content.source, source)
})

test('adjacent differently colored runs keep unique text anchors, ambiguous or unknown changes abort atomically', async () => {
  const data = fixture(`<w:p>${run('样本 1 项，', '<w:color w:val="CC3366"/>')}${run('人数 23', '<w:color w:val="226699"/>')}</w:p>${p('尾句')}`)
  const word = readWord(data)
  const revised = word.source.replace('1 项', '100 项').replace('23', '300')
  const edited = await exportDocx(revised, data)
  assert.deepEqual(edited.warnings, [])
  const body = sameParts(data, edited.data)
  assert.deepEqual([...body.getElementsByTagNameNS(ns, 't')].map(node => node.textContent), ['样本 100 项，', '人数 300', '尾句'])
  const before = new XMLSerializer().serializeToString(word.doc)
  assert.equal(await patchWord(word, revised.replace('尾句', '\\input{unknown}')), false)
  assert.equal(new XMLSerializer().serializeToString(word.doc), before)
  assert.equal(await patchWord(word, word.source.replace('样本 1 项，人数 23', '重写全部')), false)
  assert.deepEqual(word.parts[doc], readOffice(data)[doc])
})

test('linked field instructions in simple fields and split header fields force a warned rebuild', async () => {
  const first = fixture(`<w:p><w:fldSimple w:instr="INCLUDETEXT external">${run('保存值')}</w:fldSimple></w:p>`)
  const second = fixture(p('正文'), {'word/header1.xml': `<w:hdr ${declarations}><w:p>
    <w:r><w:instrText> INCLUDE</w:instrText></w:r><w:r><w:instrText>PICTURE external</w:instrText></w:r>
  </w:p></w:hdr>`})
  for (const data of [first, second]) {
    const original = readWord(data)
    assert.equal(original.active, true)
    const result = await exportDocx(original.source, data)
    assert.match(result.warnings.join(''), /重建/)
    assert.equal(readOffice(result.data)['word/header1.xml'], undefined)
    assert.doesNotMatch(new TextDecoder().decode(readOffice(result.data)[doc]), /INCLUDETEXT/)
  }
})

test('preview controls fit a narrow pane, move across a wrapped body page break and reset on data change', async () => {
  const dom = new JSDOM('<div id="root"></div>')
  const document = dom.window.document
  const data = fixture(`<w:sdt><w:sdtContent><w:p><w:r><w:t>上页</w:t><w:br w:type="page"/><w:t>下页</w:t></w:r></w:p></w:sdtContent></w:sdt>
    <w:sectPr>${paper}</w:sectPr>`)
  Object.defineProperty(dom.window.HTMLElement.prototype, 'clientWidth', {get: () => 264})
  Object.assign(globalThis, {window: dom.window, document, IS_REACT_ACT_ENVIRONMENT: true})
  const {createRoot} = await import('react-dom/client')
  const root = createRoot(document.getElementById('root')!)
  const sheet = () => document.querySelector('article')!
  const click = async (name: string) => act(() => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!.click())
  try {
    await act(() => root.render(createElement(WordPreview, {data})))
    assert.equal(sheet().textContent, '上页')
    assert.equal(Number(sheet().style.zoom), 0.3)
    await click('放大原件')
    assert.ok(Number(sheet().style.zoom) > 0.3)
    await click('原件下一页')
    assert.equal(sheet().textContent, '下页')
    await click('适应宽度')
    assert.equal(Number(sheet().style.zoom), 0.3)
    await act(() => root.render(createElement(WordPreview, {data: fixture(p('新文件'))})))
    assert.equal(sheet().textContent, '新文件')
  } finally {
    await act(() => root.unmount())
    dom.window.close()
    for (const key of ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT']) Reflect.deleteProperty(globalThis, key)
  }
})
