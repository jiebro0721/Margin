const childProcess = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { DocumentError, MAX_BYTES, readDocument } = require('./files.cjs')

const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const missingWord = '精确预览需要 Windows 桌面版 Microsoft Word。请确认已安装并能正常启动 Word。'
const failed = 'Word 未能生成预览。请确认文档可正常打开，或导出 DOCX 后在 Word 中查看。'
const errors = new Map([
  [20, '无法安全预览此 DOCX。请检查文档格式，移除宏、嵌入对象、外部资源或不支持的域。'],
  [21, missingWord],
  [22, '无法为预览启动独立的 Word 进程，请稍后重试。'],
  [23, failed],
])

async function render(dir) {
  // Electron can read the packaged script inside app.asar. PowerShell cannot.
  // Only static application code goes on the command line, never paths or data.
  const script = await fs.readFile(path.join(__dirname, 'word-print.ps1'), 'utf8')
  const code = await new Promise((resolve, reject) => {
    const worker = childProcess.spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', script], {
      cwd: path.dirname(powershell), windowsHide: true, shell: false, stdio: 'ignore',
      env: { ...process.env, TEMP: dir, TMP: dir, MARGIN_WORD_DIR: dir },
    })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      worker.kill()
    }, 90000)
    worker.once('error', () => {
      clearTimeout(timer)
      reject(new DocumentError('无法启动系统 Windows PowerShell，请检查本机环境。'))
    })
    worker.once('close', status => {
      clearTimeout(timer)
      if (timedOut) reject(new DocumentError('Word 排版超时，请稍后重试或在 Word 中查看。'))
      else resolve(status)
    })
  })
  if (code !== 0) throw new DocumentError(errors.get(code) ?? '本机无法运行 Word 预览组件，请检查 Windows PowerShell 是否可用。')
  const pdf = await readDocument(path.join(dir, 'preview.pdf'), true)
  if (Buffer.from(pdf.subarray(0, 5)).toString('latin1') !== '%PDF-') throw new DocumentError(failed)
  return pdf
}

// The main process must obtain explicit consent for this trusted export first.
// Accept no filename, executable, script, or print options from the renderer.
let busy = false
async function wordPrint(data) {
  if (!(data instanceof Uint8Array) || data.byteLength < 22 || data[0] !== 0x50 || data[1] !== 0x4b || data[2] !== 3 || data[3] !== 4) {
    throw new DocumentError('请提供有效的 DOCX 文档。')
  }
  if (data.byteLength > MAX_BYTES) throw new DocumentError('DOCX 文件不能超过 64 MiB。')
  if (process.platform !== 'win32') throw new DocumentError(missingWord)
  if (busy) throw new DocumentError('请等待当前 Word 预览完成。')
  busy = true
  try {
    const bytes = Buffer.from(data)
    const root = os.tmpdir()
    if (!/^[a-z]:[\\/]/i.test(root)) throw new DocumentError('Word 预览需要本机临时目录。')
    const dir = await fs.mkdtemp(path.join(root, 'margin-word-'))
    try {
      await fs.writeFile(path.join(dir, 'preview.docx'), bytes, { flag: 'wx', mode: 0o600 })
      return await render(dir)
    } finally {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 })
    }
  } catch (error) {
    if (error instanceof DocumentError) throw error
    throw new DocumentError(failed)
  } finally {
    busy = false
  }
}

module.exports = { wordPrint }
