import assert from 'node:assert/strict'
import test from 'node:test'
import {unzipSync} from 'fflate'
import type {TexFile} from '../src/core/model.ts'
import {analyzeTexProject, generateTemplate, parseTexProject, templateFilePath, templateResources, texArchive} from '../src/tex/template.ts'

const text = (path: string, text: string): TexFile => ({path, text})
const binary = (path: string, base64 = 'AA=='): TexFile => ({path, base64})
const analyze = (files: TexFile[]) => analyzeTexProject(parseTexProject(files))

test('nested references use the entry directory, the including file and the original project root', () => {
  const info = analyze([
    text('notes/v2/start.tex', String.raw`\documentclass{article}
\begin{document}
\input{./parts/../parts/intro}
\import{../supplement}{end}
\input{../missing}
\input{../../../outside}
\input{../../../../notes/v2/private}
\input{C:/outside}
\input{\calculated/file}
\end{document}`),
    text('notes/v2/parts/intro.tex', String.raw`\section{First}\input{local}\input{extra}\input{common/shared}`),
    text('notes/v2/local.tex', '\\section{Entry wins}'),
    text('notes/v2/parts/local.tex', '\\section{Wrong}'),
    text('notes/v2/parts/extra.tex', '\\section{Child}'),
    text('notes/v2/parts/common/shared.tex', '\\section{Wrong}'),
    text('common/shared.tex', '\\section{Root}\\input{./parts/intro}'),
    text('notes/supplement/end.tex', '\\section{Last}'),
    text('notes/v2/private.tex', '\\section{Wrong}'),
  ])
  assert.deepEqual(info.structure.map(item => item.title), ['First', 'Entry wins', 'Child', 'Root', 'Last'])
  assert.deepEqual(info.missing.map(d => d.name), ['../missing'])
  assert.deepEqual(info.dependencies.filter(d => d.status === 'external').map(d => d.name),
    ['../../../outside', '../../../../notes/v2/private', 'C:/outside'])
  assert.deepEqual(info.dependencies.filter(d => d.status === 'dynamic').map(d => d.name), ['\\calculated/file'])
  assert.equal(info.engine, 'pdflatex')
})

test('a shared class, its packages, file fonts and forwarded inputs are scoped to the selected entry', () => {
  const source = (edition: string) => String.raw`\makeatletter\def\input@path{{../kit/}}\makeatother
\documentclass{journal}
\input{../kit/commands}
\graphicspath{{../../art/${edition}/}}
\begin{document}\input{../kit/body}\end{document}`
  const files = [
    text('editions/a/start.tex', source('a')), text('editions/b/start.tex', source('b')),
    text('editions/kit/journal.cls', String.raw`\ProvidesClass{journal}\LoadClass{article}\RequirePackage{decor/type}`),
    text('editions/kit/decor/type.sty', String.raw`\RequirePackage{fontspec}
\defaultfontfeatures{Path=faces/}
\setmainfont{Leaf}[Extension = {.OTF}, % ignore BoldFont=Ghost
  UprightFont = *-Regular, BoldFont={*-Bold}, ItalicFont=*-Italic, BoldItalicFont=*-BI]
\newCJKfontfamily[caption]\captionface[Path={faces/}]{Caption.TTF}
\newfontfamily\detail{Small.ttf}[Path=faces/]
\setCJKfamilyfont{subtitle}[Path=faces/]{Small.ttf}`),
    text('editions/kit/commands.tex', String.raw`\newcommand{\insertart}[2]{\includegraphics[width=#1]{#2.pdf}}
\newcommand{\readpart}[1]{\@@input #1 }`),
    text('editions/kit/body.tex', String.raw`\readpart{../kit/chapter.tex}`),
    text('editions/kit/chapter.tex', String.raw`\section{One}\insertart{3cm}{chart}`),
    ...['Leaf-Regular.OTF', 'Leaf-Bold.otf', 'Leaf-Italic.OTF', 'Leaf-BI.otf', 'Caption.TTF', 'Small.ttf']
      .map(name => binary('editions/kit/faces/' + name)),
    binary('art/a/chart.pdf'), binary('art/b/chart.pdf'),
  ]
  const original = structuredClone(files), project = parseTexProject(files)
  for (const edition of ['a', 'b']) {
    const entry = `editions/${edition}/start.tex`, info = analyzeTexProject(project, entry)
    const local = info.dependencies.filter(d => d.path).map(d => d.path)
    assert.equal(info.engine, 'xelatex')
    assert.ok(local.includes('editions/kit/journal.cls') && local.includes('editions/kit/decor/type.sty'))
    assert.deepEqual(info.structure.map(item => item.title), ['One'])
    assert.deepEqual(templateResources(info), [...files.filter(f => f.path.includes('/faces/')).map(f => f.path), `art/${edition}/chart.pdf`])
    assert.equal(info.dependencies.filter(d => d.kind === 'font' && d.status === 'local').length, 7)
    assert.deepEqual(info.missing, [])
    assert.ok(!info.truncated && !info.dependencies.some(d => d.status === 'external'))
    assert.ok(info.blocked)
    assert.throws(() => generateTemplate(info, {mode: 'structure'}))
    for (const mode of ['open', 'copy'] as const) {
      const {body} = generateTemplate(info, {mode})
      assert.equal(body.source, source(edition))
      assert.deepEqual(body.tex?.files, original.filter(f => f.path !== entry))
      body.tex!.files[0].text = 'new text'
      assert.deepEqual(info.body.tex?.files, original.filter(f => f.path !== entry))
    }
  }
  assert.deepEqual(files, original)
})

test('fontspec reports individual missing faces without inventing a base filename', () => {
  const info = analyze([
    text('pages/start.tex', String.raw`\documentclass{article}
\setmainfont[Path=../type/,Extension=.ttf,UprightFont=*-Book,BoldFont=*-Heavy,ItalicFont=*-Book]{River}
\setsansfont{Local}[Path=\fontfolder/,Extension=.ttf]
\setmonofont{Ordinary Mono}
\begin{document}Text\end{document}`),
    binary('type/River-Book.TTF'),
  ])
  assert.deepEqual(info.missing.map(d => d.name), ['../type/River-Heavy.ttf'])
  assert.deepEqual(info.dependencies.filter(d => d.kind === 'font').map(d => d.status), ['local', 'missing', 'dynamic', 'system'])
  assert.deepEqual(templateResources(info), ['type/River-Book.TTF'])
})

test('engine selection follows reachable text and packages, respecting document hints and saved preferences', () => {
  const source = String.raw`\documentclass{article}\begin{document}\input{content}\end{document}`
  function engine(child: string, header = '') {
    return analyze([text('start.tex', header + source), text('content.tex', child), text('unused.sty', '\\RequirePackage{luatexja}')]).engine
  }
  assert.equal(engine('% 中文注释 \\directlua\n\\verb|\\setmainfont{Test}|'), 'pdflatex')
  assert.equal(engine('中文正文'), 'xelatex')
  assert.equal(engine('\\RequirePackage{fontspec}'), 'xelatex')
  assert.equal(engine('\\RequirePackage{luatexja}'), 'lualatex')
  assert.equal(engine('\\RequirePackage{fontspec}', '% !TeX TS-program = pdfLaTeX\n'), 'pdflatex')
  const current = parseTexProject({kind: 'manuscript', source: '% !TeX program = xelatex\n' + source,
    tex: {entry: 'start.tex', files: [text('content.tex', '中文正文')], engine: 'lualatex'}})
  assert.equal(analyzeTexProject(current).engine, 'lualatex')
})

test('external or computed search paths never manufacture a local path after root traversal', () => {
  const info = analyze([
    text('paper/start.tex', String.raw`\documentclass{article}
\makeatletter\def\input@path{{deep/inner/}}\makeatother
\begin{document}
\input{../../private}
\graphicspath{{../../private/}}\includegraphics{chart}
\graphicspath{{\dynamic/}}\includegraphics{illustration}
\graphicspath{{../art/}}\includegraphics{chart}
\end{document}`),
    text('paper/private.tex', 'Unreachable'), binary('art/chart.pdf'),
  ])
  assert.deepEqual(info.dependencies.slice(1).map(d => d.status), ['external', 'external', 'dynamic', 'local'])
  assert.deepEqual(templateResources(info), ['art/chart.pdf'])
})

test('template attachments preserve project-relative names and survive file, directory and case collisions', () => {
  const long = 'x'.repeat(207) + '.png'
  const source = String.raw`\documentclass{article}
\begin{document}
\includegraphics{art/Chart.png}\includegraphics{../art/chart.png}
\includegraphics{book.pdf}\includegraphics{../book.pdf/cover.png}
\includegraphics{../banner.png}\includegraphics{banner.png/logo.pdf}
\includegraphics{${long}}\includegraphics{../${long}}
\includegraphics{../main.tex/front.jpg}\bibliography{../references/list}
\end{document}`
  const files = [text('p/start.tex', source), binary('p/art/Chart.png', 'AQ=='), binary('art/chart.png', 'Ag=='),
    binary('p/book.pdf', 'Aw=='), binary('book.pdf/cover.png', 'BA=='), binary('banner.png', 'BQ=='),
    binary('p/banner.png/logo.pdf', 'Bg=='), binary('p/' + long, 'Bw=='), binary(long, 'CA=='),
    binary('main.tex/front.jpg', 'CQ=='), text('references/list.bib', 'bibliography'), binary('private.png')]
  const original = structuredClone(files), info = analyze(files), resources = templateResources(info)
  assert.equal(resources.length, 10)
  assert.deepEqual(info.missing, [])
  assert.equal(templateFilePath(info, 'p/art/Chart.png'), 'art/Chart.png')
  assert.equal(templateFilePath(info, 'references/list.bib'), 'references/list.bib')
  const result = generateTemplate(info, {mode: 'structure', resources: [...resources, 'private.png', '../other.tex']})
  assert.equal(result.body.tex!.entry, 'main-1.tex')
  const archive = unzipSync(texArchive(result.body))
  assert.equal(Object.keys(archive).length, resources.length + 1)
  for (const path of resources) {
    const target = templateFilePath(info, path), original = files.find(f => f.path === path)!
    assert.deepEqual(archive[target], new Uint8Array(original.base64 ? Buffer.from(original.base64, 'base64') : Buffer.from(original.text!)))
  }
  assert.deepEqual(generateTemplate(info, {mode: 'layout', resources}).body.tex!.files, [])
  assert.deepEqual(files, original)
})

test('simple local styles can be sanitized, unresolved custom layout branches require a full copy', () => {
  const source = String.raw`\documentclass{journal}\begin{document}Old text\end{document}`
  const simple = String.raw`\ProvidesClass{journal}\LoadClass{article}\RequirePackage{decor/ink}`
  const base = [text('v1/start.tex', source), text('v1/decor/ink.sty', String.raw`\ProvidesPackage{ink}
\definecolor{accent}{HTML}{678912}\endinput\input{ignored}`)]
  const info = analyze([...base, text('v1/journal.cls', simple)])
  assert.equal(info.blocked, '')
  assert.deepEqual(info.missing, [])
  const clean = generateTemplate(info).body
  assert.deepEqual(clean.tex!.files.map(f => f.path).sort(), ['decor/ink.sty', 'journal.cls'])
  assert.doesNotMatch(JSON.stringify(clean), /Old text|ignored/)
  assert.deepEqual(analyzeTexProject(parseTexProject(clean)).missing, [])
  for (const branch of [String.raw`\DeclareOption{alternate}{\RequirePackage{alternative}}`,
    String.raw`\newcommand{\choose}{\IfFileExists{other.sty}{\RequirePackage{other}}{}}`,
    String.raw`\ExplSyntaxOn\keys_define:nn {style} {shade .code:n = {}}\ExplSyntaxOff`]) {
    const info = analyze([...base, text('v1/journal.cls', simple + branch)])
    assert.ok(info.blocked)
    assert.throws(() => generateTemplate(info))
    assert.throws(() => generateTemplate(info, {mode: 'structure'}))
    assert.equal(generateTemplate(info, {mode: 'copy'}).body.tex!.files.at(-1)!.text, simple + branch)
  }
})

test('preamble inputs keep only literal layout directives, blocking dependencies lost during cleanup', () => {
  const main = text('notes/start.tex', String.raw`\documentclass{article}\input{../config}
\begin{document}\section{Old text}\end{document}`)
  const config = text('config.tex', String.raw`\usepackage{geometry}\author{Old name}\input{../margins}`)
  const info = analyze([main, config, text('margins.tex', '\\geometry{margin=20mm}')])
  const clean = generateTemplate(info)
  assert.match(clean.body.source, /\\usepackage\{geometry\}\s*\\geometry\{margin=20mm\}/)
  assert.doesNotMatch(clean.body.source, /Old|config|input|margins/)
  for (const value of ['\\usepackage{\\choice}', '\\usepackage{../unavailable}', '\\setmainfont[Path=type/]{Special.ttf}',
    '\\iffalse\\input{unneeded}\\fi', '\\DeclareKeys{unknown}']) {
    const partial = analyze([main, text('config.tex', value)])
    assert.ok(partial.blocked, value)
    if (value.includes('unneeded')) assert.deepEqual(partial.missing, [])
    assert.equal(generateTemplate(partial, {mode: 'copy'}).body.tex!.files[0].text, value)
  }
})
