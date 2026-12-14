import type { DocumentBody } from './model.ts'
import type { Project } from './project.ts'

const MiB = 1024 * 1024
export const byteLimit = 64 * MiB
export const projectByteLimit = 320 * MiB
export const texLimits = {files: 2048, total: 224 * MiB, text: 8 * MiB, binary: 32 * MiB} as const
export const checkpointLimit = 25

// The renderer supports the native methods. Node 22 and older browsers need
// fallbacks that never expand an entire file into arguments or a JS array.
export function toBase64(data: Uint8Array) {
  const bytes = data as Uint8Array & {toBase64?(): string}
  if (bytes.toBase64) return bytes.toBase64()
  if (typeof Buffer !== 'undefined') return Buffer.from(data.buffer, data.byteOffset, data.length).toString('base64')
  const alphabet = utf8.encode('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/')
  const chunk = new Uint8Array(65536), parts = []
  let i = 0, pos = 0
  for (; i + 2 < data.length; i += 3) {
    const n = data[i] << 16 | data[i + 1] << 8 | data[i + 2]
    chunk[pos++] = alphabet[n >>> 18]
    chunk[pos++] = alphabet[n >>> 12 & 63]
    chunk[pos++] = alphabet[n >>> 6 & 63]
    chunk[pos++] = alphabet[n & 63]
    if (pos === chunk.length) {
      parts.push(textDecoder.decode(chunk))
      pos = 0
    }
  }
  if (pos) parts.push(textDecoder.decode(chunk.subarray(0, pos)))
  if (i < data.length) parts.push(btoa(String.fromCharCode(...data.subarray(i))))
  return parts.join('')
}

export function fromBase64(encoded: string) {
  const typed = Uint8Array as typeof Uint8Array & {fromBase64?(s: string): Uint8Array<ArrayBuffer>}
  if (typed.fromBase64) return typed.fromBase64(encoded)
  const clean = encoded.replace(/[\t\n\f\r ]/g, '')
  const result = new Uint8Array(base64Size(clean))
  for (let pos = 0, i = 0; i < clean.length; i += 0x8000) {
    const part = clean.slice(i, i + 0x8000)
    if (i + part.length < clean.length && part.includes('=')) throw Error('无效的 Base64 数据。')
    const chunk = atob(part)
    for (let j = 0; j < chunk.length; j++) result[pos++] = chunk.charCodeAt(j)
  }
  return result
}

function base64Size(value: string) {
  return Math.floor(value.length * 3 / 4) - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0)
}

const utf8 = new TextEncoder()
const textDecoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true})
type Base64Target = Uint8Array & {
  setFromBase64?(value: string, options?: {lastChunkHandling: 'strict'}): {read: number; written: number}
}
export type ResourceKind = 'text' | 'binary' | 'original'
const maxSize = {text: texLimits.text, binary: texLimits.binary, original: byteLimit}

// Only transform payload fields. Paths, file names and arbitrary user text
// outside those fields never designate storage keys or external files.
export function mapResources(project: Project, map: (value: string, kind: ResourceKind) => string): Project {
  // A container manifest hasn't gone through the full project schema yet.
  if (!Array.isArray(project.checkpoints) || project.checkpoints.length > checkpointLimit) throw Error('版本快照列表无效。')
  function body(content: DocumentBody): DocumentBody {
    if (content.kind !== 'manuscript' || !content.tex) return content
    if (!Array.isArray(content.tex.files) || content.tex.files.length >= texLimits.files) throw Error('工程文件列表无效。')
    const source = map(content.source, 'text')
    const files = content.tex.files.map(file => file.text !== undefined
      ? {...file, text: map(file.text, 'text')}
      : {...file, base64: map(file.base64!, 'binary')})
    return {...content, source, tex: {...content.tex, files}}
  }
  const result = {...project, content: body(project.content),
    checkpoints: project.checkpoints.map(checkpoint => ({...checkpoint, content: body(checkpoint.content)}))}
  if (project.original) result.original = {...project.original, base64: map(project.original.base64, 'original')}
  return result
}

// Strict decoding also checks the unused bits. Matching the exact length
// rejects whitespace and padding anywhere except at the end of the last chunk.
const scratch: Base64Target = new Uint8Array(3 * 65536)
function validBase64(value: string) {
  if (value.length % 4 !== 0) return false
  if (scratch.setFromBase64) {
    let total = 0
    try {
      for (let i = 0; i < value.length; i += 4 * 65536) {
        const part = value.slice(i, i + 4 * 65536)
        const {read, written} = scratch.setFromBase64(part, {lastChunkHandling: 'strict'})
        if (read !== part.length) return false
        total += written
      }
    } catch { return false }
    return total === base64Size(value)
  }
  if (!/^[a-zA-Z0-9+/]*={0,2}$/.test(value)) return false
  // Nonzero unused bits would silently change on conversion to raw bytes.
  if (value.endsWith('==')) return /[AQgw]/.test(value.at(-3)!)
  if (value.endsWith('=')) return /[AEIMQUYcgkosw048]/.test(value.at(-2)!)
  return true
}

/** Check each distinct payload once, but charge every path in each tree. */
export function validResources(project: Project) {
  const textSizes = new Map<string, number>(), binaries = new Set<string>()
  function textSize(text: string) {
    const known = textSizes.get(text)
    if (known !== undefined) return known
    if (text.length > texLimits.text || /[\0\ud800-\udfff]/u.test(text)) return Infinity
    const size = utf8.encode(text).length
    textSizes.set(text, size)
    return size
  }
  if (project.original && (base64Size(project.original.base64) > byteLimit || !validBase64(project.original.base64))) return false
  for (const {content} of [project, ...project.checkpoints]) {
    if (content.kind !== 'manuscript' || !content.tex) continue
    let total = textSize(content.source)
    if (total > texLimits.text) return false
    for (const file of content.tex.files) {
      if (file.text !== undefined) {
        const size = textSize(file.text)
        if (size > texLimits.text) return false
        total += size
      } else {
        const data = file.base64!
        const size = base64Size(data)
        if (size > texLimits.binary || !binaries.has(data) && !validBase64(data)) return false
        binaries.add(data)
        total += size
      }
      if (total > texLimits.total) return false
    }
  }
  return true
}

// MARGIN2 LF | uint32 JSON byte length | uint32 CRC-32 of the remainder |
// UTF-8 v1 project with decimal payload indices | (uint32 byte length | bytes)*
// All integers are little endian. New indices must occur in order of first use.
const magic = utf8.encode('MARGIN2\n')
const header = magic.length + 8
// Process eight bytes at a time. DataView also handles unaligned Buffer views.
const crcTable = new Uint32Array(8 * 256)
for (let i = 0; i < 256; i++) {
  let crc = i
  for (let j = 0; j < 8; j++) {
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
    crcTable[j * 256 + i] = crc
  }
}
function checksum(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let crc = -1, i = header
  for (; i + 8 <= bytes.length; i += 8) {
    const a = crc ^ view.getUint32(i, true), b = view.getUint32(i + 4, true)
    crc = crcTable[1792 + (a & 255)] ^ crcTable[1536 + (a >>> 8 & 255)] ^ crcTable[1280 + (a >>> 16 & 255)] ^ crcTable[1024 + (a >>> 24)] ^
      crcTable[768 + (b & 255)] ^ crcTable[512 + (b >>> 8 & 255)] ^ crcTable[256 + (b >>> 16 & 255)] ^ crcTable[b >>> 24]
  }
  for (; i < bytes.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255]
  return (crc ^ -1) >>> 0
}

export function packProject(project: Project) {
  const blocks: {value: string; text: boolean; size: number}[] = []
  const texts = new Map<string, string>(), binaries = new Map<string, string>()
  let inlineSize = 0, blockBytes = 0
  const manifest = mapResources(project, (value, kind) => {
    const text = kind === 'text', ids = text ? texts : binaries
    inlineSize += value.length
    const known = ids.get(value)
    if (known !== undefined) return known
    const id = String(blocks.length)
    ids.set(value, id)
    const size = text ? utf8.encode(value).length : base64Size(value)
    blocks.push({value, text, size})
    blockBytes += 4 + size
    return id
  })
  const packed = inlineSize > 8 * MiB
  const json = utf8.encode(JSON.stringify(packed ? manifest : project))
  if (json.byteLength > byteLimit) throw Error('工程描述超过 64 MiB。请减少版本快照或大图后再保存。')
  if (!packed) return json
  const length = header + json.length + blockBytes
  if (length > projectByteLimit) throw Error('工程超过 320 MiB。请减少版本快照或大图后再保存。')
  const data = new Uint8Array(length), view = new DataView(data.buffer)
  data.set(magic)
  view.setUint32(magic.length, json.length, true)
  data.set(json, header)
  let pos = header + json.length
  for (const {value, text, size} of blocks) {
    view.setUint32(pos, size, true)
    pos += 4
    const target: Base64Target = data.subarray(pos, pos + size)
    if (text) utf8.encodeInto(value, target)
    else if (target.setFromBase64) target.setFromBase64(value)
    else target.set(fromBase64(value))
    pos += size
  }
  view.setUint32(magic.length + 4, checksum(data), true)
  return data
}

export function unpackProject(data: Uint8Array): unknown {
  if (!magic.every((byte, i) => data[i] === byte)) {
    if (data.byteLength > byteLimit) throw Error('JSON 工程超过 64 MiB。')
    return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(data))
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const length = view.getUint32(magic.length, true)
  let pos = header + length
  if (length > byteLimit || pos > data.length || view.getUint32(magic.length + 4, true) !== checksum(data)) throw Error('工程校验失败。')
  const manifest = JSON.parse(textDecoder.decode(data.subarray(header, pos)))
  const blocks: {value: string; text: boolean; size: number}[] = []
  const result = mapResources(manifest, (id, kind) => {
    const index = Number(id), text = kind === 'text'
    if (!Number.isInteger(index) || index < 0 || index > blocks.length || String(index) !== id) throw Error('无效的工程资源索引。')
    if (index === blocks.length) {
      const size = view.getUint32(pos, true)
      pos += 4
      if (size > maxSize[kind] || pos + size > data.length) throw Error('无效的工程资源长度。')
      const bytes = data.subarray(pos, pos + size)
      blocks.push({value: text ? textDecoder.decode(bytes) : toBase64(bytes), text, size})
      pos += size
    }
    const block = blocks[index]
    if (block.text !== text || block.size > maxSize[kind]) throw Error('工程资源类型不匹配。')
    return block.value
  })
  if (pos !== data.length) throw Error('工程包含未引用的资源。')
  return result
}
