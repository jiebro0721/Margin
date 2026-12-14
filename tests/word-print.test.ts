import assert from 'node:assert/strict'
import { execFileSync, type SpawnOptions } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Document, Packer, Paragraph, SimpleField } from 'docx'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'

const require = createRequire(import.meta.url)
const { wordPrint }: { wordPrint: (data: unknown) => Promise<Uint8Array> } = require('../desktop/word-print.cjs')
const { DocumentError, MAX_BYTES } = require('../desktop/files.cjs')
const windows = { skip: process.platform !== 'win32' }
const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const script = readFileSync(new URL('../desktop/word-print.ps1', import.meta.url), 'utf8')
const zip = () => zipSync({ 'word/document.xml': strToU8('<document/>') })

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "word ' $() & 文档-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  t.mock.method(require('node:os'), 'tmpdir', () => root)
  return root
}

test('accepts only bounded DOCX bytes and never a path, command or request object', async t => {
  const run = t.mock.method(require('node:child_process'), 'spawn', () => assert.fail('unexpected worker'))
  for (const invalid of [null, '', 'source.docx', { data: zip() }, new DataView(new ArrayBuffer(32)), strToU8('%PDF-1.7')]) {
    await assert.rejects(wordPrint(invalid), DocumentError)
  }
  const huge = new Uint8Array(MAX_BYTES + 1)
  huge.set(zip())
  await assert.rejects(wordPrint(huge), /64 MiB/)
  if (process.platform !== 'win32') await assert.rejects(wordPrint(zip()), /Windows.*Word/)
  assert.equal(run.mock.calls.length, 0)
})

test('stages an immutable export snapshot and runs only the fixed script, once at a time', windows, async t => {
  const root = await fixture(t)
  const original = zip()
  const input = original.slice()
  const pdf = strToU8('%PDF-1.7\n%%EOF')
  let staged: Buffer | undefined
  const run = t.mock.method(require('node:child_process'), 'spawn', (_exe: string, _args: string[], opts: SpawnOptions) => {
    const dir = opts.env!.MARGIN_WORD_DIR!
    staged = readFileSync(join(dir, 'preview.docx'))
    writeFileSync(join(dir, 'preview.pdf'), pdf)
    const worker = new EventEmitter()
    setImmediate(() => worker.emit('close', 0))
    return worker
  })
  const pending = wordPrint(input)
  input.fill(0)
  await assert.rejects(wordPrint(original), /等待/)
  assert.deepEqual(await pending, pdf)
  assert.deepEqual(staged, Buffer.from(original))
  assert.equal(run.mock.calls.length, 1)
  const [exe, args, opts] = run.mock.calls[0].arguments
  assert.equal(exe, powershell)
  assert.deepEqual(args, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', script])
  assert.equal(opts.shell, false)
  assert.equal(opts.windowsHide, true)
  assert.equal(opts.env.MARGIN_WORD_DIR.startsWith(join(root, 'margin-word-')), true)
  assert.deepEqual(await readdir(root), [])
})

test('missing Word, isolation failures, native errors and invalid output never disclose a path', windows, async t => {
  const root = await fixture(t)
  let status = 0
  t.mock.method(require('node:child_process'), 'spawn', (_exe: string, _args: string[], opts: SpawnOptions) => {
    const worker = new EventEmitter()
    if (!status) writeFileSync(join(opts.env!.MARGIN_WORD_DIR!, 'preview.pdf'), 'invalid')
    setImmediate(() => status < 0 ? worker.emit('error', Error(root)) : worker.emit('close', status))
    return worker
  })
  for (const [code, hint] of [[20, /安全/], [21, /安装.*Word/], [22, /独立/], [23, /Word/], [-1, /PowerShell/], [0, /Word/]] as const) {
    status = code
    await assert.rejects(wordPrint(zip()), error => {
      assert.ok(error instanceof Error && error instanceof DocumentError)
      assert.match(error.message, hint)
      return !error.message.includes(root)
    })
    assert.deepEqual(await readdir(root), [])
  }
})

test('timeout terminates only the worker and cleans the staged files', windows, async t => {
  const root = await fixture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const worker = new EventEmitter()
  const kill = t.mock.fn(() => worker.emit('close', null))
  t.mock.method(require('node:child_process'), 'spawn', () => {
    setImmediate(() => t.mock.timers.tick(90000))
    return Object.assign(worker, { kill })
  })
  await assert.rejects(wordPrint(zip()), /超时/)
  assert.equal(kill.mock.calls.length, 1)
  assert.deepEqual(await readdir(root), [])
})

test('Windows package validation permits local fields and inert links, and blocks active content before COM', windows, async t => {
  const root = await fixture(t)
  const safe = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph({ children: [
    new SimpleField('SEQ Equation \\* ARABIC', '1'), new SimpleField('REF Bookmark \\h'), new SimpleField('PAGE'),
  ] })] }] }))
  const parts = unzipSync(safe)
  const main = 'word/document.xml'
  const rels = 'word/_rels/document.xml.rels'
  const rel = (type: string, target: string, mode = 'External') => `<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}" TargetMode="${mode}"/>`
  const hyperlink = rel('hyperlink', 'https://example.invalid/')
  function sample(body = '', relationship = '', extra: Record<string, Uint8Array> = {}) {
    return zipSync({ ...parts,
      [main]: strToU8(strFromU8(parts[main]).replace('<w:body>', `<w:body>${body}`)),
      [rels]: strToU8(strFromU8(parts[rels]).replace('</Relationships>', `${relationship}</Relationships>`)),
      ...extra,
    })
  }
  const cases = {
    fields: safe,
    link: sample('<w:hyperlink r:id="rId99"><w:r><w:t>link</w:t></w:r></w:hyperlink>', hyperlink),
    remote: sample('', rel('image', 'https://example.invalid/img.png')),
    template: sample('', rel('attachedTemplate', 'https://example.invalid/doc.dotx')),
    disguised: sample('<a:blip xmlns:a="urn:drawing" r:embed="rId99"/>', hyperlink),
    localFile: sample('', rel('hyperlink', 'file:///unknown')),
    direct: sample('<v:imagedata src="https://example.invalid/img.png"/>'),
    field: sample('<w:fldSimple w:instr="INCLU&#68;EPICTURE"/>'),
    split: sample('<w:instrText>D</w:instrText><w:instrText>DEAUTO</w:instrText>'),
    header: sample('', '', { 'word/header1.xml': strToU8('<hdr><instrText>LINK</instrText></hdr>') }),
    object: sample('<w:object/>'),
    chunk: sample('<w:altChunk/>'),
    macro: sample('', '', { 'word/vbaProject.bin': new Uint8Array(1) }),
    macroType: sample('', '', { '[Content_Types].xml': strToU8(strFromU8(parts['[Content_Types].xml']).replace('wordprocessingml.document.main', 'wordprocessingml.document.macroEnabled.main')) }),
    duplicate: sample('', '', { 'word/DOCUMENT.xml': parts[main] }),
    dtd: sample('', '', { [main]: strToU8('<!DOCTYPE document><document/>') }),
  }
  for (const [name, data] of Object.entries(cases)) await writeFile(join(root, `${name}.docx`), data)

  // Load just the type declarations from the shipped worker. This test never
  // starts Word or passes a rejected synthetic document to an Office process.
  const types = script.match(/Add-Type -ReferencedAssemblies[\s\S]+?\r?\n'@/)?.[0]
  assert.ok(types && !types.includes('Word.Application'))
  const check = `$ErrorActionPreference = 'Stop'
${types}
foreach ($path in [IO.Directory]::GetFiles($env:MARGIN_WORD_DIR, '*.docx')) {
    $file = [IO.File]::OpenRead($path)
    try { [WordPackage]::Check($file); [IO.Path]::GetFileNameWithoutExtension($path) }
    catch { continue }
    finally { $file.Dispose() }
}`
  const accepted = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', check], {
    env: { ...process.env, MARGIN_WORD_DIR: root }, encoding: 'utf8', timeout: 30000, windowsHide: true,
  })
  assert.deepEqual(accepted.trim().split(/\r?\n/).sort(), ['fields', 'link'])
})
