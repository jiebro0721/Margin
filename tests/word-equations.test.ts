import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { strFromU8, strToU8, zipSync } from 'fflate'
import { JSDOM } from 'jsdom'
import { equationIndex } from '../src/core/equations.ts'
import { parseTex } from '../src/core/tex.ts'
import { exportDocx, importDocx } from '../src/io/manuscript.ts'
import { readOffice, xml } from '../src/io/ooxml.ts'

const { DOMParser, XMLSerializer } = new JSDOM().window
Object.assign(globalThis, {DOMParser, XMLSerializer})
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const math = 'http://schemas.openxmlformats.org/officeDocument/2006/math'
const documentXml = (bytes: Uint8Array) => xml(readOffice(bytes)['word/document.xml'])
const index = (source: string) => equationIndex(source, parseTex(source))
const fixture = (body: string) => zipSync({'word/document.xml': strToU8(
  `<w:document xmlns:w="${word}" xmlns:m="${math}"><w:body>${body}</w:body></w:document>`)})

test('numbered displays use page-relative tabs, bookmarked SEQ fields and cached forward references', async () => {
  const source = String.raw`见\eqref{eq:能量-1}、\ref{eq:second}与\eqref*{eq:third}。
\begin{equation}E=mc^2\label{eq:能量-1}\end{equation}
\begin{equation}y=2\tag{A.2}\label{eq:second}\end{equation}
\begin{equation}z=3\tag*{B-3}\label{eq:third}\end{equation}
\begin{equation}z=4\notag\end{equation}
\begin{equation}\frac{x}{y}=5\end{equation}`
  const out = await exportDocx(source)
  assert.deepEqual(out.warnings, [])
  const doc = documentXml(out.data)
  const elements = (name: string) => [...doc.getElementsByTagNameNS(word, name)]
  const marks = elements('bookmarkStart').map(el => el.getAttribute('w:name'))
  assert.equal(marks.length, 4)
  assert.equal(new Set(marks).size, marks.length)
  assert.ok(marks.every(name => /^[A-Za-z]\w{0,39}$/.test(name!)))
  assert.deepEqual(elements('bookmarkStart').map(el => el.getAttribute('w:id')), elements('bookmarkEnd').map(el => el.getAttribute('w:id')))
  const fields = elements('fldSimple')
  assert.deepEqual(fields.map(el => el.getAttribute('w:instr')), [
    `REF ${marks[0]} \\h`, `REF ${marks[1]} \\h`, `REF ${marks[2]}`, 'SEQ Equation \\* ARABIC', 'SEQ Equation \\* ARABIC',
  ])
  assert.deepEqual(fields.map(el => el.textContent), ['1', 'A.2', 'B-3', '1', '2'])
  assert.equal(elements('p')[0].textContent, '见(1)、A.2与(B-3)。')
  assert.equal(doc.getElementsByTagNameNS(math, 'oMath').length, 5)
  assert.equal(elements('tabs').length, 4)
  const width = Number(elements('pgSz')[0].getAttribute('w:w')) - Number(elements('pgMar')[0].getAttribute('w:left')) - Number(elements('pgMar')[0].getAttribute('w:right'))
  for (const tabs of elements('tabs')) {
    assert.deepEqual([...tabs.children].map(el => el.getAttribute('w:val')), ['center', 'right'])
    assert.deepEqual([...tabs.children].map(el => Number(el.getAttribute('w:pos'))), [Math.round(width / 2), width])
    assert.equal(tabs.parentElement!.parentElement!.getElementsByTagNameNS(word, 'tab').length, 4)
  }
  const reopened = (await importDocx(out.data)).content.source
  assert.ok(reopened.includes(source.split('\n')[0]))
  assert.deepEqual(index(reopened).entries.map(e => [e.mode, e.number, e.label]), index(source).entries.map(e => [e.mode, e.number, e.label]))
  assert.deepEqual((await exportDocx(reopened, out.data)).data, out.data)
  const edited = reopened.replace('见', '参见').replace('mc^{2}', 'mc^{3}')
  const patched = await exportDocx(edited, out.data)
  assert.deepEqual(patched.warnings, [])
  assert.equal((await importDocx(patched.data)).content.source, edited)
  const after = readOffice(patched.data)
  for (const [path, bytes] of Object.entries(readOffice(out.data))) {
    if (path !== 'word/document.xml') assert.deepEqual(after[path], bytes, path)
  }
})

test('section numbering restarts and stays automatic on reopen', async () => {
  const source = String.raw`\documentclass{ctexart}
\usepackage{amsmath}
\numberwithin{equation}{section}
\begin{document}
\section{甲}
\begin{align}a&=1\label{eq:a}\\b&=2\notag\\c&=3\label{eq:c}\end{align}
\section{乙}
\begin{equation}d=4\label{eq:d}\end{equation}
\eqref{eq:a}、\ref{eq:c}、\eqref{eq:d}
\end{document}`
  const out = await exportDocx(source)
  assert.deepEqual(out.warnings, [])
  const doc = documentXml(out.data)
  assert.equal(doc.getElementsByTagNameNS(math, 'oMath').length, 4)
  assert.equal([...doc.getElementsByTagNameNS(word, 'p')].at(-1)?.textContent, '(1.1)、1.2、(2.1)')
  const reopened = (await importDocx(out.data)).content.source
  assert.equal(index(reopened).scope, 'section')
  assert.deepEqual(index(reopened).entries.map(e => e.mode), ['auto', 'none', 'auto', 'auto'])
  assert.deepEqual(index(reopened).refs, index(source).refs)
  assert.deepEqual(index(reopened).entries.map(e => e.number), ['(1.1)', '', '(1.2)', '(2.1)'])
})

test('localized Word saves keep scoped SEQ numbers automatic when Heading1 becomes a numeric ID', async () => {
  const source = String.raw`\documentclass{ctexart}
\numberwithin{equation}{section}
\begin{document}
\section{甲}\begin{equation}a=1\label{eq:a}\end{equation}
\section*{附}\begin{equation}b=2\label{eq:b}\end{equation}
\section{乙}\begin{equation}c=3\label{eq:c}\end{equation}
\eqref{eq:a}、\eqref{eq:b}、\eqref{eq:c}
\end{document}`
  const parts = readOffice((await exportDocx(source)).data)
  for (const path of ['word/document.xml', 'word/styles.xml']) {
    const text = strFromU8(parts[path]).replaceAll('"Heading1"','"1"').replace(/w:name w:val="Heading 1"/gi, 'w:name w:val="heading 1"')
    parts[path] = strToU8(text)
  }
  const reopened = await importDocx(zipSync(parts))
  const view = index(reopened.content.source)
  assert.deepEqual(view.entries.map(e=>[e.mode,e.number]),[['auto','(1.1)'],['auto','(1.2)'],['auto','(2.1)']])
  assert.ok(!reopened.warnings.some(w=>w.includes('自定义标签')))
})

test('chapter and section counters distinguish starred headings after a Word round trip', async () => {
  const source = String.raw`\documentclass{ctexbook}
\usepackage{amsmath}
\begin{document}
\chapter{甲}\section{一}\begin{equation}a\end{equation}
\section*{附}\begin{equation}b\end{equation}
\section{二}\begin{equation}c\end{equation}
\chapter{乙}\section{一}\begin{equation}d\end{equation}
\end{document}`
  for (const original of [source, source.replace('\\begin{document}', '\\numberwithin{equation}{section}\n\\begin{document}')]) {
    const out = await exportDocx(original)
    assert.deepEqual(out.warnings, [])
    const reopened = (await importDocx(out.data)).content.source
    assert.equal(index(reopened).scope, index(original).scope)
    assert.ok(reopened.includes('\\section*{附}'))
    assert.deepEqual(index(reopened).entries.map(e => [e.mode, e.number]), index(original).entries.map(e => [e.mode, e.number]))
  }
})

test('duplicate, missing and unnumbered targets never create a dangling REF field', async () => {
  const source = String.raw`\eqref{eq:dup}、\ref{eq:none}、\eqref{missing}
\begin{equation}a\label{eq:dup}\end{equation}
\begin{equation}b\label{eq:dup}\end{equation}
\[c\label{eq:none}\]`
  const out = await exportDocx(source)
  assert.match(out.warnings.join(''), /引用/)
  const doc = documentXml(out.data)
  assert.equal(doc.getElementsByTagNameNS(word, 'p')[0].textContent, source.split('\n')[0])
  assert.ok([...doc.getElementsByTagNameNS(word, 'fldSimple')].every(el => !el.getAttribute('w:instr')?.startsWith('REF')))
  assert.ok((await importDocx(out.data)).content.source.includes('\\[c\\label{eq:none}\\]'))
})

test('styled references retain their formatting and invalid label metadata cannot introduce TeX commands', async () => {
  const source = String.raw`参见\textbf{\eqref{eq:a}}与\textit{\ref*{eq:a}}。
\begin{equation}x\label{eq:a}\end{equation}`
  const out = await exportDocx(source)
  const reopened = (await importDocx(out.data)).content.source
  assert.ok(reopened.includes(source.split('\n')[0]))
  const parts = readOffice(out.data)
  const properties = new TextDecoder().decode(parts['docProps/custom.xml'])
  parts['docProps/custom.xml'] = strToU8(properties.replace('eq:a', 'a}\\input{other'))
  const fallback = (await importDocx(zipSync(parts))).content.source
  assert.doesNotMatch(fallback, /\\input|other/)
  assert.equal(index(fallback).refs.get('MarginEq1'), '1')
})

test('split Word field instructions reopen by bookmark, unrelated fields only expose cached text', async () => {
  const field = (instruction: string, cache: string) => `<w:r><w:fldChar w:fldCharType="begin"/></w:r>
    <w:r><w:instrText> ${instruction.slice(0, 2)}</w:instrText></w:r><w:r><w:instrText>${instruction.slice(2)} </w:instrText></w:r>
    <w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${cache}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`
  const original = fixture(`<w:p><w:r><w:t>(</w:t></w:r>${field('REF eq1 \\h \\* MERGEFORMAT', '1')}<w:r><w:t>)</w:t></w:r>
    ${field('REF unrelated', '旧值')}</w:p>
    <w:p><w:r><w:tab/></w:r><m:oMath><m:r><m:t>x</m:t></m:r></m:oMath><w:r><w:tab/><w:t>(</w:t></w:r>
    <w:bookmarkStart w:name="eq1" w:id="4"/>${field('SEQ Equation \\* ARABIC', '1')}<w:bookmarkEnd w:id="4"/><w:r><w:t>)</w:t></w:r></w:p>`)
  const source = (await importDocx(original)).content.source
  assert.ok(source.includes('\\eqref{eq1}旧值'))
  assert.ok(source.includes('\\begin{equation}x\\label{eq1}\\end{equation}'))
  const edited = await exportDocx(source.replace('}x\\label', '}y\\label'), original)
  assert.deepEqual(edited.warnings, [])
  assert.equal(documentXml(edited.data).getElementsByTagNameNS(word, 'fldChar').length, 9)
})

test('matrix delimiters, cases, alignment and fractions stay editable in Word and in a local patch', async () => {
  const envs = ['matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'cases', 'aligned']
  const expressions = envs.map(env => `A=\\begin{${env}}a & \\frac{1}{b} \\\\ c & d\\end{${env}}`)
  const source = expressions.map((expr, i) => `\\begin{equation}${expr}\\label{eq:m${i}}\\end{equation}`).join('\n')
  const out = await exportDocx(source)
  assert.deepEqual(out.warnings, [])
  const doc = documentXml(out.data)
  for (const [tag, count] of [['m', 8], ['mr', 16], ['mcs', 8], ['f', 8], ['d', 6]] as const) {
    assert.equal(doc.getElementsByTagNameNS(math, tag).length, count, tag)
  }
  const reopened = (await importDocx(out.data)).content.source
  assert.deepEqual(parseTex(reopened).map(b => b.text), expressions)
  const revised = reopened.replaceAll('\\frac{1}{b}', '\\frac{2}{b}')
  const patched = await exportDocx(revised, out.data)
  assert.deepEqual(patched.warnings, [])
  assert.equal((await importDocx(patched.data)).content.source, revised)
})

test('the shipped example keeps all four numbered displays, grouped sums and references in Word',async()=>{
  const text=await readFile(new URL('../examples/equation-numbering.tex',import.meta.url),'utf8')
  const doc=await exportDocx(text)
  assert.deepEqual(doc.warnings,[])
  const root=documentXml(doc.data)
  assert.equal(root.getElementsByTagNameNS(math,'oMath').length,4)
  assert.equal(root.getElementsByTagNameNS(math,'bar').length,2)
  const terms=root.getElementsByTagNameNS(math,'nary')
  assert.equal(terms.length,2)
  const power=terms[1].getElementsByTagNameNS(math,'sSup')[0]
  assert.equal(power.getElementsByTagNameNS(math,'d').length,1)
  assert.equal(power.getElementsByTagNameNS(math,'sup')[0].textContent,'2')
  const reopened=(await importDocx(doc.data)).content.source
  assert.match(reopened,/\\overline\{\\Delta T\}/)
  assert.deepEqual(index(reopened).entries.map(e=>e.number),['(1.1)','(A)','(1.2)','(2.1)'])
  assert.deepEqual(index(reopened).refs,index(text).refs)
})

test('common math palette accents remain editable after a native Word round trip',async()=>{
  const expression=String.raw`\vec{v}+\hat{a}+\dot{x}+\ddot{x}+\tilde{y}+\bar{z}+\underline{AB}+\overrightarrow{AB}`
  const doc=await exportDocx(`\\[${expression}\\]`)
  assert.deepEqual(doc.warnings,[])
  assert.equal(documentXml(doc.data).getElementsByTagNameNS(math,'acc').length,6)
  assert.equal(parseTex((await importDocx(doc.data)).content.source)[0].text,expression)
})

test('invalid matrix dimensions and unknown content keep the original and produce a visible warning', async () => {
  const cell = '<m:e><m:r><m:t>1</m:t></m:r></m:e>'
  const matrix = (count: number, extra: string) => `<w:p><m:oMath><m:m><m:mPr><m:mcs><m:mc><m:mcPr>
    <m:count m:val="${count}"/></m:mcPr></m:mc></m:mcs></m:mPr><m:mr>${cell}${cell}${extra}</m:mr></m:m></m:oMath></w:p>`
  const original = fixture(matrix(2, '') + matrix(3, '') + matrix(2, '<m:unknown/>'))
  const {content, warnings} = await importDocx(original)
  assert.ok(content.source.includes('\\begin{matrix}1 & 1\\end{matrix}'))
  assert.equal(content.source.match(/【Word 公式请查看原件/g)?.length, 2)
  assert.match(warnings.join(''), /不支持.*原件/)
  assert.deepEqual((await exportDocx(content.source, original)).data, original)
})
