import assert from 'node:assert/strict'
import { test } from 'node:test'
import { crc32 } from 'node:zlib'
import type { TexFile } from '../src/core/model.ts'
import { byteLimit, decodeProject, encodeProject, fromBase64, newProject, projectByteLimit, texLimits, toBase64 } from '../src/core/project.ts'

const MiB = 1024 * 1024
const tree = (files: TexFile[], source = '正文') => newProject('工程', {kind: 'manuscript', source,
  tex: {engine: 'xelatex', entry: '主文件.ltx', files}})

test('small projects stay JSON and legacy projects reopen with all supported TeX text files', () => {
  assert.equal(byteLimit, 64 * MiB)
  assert.equal(projectByteLimit, 320 * MiB)
  const p = tree(['cfg', 'FD', 'ldf', 'ist'].map(ext => ({path: `class/config.${ext}`, text: '% 本地配置'})))
  assert.deepEqual(JSON.parse(new TextDecoder().decode(encodeProject(p))), p)
  assert.deepEqual(decodeProject(new TextEncoder().encode(JSON.stringify(p))), p)
})

test('large trees pack one raw block for shared resources across all paths and checkpoints', () => {
  const bytes = new Uint8Array(2 * MiB).fill(0x82)
  const base64 = toBase64(bytes)
  const files: TexFile[] = Array.from({length: 40}, (_, i) => ({path: `fonts/${i}.otf`, base64}))
  files.push({path: '章/part.tex', text: '\ufeff引言 🌨\r\n'}, {path: 'empty.cfg', text: ''})
  const p = tree(files)
  p.original = {name: 'source.pdf', base64}
  assert.ok(p.content.kind === 'manuscript')
  for (let i = 0; i < 25; i++) p.checkpoints.push({label: `校稿 ${i}`, created: i, comments: [],
    content: {...p.content, source: `正文 ${i}`}})
  const saved = encodeProject(p)
  assert.ok(saved.length > bytes.length && saved.length < bytes.length + 128 * 1024)
  assert.equal(Buffer.from(saved.subarray(0, 8)).toString(), 'MARGIN2\n')
  assert.equal(new DataView(saved.buffer).getUint32(12, true), crc32(saved.subarray(16)))
  const offset = new Uint8Array(saved.length + 9)
  offset.set(saved, 3)
  assert.deepEqual(decodeProject(offset.subarray(3, 3 + saved.length)), p)
  saved[saved.length - 1] ^= 1
  assert.throws(() => decodeProject(saved))
})

test('TeX limits include the entry and count each path even when bytes are shared', () => {
  const many = Array.from({length: 2047}, (_, i) => ({path: `s/${i}.tex`, text: ''}))
  const p = tree(many)
  assert.deepEqual(decodeProject(encodeProject(p)), p)
  assert.throws(() => encodeProject(tree([...many, {path: 'extra.tex', text: ''}])))
  const text = 'a'.repeat(texLimits.text)
  const files = Array.from({length: 28}, (_, i) => ({path: `${i}.tex`, text}))
  assert.ok(encodeProject(tree(files, '')).length < 9 * MiB)
  assert.throws(() => encodeProject(tree(files, 'x')))
  assert.throws(() => encodeProject(tree([], text.slice(1) + '文')))
  assert.throws(() => encodeProject(tree([{path: 'body.tex', text: 'a\0b'}])))
  // 32 MiB plus one has the same Base64 character count as exactly 32 MiB.
  const excess = 'A'.repeat(Math.ceil(texLimits.binary / 3) * 4)
  assert.throws(() => encodeProject(tree([{path: 'font.ttf', base64: excess}])))
  for (const base64 of ['ABC', 'A###', 'A==A', '/x==', 'AA==AAAA', 'AA==    ']) {
    assert.throws(() => encodeProject(tree([{path: 'font.ttf', base64}])))
  }
})

// Assemble independently of the encoder, including a correct checksum for
// malformed manifests so the decoder has to check the actual structure.
function container(manifest: unknown, parts: Buffer[]) {
  const json = Buffer.from(JSON.stringify(manifest))
  const data = Buffer.concat([Buffer.from('MARGIN2\n'), Buffer.alloc(8), json, ...parts.flatMap(part => {
    const length = Buffer.alloc(4)
    length.writeUInt32LE(part.length)
    return [length, part]
  })])
  data.writeUInt32LE(json.length, 8)
  data.writeUInt32LE(crc32(data.subarray(16)), 12)
  return data
}

test('binary reader rejects unsafe paths, wrong indices, incompatible or extra blocks and bad lengths', () => {
  const blocks = [Buffer.from('正文'), Buffer.from('payload')]
  const manifest = tree([{path: 'a.pdf', base64: '1'}], '0')
  const valid = container(manifest, blocks)
  assert.deepEqual(decodeProject(valid), {...manifest, content: tree([{path: 'a.pdf', base64: 'cGF5bG9hZA=='}]).content})
  for (const path of ['../a.pdf', 'C:/a.pdf', 'x\\a.pdf', 'NUL.pdf', 'a.svg', '_MARGIN_SRC/a.pdf', '_margin_build/a.pdf']) {
    assert.throws(() => decodeProject(container(tree([{path, base64: '1'}], '0'), blocks)))
  }
  for (const id of ['0', '01', '2', '-1', '__proto__']) {
    assert.throws(() => decodeProject(container(tree([{path: 'a.pdf', base64: id}], '0'), blocks)))
  }
  assert.throws(() => decodeProject(container(manifest, [Buffer.from([0xff]), blocks[1]])))
  assert.throws(() => decodeProject(container(manifest, [...blocks, Buffer.alloc(0)])))
  assert.throws(() => decodeProject(container(manifest, blocks.slice(0, 1))))
  for (const length of [0, 4, 8, 10, 16, valid.length - 1]) assert.throws(() => decodeProject(valid.subarray(0, length)))
  valid.writeUInt32LE(0xffffffff, 16 + valid.readUInt32LE(8))
  valid.writeUInt32LE(crc32(valid.subarray(16)), 12)
  assert.throws(() => decodeProject(valid))
})

test('Base64 fallback handles chunk boundaries, padding and nonzero view offsets', () => {
  const data = Uint8Array.from({length: 140_003}, (_, i) => i % 251)
  const nodeBuffer = Buffer
  const native = Object.getOwnPropertyDescriptor(Uint8Array, 'fromBase64')
  const prototype = Object.getOwnPropertyDescriptor(Uint8Array.prototype, 'toBase64')
  const globalBuffer = Object.getOwnPropertyDescriptor(globalThis, 'Buffer')
  try {
    Reflect.deleteProperty(Uint8Array, 'fromBase64')
    Reflect.deleteProperty(Uint8Array.prototype, 'toBase64')
    assert.equal(toBase64(data), nodeBuffer.from(data).toString('base64'))
    Reflect.deleteProperty(globalThis, 'Buffer')
    for (const size of [0, 1, 2, 0x6000, 0x6001, 0xc000, 0xc001, 140_000]) {
      const view = data.subarray(3, 3 + size)
      assert.equal(toBase64(view), nodeBuffer.from(view).toString('base64'))
      assert.deepEqual(fromBase64(toBase64(view)), view)
    }
    assert.throws(() => fromBase64('A'.repeat(0x8000 - 2) + '==AAAA'))
  } finally {
    if (globalBuffer) Object.defineProperty(globalThis, 'Buffer', globalBuffer)
    if (native) Object.defineProperty(Uint8Array, 'fromBase64', native)
    if (prototype) Object.defineProperty(Uint8Array.prototype, 'toBase64', prototype)
  }
})
