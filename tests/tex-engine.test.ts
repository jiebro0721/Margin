import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

const { createTexEngine } = createRequire(import.meta.url)('../desktop/tex-engine.cjs')
const main = { path: 'main.tex', text: '\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}' }
const request = { action: 'compile', engine: 'pdflatex', entry: main.path, files: [main] }
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function hasTool(tool: string) {
  const binary = process.platform === 'win32' ? `${tool}.exe` : tool
  return process.env.PATH?.split(delimiter).some(dir => existsSync(join(dir, binary)))
}

// These tests run in their own Node test process. Keep TeX files under an
// isolated temporary parent so cleanup assertions never inspect other builds.
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'margin-engine-test-'))
  const previous = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR }
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = dir
  const engine = createTexEngine()
  t.after(async () => {
    await engine.dispose()
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(dir, { recursive: true, force: true })
  })
  return { dir, engine }
}

test('rejects paths, aliases, ambiguous file contents and CLI options before staging', async t => {
  const { engine, dir } = await fixture(t)
  for (const name of ['../a.tex', 'a/../../b.tex', 'C:/a.tex', 'C:main.tex', '/abs.tex', '\\\\share\\a.tex',
    'a\\..\\b.tex', 'd//a.tex', './a.tex', 'a\0b.tex', 'a:stream.tex', 'NUL.tex', 'd/COM1.tex', 'd./a.tex',
    '_MARGIN_BUILD/a.tex', 'nested/_margin_build/a.tex', 'nested/_margin_src/a.tex',
    '-draft.tex', '&format.tex', 'entry.tex ', 'main.pdf']) {
    const result = await engine.run({ ...request, entry: name, files: [{ ...main, path: name }] })
    assert.equal(result.ok, false, name)
    assert.match(result.error, /文件|路径|目录/, name)
    assert.equal(result.synctex, false)
    assert.equal(result.pdf, undefined)
  }
  for (const patch of [
    { engine: 'latexmk' }, { engine: 'constructor' }, { args: ['--version'] }, { entry: 'absent.tex' },
    { files: [] }, { files: [main, { ...main, path: 'MAIN.tex' }] },
    { files: [main, { ...main, path: 'a/b.tex' }, { ...main, path: 'A\\B.tex' }] },
    { files: [main, { ...main, path: 'main.tex/other.tex' }] }, { files: [{ ...main, text: 1 }] },
    { files: [{ ...main, text: '\ud800' }] }, { files: [{ ...main, base64: png }] },
    { files: [main, { path: 'a.png', text: 'x' }] }, { files: [main, { path: 'a.png', base64: 'abc**' }] },
    { files: [main, { path: 'a.exe', base64: png }] }, { files: [{ path: 'main.tex', base64: png }] },
    { files: [main, { path: 'a.pdf', base64: png }] },
    { engine: 'lualatex', files: [{ ...main, text: '%&anotherformat\n' + main.text }] },
  ]) {
    const result = await engine.run({ ...request, ...patch })
    assert.equal(result.ok, false)
    assert.match(result.error, /文件|快照|引擎|命令行|资源|文本/)
  }
  assert.deepEqual(await readdir(dir), [])
})

test('bounds file count and decoded bytes, including multibyte text', async t => {
  const { engine } = await fixture(t)
  const full = 'a'.repeat(8 * 1024 * 1024)
  const count = await engine.run({ ...request, files: Array(2049).fill(main) })
  assert.match(count.error, /2048/)
  const big = await engine.run({ ...request, files: [{ ...main, text: '文'.repeat(3 * 1024 * 1024) }] })
  assert.match(big.error, /8 MiB/)
  const aggregate = await engine.run({ ...request, files: [main,
    ...Array.from({ length: 28 }, (_, n) => ({ path: `source${n}.tex`, text: full }))] })
  assert.match(aggregate.error, /224 MiB/)
  const asset = await engine.run({ ...request, files: [main, { path: 'doc.pdf', base64: 'A'.repeat(45 * 1024 * 1024) }] })
  assert.match(asset.error, /32 MiB/)
})

test('reports literal out-of-project references without starting a compiler', async t => {
  const { engine, dir } = await fixture(t)
  for (const ref of ['\\input{../part}', '\\input ../part', '\\include{/part}',
    '\\includegraphics[width=1cm]{../figure.png}', '\\input{C:/part}']) {
    const result = await engine.run({ ...request, files: [{ ...main, text: `% sample\n${ref}` }] })
    assert.match(result.error, /工程范围/)
    assert.deepEqual([result.file, result.line], ['main.tex', 2])
  }
  assert.deepEqual(await readdir(dir), [])
})

test('nested jobs still reject escaping, unknown and output paths before staging', async t => {
  const { engine, dir } = await fixture(t)
  const entry = 'draft/part/main.tex'
  for (const ref of ['\\input{../../../other}', '\\input{../../missing}', '\\include{/other}',
    '\\includegraphics[width=1cm]{../../../../image.png}', '\\RequirePackage{C:/other}',
    '\\input{..\\..\\common}', '\\openout1=../../common.tex', '\\graphicspath{{../../../pics/}}',
    '\\setmainfont[Path=../../../fonts/]{test.ttf}', '\\input{../../../}', '\\openout\\writer=../../common.tex']) {
    const result = await engine.run({ ...request, entry, files: [
      { path: entry, text: `% example\n${ref}` }, { path: 'common.tex', text: 'Existing.' },
      { path: '...tex', text: 'Existing.' },
    ] })
    assert.match(result.error, /工程范围/, ref)
    assert.deepEqual([result.file, result.line], [entry, 2])
  }
  assert.deepEqual(await readdir(dir), [])
})

test('a missing local installation and a disposed window return structured failures', async t => {
  const { engine } = await fixture(t)
  const original = process.env.PATH
  try {
    process.env.PATH = ''
    const result = await engine.run(request)
    assert.equal(result.ok, false)
    assert.match(result.error, /找不到 pdflatex/)
    const full = 'a'.repeat(8 * 1024 * 1024)
    const files = Array.from({ length: 2048 }, (_, i) => ({ path: `doc${i}.tex`, text: i < 28 ? full : '' }))
    const largest = await engine.run({ ...request, entry: files[0].path, files })
    assert.match(largest.error, /找不到 pdflatex/)
  } finally {
    if (original === undefined) delete process.env.PATH
    else process.env.PATH = original
  }
  await Promise.all([engine.dispose(), engine.dispose()])
  assert.match((await engine.run(request)).error, /关闭/)
  assert.deepEqual(await engine.run({ action: 'forward', buildId: '', file: main.path, line: 1, column: 0 }), [])
})

test('a nested entry prefers its directory, can share parent assets and keeps project-root inputs', async t => {
  if (!hasTool('xelatex') || !hasTool('synctex')) return t.skip('xelatex and synctex required')
  const { engine, dir } = await fixture(t)
  const entry = 'volumes/language/main.ltx'
  const local = 'volumes/language/parts/chapter.tex'
  const shared = 'volumes/shared/chapter.tex'
  const root = 'from-root/chapter.tex'
  const text = String.raw`\documentclass{local}
\usepackage{graphicx}
\usepackage{styles/headings}
\graphicspath{{../../figures/}}
\begin{document}
\includegraphics[width=1cm]{dot.png}
\include{parts/chapter}
\input{../shared/chapter}
\newpage
\input{from-root/chapter}
\input ../../extra
\makeatletter\def\input@path{{../../from-root/}}\makeatother
\input{./from-root/more}
\end{document}`
  const files = [
    { path: entry, text },
    { path: 'local.cls', text: '\\WrongClass' },
    { path: 'volumes/language/local.cls', text: '\\ProvidesClass{local}\n\\LoadClass{article}' },
    { path: 'volumes/language/styles/headings.sty', text: '\\ProvidesPackage{headings}' },
    { path: 'figures/dot.png', base64: png },
    { path: 'parts/chapter.tex', text: '\\WrongChapter' },
    { path: local, text: 'Local.\\par\nLocal paragraph.\\par' },
    { path: shared, text: 'Shared.\\par\nShared paragraph.\\par' },
    { path: root, text: 'Root.\\par\nRoot paragraph.\\par' },
    { path: 'from-root/more.tex', text: 'More from root.' },
    { path: 'extra.tex', text: 'More.' },
    ...['cfg', 'fd', 'ldf', 'ist', 'bst', 'tikz', 'pgf', 'code.tex', 'ltx'].map(ext => ({ path: `support/extra.${ext}`, text: '' })),
  ]
  const compile = { ...request, engine: 'xelatex', entry, files }
  const result = await engine.run(compile)
  assert.equal(result.ok, true, result.log)
  assert.equal(result.synctex, true, result.log)
  assert.equal(files[0].text, text)
  assert.ok(!result.log.includes(dir))
  const forward = { action: 'forward', buildId: result.buildId, line: 2, column: 0 }
  for (const [file, page] of [[local, 2], [shared, 3], [root, 4]] as const) {
    const points = await engine.run({ ...forward, file })
    assert.equal(points[0]?.page, page, file)
    const hits = await engine.run({ action: 'inverse', buildId: result.buildId, ...points[0] })
    assert.deepEqual([hits[0]?.file, hits[0]?.line], [file, 2])
  }
  assert.deepEqual(await engine.run({ ...forward, file: 'parts/chapter.tex' }), [])
  for (const file of [shared, local, root, entry]) {
    const broken = files.map(item => item.path !== file ? item : { path: file,
      text: file === entry ? text.replace('\\begin{document}', '\\begin{document}\\MarginBadCommand') : 'Line one.\n\\MarginBadCommand' })
    const failed = await engine.run({ ...compile, files: broken })
    assert.equal(failed.ok, false)
    assert.match(failed.error, /未定义/, failed.log)
    assert.deepEqual([failed.file, failed.line], [file, file === entry ? 5 : 2])
  }
  assert.equal((await readdir(dir)).length, 1)
  await engine.dispose()
  assert.deepEqual(await readdir(dir), [])
})

for (const tool of ['pdflatex', 'xelatex']) {
  test(`${tool} runs two passes and round-trips PDF points to a snapshot source`, async t => {
    if (!hasTool(tool) || !hasTool('synctex')) return t.skip(`${tool} and synctex required`)
    const { engine, dir } = await fixture(t)
    const entry = '主 文稿.tex'
    const file = '章节/第一 节.tex'
    const result = await engine.run({ ...request, engine: tool, entry, files: [
      { path: entry, text: String.raw`\documentclass{local}
\usepackage{graphicx}
\begin{document}
\section{First}\label{a}
\includegraphics[width=1cm]{images/dot.png}
\newpage
\input{章节/第一 节}
\ref{a}
\end{document}` },
      { path: 'local.cls', text: '\\ProvidesClass{local}\n\\LoadClass{article}' },
      { path: file, text: 'First paragraph.\\par\nSecond paragraph.\\par' },
      { path: 'images/dot.png', base64: png }, { path: 'unused.tex', text: 'unused' },
    ] })
    assert.equal(result.ok, true, result.log)
    assert.ok(result.pdf instanceof Uint8Array)
    assert.equal(Buffer.from(result.pdf.subarray(0, 5)).toString(), '%PDF-')
    assert.equal(result.synctex, true, result.log)
    assert.match(result.log, /第 1 遍/)
    assert.doesNotMatch(result.log.split('第 2 遍')[1], /undefined references/)
    assert.ok(!result.log.includes(dir))
    const forward = { action: 'forward', buildId: result.buildId, file, line: 2, column: 0 }
    const points = await engine.run({ ...forward, file: file.replace('/', '\\') })
    assert.ok(points.length)
    assert.equal(points[0].page, 2)
    assert.ok(points[0].x > 0 && points[0].y > 0)
    const inverse = { action: 'inverse', buildId: result.buildId, ...points[0] }
    const candidates = await engine.run(inverse)
    assert.deepEqual([candidates[0]?.file, candidates[0]?.line], [file, 2])
    assert.equal(new Set(candidates.map((value: object) => JSON.stringify(value))).size, candidates.length)
    for (const invalid of [{ ...forward, file: 'unused.tex' }, { ...forward, file: 'images/dot.png' },
      { ...forward, file: '../main.tex' }, { ...forward, buildId: 'stale' }, { ...forward, line: -1 },
      { ...inverse, page: 0 }, { ...inverse, x: NaN }, { ...inverse, y: Infinity }]) {
      assert.deepEqual(await engine.run(invalid), [])
    }
    const other = createTexEngine()
    assert.deepEqual(await other.run(inverse), [])
    await other.dispose()
    const failed = await engine.run({ ...request, engine: tool, files: [
      { ...main, text: main.text.replace('Hello', '\\input{sec/part}') },
      { path: 'sec/part.tex', text: 'Text.\n\\MarginUndefinedCommand' },
    ] })
    assert.equal(failed.ok, false)
    assert.match(failed.error, /未定义/)
    assert.deepEqual([failed.file, failed.line], ['sec/part.tex', 2])
    assert.notEqual(failed.buildId, result.buildId)
    assert.deepEqual(await engine.run(forward), points)
    assert.deepEqual(await engine.run({ ...inverse, buildId: failed.buildId }), [])
    assert.equal((await readdir(dir)).length, 1)
    const next = await engine.run({ ...request, engine: tool })
    assert.equal(next.ok, true, next.log)
    assert.deepEqual(await engine.run(forward), [])
    assert.equal((await readdir(dir)).length, 1)
    await engine.dispose()
    assert.deepEqual(await readdir(dir), [])
  })
}

test('new builds supersede pending ones, cancellation and disposal clean only owned files', async t => {
  if (!hasTool('pdflatex')) return t.skip('pdflatex required')
  const { engine, dir } = await fixture(t)
  const sentinel = join(dir, 'untouched.txt')
  await writeFile(sentinel, 'original')
  const first = engine.run(request)
  const second = engine.run(request)
  assert.match((await first).error, /取消/)
  const good = await second
  assert.equal(good.ok, true, good.log)
  const existing = await readdir(dir)
  const running = engine.run(request)
  for (let i = 0; i < 400; i++) {
    const newDir = (await readdir(dir)).find(name => !existing.includes(name))
    if (newDir && existsSync(join(dir, newDir, main.path))) break
    await delay(5)
  }
  assert.deepEqual(await engine.run({ action: 'cancel' }), { ok: true })
  assert.match((await running).error, /取消/)
  assert.deepEqual(await readdir(dir), existing)
  const final = engine.run(request)
  await engine.dispose()
  assert.match((await final).error, /取消/)
  assert.deepEqual(await readdir(dir), ['untouched.txt'])
  assert.equal(await readFile(sentinel, 'utf8'), 'original')
})

test('a first-pass PDF is never published if the final pass produces no pages', async t => {
  if (!hasTool('pdflatex')) return t.skip('pdflatex required')
  const { engine, dir } = await fixture(t)
  const result = await engine.run({ ...request, files: [{ ...main, text: String.raw`\documentclass{article}
\begin{document}
\ifcsname r@test\endcsname\else First pass only.\label{test}\fi
\end{document}` }] })
  assert.equal(result.ok, false)
  assert.match(result.log, /第 2 遍/)
  assert.match(result.error, /没有生成 PDF/)
  assert.equal(result.pdf, undefined)
  assert.deepEqual(await readdir(dir), [])
})
