import assert from 'node:assert/strict'
import test from 'node:test'
import {
  displayEquation, editEquation, ensureAmsmath, equationIndex, newEquation, setEquationScope,
  type EquationSpec,
} from '../src/core/equations.ts'
import { parseTex } from '../src/core/tex.ts'
import { structure } from '../src/writer/structure.ts'

const raw = String.raw
const auto: EquationSpec = {mode: 'auto', label: '', tag: '', star: false}
const none: EquationSpec = {...auto, mode: 'none'}
const custom: EquationSpec = {...auto, mode: 'custom', tag: 'A-2'}
const index = (source: string) => equationIndex(source, parseTex(source))
const document = (body: string, name = 'article', preamble = '') =>
  `\\documentclass[UTF8]{${name}}\n${preamble}\\begin{document}\n${body}\n\\end{document}`

test('display payloads and references keep exact UTF-16 ranges and counter semantics', () => {
  const source = raw`🌿 见 \eqref{a}、\ref{b} 和 \ref{fig:t}。
\begin{equation} \label{a} x^2 \end{equation}
\begin{equation} y \tag{A-2}\label{b} % keep
\end{equation}
\[\tag*{B} \label{c} z \]
\begin{equation} w\nonumber\end{equation}
\begin{equation} \notag k\end{equation}
$$m$$ \begin{displaymath}n\end{displaymath} \begin{equation*}p\end{equation*}
\begin{equation}q\end{equation}`.replaceAll('\n', '\r\n')
  const {lines, equations} = structure(source)
  assert.equal(lines[0].kind, 'paragraph')
  assert.equal(lines[0].refs, equations.refs)
  assert.deepEqual([...equations.refs], [['a', '1'], ['b', 'A-2'], ['c', 'B']])
  assert.deepEqual(equations.issues, [])
  assert.deepEqual(lines.slice(1).map(l => l.text), ['x^2', 'y', 'z', 'w', 'k', 'm', 'n', 'p', 'q'])
  assert.deepEqual(lines.slice(1).map(l => l.number), ['(1)', '(A-2)', 'B', '', '', '', '', '', '(2)'])
  for (const [i, entry] of equations.entries.entries()) {
    assert.equal(lines[i + 1].equation, entry)
    assert.equal(entry.editable, true)
    assert.equal(source.slice(entry.from, entry.to), lines[i + 1].text)
    assert.equal(entry.autoNumber, i ? '(2)' : '(1)')
  }
})

test('edits retain comments, custom delimiters, spaces, optional stars and mixed newlines', () => {
  const source = '🌱\r\n' + raw`\begin {equation*}% 前
  \label {eq:xy} % before
  x = y    \tag* {特别}  % after
\end {equation*}`.replaceAll('\n', '\r\n')
  const [entry] = index(source).entries
  assert.equal(entry.number, '特别')
  assert.equal(editEquation(source, entry, 'x<y', entry), source.replace('x = y', 'x<y'))
  assert.equal(editEquation(source, entry, 'x = y', {...entry, tag: 'B'}), source.replace('特别', 'B'))
  assert.throws(() => editEquation(' ' + source, entry, 'x', auto), /重新打开/)
  const changed = editEquation(source, entry, 'u', {...auto, label: 'eq:xy'})
  assert.match(changed, /\\begin\{equation\}% 前/)
  assert.ok(changed.includes('\\label {eq:xy} % before\r\n  u      % after'))
  assert.equal(index(changed).entries[0].number, '(1)')
})

test('new displays and number mode switches use standard TeX wrappers', () => {
  assert.equal(newEquation('a', none), raw`\[a\]`)
  assert.equal(newEquation('a', {...auto,label: 'eq:a'}), raw`\begin{equation}a\label{eq:a}\end{equation}`)
  assert.equal(newEquation('a', {...custom, star:true}), raw`\begin{equation}a\tag*{A-2}\end{equation}`)
  let source = raw`$$ x $$`
  for (const spec of [auto, {...custom,label:'eq:q'}, {...custom,label:'eq:q',star:true}, auto, none]) {
    source = editEquation(source, index(source).entries[0], 'x', spec)
    const {mode, label, tag, star} = index(source).entries[0]
    assert.deepEqual({mode, label, tag, star}, spec)
  }
  assert.equal(source, raw`\[ x \]`)
  const suppressed = raw`\begin{equation}\notag x\end{equation}`
  assert.equal(editEquation(suppressed, index(suppressed).entries[0], 'x', auto), raw`\begin{equation} x\end{equation}`)
  assert.throws(() => newEquation('a', {...auto,label:'bad key'}), /标签/)
  assert.throws(() => newEquation('a', {...custom,tag:''}), /编号/)
  assert.throws(() => newEquation('a', {...custom,tag:raw`A}\input{b`}), /编号/)
  for (const tex of ['', 'x%hide', '$x$', raw`\[x\]`, 'x{', raw`\label{a}`, raw`\begin{document}x\end{document}`]) {
    assert.throws(() => newEquation(tex, auto), /公式/)
  }
})

test('renames update only actual references and disallow orphaned or duplicate labels', () => {
  const source = document(raw`\section{标题}\label{sec:h}
见\ref{eq:x}及\eqref {eq:x}，\ref*{eq:x} \ref{eq:xx} \ref{sec:h}
\begin{equation}x\label{eq:x}\end{equation}
% \eqref{eq:x}
\verb|\ref{eq:x}| \\ref{eq:x}
\begin{verbatim}\eqref{eq:x}\end{verbatim}
\begin{comment}\ref{eq:x}\end{comment}`, 'article', '\\newcommand{\\example}{\\eqref{eq:x}}\n') + '\n\\eqref{eq:x}'
  const [entry] = index(source).entries
  const result = editEquation(source, entry, 'y', {...auto, label: 'eq:y'})
  assert.equal(result, source.replace('见\\ref{eq:x}及\\eqref {eq:x}，\\ref*{eq:x}', '见\\ref{eq:y}及\\eqref {eq:y}，\\ref*{eq:y}')
    .replace('x\\label{eq:x}', 'y\\label{eq:y}'))
  assert.throws(() => editEquation(source, entry, 'x', none), /引用/)
  assert.throws(() => editEquation(source, entry, 'x', auto), /引用/)
  assert.throws(() => editEquation(source, entry, 'x', {...auto,label:'sec:h'}), /已存在/)
})

test('ambiguous or absent references are reported and unrelated labels are not resolved as formulas', () => {
  const source = raw`\section{A}\label{sec:a} \ref{sec:a} \eqref{lost}
\begin{equation}a\label{eq:dup}\end{equation}
\begin{equation}b\label{eq:dup}\end{equation}
\[c\label{eq:none}\]`
  const {entries, refs, issues} = index(source)
  assert.deepEqual([...refs], [['eq:dup','??'], ['eq:none','??']])
  assert.match(issues.join(''), /重复/)
  assert.match(issues.join(''), /lost/)
  assert.match(issues.join(''), /eq:none/)
  assert.throws(() => editEquation(source, entries[0], 'x', {...auto,label:'other'}), /重复/)
})

test('section/chapter counters follow document class, ignore starred headings and retain unrelated rules', () => {
  const formula = newEquation('x', auto)
  const body = raw`\chapter{章一}\section{甲}${formula}\section*{附}${formula}\section{乙}${formula}\chapter{章二}\section{丙}${formula}`
  const book = document(body, 'ctexbook', '\\counterwithin{figure}{chapter}\n')
  const numbers = (source: string) => index(source).entries.map(e => e.number)
  assert.deepEqual(numbers(book), ['(1.1)','(1.2)','(1.3)','(2.1)'])
  const section = setEquationScope(book, 'section')
  assert.deepEqual(numbers(section), ['(1.1.1)','(1.1.2)','(1.2.1)','(2.1.1)'])
  assert.ok(section.includes(raw`\counterwithin{figure}{chapter}`))
  assert.equal(setEquationScope(section, 'section'), section)
  const continuous = setEquationScope(section, 'continuous')
  assert.ok(continuous.includes(raw`\counterwithout{equation}{chapter}`))
  assert.deepEqual(numbers(continuous), ['(1)','(2)','(3)','(4)'])
  assert.deepEqual(numbers(setEquationScope(continuous, 'chapter')), numbers(book))
  const article = document(raw`\section{甲}${formula}\section{乙}${formula}`, 'ctexart', '\\counterwithin {equation} {section} % comment\n')
  assert.deepEqual(numbers(article), ['(1.1)','(2.1)'])
  const flat = setEquationScope(article, 'continuous')
  assert.ok(flat.includes('% comment'))
  assert.deepEqual(numbers(flat), ['(1)','(2)'])
  assert.throws(() => setEquationScope(article, 'chapter'), /章/)
  const customized = document(formula, 'article', '\\renewcommand{\\theequation}{A-\\arabic{equation}}\n')
  assert.match(index(customized).issues.join(''), /自定义/)
  assert.throws(() => setEquationScope(customized, 'section'), /自定义/)
})

test('amsmath is inserted only for complete documents, preserves CRLF, comments and existing packages', () => {
  for (const source of [raw`\[x\]`, raw`\documentclass{article}\begin{document}`, document('x', 'article', '\\usepackage[reqno]{foo, amsmath}\n'),
    document('x', 'article', '\\RequirePackage{mathtools}\n')]) assert.equal(ensureAmsmath(source), source)
  const source = document(raw`\[x\]`, 'article', '% \\usepackage{amsmath}\n').replaceAll('\n', '\r\n')
  const withPackage = ensureAmsmath(source)
  assert.equal(withPackage, source.replace('\\begin{document}', '\\usepackage{amsmath}\r\n\\begin{document}'))
  assert.equal(ensureAmsmath(withPackage), withPackage)
  const result = editEquation(source, index(source).entries[0], 'x', custom)
  assert.equal(result, withPackage.replace('\\[x\\]', newEquation('x', custom)))
  const bySection = setEquationScope(source, 'section')
  assert.ok(bySection.includes('\\usepackage{amsmath}\r\n\\numberwithin{equation}{section}\r\n'))
})

test('simple align and gather split only top-level rows, keeping wrappers and labels out of the payload', () => {
  const source = raw`\begin{align}
a&=b\label{eq:a}\\[2pt] % note
c&=\begin{pmatrix}1&2\\3&4\end{pmatrix}\notag\\
d&=e\tag*{X}\label{eq:x}
\end{align}
\begin{gather} f=g\\ h=i\nonumber\\ \end{gather}
\begin{gather*} j=k \\ z\tag{Z}\end{gather*}
\begin{equation}n\end{equation}`
  const {lines, equations} = structure(source)
  assert.deepEqual(lines.map(l => l.number), ['(1)','','X','(2)','','','(Z)','(3)'])
  assert.deepEqual([...equations.refs], [['eq:a','1'],['eq:x','X']])
  assert.equal(displayEquation(lines[0].text), raw`\begin{aligned}a&=b\end{aligned}`)
  assert.equal(lines[1].text, raw`c&=\begin{pmatrix}1&2\\3&4\end{pmatrix}`)
  assert.deepEqual(equations.issues, [])
  let end = 0
  for (const line of lines) {
    assert.ok(end <= line.start && line.start <= line.from && line.to <= line.end)
    assert.equal(line.text, source.slice(line.from, line.to))
    assert.equal(line.equation?.editable, line === lines.at(-1))
    end = line.end
  }
  assert.throws(() => editEquation(source, equations.entries[0], 'x', auto), /源码/)
})

test('known math subenvironments are editable inline and in displays, complex input stays protected', () => {
  for (const env of ['cases','matrix','pmatrix','bmatrix','Bmatrix','vmatrix','Vmatrix','smallmatrix','array','aligned','alignedat','gathered','split']) {
    const tex = `\\begin{${env}}a&b\\\\c&d\\end{${env}}`
    const source = `结果 $${tex}$ 和 \\(${tex}\\)。\n` + newEquation(tex, auto)
    assert.deepEqual(parseTex(source).map(b => b.kind), ['paragraph','equation'])
    assert.equal(displayEquation(tex), tex)
    assert.equal(index(source).entries[0].editable, true)
  }
  for (const tex of [raw`\begin{other}x\end{other}`, 'x% note\ny', raw`x\label{a}+y`, raw`x\tag{bad}\tag{dup}`, raw`x\intertext{a}y`]) {
    const source = `\\begin{equation}${tex}\\end{equation}`
    assert.equal(parseTex(source)[0].kind, 'raw')
    assert.ok(index(source).issues.length)
    assert.ok(index(source).entries.every(entry => !entry.editable))
  }
  assert.equal(parseTex(raw`文中 $\begin{bad}x\end{bad}$`)[0].kind, 'raw')
})
