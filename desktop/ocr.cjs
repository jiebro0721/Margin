const { spawn } = require('node:child_process')
const { stat } = require('node:fs/promises')
const path = require('node:path')

// Do not resolve an executable, model, config or output file from the PDF,
// the working directory, PATH or the renderer. Pass the crop through stdin.
const installations = process.platform === 'win32' ? [
  ['C:\\Program Files\\Tesseract-OCR\\tesseract.exe', 'C:\\Program Files\\Tesseract-OCR\\tessdata'],
  ['C:\\Program Files (x86)\\Tesseract-OCR\\tesseract.exe', 'C:\\Program Files (x86)\\Tesseract-OCR\\tessdata'],
] : process.platform === 'darwin' ? [
  ['/opt/homebrew/bin/tesseract', '/opt/homebrew/share/tessdata'],
  ['/usr/local/bin/tesseract', '/usr/local/share/tessdata'],
] : [['/usr/bin/tesseract', '/usr/share/tesseract-ocr/5/tessdata', '/usr/share/tessdata']]
const models = ['chi_sim', 'eng', 'chi_tra', 'jpn', 'kor', 'deu', 'fra', 'spa', 'rus']
const maxBytes = 16 * 1024 * 1024
const pngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

function checkImage(image) {
  if (!(image instanceof Uint8Array) || image.byteLength < 57 || image.byteLength > maxBytes) {
    throw Error('请提供 16 MiB 以内的 PNG 选区。')
  }
  const bytes = Buffer.from(image)
  if (!bytes.subarray(0, 16).equals(pngHeader)) throw Error('仅支持 PNG 选区。')
  const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20)
  if (!w || !h || w > 4096 || h > 4096 || w * h > 12_000_000) throw Error('选区尺寸超限，请缩小识别范围。')
  return bytes
}

function run(executable, args, image) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      shell: false, windowsHide: true, cwd: path.dirname(executable), stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, OMP_THREAD_LIMIT: '2', TESSDATA_PREFIX: undefined },
    })
    let size = 0, failure
    const chunks = []
    function stop(message) {
      if (failure) return
      failure = Error(message)
      child.kill('SIGKILL')
    }
    const timeout = setTimeout(() => stop('本地 OCR 超时，请缩小选区或手录。'), image ? 25000 : 4000)
    child.on('error', () => { failure ??= Error('无法启动本地 Tesseract。') })
    child.stdin.on('error', () => stop('无法向本地 OCR 传送图像。'))
    child.stdout.on('error', () => stop('无法读取本地 OCR 结果。'))
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size > (image ? 4 * 1024 * 1024 : 8192)) stop('识别结果过大，请缩小选区。')
      else chunks.push(chunk)
    })
    child.on('close', code => {
      clearTimeout(timeout)
      if (failure || code !== 0) reject(failure ?? Error('本地 OCR 失败，请检查语言包或手录。'))
      else resolve(Buffer.concat(chunks).toString('utf8'))
    })
    child.stdin.end(image)
  })
}

async function exists(file) {
  try { return (await stat(file)).isFile() } catch { return false }
}

async function discover() {
  for (const [executable, ...folders] of installations) {
    if (!await exists(executable)) continue
    folders.unshift(path.resolve(__dirname, '../.cache/tessdata'))
    if (process.resourcesPath) folders.unshift(path.join(process.resourcesPath, 'tessdata'))
    const sources = new Map()
    for (const folder of folders) {
      const available = await Promise.all(models.map(lang => exists(path.join(folder, `${lang}.traineddata`))))
      const languages = models.filter((_, i) => available[i])
      // Tesseract resolves both models relative to one --tessdata-dir.
      if (languages.includes('chi_sim') && languages.includes('eng')) languages.unshift('chi_sim+eng')
      for (const language of languages) if (!sources.has(language)) sources.set(language, folder)
    }
    const version = (await run(executable, ['--version'])).match(/^tesseract v?([\d.]+)/i)?.[1]
    return { executable, sources, version }
  }
  return { sources: new Map() }
}

function textFromTsv(tsv) {
  let lastLine = '', lastWord = '', result = ''
  for (const line of tsv.split(/\r?\n/)) {
    if (!line.startsWith('5\t')) continue
    const row = line.split('\t'), word = row[11]?.trim()
    if (!word) continue
    const key = row.slice(1, 5).join(':')
    if (result && key !== lastLine) result += '\n'
    else if (result && !/\p{Script=Han}$/u.test(lastWord) && !/^\p{Script=Han}/u.test(word)) result += ' '
    result += word
    lastWord = word
    lastLine = key
  }
  return result
}

let engine, busy = false
async function ocr(request) {
  if (!request || !['languages', 'recognize'].includes(request.action) ||
      Object.keys(request).some(key => !['action', 'image', 'language', 'table'].includes(key)) ||
      (request.table !== undefined && typeof request.table !== 'boolean')) throw Error('OCR 请求无效。')
  if (request.action === 'recognize' && busy) throw Error('本地 OCR 正忙，请稍后重试。')
  const image = request.action === 'recognize' ? checkImage(request.image) : undefined
  if (image) busy = true
  try {
    // Share the startup check between concurrent dialogs and React StrictMode mounts.
    engine ??= discover().catch(error => { engine = undefined; throw error })
    const { executable, sources, version } = await engine
    const languages = [...sources.keys()]
    if (!image) return { languages, version }
    const language = request.language ?? languages[0]
    if (!executable || !sources.has(language)) throw Error('缺少本地 OCR 引擎或所选语言包，可改用手录。')
    const args = ['stdin', 'stdout', '--tessdata-dir', sources.get(language), '-l', language,
      '--dpi', '300', '--psm', '6', '-c', 'tessedit_create_tsv=1']
    if (request.table) args.push('-c', 'preserve_interword_spaces=1')
    const tsv = await run(executable, args, image)
    if (!tsv.startsWith('level\tpage_num\t')) throw Error('未收到可用的 OCR 位置信息，请手录。')
    return { languages, version, text: textFromTsv(tsv), tsv }
  } finally {
    if (image) busy = false
  }
}

module.exports = { ocr }
