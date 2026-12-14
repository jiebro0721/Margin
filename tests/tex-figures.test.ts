import assert from 'node:assert/strict'
import test from 'node:test'
import {JSDOM} from 'jsdom'
import {act, createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import type {Manuscript, TexFile} from '../src/core/model.ts'
import {projectFigures} from '../src/tex/figures.ts'
import {figureContext} from '../src/tex/figures-macros.ts'
import {editFile} from '../src/tex/files.ts'
import {Block, type PaperActions} from '../src/writer/Editable.tsx'
import {structure, type Line} from '../src/writer/structure.ts'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVQYV2P4/w8AAgMBApWEOuYAAAAASUVORK5CYII='
const jpeg = Buffer.from([255,216,255,192,0,11,8,0,2,0,3,1,1,17,0,255,217]).toString('base64')
const pdf = btoa('%PDF-1.7\n% synthetic file signature\n%%EOF')
const manuscript = (source: string, files: TexFile[]): Manuscript =>
  ({kind: 'manuscript', source, tex: {entry: 'editions/current/start.tex', engine: 'xelatex', files}})
const locate = (from: number, to = from) => ({path: 'part/intro.tex', from: from + 27, to: to + 27})
const project = (body: Manuscript, source: string) => projectFigures(body, source, structure(source).lines, locate)

test('project graphics keep their exact virtual ranges, local owner and separate editable captions', () => {
  const source = String.raw`开头🌳

\begin{figure}[h]\centering
\includegraphics*[width={.65\textwidth}, keepaspectratio]{"./风景 一"}
\caption{树木}\label{fig:trees}
\end{figure}

\includegraphics[width=3cm]{photo}

\includegraphics{../dots}

结尾`.replaceAll('\n', '\r\n')
  const body = manuscript(String.raw`\graphicspath{{../../art/}{../../other/}}`, [
    {path: 'art/风景 一.PnG', base64: png}, {path: 'other/风景 一.pdf', base64: pdf},
    {path: 'part/photo.JPEG', base64: jpeg}, {path: 'dots.png', base64: png},
  ])
  const before = structure(source).lines, lines = projectFigures(body, source, before, locate)
  assert.deepEqual(lines.map(line => line.kind), ['paragraph', 'image', 'caption', 'image', 'image', 'paragraph'])
  assert.deepEqual(lines.filter(line => line.figure).map(({figure}) => [figure!.file.path, figure!.format, figure!.width]),
    [['art/风景 一.PnG', 'png', '65%'], ['part/photo.JPEG', 'jpeg', '3cm'], ['dots.png', 'png', undefined]])
  for (const [i, line] of lines.entries()) {
    const {kind, figure, ...rest} = line
    assert.deepEqual({...rest, kind: before[i].kind}, before[i])
    assert.equal(source.slice(line.from, line.to), line.text)
    if (!figure) assert.equal(line, before[i])
  }
  assert.equal(lines[2].text, '树木')
  assert.equal(before[1].kind, 'raw')
})

test('a reachable style can forward image, caption and width parameters across editions without executing TeX', () => {
  const entry = String.raw`\usepackage{../../styles/layout}
\input{../../part/names}
\graphicspath{{../../media/}}
\localtrue`
  const body = manuscript(entry, [
    {path: 'styles/layout.sty', text: String.raw`\newif\iflocal
\DeclareRobustCommand{\choose}[2]{\iflocal#2\else#1\fi}
\newcommand{\scaleart}{\iflocal.9\linewidth\else\linewidth\fi}
\newcommand*{\illustrate}[3]{%
  \begin{figure}[tb]\centering\includegraphics[width=#1]{plot-#3.pdf}%
  \caption[Short]{#2}\label{picture:#3}\end{figure}}`},
    {path: 'part/names.tex', text: String.raw`\def\river{\choose{A river}{河流 $x^2$}}`},
    {path: 'unused.tex', text: String.raw`\localfalse\def\river{Unrelated}\graphicspath{{private/}}`},
    {path: 'media/plot-blue.pdf', base64: pdf}, {path: 'media/plot-blue.png', base64: png},
  ])
  const source = String.raw`\illustrate{\scaleart}{\river}{blue}`
  const [line] = project(body, source), figure = line.figure!
  assert.deepEqual([figure.file.path, figure.width, figure.caption], ['media/plot-blue.pdf', '90%', '河流 $x^2$'])
  assert.equal(figure, project(body, source)[0].figure)
  const html = renderToStaticMarkup(createElement(Block, {line}))
  assert.match(html, /河流/)
  assert.match(html, /class="katex"/)
  assert.doesNotMatch(html, /<img|<embed|<iframe|<object|A river|illustrate/)
  const other = project({...body, source: entry.replace('localtrue', 'localfalse')}, source)[0].figure!
  assert.deepEqual([other.width, other.caption], ['100%', 'A river'])
  const updated = editFile(body, 'part/names.tex', String.raw`\def\river{改名}`)
  assert.equal(project(updated, source)[0].figure!.caption, '改名')
})

test('optional defaults, numbered arguments and extension priority use the selected entry before fallback directories', () => {
  const body = manuscript(String.raw`\newcommand{\drawit}[2][.5\columnwidth]{\includegraphics[width=#1]{#2}}
\def\another#1#2{\includegraphics[width=#1]{#2}}`, [
    {path: 'logo.png', base64: png}, {path: 'part/logo.jpeg', base64: jpeg},
    {path: 'editions/current/logo.png', base64: png}, {path: 'editions/current/logo.pdf', base64: pdf},
  ])
  const lines = project(body, '\\drawit{logo}\n\n\\drawit[2cm]{logo.png}\n\n\\another{8mm}{logo}')
  assert.deepEqual(lines.map(line => [line.figure?.file.path, line.figure?.width]), [
    ['editions/current/logo.pdf', '50%'], ['editions/current/logo.png', '2cm'], ['editions/current/logo.pdf', '8mm'],
  ])
})

test('literal input wrappers discover imported scalar definitions only at a reachable call site', () => {
  const body = manuscript(String.raw`\makeatletter\def\input@path{{../../shared/}}\makeatother
\input{style}\newif\iflocal\localtrue\iflocal\input{../../part/chapter}\else\input{../../data/skipped}\fi`, [
    {path: 'shared/style.tex', text: String.raw`\newcommand{\readdata}[1]{\@@input #1 }
\newcommand{\loadsheet}[2]{\input{../../data/#2.tex}}
\newcommand{\nevercalled}[1]{\input{../../data/skipped}}`},
    {path: 'part/chapter.tex', text: String.raw`\readdata{../../data/values.tex}\loadsheet{first}{labels}`},
    {path: 'data/values.tex', text: String.raw`\newcommand{\totalCount}{328}\def\relativeError{$2.4\times10^{-7}$}`},
    {path: 'data/labels.tex', text: String.raw`\newcommand{\artLabel}{实验结果}`},
    {path: 'data/skipped.tex', text: String.raw`\newcommand{\unusedValue}{777}`},
  ])
  const {macros} = figureContext(body)
  assert.equal(macros.get('\\totalCount')?.count, 0)
  assert.equal(macros.get('\\totalCount')?.body, '328')
  assert.equal(macros.get('\\relativeError')?.body, '$2.4\\times10^{-7}$')
  assert.equal(macros.get('\\artLabel')?.body, '实验结果')
  assert.ok(!macros.has('\\unusedValue'))
  const changed = editFile(body, 'data/values.tex', '\\def\\totalCount{129}')
  assert.equal(figureContext(changed).macros.get('\\totalCount')?.body, '129')
})

test('unsafe, missing, dynamic, mixed and complex blocks retain the original source and Word markers', () => {
  const body = manuscript(String.raw`\graphicspath{{../../../art/}{https://example.invalid/}}
% \newcommand{\ignored}[1]{\includegraphics{#1}}
\newcommand{\unsafe}[1]{\includegraphics{#1}\input{other}}`, [
    {path: 'art/hidden.png', base64: png}, {path: 'ok.png', base64: png},
    {path: 'bad.png', base64: btoa('<svg onload="alert()"/>')}, {path: 'ok.svg', base64: png},
  ])
  const source = [
    ...['https://example.invalid/ok.png', 'C:/ok.png', '//host/ok.png', '/ok.png', '../../../ok.png',
      'file:ok.png', 'hidden', 'bad.png', 'ok.svg', '\\unknown/ok.png', 'missing'].map(s => `\\includegraphics{${s}}`),
    '\\begin{custom}\\includegraphics{ok}\\end{custom}', '\\includegraphics{ok} surrounding prose',
    '\\includegraphics{ok}\\includegraphics{ok}', '\\unsafe{ok}', '\\ignored{ok}', '% margin-image:1',
  ].join('\n\n')
  const before = structure(source).lines, after = projectFigures(body, source, before, locate)
  assert.ok(after.every((line, i) => line === before[i] && !line.figure))
  assert.equal(after.at(-1)?.image, 0)
  assert.equal(projectFigures({kind: 'manuscript', source}, source, before, locate), before)
})

test('a paper graphic loads only nearby, reuses its URL while typing and opens the original line', async () => {
  const dom = new JSDOM('<div id="app"></div>'), document = dom.window.document
  let setVisible: (show: boolean) => void, inspected: Line | undefined
  class Observer {
    constructor(callback: (entries: {isIntersecting: boolean}[]) => void) {
      setVisible = show => callback([{isIntersecting: show}])
    }
    observe() {}
    disconnect() {}
  }
  Object.assign(globalThis, {window: dom.window, document, IntersectionObserver: Observer, IS_REACT_ACT_ENVIRONMENT: true})
  const {createRoot} = await import('react-dom/client')
  const root = createRoot(document.getElementById('app')!)
  const actions = {inspect(line) {inspected = line}} as PaperActions
  const large = Buffer.from(png, 'base64')
  large.writeUInt32BE(64_000_000, 16)
  const body = manuscript('', [{path: 'a.png', base64: png}, {path: 'b.jpg', base64: jpeg}, {path: 'large.png', base64: large.toString('base64')}])
  const lines = project(body, '\\includegraphics{a}\n\n\\includegraphics{b}\n\n\\includegraphics{large}')
  try {
    for (const line of lines) {
      await act(() => root.render(createElement(Block, {line, actions})))
      assert.equal(document.querySelector('img'), null)
      await act(async () => setVisible(true))
      if (line === lines[2]) {
        assert.equal(document.querySelector('img'), null)
        assert.match(document.body.textContent!, /无法预览/)
        continue
      }
      const url = document.querySelector('img')!.src
      assert.match(url, /^blob:/)
      const next = {...line, start: line.start + 10}
      await act(() => root.render(createElement(Block, {line: next, actions})))
      assert.equal(document.querySelector('img')!.src, url)
      document.querySelector('button')!.click()
      assert.equal(inspected, next)
      await act(async () => setVisible(false))
      assert.equal(document.querySelector('img'), null)
    }
  } finally {
    await act(() => root.unmount())
    dom.window.close()
    for (const key of ['window', 'document', 'IntersectionObserver', 'IS_REACT_ACT_ENVIRONMENT']) Reflect.deleteProperty(globalThis, key)
  }
})
