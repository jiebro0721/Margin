const { createHash, randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')

const MAX_BYTES = 64 * 1024 * 1024
const PROJECT_BYTES = 320 * 1024 * 1024
const ARCHIVE_BYTES = 240 * 1024 * 1024
const FORMATS = {
  margin: 'Margin 工程', zip: 'LaTeX 工程包', tex: 'TeX 文稿', ltx: 'LaTeX 文稿', txt: '纯文本', docx: 'Word 文档',
  pdf: 'PDF 文档', pptx: 'PowerPoint 演示文稿',
}
const SAVE_FORMATS = { ...FORMATS, zip: 'LaTeX 工程包', json: 'JSON 数据' }

class DocumentError extends Error {}

function messageFor(error) {
  if (error instanceof DocumentError) return error.message
  if (error?.code === 'ENOSPC') return '磁盘空间不足，请清理空间或另存到其他位置。'
  if (['EACCES', 'EPERM', 'EBUSY', 'EROFS'].includes(error?.code)) {
    return '文件正被占用或没有读写权限，请关闭其他程序或选择其他位置。'
  }
  // Never forward native errors (which often contain absolute paths) to the renderer.
  return '文件操作失败，请检查文件是否存在且可读写。'
}

function formatOf(name) {
  if (typeof name !== 'string' || name.length > 255 || /[<>:"/\\|?*\x00-\x1f]/.test(name)
    || /^(con|prn|aux|nul|com\d|lpt\d)\s*\./i.test(name)) {
    throw new DocumentError('请输入有效的文件名，不要包含路径。')
  }
  const ext = path.extname(name).slice(1).toLowerCase()
  if (!Object.hasOwn(SAVE_FORMATS, ext) || !name.slice(0, -ext.length - 1).trim()) {
    throw new DocumentError('不支持此文件格式。')
  }
  return ext
}

function checkSize(length, ext) {
  const limit = ext === 'margin' ? PROJECT_BYTES : ext === 'zip' ? ARCHIVE_BYTES : MAX_BYTES
  if (length > limit) throw new DocumentError(`单个文件不能超过 ${limit / 1024 ** 2} MiB。`)
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function conflict() {
  return new DocumentError('磁盘上的文件已更改或移除。请使用新文件名另存副本。')
}

// Only native dialogs supply paths. Resolve directory aliases, but never follow a
// last-component symlink: a save must replace exactly the entry the user chose.
async function resolveSelection(selected, expected) {
  if (!path.isAbsolute(selected)) throw new DocumentError('请选择本地文件。')
  const name = path.basename(selected)
  if (formatOf(name) !== expected) throw new DocumentError(`请保留 .${expected} 扩展名。`)
  return path.join(await fs.realpath(path.dirname(selected)), name)
}

async function regularFile(file, replacing) {
  const stat = await fs.lstat(file)
  if (!stat.isFile() || (replacing && stat.nlink > 1)) {
    throw new DocumentError('请使用普通文件，不要覆盖链接或目录。')
  }
  return stat
}

async function readDocument(file, replacing = false) {
  const stat = await regularFile(file, replacing)
  checkSize(stat.size, path.extname(file).slice(1).toLowerCase())
  const stream = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const current = await stream.stat()
    if (!current.isFile() || current.ino !== stat.ino || current.dev !== stat.dev) throw conflict()
    // Bound the read even if another process grows the file after stat().
    const bytes = new Uint8Array(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await stream.read(bytes, offset, bytes.length - offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    const after = await stream.stat()
    if (offset !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw conflict()
    return bytes
  } finally {
    await stream.close()
  }
}

async function diskDigest(file) {
  try {
    return digest(await readDocument(file, true))
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function commit(file, bytes, expected) {
  const temp = path.join(path.dirname(file), `.margin-${randomUUID()}.tmp`)
  const staged = await fs.open(temp, 'wx', 0o600)
  try {
    try {
      await staged.writeFile(bytes)
      await staged.sync()
    } finally {
      await staged.close()
    }
    if (expected === null) {
      // A new file must never replace one created while the dialog was open.
      try {
        await fs.link(temp, file)
      } catch (error) {
        if (error.code === 'EEXIST') throw conflict()
        throw error
      }
    } else {
      // Check as late as possible. rename is atomic; the digest check and rename
      // together are not an OS-level compare-and-swap against other processes.
      if (await diskDigest(file) !== expected) throw conflict()
      await fs.rename(temp, file)
    }
  } finally {
    await fs.unlink(temp).catch(() => {})
  }
}

function pdfOptions(width, height) {
  let pageSize = 'A4'
  if (width !== undefined || height !== undefined) {
    if (![width, height].every(n => Number.isFinite(n) && n >= 96 && n <= 14400)) {
      throw new DocumentError('PDF 页面尺寸无效。')
    }
    // The renderer measures slides in CSS pixels; printToPDF takes inches.
    pageSize = { width: width / 96, height: height / 96 }
  }
  return {
    pageSize, preferCSSPageSize: true, printBackground: true,
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
  }
}

// One instance per window. Paths and capabilities are never persisted in a draft.
function createDocumentIO({ chooseOpen, chooseSave, printToPDF }) {
  const projects = new Map()
  const originals = new Set()
  const copies = new Map()
  const key = file => process.platform === 'linux' ? file : file.toLowerCase()
  let busy = false

  const exclusive = operation => async request => {
    if (busy) throw new DocumentError('请等待当前文件操作完成。')
    busy = true
    try {
      return await operation(request)
    } finally {
      busy = false
    }
  }

  function remember(file, bytes, handle = randomUUID()) {
    const hash = digest(bytes)
    projects.set(handle, { file, digest: hash })
    return { name: path.basename(file), handle, digest: hash }
  }

  async function destination(name, ext) {
    const selected = await chooseSave(name, ext)
    if (!selected) return null
    const file = await resolveSelection(selected, ext)
    if (originals.has(key(file))) throw new DocumentError('不能覆盖导入的原件，请另选文件名。')
    try {
      await regularFile(file, true)
    } catch (error) {
      if (error.code === 'ENOENT') return { file, expected: null }
      throw error
    }
    if (ext === 'margin') {
      throw new DocumentError('另存工程需要使用新文件名，不能覆盖已有工程。')
    }
    // Dragged-in documents and restored tabs have no source path. An existing
    // file is never assumed safe just because it wasn't opened via our dialog.
    const expected = copies.get(key(file))
    if (!expected) throw new DocumentError('文件已存在。为保护原件，请使用新文件名导出。')
    if (await diskDigest(file) !== expected) throw conflict()
    return { file, expected }
  }

  async function exportCopy({ file, expected }, data) {
    await commit(file, data, expected)
    copies.set(key(file), digest(data))
    return { name: path.basename(file) }
  }

  return {
    open: exclusive(async () => {
      const selected = await chooseOpen()
      if (!selected) return null
      const name = path.basename(selected)
      const ext = formatOf(name)
      if (!Object.hasOwn(FORMATS, ext)) throw new DocumentError('请通过对应的工程或工作台入口导入。')
      const file = await resolveSelection(selected, ext)
      const data = await readDocument(file)
      if (ext === 'margin') return { ...remember(file, data), data }
      originals.add(key(file))
      return { name, data }
    }),

    save: exclusive(async request => {
      const { name, data, handle, digest: expected } = request ?? {}
      const ext = formatOf(name)
      if (ext === 'pdf' || ext === 'zip') throw new DocumentError('请使用编译或导出功能。')
      if (!(data instanceof Uint8Array)) throw new DocumentError('无效的文件内容。')
      checkSize(data.byteLength, ext)
      if (!data.byteLength && ext === 'margin') throw new DocumentError('不能保存空工程。')
      if (handle !== undefined || expected !== undefined) {
        const project = projects.get(handle)
        if (ext !== 'margin' || !project || project.digest !== expected) {
          throw new DocumentError('保存凭据已失效，请另存副本。')
        }
        await commit(project.file, data, expected)
        return remember(project.file, data, handle)
      }
      const target = await destination(name, ext)
      if (!target) return null
      if (ext !== 'margin') return exportCopy(target, data)
      await commit(target.file, data, target.expected)
      return remember(target.file, data)
    }),

    saveBuild: exclusive(async request => {
      const { name, data } = request ?? {}
      const ext = formatOf(name)
      const signature = ext === 'zip' ? 'PK\x03\x04' : ext === 'pdf' ? '%PDF-' : null
      if (!signature || !(data instanceof Uint8Array) || Buffer.from(data.subarray(0,signature.length)).toString('latin1') !== signature) {
        throw new DocumentError('只能保存有效的 PDF 或 ZIP 副本。')
      }
      checkSize(data.byteLength, ext)
      const target = await destination(name, ext)
      return target ? exportCopy(target, data) : null
    }),

    renderPdf: exclusive(async ({width,height}={}) => {
      const data = await printToPDF(pdfOptions(width,height))
      if (!data.byteLength) throw new DocumentError('未生成 PDF，请稍后重试。')
      checkSize(data.byteLength)
      return data
    }),

    exportPdf: exclusive(async request => {
      const { name, width, height } = request ?? {}
      if (formatOf(name) !== 'pdf') throw new DocumentError('请使用 .pdf 扩展名。')
      const options = pdfOptions(width, height)
      const target = await destination(name, 'pdf')
      if (!target) return false
      const data = await printToPDF(options)
      if (!data.byteLength) throw new DocumentError('未生成 PDF，请稍后重试。')
      checkSize(data.byteLength)
      await exportCopy(target, data)
      return true
    }),
  }
}

module.exports = { createDocumentIO, FORMATS, SAVE_FORMATS, MAX_BYTES, messageFor, readDocument, DocumentError }
