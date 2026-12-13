import assert from 'node:assert/strict'
import test from 'node:test'
import { Document, Header, HeadingLevel, Packer, Paragraph, TextRun } from 'docx'
import { strToU8, zipSync } from 'fflate'
import { JSDOM } from 'jsdom'
import { importDocx, exportDocx } from '../src/io/manuscript.ts'
import { readOffice, xml } from '../src/io/ooxml.ts'

const { DOMParser, XMLSerializer } = new JSDOM().window
Object.assign(globalThis, { DOMParser, XMLSerializer })

async function fixture() {
  const doc = new Document({ sections: [{
    headers: { default: new Header({ children: [new Paragraph('仅在页眉')] }) },
    children: [
      new Paragraph({ text: '研究报告', heading: HeadingLevel.TITLE }),
      new Paragraph({ text: '样本', heading: HeadingLevel.HEADING_1 }),
      new Paragraph({ children: [new TextRun('平均 '), new TextRun({ text: '20%', bold: true, color: '204080' })] }),
      new Paragraph('转义：A&B_# ~^$ {x} \\input{nothing}'),
      new Paragraph({ text: '保留列表', bullet: { level: 0 } }),
    ],
  }] })
  return new Uint8Array(await Packer.toArrayBuffer(doc))
}

test('DOCX imports title, heading, styles, list and literal TeX; unchanged export copies bytes', async () => {
  const original = await fixture()
  const { content, warnings } = await importDocx(original)
  assert.equal(content.kind, 'manuscript')
  assert.ok(content.source.includes('\\title{研究报告}'))
  assert.ok(content.source.includes('\\section{样本}'))
  assert.ok(content.source.includes('平均 \\textbf{20\\%}'))
  assert.ok(content.source.includes('\\begin{itemize}\n\\item 保留列表'))
  assert.ok(content.source.includes('A\\&B\\_\\# \\textasciitilde{}\\textasciicircum{}\\$ \\{x\\} \\textbackslash{}input\\{nothing\\}'))
  assert.ok(!content.source.includes('仅在页眉'))
  assert.match(warnings.join(''), /页眉/)
  const copy = await exportDocx(content.source, original)
  assert.deepEqual(copy.data, original)
  assert.notEqual(copy.data.buffer, original.buffer)
  assert.deepEqual(copy.warnings, [])
})

test('text-only edit updates one styled run and leaves all non-body package parts intact', async () => {
  const original = await fixture()
  const source = (await importDocx(original)).content.source.replace('20\\%', '33\\%').replace('样本', '样本 X')
  const edited = await exportDocx(source, original)
  assert.deepEqual(edited.warnings, [])
  const before = readOffice(original), after = readOffice(edited.data)
  for (const path of Object.keys(before)) {
    if (path !== 'word/document.xml') assert.deepEqual(after[path], before[path], path)
  }
  const body = xml(after['word/document.xml'])
  assert.ok([...body.getElementsByTagNameNS('*', 'color')].some(el => el.getAttribute('w:val') === '204080'))
  assert.equal((await importDocx(edited.data)).content.source, source)
  assert.ok((await importDocx(original)).content.source.includes('20\\%'))
  const prefix = source.replace('平均 ', '中位数  ')
  const revised = await exportDocx(prefix, edited.data)
  assert.deepEqual(revised.warnings, [])
  assert.equal((await importDocx(revised.data)).content.source, prefix)
})

test('structural changes force a warned rebuild, including editable lists, tables and Office math', async () => {
  const original = await fixture()
  const extra = String.raw`\begin{enumerate}
\item 第一项
\item 第二项
\end{enumerate}

\begin{tabular}{lc}
实验组 & A\&B \\
对照组 & \textit{25} \\
\end{tabular}

\newpage
\[\frac{1}{x^2} + \sqrt{n}\]

测量 $x_i$ 的\textbf{\underline{平均值}}。

\end{document}`
  const source = (await importDocx(original)).content.source.replace('\\end{document}', extra)
  const out = await exportDocx(source, original)
  assert.match(out.warnings.join(''), /重建.*原件未改动/)
  const body = xml(readOffice(out.data)['word/document.xml'])
  for (const tag of ['tbl', 'f', 'sSup', 'sSub', 'rad', 'br', 'u', 'i', 'b']) {
    assert.ok(body.getElementsByTagNameNS('*', tag).length, `missing ${tag}: ${out.warnings}`)
  }
  assert.equal(body.getElementsByTagNameNS('*', 'tc').length, 4)
  const { content } = await importDocx(out.data)
  assert.ok(content.source.includes('\\begin{enumerate}\n\\item 第一项\n\\item 第二项'))
  assert.ok(content.source.includes('实验组 & A\\&B'))
  assert.ok(content.source.includes('\\newpage'))
  assert.ok(content.source.includes('\\sqrt{n}'))
  assert.ok(content.source.includes('\\textbf{\\underline{平均值}}'))
})

test('localized paragraph styles inherit numbering and heading levels from styles.xml', async () => {
  const fixture = zipSync({
    'word/document.xml': strToU8('<w:document xmlns:w="urn:w"><w:body><w:p><w:pPr><w:pStyle w:val="3"/></w:pPr><w:r><w:t>方法</w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="5"/></w:pPr><w:r><w:t>测量</w:t></w:r></w:p></w:body></w:document>'),
    'word/styles.xml': strToU8('<w:styles xmlns:w="urn:w"><w:style w:styleId="3"><w:name w:val="方法名"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style><w:style w:styleId="5"><w:pPr><w:numPr><w:numId w:val="7"/></w:numPr></w:pPr></w:style></w:styles>'),
    'word/numbering.xml': strToU8('<w:numbering xmlns:w="urn:w"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="7"><w:abstractNumId w:val="1"/></w:num></w:numbering>'),
  })
  const { content } = await importDocx(fixture)
  assert.ok(content.source.includes('\\subsection{方法}'))
  assert.ok(content.source.includes('\\begin{enumerate}\n\\item 测量'))
})

test('unknown environments and unsupported math remain readable, never expanded', async () => {
  const result = await exportDocx('\\begin{mystery}\\input{other.tex}\\end{mystery}\n\n\\[\\unknown{7}\\]')
  assert.match(result.warnings.join(''), /源码/)
  assert.match(result.warnings.join(''), /公式/)
  const text = xml(readOffice(result.data)['word/document.xml']).documentElement.textContent!
  assert.ok(text.includes('\\input{other.tex}'))
  assert.ok(text.includes('\\unknown{7}'))
})

test('a document with active content never uses the original package as its export', async () => {
  const active = zipSync({ ...readOffice(await fixture()), 'word/vbaProject.bin': new Uint8Array([1, 2]) })
  const result = await importDocx(active)
  assert.match(result.warnings.join(''), /重建/)
  const exported = await exportDocx(result.content.source, active)
  assert.match(exported.warnings.join(''), /重建/)
  assert.equal(readOffice(exported.data)['word/vbaProject.bin'], undefined)
})

test('Office input rejects path traversal, inflated archives, invalid XML and entity declarations', async () => {
  for (const name of ['../../other.xml', 'a/../file', '/absolute.xml', 'C:\\a.xml', 'folder\\evil']) {
    assert.throws(() => readOffice(zipSync({ [name]: strToU8('x') })), /路径/)
  }
  assert.throws(() => readOffice(zipSync({ large: new Uint8Array(2 ** 21) })), /安全上限/)
  assert.throws(() => xml(strToU8('<a></b>')), /格式/)
  assert.throws(() => xml(strToU8('<!DOCTYPE a [<!ENTITY env SYSTEM "file:///no">]><a>&env;</a>')), /DTD/)
  await assert.rejects(importDocx(zipSync({ 'ppt/presentation.xml': strToU8('<presentation/>') })), /Word 正文/)
})
