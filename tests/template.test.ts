import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import type { Manuscript, TexFile } from '../src/core/model.ts'
import { decodeProject, encodeProject, newProject, toBase64 } from '../src/core/project.ts'
import { analyzeTexProject, generateTemplate, parseTexProject, templateResources, texArchive } from '../src/tex/template.ts'

const manuscript = (source: string): Manuscript => ({kind: 'manuscript', source})
const main = String.raw`\documentclass{article}\begin{document}Hello\end{document}`
const packed = (files: Zippable) => [{path: 'input.zip', base64: toBase64(zipSync(files))}]
const analyze = (source: string) => analyzeTexProject(parseTexProject(manuscript(source)))
const text = (path: string, text: string): TexFile => ({path, text})
const image = (path: string): TexFile => ({path, base64: 'AAEC/w=='})

test('entry selection excludes comments, literal examples, macros and child files', () => {
  const child = text('child.tex', String.raw`% \documentclass{ignored}
\begin{verbatim}\documentclass{ignored}\end{verbatim}
\newcommand{\example}{\documentclass{ignored}}
\section{Child}`)
  assert.throws(() => parseTexProject([child]), /子文件/)
  const project = parseTexProject([text('draft/main.tex', main), child, text('other.tex', main)])
  assert.deepEqual(project.entries, ['draft/main.tex', 'other.tex'])
  assert.throws(() => analyzeTexProject(project), /入口/)
  assert.throws(() => analyzeTexProject(project, 'child.tex'), /入口/)
  const {body} = analyzeTexProject(project, 'other.tex')
  assert.equal(body.source, main)
  assert.deepEqual(body.tex?.files, [text('draft/main.tex', main), child])
  assert.equal(analyzeTexProject(parseTexProject(body)).entry, 'other.tex')
})

test('scans local files in source order, handles cycles and keeps external paths inert', () => {
  const source = String.raw`% !TeX program = LuaLaTeX
\documentclass{ctexrep}
\usepackage{graphicx,design}
\graphicspath{{art/}{photos/}}
\setmainfont[Path=fonts/]{Book.otf}
\addbibresource{library.bib}
\begin{document}
% \input{ignored}
\chapter{A}
\input{parts/intro}
\include{absent}
\section{C}
\input{../other}
\includegraphics{https://example.test/image.png}
\input{C:/private.tex}
\input{\calculated}
\begin{verbatim}\input{ignored}\end{verbatim}
\end{document}`
  const project = parseTexProject([
    text('paper/root.tex', source), text('paper/design.sty', '\\ProvidesPackage{design}'),
    text('paper/parts/intro.tex', String.raw`\section{B}\includegraphics[width=2cm]{plot}\input{root}`),
    image('paper/photos/plot.png'), image('paper/fonts/Book.otf'), text('paper/library.bib', 'old'),
  ])
  const info = analyzeTexProject(project)
  assert.equal(info.documentClass, 'ctexrep')
  assert.equal(info.engine, 'lualatex')
  assert.deepEqual(info.structure.map(s => s.title), ['A','B','C'])
  assert.deepEqual(info.missing.map(d => d.name), ['absent', '../other'])
  assert.deepEqual(info.dependencies.filter(d => d.status === 'external').map(d => d.name),
    ['https://example.test/image.png', 'C:/private.tex'])
  assert.equal(info.dependencies.filter(d => d.status === 'dynamic').length, 1)
  assert.deepEqual(templateResources(info), ['paper/fonts/Book.otf', 'paper/library.bib', 'paper/photos/plot.png'])
  const open = generateTemplate(info, {mode: 'open', engine: 'xelatex'})
  assert.equal(open.body.tex?.engine, 'xelatex')
  assert.match(open.warnings.join(''), /缺失.*外部/)
  assert.equal(analyze(main).engine, 'pdflatex')
  assert.equal(analyze(main.replace('article', 'ctexart')).engine, 'xelatex')
  assert.equal(analyze('% !TEX TS-program = pdfLaTeX\n' + main.replace('article', 'ctexart')).engine, 'pdflatex')
})

test('layout mode reconstructs only known directives and sanitizes reachable styles', () => {
  const source = String.raw`% OLD comment
\documentclass[UTF8,a4paper]{ctexart}
\usepackage{style/design,geometry}
\geometry{left=2cm,top=15mm}
\newcommand{\vect}[1]{\mathbf{#1}}
\newcommand{\name}{OLD macro}
\author[OLD short]{OLD author\thanks{OLD email}}
\title{OLD title}\date{OLD date}
\institute{OLD institution}
\fancyhead[L]{OLD head}
\hypersetup{pdfauthor={OLD pdf},pdftitle=OLD}
\AtBeginDocument{OLD hidden}
\input{OLD-preamble}
\begin{document}
\maketitle\section{OLD heading}OLD paragraph\input{OLD-child}
\includegraphics{OLD-logo}\bibliography{OLD-library}
\end{document}OLD tail`
  const files = [text('OLD/OLD-report.tex', source), text('OLD/OLD-child.tex', 'OLD child'),
    text('OLD/OLD-preamble.tex', 'OLD preamble'), text('OLD/OLD-library.bib', 'OLD reference'),
    text('OLD/style/design.sty', String.raw`\ProvidesPackage{design}[2020 OLD package]
\definecolor{leaf}{HTML}{128878}\newcommand{\hidden}{OLD hidden}\fancyfoot{OLD page}% OLD`),
    image('OLD/OLD-logo.png'), image('OLD/OLD-passport.pdf'), text('OLD/OLD-unused.tex', 'OLD text')]
  const info = analyzeTexProject(parseTexProject(files))
  assert.ok(info.risks.includes('\\hypersetup') && info.omitted.includes('\\AtBeginDocument'))
  const result = generateTemplate(info, {resources: files.map(f => f.path), keepTitles: true})
  assert.doesNotMatch(JSON.stringify(result), /OLD/)
  assert.equal(result.body.tex?.entry, 'main.tex')
  assert.match(result.body.source, /\\documentclass\[UTF8,a4paper\]\{ctexart\}/)
  assert.match(result.body.source, /\\geometry\{left=2cm,top=15mm\}/)
  assert.ok(result.body.source.includes('\\newcommand{\\vect}[1]{\\mathbf{#1}}'))
  assert.ok(result.body.source.includes('\\maketitle'))
  assert.deepEqual(result.body.tex?.files, [text('style/design.sty', '\\ProvidesPackage{design}\n\\definecolor{leaf}{HTML}{128878}\n')])
  const {body, warnings} = generateTemplate(info, {mode: 'copy'})
  assert.match(warnings.join(''), /身份信息/)
  assert.equal(body.source, source)
  assert.deepEqual(body.tex?.files, files.slice(1))
  body.tex!.files[0].text = 'independent'
  assert.equal(files[1].text, 'OLD child')
  assert.equal(info.body.tex!.files[0].text, 'OLD child')
})

test('structure options preserve selected plain headings, empty tables and figures, and only chosen attachments', () => {
  const info = analyzeTexProject(parseTexProject([
    text('main.tex', String.raw`\documentclass{article}\begin{document}
\section*{One}\input{child}
\subsection{\input{secret}}\begin{figure}\includegraphics{pic}\caption{secret}\end{figure}
\begin{table}secret\end{table}\bibliography{library}\end{document}`),
    text('child.tex', '\\section{Two}secret'), image('pic.png'), image('passport.png'), text('library.bib', '@book{secret}'),
  ]))
  const blank = generateTemplate(info, {mode: 'structure'})
  assert.doesNotMatch(JSON.stringify(blank), /One|Two|secret|passport|library|child/)
  assert.match(blank.body.source, /\\begin\{table\}/)
  assert.match(blank.body.source, /\\begin\{figure\}/)
  const custom = generateTemplate(info, {mode: 'structure', include: [1,2,4], keepTitles: true,
    resources: ['pic.png', 'passport.png', 'main.tex', 'child.tex']})
  assert.deepEqual(custom.body.tex?.files, [image('pic.png')])
  assert.match(custom.body.source, /\\section\{Two\}/)
  assert.doesNotMatch(custom.body.source, /One|secret|input|figure/)
  assert.match(custom.warnings.join(''), /标题.*身份信息/)
})

test('Beamer keeps a clean cover and optional step counts without hidden slide content', () => {
  const info = analyze(String.raw`\documentclass[aspectratio=169]{beamer}
\usetheme{Madrid}\title{Private}\author{Private}
\begin{document}\frame{\titlepage}
\begin{frame}{First}Private\pause Private\only<4>{Private}\end{frame}
\begin{frame}\frametitle{Second}Private\end{frame}\end{document}`)
  assert.equal(info.beamer, true)
  assert.equal(info.cover, true)
  assert.deepEqual(info.structure.map(s => s.steps), [4,1])
  assert.doesNotMatch(generateTemplate(info, {mode:'structure'}).body.source, /First|Second|Private|pause/)
  const {body} = generateTemplate(info, {mode:'structure', include:[0], keepTitles:true, keepSteps:true})
  assert.equal(body.kind, 'manuscript')
  assert.doesNotMatch(body.source, /Private|Second/)
  assert.match(body.source, /\\titlepage[^]*\\begin\{frame\}\{First\}/)
  assert.equal(body.source.match(/\\pause/g)?.length, 3)
})

test('ambiguous boundaries or conditional layout require an explicit full copy', () => {
  for (const source of ['fragment', main.replace('\\end{document}',''), main + main,
    main.replace('Hello','{Hello'), main.replace('\\begin{document}', '\\ifx\\x\\y\\fi\\begin{document}'),
    main.replace('\\begin{document}', '\\newcommand{\\x}{\\begin{document}}\\x')]) {
    const info = analyze(source)
    assert.ok(info.blocked, source)
    assert.throws(() => generateTemplate(info))
    assert.throws(() => generateTemplate(info, {mode:'structure'}))
    assert.equal(generateTemplate(info, {mode:'copy'}).body.source, source)
  }
})

test('ZIP and directory imports agree on paths, text and resources, skipping hidden files and caches', () => {
  const texts = ['ltx','sty','cls','clo','def','cfg','fd','ldf','ist','bib','bst','bbl','bbx','cbx','lbx','dtx','tikz','pgf','csv','dat','txt']
  const resources = ['png','jpg','jpeg','pdf','otf','ttf','ttc']
  const files = [text('论文/main.tex', main), ...texts.map(ext => text('论文/sub/文件.' + ext, '甲乙')),
    ...resources.map(ext => image('论文/images/file.' + ext))]
  const skipped = ['.git/secret.tex','论文/.hidden.sty','__MACOSX/copy.tex','_margin_build/out.pdf','build/a.tex','job.log',
    'job.aux','run.exe','old.eps','_minted-job/out.tex','other.zip']
  const entries = Object.fromEntries(files.map(f => [f.path, f.text ? strToU8(f.text) : new Uint8Array([0,1,2,255])]))
  for (const path of skipped) entries[path] = strToU8(main)
  const project = parseTexProject(packed(entries))
  assert.equal(project.skipped, skipped.length)
  assert.deepEqual(project.files, files)
  const hidden = parseTexProject(packed({'main.tex':strToU8(main), 'hidden.tex':[strToU8(main), {attrs:2}],
    'private/old.tex':strToU8(main), 'private/':[new Uint8Array(), {attrs:18}]}))
  assert.deepEqual(hidden.entries, ['main.tex'])
  assert.equal(hidden.skipped, 2)
  assert.deepEqual(parseTexProject([...files, ...skipped.map(path => text(path, main))]).files, files)
  const body = analyzeTexProject(project).body
  body.source = main.replace('Hello','新正文')
  const saved = decodeProject(encodeProject(newProject('示例', body)))
  assert.deepEqual(saved.content, body)
  const archive = unzipSync(texArchive(body))
  assert.equal(new TextDecoder().decode(archive['论文/main.tex']), body.source)
  assert.deepEqual(archive['论文/images/file.png'], new Uint8Array([0,1,2,255]))
  assert.deepEqual(Object.keys(archive), files.map(f => f.path))
  assert.equal(new TextDecoder().decode(unzipSync(texArchive(manuscript(main)))['main.tex']), main)
})

test('reject invalid ZIP names, conflicting paths, links, malformed texts and wrong payload kinds', () => {
  for (const path of ['../a.tex','path/../evil.exe','a//b.tex','a\\b.tex','d:/a.tex','/absolute.tex','./a.tex',
    'aux.tex','CoM1.log','lpt2/a.tex','conin$.tex','trailing./a.tex','x /a.tex','a\u202ex.tex','__proto__/x.tex']) {
    assert.throws(() => parseTexProject(packed({'main.tex':strToU8(main),[path]:strToU8(main)})), /路径/, path)
  }
  for (const pair of [['A.tex','a.TeX'],['é.tex','e\u0301.tex'],['child.tex','CHILD.tex/a.tex'],['a.tex/b.tex','a.tex']]) {
    assert.throws(() => parseTexProject(packed({[pair[0]]:strToU8(main),[pair[1]]:strToU8(main)})), /路径/)
  }
  assert.throws(() => parseTexProject(packed({'link.tex':[strToU8(main),{attrs:0xa1ff0000}]})), /链接/)
  assert.throws(() => parseTexProject(packed({'x.tex':new Uint8Array([255])})), /UTF-8/)
  assert.throws(() => parseTexProject([text('x.tex',main + '\0')]), /文本/)
  assert.throws(() => parseTexProject([text('x.tex',main),image('bad.tex')]), /UTF-8/)
  assert.throws(() => parseTexProject([{path:'x.zip',base64:'!'}]), /编码/)
  assert.throws(() => parseTexProject([{path:'x.zip',base64:'AQID'}]), /ZIP/)
  assert.throws(() => texArchive({...manuscript(main), tex:{entry:'main.tex',engine:'xelatex',files:[text('MAIN.tex','stale')]}}), /重复/)
})

test('bounded ZIP entry count, highly compressed payloads, and text byte limit', () => {
  const many = Object.fromEntries(Array.from({length:2049}, (_,i) => [`${i}.tex`,strToU8(main)]))
  assert.throws(() => parseTexProject(packed(many)), /上限/)
  assert.throws(() => parseTexProject(packed({'main.tex':strToU8(main), 'data.dat':new Uint8Array(2*1024*1024)})), /压缩比/)
  assert.throws(() => parseTexProject([text('x.tex','汉'.repeat(3*1024*1024))]), /8 MiB/)
})

test('dense markup disables reconstruction without truncating the original copy', () => {
  const source = main.replace('Hello', '{}'.repeat(130_000))
  const info = analyze(source)
  assert.ok(info.truncated)
  assert.throws(() => generateTemplate(info), /未完成/)
  assert.equal(generateTemplate(info, {mode:'copy'}).body.source, source)
})

test('rebuild title pages and keep only plain system font settings, never old folders or macro bodies', () => {
  const source = String.raw`\documentclass[oldid=123]{article}
\setmainfont{Times New Roman}\setsansfont[Path=fonts/]{old.ttf}
\def\usepackage{OLD}
\begin{document}\begin{titlepage}OLD name\end{titlepage}\includegraphics{main.tex/art}\end{document}`
  const info = analyzeTexProject(parseTexProject([
    text('OLD/root.tex', source), image('OLD/fonts/old.ttf'), image('OLD/main.tex/art.png'),
  ]))
  assert.ok(info.omitted.some(v => v.includes('可选参数')))
  const result = generateTemplate(info, {mode:'structure', resources:['OLD/main.tex/art.png']})
  assert.doesNotMatch(JSON.stringify(result), /old/i)
  assert.match(result.body.source, /\\begin\{titlepage\}/)
  assert.match(result.body.source, /\\setmainfont\{Times New Roman\}/)
  assert.equal(result.body.tex?.entry, 'main-1.tex')
  assert.deepEqual(result.body.tex?.files, [image('main.tex/art.png')])
  assert.doesNotThrow(() => texArchive(result.body))
})

test('dialog requires an explicit entry, changes the preview and blocks unsafe reconstruction', async t => {
  const {JSDOM} = await import('jsdom')
  const {window} = new JSDOM('<div id="root"></div>')
  const {document} = window
  Object.assign(globalThis, {window, document, IS_REACT_ACT_ENVIRONMENT:true})
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
  window.HTMLDialogElement.prototype.close = function () { this.open = false }
  const hooks = registerHooks({load: (url, context, next) => url.endsWith('/template.css')
    ? {format:'module',source:'',shortCircuit:true} : next(url,context)})
  const {act, createElement} = await import('react')
  const {createRoot} = await import('react-dom/client')
  const {TemplateDialog} = await import('../src/tex/TemplateDialog.tsx')
  const root = createRoot(document.getElementById('root')!)
  t.after(async () => {
    await act(async () => root.unmount())
    hooks.deregister()
    window.close()
    for (const key of ['window','document','IS_REACT_ACT_ENVIRONMENT']) Reflect.deleteProperty(globalThis,key)
  })
  const source = main.replace('Hello', '\\section{Heading X}PRIVATE\\input{missing}')
  const created: Manuscript[] = []
  Object.assign(window, {margin: {pickTex: async (kind: string) => {
    assert.equal(kind, 'folder')
    return [text('a.tex', main), text('b.tex', source)]
  }}})
  const render = async (key: number, initial?: Manuscript) => act(async () => root.render(createElement(TemplateDialog, {
    key, mode: 'template', initial, create: body => created.push(body), close() {},
  })))
  const button = (name: string) => Array.from(document.querySelectorAll('button'))
    .find(el => el.getAttribute('aria-label') === name || el.textContent === name)!
  const click = async (name: string) => act(async () => button(name).click())
  const choose = async (name: string, value: string) => act(async () => {
    const select = document.querySelector<HTMLSelectElement>(`select[aria-label="${name}"]`)!
    select.value = value
    select.dispatchEvent(new window.Event('change', {bubbles:true}))
  })
  await render(1)
  await click('选择工程文件夹')
  assert.equal(document.querySelector('select')!.value, '')
  await choose('入口文件', 'b.tex')
  assert.doesNotMatch(document.querySelector('textarea')!.value, /PRIVATE/)
  await click('原稿')
  assert.equal(document.querySelector('textarea')!.value, source)
  await click('文件与依赖')
  assert.match(document.querySelector('.template-files')!.textContent, /缺失/)
  await click('保留结构')
  await act(async () => document.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
  assert.match(document.querySelector('textarea')!.value, /Heading X/)
  await choose('编译引擎', 'lualatex')
  await click('创建新稿')
  assert.equal(created[0].tex!.engine, 'lualatex')
  assert.doesNotMatch(JSON.stringify(created), /PRIVATE/)
  await render(2, manuscript('fragment'))
  assert.ok(button('只取版式').disabled && button('保留结构').disabled && button('创建新稿').disabled)
  await click('完整副本')
  await click('创建完整副本')
  assert.equal(created[1].source, 'fragment')
})
