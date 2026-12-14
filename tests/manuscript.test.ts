import assert from 'node:assert/strict'
import test from 'node:test'
import { Document, Header, HeadingLevel, Packer, Paragraph, TextRun } from 'docx'
import { strToU8, zipSync } from 'fflate'
import { JSDOM } from 'jsdom'
import { parseTex } from '../src/core/tex.ts'
import { importDocx, exportDocx } from '../src/io/manuscript.ts'
import { readOffice, xml } from '../src/io/ooxml.ts'
import { checkFormula, inlineFormulas } from '../src/writer/formula.ts'
import { examples, functions, structures } from '../src/writer/formula-tools.ts'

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

const mathNS = 'http://schemas.openxmlformats.org/officeDocument/2006/math'
function mathFixture(body: string) {
  return zipSync({ 'word/document.xml': strToU8(`<w:document
    xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="${mathNS}">
    <w:body>${body}</w:body></w:document>`) })
}

test('native Word math next to Chinese text is visually editable and round-trips as structured OMML', async () => {
  const original = mathFixture(`
    <w:p><w:r><w:t>测量</w:t></w:r><m:oMath><m:f>
      <m:fPr><m:type m:val="bar"/><m:ctrlPr><w:rPr/></m:ctrlPr></m:fPr>
      <m:num><m:r><m:rPr><m:sty m:val="i"/></m:rPr><w:rPr/><m:t>α</m:t></m:r>
        <m:sSubSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sub><m:r><m:t>i</m:t></m:r></m:sub>
          <m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSubSup></m:num>
      <m:den><m:rad><m:radPr><m:degHide m:val="0"/></m:radPr><m:deg><m:r><m:t>3</m:t></m:r></m:deg>
        <m:e><m:r><m:t>β</m:t></m:r></m:e></m:rad></m:den>
    </m:f></m:oMath><w:r><w:t>的值。</w:t></w:r></w:p>
    <w:p><m:oMathPara><m:oMathParaPr><m:jc m:val="center"/></m:oMathParaPr><m:oMath>
      <m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr>
        <m:e><m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg><m:r><m:t>2</m:t></m:r></m:deg>
          <m:e><m:r><m:t>π</m:t></m:r></m:e></m:rad></m:e></m:d>
    </m:oMath></m:oMathPara></w:p>`)
  const source = (await importDocx(original)).content.source
  const [line, display] = parseTex(source)
  assert.equal(line.kind, 'paragraph')
  assert.equal(line.text, '测量$\\frac{\\alpha x_{i}^{2}}{\\sqrt[3]{\\beta}}$的值。')
  const [inline] = inlineFormulas(line.text)
  assert.equal(checkFormula(line.text.slice(inline.from, inline.to)), '')
  assert.equal(display.kind, 'equation')
  assert.equal(display.text, '\\left[\\sqrt{\\pi}\\right]')
  assert.equal(checkFormula(display.text), '')
  const edited = source.replace('x_{i}^{2}', 'x_{j}^{4}').replace('sqrt[3]', 'sqrt[5]').replace('\\pi', '\\gamma')
  const result = await exportDocx(edited, original)
  assert.deepEqual(result.warnings, [])
  const doc = xml(readOffice(result.data)['word/document.xml'])
  const math = (name: string) => doc.getElementsByTagNameNS(mathNS, name)
  assert.equal(math('oMath').length, 2)
  assert.equal(math('oMathPara')[0].getElementsByTagNameNS(mathNS, 'jc')[0].getAttributeNS(mathNS, 'val'), 'center')
  assert.equal(math('f')[0].getElementsByTagNameNS(mathNS, 'sSubSup').length, 1)
  assert.equal(math('sub')[0].textContent, 'j')
  assert.equal(math('sup')[0].textContent, '4')
  assert.equal(math('deg')[0].textContent, '5')
  assert.equal(math('d')[0].getElementsByTagNameNS(mathNS, 'rad').length, 1)
  assert.equal((await importDocx(result.data)).content.source, edited)
  assert.equal((await importDocx(original)).content.source, source)
  const mixed = await exportDocx(edited.replace('测量', '估计'), original)
  assert.match(mixed.warnings.join(''), /重建/)
  assert.equal(xml(readOffice(mixed.data)['word/document.xml']).getElementsByTagNameNS(mathNS, 'oMath').length, 2)
})

test('sum and integral keep separate limits and grouped operands through native Word export', async () => {
  const expression = String.raw`\sum_{k=1}^{n}{\frac{1}{k^{2}}}+\int_{0}^{\infty}{x\,dx}`
  const result = await exportDocx(`\\[${expression}\\]`)
  assert.deepEqual(result.warnings, [])
  const doc = xml(readOffice(result.data)['word/document.xml'])
  const [sum, integral] = doc.getElementsByTagNameNS(mathNS, 'nary')
  assert.equal(sum.getElementsByTagNameNS(mathNS, 'chr')[0].getAttributeNS(mathNS, 'val'), '∑')
  assert.equal(sum.getElementsByTagNameNS(mathNS, 'limLoc')[0].getAttributeNS(mathNS, 'val'), 'undOvr')
  assert.equal(sum.getElementsByTagNameNS(mathNS, 'sub')[0].textContent, 'k=1')
  assert.equal(sum.getElementsByTagNameNS(mathNS, 'e')[0].firstElementChild?.localName, 'f')
  assert.equal(sum.nextElementSibling?.textContent, '+')
  assert.equal(integral.getElementsByTagNameNS(mathNS, 'sup')[0].textContent, '∞')
  assert.equal(integral.getElementsByTagNameNS(mathNS, 'e')[0].textContent, 'x\u2009dx')
  const [block] = parseTex((await importDocx(result.data)).content.source)
  assert.equal(block.kind, 'equation')
  assert.equal(block.text, expression)
  assert.equal(checkFormula(block.text), '')
})

test('every filled structure, function and example can be exported and reopened as a native equation', async () => {
  const presets = [...structures, ...functions, ...examples]
  const source = presets.map(([, sample, insertion]) => `\\[${(insertion ?? sample).replace(/#[?@0]/g, 'x')}\\]`).join('\n\n')
  const result = await exportDocx(source)
  assert.deepEqual(result.warnings, [])
  const doc = xml(readOffice(result.data)['word/document.xml'])
  assert.equal(doc.getElementsByTagNameNS(mathNS, 'oMath').length, presets.length)
  for (const tag of ['limLow', 'func', 'bar', 'd']) assert.ok(doc.getElementsByTagNameNS(mathNS, tag).length, tag)
  const blocks = parseTex((await importDocx(result.data)).content.source)
  assert.equal(blocks.length, presets.length)
  for (const [i, block] of blocks.entries()) {
    assert.equal(block.kind, 'equation', presets[i][0])
    assert.equal(checkFormula(block.text), '', presets[i][0])
    assert.doesNotMatch(block.text, /\u2061|placeholder/)
  }
})

test('unknown math is marked, never executed or flattened, and unchanged OMML survives nearby text edits', async () => {
  const original = mathFixture(String.raw`<w:p><w:r><w:t>设</w:t></w:r>
    <m:oMath><m:r><m:t>γ</m:t></m:r></m:oMath><m:oMath><m:r><m:t>\input{a}</m:t></m:r></m:oMath>
    <m:oMath><m:m><m:mr><m:e><m:r><m:t>1</m:t></m:r></m:e><m:e><m:r><m:t>2</m:t></m:r></m:e></m:mr></m:m></m:oMath>
    <w:r><w:t>为矩阵。</w:t></w:r></w:p>
    <m:oMathPara><m:oMath><m:f><m:fPr><m:type m:val="noBar"/></m:fPr>
      <m:num><m:r><m:t>n</m:t></m:r></m:num><m:den><m:r><m:t>k</m:t></m:r></m:den>
    </m:f></m:oMath></m:oMathPara>`)
  const {content: {source}, warnings} = await importDocx(original)
  assert.match(warnings.join(''), /不支持.*原件/)
  assert.equal(source.match(/【Word 公式请查看原件/g)?.length, 2)
  assert.doesNotMatch(source, /\\input|\\frac|\$12\$/)
  const [line] = parseTex(source)
  const inline = inlineFormulas(line.text)
  assert.equal(inline.length, 2)
  for (const {from, to} of inline) assert.equal(checkFormula(line.text.slice(from, to)), '')
  const copy = await exportDocx(source, original)
  assert.deepEqual(copy.data, original)
  assert.notEqual(copy.data.buffer, original.buffer)
  const updated = source.replace('为矩阵。', '为方阵。')
  const patched = await exportDocx(updated, original)
  assert.deepEqual(patched.warnings, [])
  const doc = xml(readOffice(patched.data)['word/document.xml'])
  assert.equal(doc.getElementsByTagNameNS(mathNS, 'm').length, 1)
  assert.equal((await importDocx(patched.data)).content.source, updated)
  const binomial = await exportDocx('\\[\\binom{n}{k}\\]')
  assert.match(binomial.warnings.join(''), /公式.*文本保留/)
  assert.match(xml(readOffice(binomial.data)['word/document.xml']).documentElement.textContent!, /\\binom\{n\}\{k\}/)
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
