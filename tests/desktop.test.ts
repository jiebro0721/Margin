import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { link, mkdtemp, readFile, readdir, rm, truncate, unlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DesktopBridge } from '../src/desktop.d.ts'

const require = createRequire(import.meta.url)
interface Dialogs {
  chooseOpen: () => string | null
  chooseSave: (name: string, ext: string) => string | null
  printToPDF: (options: object) => Promise<Uint8Array>
}
const { createDocumentIO, MAX_BYTES, messageFor }: {
  createDocumentIO: (dialogs: Dialogs) => Omit<DesktopBridge, 'setDirty'>
  MAX_BYTES: number
  messageFor: (error: unknown) => string
} = require('../desktop/files.cjs')
const { ENTRY, resource } = require('../desktop/resources.cjs')

const bytes = (text: string) => new TextEncoder().encode(text)
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')

async function fixture(t: TestContext, options: Partial<Dialogs> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'margin-desktop-'))
  t.after(() => rm(dir, {recursive: true, force: true}))
  const pick = {open: null as string | null, save: null as string | null}
  const dialogs: Dialogs = {
    chooseOpen: () => pick.open, chooseSave: () => pick.save,
    printToPDF: async () => bytes('%PDF'), ...options,
  }
  return {dir, pick, dialogs, io: createDocumentIO(dialogs)}
}

test('opening a project grants an opaque per-window handle; successful saves advance its digest', async t => {
  const {dir, io, pick, dialogs} = await fixture(t)
  const file = pick.open = join(dir, '手记.margin')
  await writeFile(file, '第一版')
  const opened = await io.open()
  assert.ok(opened?.handle)
  assert.equal(opened.name, '手记.margin')
  assert.equal(opened.digest, sha(bytes('第一版')))
  assert.deepEqual(opened.data, bytes('第一版'))
  assert.equal(JSON.stringify(opened).includes('margin-desktop-'), false)
  await assert.rejects(createDocumentIO(dialogs).save(opened), /凭据/)
  await assert.rejects(io.save({...opened, digest: undefined}), /凭据/)
  await assert.rejects(io.save({...opened, handle: file}), /凭据/)
  await assert.rejects(io.save({...opened, name: '文档.tex'}), /凭据/)
  const saved = await io.save({...opened, data: bytes('第二版')})
  assert.deepEqual(saved, {name: opened.name, handle: opened.handle, digest: sha(bytes('第二版'))})
  await assert.rejects(io.save(opened), /凭据/)
  assert.equal(await readFile(file, 'utf8'), '第二版')
  assert.deepEqual(await readdir(dir), ['手记.margin'])
})

test('an external rewrite or deletion never gets clobbered and staging files are cleaned up', async t => {
  const {dir, io, pick} = await fixture(t)
  const file = pick.save = join(dir, '草稿.margin')
  const saved = await io.save({name: '未命名.margin', data: bytes('abc')})
  assert.ok(saved?.handle)
  assert.equal(saved.name, '草稿.margin')
  const next = {...saved, data: bytes('next')}
  await writeFile(file, 'xyz') // A same-size rewrite is still a conflict.
  await assert.rejects(io.save(next), /磁盘/)
  assert.equal(await readFile(file, 'utf8'), 'xyz')
  await assert.rejects(io.save({name: saved.name, data: next.data}), /已有工程/)
  await unlink(file)
  await assert.rejects(io.save(next), /磁盘/)
  assert.deepEqual(await readdir(dir), [])
})

test('imports never grant a write handle and exports require a dialog even on repeat', async t => {
  const {dir, io, pick} = await fixture(t)
  const source = pick.open = join(dir, '原件.DOCX')
  const data = new Uint8Array([0, 10, 128, 255])
  await writeFile(source, data)
  const opened = await io.open()
  assert.deepEqual(opened, {name: '原件.DOCX', data})
  pick.save = source
  const request = {name: '导出.docx', data: bytes('output')}
  await assert.rejects(io.save(request), /原件/)
  const alias = pick.save = join(dir, '别名.docx')
  await link(source, alias)
  await assert.rejects(io.save(request), /链接/)
  assert.deepEqual(await readFile(source), Buffer.from(data))
  pick.save = join(dir, '副本.docx')
  assert.deepEqual(await io.save(request), {name: '副本.docx'})
  pick.save = null
  assert.equal(await io.save(request), null)
  assert.equal(await readFile(join(dir, '副本.docx'), 'utf8'), 'output')
})

test('exports only replace unmodified copies made in the current window, not dropped or restored originals', async t => {
  const {dir, io, pick, dialogs} = await fixture(t)
  const original = pick.save = join(dir, '拖入稿.tex')
  const request = {name: '结果.tex', data: bytes('one')}
  await writeFile(original, 'original')
  await assert.rejects(io.save(request), /新文件名/)
  assert.equal(await readFile(original, 'utf8'), 'original')
  const copy = pick.save = join(dir, request.name)
  assert.deepEqual(await io.save(request), {name: request.name})
  await assert.rejects(createDocumentIO(dialogs).save(request), /新文件名/)
  assert.deepEqual(await io.save({...request, data: bytes('two')}), {name: request.name})
  assert.equal(await readFile(copy, 'utf8'), 'two')
  await writeFile(copy, 'manual edit')
  await assert.rejects(io.save(request), /新文件名/)
  assert.equal(await readFile(copy, 'utf8'), 'manual edit')
})

test('compiled PDF and source ZIP require matching signatures and protect existing files', async t => {
  const {dir, pick, io} = await fixture(t)
  for (const [name, signature] of [['论文.pdf', '%PDF-1.7'], ['工程.zip', 'PK\x03\x04']]) {
    const data = bytes(signature)
    assert.equal(await io.saveBuild({name, data}), null)
    const path = pick.save = join(dir, name)
    await assert.rejects(io.saveBuild({name, data: bytes('wrong format')}), /PDF 或 ZIP/)
    assert.deepEqual(await io.saveBuild({name, data}), {name})
    assert.equal(await readFile(path, 'utf8'), signature)
    await writeFile(path, 'external edit')
    await assert.rejects(io.saveBuild({name, data}), /新文件名/)
    assert.equal(await readFile(path, 'utf8'), 'external edit')
    pick.save = null
  }
  await assert.rejects(io.saveBuild({name:'工程.tex',data:bytes('%PDF-1.7')}))
})

test('cancels, invalid names, unsupported extensions, size limits and native errors fail safely', async t => {
  const {dir, io, pick} = await fixture(t, {printToPDF: () => assert.fail('cancel must not print')})
  const data = bytes('test')
  assert.equal(await io.open(), null)
  assert.equal(await io.save({name: 'new.margin', data}), null)
  assert.equal(await io.exportPdf({name: 'new.pdf'}), false)
  for (const name of ['../bad.tex', 'C:\\a.txt', 'NUL.margin', 'a:secret.txt', 'x.exe', 'x.pdf', '.margin']) {
    await assert.rejects(io.save({name, data}))
  }
  await assert.rejects(io.save({name: 'a.margin', data: new Uint8Array()}), /空工程/)
  await assert.rejects(io.exportPdf({name: 'x.pdf', width: 1200}), /尺寸/)
  pick.save = join(dir, 'wrong.tex')
  await assert.rejects(io.save({name: 'a.margin', data}), /扩展名/)
  assert.deepEqual(await readdir(dir), [])
  pick.open = join(dir, 'large.txt')
  await writeFile(pick.open, '')
  await truncate(pick.open, MAX_BYTES + 1)
  await assert.rejects(io.open(), /64 MiB/)
  assert.equal(messageFor(new Error(`read failure: ${dir}`)).includes(dir), false)
})

test('one simultaneous save wins; the other cannot overwrite it or reopen a dialog', async t => {
  const {dir, io, pick} = await fixture(t)
  const file = pick.save = join(dir, '并发.margin')
  const saved = await io.save({name: '并发.margin', data: bytes('base')})
  assert.ok(saved)
  const first = io.save({...saved, data: bytes('one')})
  await assert.rejects(io.save({...saved, data: bytes('two')}), /等待/)
  assert.ok(await first)
  assert.equal(await readFile(file, 'utf8'), 'one')
})

test('PDF uses CSS sizes in inches, protects the source and detects changes while printing', async t => {
  const options: object[] = []
  let race = false
  const {dir, io, pick} = await fixture(t, {printToPDF: async settings => {
    options.push(settings)
    if (race && pick.save) await writeFile(pick.save, 'external')
    return bytes('%PDF')
  }})
  const source = pick.open = pick.save = join(dir, '原文.pdf')
  await writeFile(source, 'original')
  await io.open()
  const request = {name: '输出.pdf'}
  await assert.rejects(io.exportPdf(request), /原件/)
  assert.equal(options.length, 0)
  const output = pick.save = join(dir, request.name)
  assert.equal(await io.exportPdf({...request, width: 1536, height: 864}), true)
  assert.deepEqual(options[0], {
    pageSize: {width: 16, height: 9}, preferCSSPageSize: true, printBackground: true,
    margins: {top: 0, right: 0, bottom: 0, left: 0},
  })
  assert.equal(await readFile(output, 'utf8'), '%PDF')
  race = true
  await assert.rejects(io.exportPdf(request), /磁盘/)
  assert.equal((options[1] as {pageSize: string}).pageSize, 'A4')
  assert.equal(await readFile(output, 'utf8'), 'external')
  await unlink(output)
  await assert.rejects(io.exportPdf(request), /磁盘/)
  assert.equal(await readFile(output, 'utf8'), 'external')
  assert.equal(await readFile(source, 'utf8'), 'original')
  assert.deepEqual((await readdir(dir)).filter(name => name.endsWith('.tmp')), [])
})

test('desktop resources are limited to the entry page and local build assets', () => {
  assert.equal(resource(ENTRY).name, 'index.html')
  assert.equal(resource('margin://app/assets/pdf.worker-AbC.mjs').type, 'text/javascript')
  assert.equal(resource('margin://app/assets/KaTeX_Main-Regular-a02.woff2').type, 'font/woff2')
  assert.equal(resource('margin://app/assets/Adobe-GB1-0_abc.bcmap').type, 'application/octet-stream')
  assert.equal(resource('margin://app/assets/FoxitSymbol-abc.pfb').type, 'application/octet-stream')
  for (const url of ['https://app/index.html', 'file:///index.html', 'margin://app.evil/index.html',
    'margin://app/assets/../desktop/main.cjs', 'margin://app/assets/%2e%2e%2fmain.js',
    'margin://app/assets/a\\b.js', 'margin://app/index.html?x', 'margin://app/assets/x.html']) {
    assert.equal(resource(url), null)
  }
})
