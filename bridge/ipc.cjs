'use strict'

// Shared by the DSH host and the Electron main process. There is no TCP or URL mode.
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')
const {createHash, randomBytes, hkdfSync, createCipheriv, createDecipheriv} = require('node:crypto')

const PROTOCOL = 1
const MAX_BYTES = 1024 * 1024
const PAIR_MS = 120_000
const TIMEOUT_MS = 10_000
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const identifier = /^[a-zA-Z0-9_.:-]{1,128}$/
const isString = (value, max, empty = false) => typeof value === 'string' && value.length <= max && (empty || !!value.trim())
const validText = value => isString(value, 256000, true) && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff]/u.test(value)
const isId = (value, pattern = identifier) => typeof value === 'string' && pattern.test(value)
const revision = value => Number.isSafeInteger(value) && value > 0
const optional = (value, check) => value === undefined || check(value)
const byteSize = value => Buffer.byteLength(JSON.stringify(value))
const hash = value => createHash('sha256').update(value).digest('hex')

function shape(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Object.keys(value).every(key => keys.includes(key))
}

function validTask(task) {
  return shape(task, ['taskId', 'documentId', 'baseRevision', 'targets', 'instruction', 'skill', 'expires',
    'allowTex', 'protectNumbers', 'protectReferences']) && isId(task.taskId, uuid) && isId(task.documentId, uuid) &&
    revision(task.baseRevision) && isString(task.instruction, 8192) && optional(task.skill, name => isId(name)) &&
    optional(task.expires, revision) && ['allowTex', 'protectNumbers', 'protectReferences'].every(key =>
      optional(task[key], value => typeof value === 'boolean')) &&
    Array.isArray(task.targets) && task.targets.length <= 256 && task.targets.every(target =>
      shape(target, ['id', 'label', 'text']) && isId(target.id, uuid) && isString(target.label, 512, true) &&
      validText(target.text)) && new Set(task.targets.map(t => t.id)).size === task.targets.length &&
    byteSize(task) <= MAX_BYTES - 512
}

function validReceipt(receipt) {
  return shape(receipt, ['taskId', 'requestId', 'status', 'revision', 'message']) && isId(receipt.taskId, uuid) &&
    isId(receipt.requestId) && optional(receipt.revision, revision) && optional(receipt.message, text => isString(text, 1024, true)) &&
    ['accepted', 'rejected', 'reverted', 'partial', 'denied', 'pending'].includes(receipt.status)
}

function validRequest(request) {
  switch (request?.action) {
    case 'send': return shape(request, ['action', 'task']) && validTask(request.task)
    case 'receipt': return shape(request, ['action', 'receipt']) && validReceipt(request.receipt)
    case 'cancel': return shape(request, ['action', 'taskId']) && isId(request.taskId, uuid)
    case 'status': case 'poll': case 'skills': return shape(request, ['action'])
    default: return false
  }
}

function normalizeCode(value) {
  if (!isString(value, 48)) return ''
  const code = value.replace(/[\s-]/g, '').toUpperCase()
  return /^[0-9A-F]{16}$/.test(code) ? code : ''
}

function endpoint(code) {
  const user = os.userInfo()
  const id = hash(JSON.stringify(['margin', PROTOCOL, user.uid, user.homedir, code])).slice(0, 32)
  if (process.platform === 'win32') return `\\\\.\\pipe\\LOCAL\\margin-${id}`
  const dir = path.join(os.tmpdir(), `margin-${user.uid}`)
  fs.mkdirSync(dir, {recursive: true, mode: 0o700})
  const stat = fs.lstatSync(dir)
  const file = path.join(dir, id)
  if (!stat.isDirectory() || stat.uid !== user.uid || (stat.mode & 0o077) || Buffer.byteLength(file) > 100) {
    throw Error('Unsafe or unsupported IPC directory')
  }
  return file
}

// One ordered stream per pairing. Reject oversized frames before allocation, including during the handshake.
async function* packets(socket) {
  const header = Buffer.alloc(4)
  let buffer = header, used = 0
  for await (const chunk of socket) {
    for (let from = 0; from < chunk.length;) {
      const n = chunk.copy(buffer, used, from)
      from += n
      used += n
      if (used < buffer.length) continue
      used = 0
      if (buffer === header) {
        const length = header.readUInt32BE()
        if (!length || length > MAX_BYTES + 16) throw Error('Frame size')
        buffer = Buffer.allocUnsafe(length)
      } else {
        yield buffer
        buffer = header
      }
    }
  }
}

async function channel(socket, code, host) {
  const incoming = packets(socket)
  async function read() {
    const {value, done} = await incoming.next()
    if (done) throw Error('IPC disconnected')
    return value
  }
  function write(data) {
    if (socket.destroyed || !socket.writable) throw Error('IPC disconnected')
    const header = Buffer.alloc(4)
    header.writeUInt32BE(data.length)
    socket.write(Buffer.concat([header, data]))
  }
  // A pipe name is discoverable on some systems. Both peers must also possess the code.
  // Independent keys per direction and fresh salt per connection prevent frame reflection or replay.
  const mine = randomBytes(32)
  write(mine)
  const peer = await read()
  if (peer.length !== 32) throw Error('IPC handshake')
  const salt = Buffer.concat(host ? [mine, peer] : [peer, mine])
  const keys = Buffer.from(hkdfSync('sha256', Buffer.from(code, 'hex'), salt, `margin/${PROTOCOL}`, 64))
  const outbound = host ? keys.subarray(0, 32) : keys.subarray(32)
  const inbound = host ? keys.subarray(32) : keys.subarray(0, 32)
  const iv = sequence => {
    const bytes = Buffer.alloc(12)
    bytes.writeUInt32BE(sequence, 8)
    return bytes
  }
  let sent = 0, received = 0
  return {
    send(message) {
      const text = JSON.stringify(message)
      if (Buffer.byteLength(text) > MAX_BYTES) throw Error('Frame size')
      const cipher = createCipheriv('aes-256-gcm', outbound, iv(++sent))
      write(Buffer.concat([cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]))
    },
    async receive() {
      const data = await read()
      if (data.length <= 16) throw Error('IPC frame')
      const decipher = createDecipheriv('aes-256-gcm', inbound, iv(++received))
      decipher.setAuthTag(data.subarray(-16))
      return JSON.parse(Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]).toString('utf8'))
    },
  }
}

// A human command opens a one-time offer. No second client is served after pairing.
function offer(dispatch, onClose) {
  const code = randomBytes(8).toString('hex').toUpperCase()
  const expires = Date.now() + PAIR_MS
  const clients = new Set()
  const server = net.createServer(socket => {
    socket.on('error', () => socket.destroy())
    if (closed || owner) return socket.destroy()
    clients.add(socket)
    socket.once('close', () => {
      clients.delete(socket)
      if (socket === owner) close()
    })
    const timeout = setTimeout(() => socket.destroy(), TIMEOUT_MS).unref()
    serve(socket).catch(() => socket.destroy()).finally(() => clearTimeout(timeout))
    async function serve(socket) {
      const link = await channel(socket, code, true)
      const hello = await link.receive()
      if (closed || owner || socket.destroyed || Date.now() >= expires || hello?.protocol !== PROTOCOL || hello.action !== 'pair') {
        return socket.destroy()
      }
      owner = socket
      clearTimeout(timeout)
      clearTimeout(expiry)
      // Windows keeps the pipe name busy for the lifetime of the accepted socket.
      // Keep rejecting new connections immediately instead of blocking callers in WaitNamedPipe.
      if (process.platform !== 'win32') server.close()
      for (const other of clients) if (other !== owner) other.destroy()
      link.send(await dispatch({action: 'pair'}))
      while (!closed && !socket.destroyed) {
        const request = await link.receive()
        if (!validRequest(request)) throw Error('Invalid IPC request')
        link.send(await dispatch(request))
      }
    }
  })
  let closed = false, owner, rejectReady
  server.maxConnections = 4
  const expiry = setTimeout(close, PAIR_MS).unref()
  function close() {
    if (closed) return
    closed = true
    rejectReady?.(Error('Pairing closed'))
    clearTimeout(expiry)
    if (server.listening) server.close()
    for (const client of clients) client.destroy()
    onClose()
  }
  const ready = new Promise((resolve, reject) => {
    rejectReady = reject
    server.on('error', error => { reject(error); close() })
    server.listen({path: endpoint(code), readableAll: false, writableAll: false}, () => {
      if (closed && server.listening) server.close()
      rejectReady = undefined
      resolve()
    })
  })
  return {code: code.match(/.{4}/g).join('-'), ready, close}
}

function connect(code, onClose) {
  const socket = net.createConnection({path: endpoint(code)})
  socket.on('error', () => socket.destroy())
  socket.once('close', onClose)
  let link
  async function request(value) {
    const timeout = setTimeout(() => socket.destroy(), TIMEOUT_MS).unref()
    try {
      if (!link) link = await channel(socket, code, false)
      link.send(value)
      return await link.receive()
    } finally {
      clearTimeout(timeout)
    }
  }
  return {request, close: () => socket.destroy()}
}

module.exports = {offer, connect, normalizeCode, PROTOCOL, MAX_BYTES, shape, isId, isString, hash, byteSize, validText, validRequest}
