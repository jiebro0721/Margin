const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { constants } = require('node:fs')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { promisify } = require('node:util')
const gunzip = promisify(require('node:zlib').gunzip)

const MiB = 1024 * 1024
const WINDOWS = process.platform === 'win32'
const ENGINES = new Set(['pdflatex', 'xelatex', 'lualatex'])
const TEXT = new Set('tex ltx sty cls clo def cfg fd ldf ist bib bst bbl bbx cbx lbx dtx tikz pgf csv dat txt'.split(' '))
const BINARY = {
  png: /^\x89PNG\r\n\x1a\n/, jpg: /^\xff\xd8\xff/, jpeg: /^\xff\xd8\xff/, pdf: /^%PDF-/,
  otf: /^(?:OTTO|\x00\x01\x00\x00)/, ttf: /^(?:true|\x00\x01\x00\x00)/, ttc: /^ttcf/,
}
const OUT = '_margin_build'
const INPUT = '_margin_src'
const PDF = `${OUT}/margin.pdf`
const SYNC = `${OUT}/margin.synctex.gz`
const CANCELLED = '编译已取消。'

class TexError extends Error {
  constructor(message, location = {}) {
    super(message)
    this.location = location
  }
}

function hasOnly(value, names) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => names.includes(key))
}

function relativeName(name) {
  if (typeof name !== 'string' || name.length > 220 || !name.isWellFormed()) throw new TexError('工程路径无效。')
  const parts = name.split(/[\\/]/)
  if (parts.length > 16 || parts.some(part =>
    !part || part.toLowerCase() === OUT || part.toLowerCase() === INPUT
    || part !== part.trim() || part.endsWith('.') || /[<>:"|?*\x00-\x1f\x7f]/.test(part)
    || /^(?:con|prn|aux|nul|conin\$|conout\$|com[\d¹²³]|lpt[\d¹²³]) *(?:\.|$)/i.test(part))) {
    throw new TexError('请使用工程内的相对路径，不能含父目录、设备名或保留字符。')
  }
  return parts.join('/')
}

const sourceKey = name => WINDOWS ? name.toLowerCase() : name

// TeX resolves paths from the job directory, even inside an included file. Its
// restricted file mode can reject any '..', including one within the snapshot.
// Only remap known inputs in the staged copy, never turn off restricted mode.
function stageReferences(file, text, entryDir, inputs) {
  const reference = /%[^\r\n]*|\\[%\\]|\\(?:input(?!@path)|include|subfile|includegraphics|includepdf|lstinputlisting|verbatiminput|InputIfFileExists|IfFileExists|usepackage|RequirePackage|documentclass|LoadClass|bibliography|addbibresource)\b\*?|\\open(?:in|out)\s*(?:\d+|\\[A-Za-z@]+)?\s*=?|[{=]\s*"?(?=\.{1,2}\/)/g
  let result = '', offset = 0
  for (const match of text.matchAll(reference)) {
    if (match.index < offset || /^%|^\\[%\\]/.test(match[0])) continue
    const start = match.index + match[0].length
    const raw = text.slice(start, start + 4096)
    const arg = raw.trimStart().replace(/^\[[^\]]*\]\s*/, '')
    // Also cover file-font Path=, nested path lists and template macros. A
    // computed suffix (e.g. a macro giving an image name) stays untouched.
    const implicit = !match[0].startsWith('\\')
    let token
    if (implicit) token = arg.split(/[{}\\,#%"\]\r\n]/, 1)[0]
    else if (arg.startsWith('{')) token = arg.slice(1).split('}', 1)[0]
    else if (arg.startsWith('"')) token = arg.slice(1).split('"', 1)[0]
    else token = arg.split(/[\s%]/, 1)[0]
    const name = token.trim().replace(/^"|"$/g, '')
    const restricted = /^(?:\/|\\\\|[a-z]:|[~|])|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(name)
    if (!restricted && !name.startsWith('./')) continue
    let target = path.posix.join(entryDir, name)
    if (!restricted) {
      // Explicit './' bypasses TeX's search path. Preserve it if the file
      // exists locally, otherwise support an exact legacy root-relative input.
      if (match[0].startsWith('\\openout') || inputs.has(sourceKey(target))) continue
      target = path.posix.normalize(name)
      if (entryDir === '.' || !inputs.has(sourceKey(target))) continue
    } else if (entryDir === '.' || !/^(?:\.\/)*\.\.\//.test(name) || name.includes('\\')
      || /^\.\.(?:\/|$)/.test(target) || match[0].startsWith('\\openout') || !inputs.has(sourceKey(target))) {
      throw new TexError('文件引用超出工程范围或不在快照中，请改用工程内的相对路径。', {
        file, line: text.slice(0, match.index).split('\n').length,
      })
    }
    const index = start + raw.length - arg.length + arg.indexOf(name)
    result += text.slice(offset, index) + INPUT + '/' + (target === './' ? '' : target)
    offset = index + name.length
  }
  return offset ? result + text.slice(offset) : text
}

function snapshot(request) {
  if (!hasOnly(request, ['action', 'engine', 'entry', 'files']) || !ENGINES.has(request.engine)) {
    throw new TexError('编译请求无效，请选择支持的 TeX 引擎，不要附带命令行参数。')
  }
  const entry = relativeName(request.entry)
  if (!/\.(?:tex|ltx)$/i.test(entry) || entry.split('/').some(part => /^[-&%]/.test(part)) || /[{}#$^%]/.test(entry)) {
    throw new TexError('请选择有效的 .tex 或 .ltx 主文件，文件名不能以参数符号开头。')
  }
  if (!Array.isArray(request.files) || !request.files.length || request.files.length > 2048) {
    throw new TexError('工程必须包含 1 至 2048 个文件。')
  }
  const files = new Map()
  const names = new Set()
  const sources = new Set()
  let size = 0
  for (const item of request.files) {
    if (!hasOnly(item, ['path', 'text', 'base64'])) throw new TexError('工程文件格式无效。')
    const file = relativeName(item.path)
    const key = file.normalize('NFC').toLowerCase()
    if (names.has(key)) throw new TexError('工程中存在重名文件。')
    names.add(key)
    const ext = path.posix.extname(file).slice(1).toLowerCase()
    let data
    if (TEXT.has(ext) && typeof item.text === 'string' && !Object.hasOwn(item, 'base64')) {
      if (Buffer.byteLength(item.text) > 8 * MiB) throw new TexError('单个文本文件不能超过 8 MiB。')
      if (!item.text.isWellFormed() || item.text.includes('\0')) throw new TexError('工程文本必须是有效的 UTF-8 文本。')
      data = item.text
      sources.add(file)
    } else if (Object.hasOwn(BINARY, ext) && typeof item.base64 === 'string' && !Object.hasOwn(item, 'text')) {
      if (item.base64.length > Math.ceil(32 * MiB / 3) * 4) throw new TexError('单个资源不能超过 32 MiB。')
      data = Buffer.from(item.base64, 'base64')
      if (!data.length || data.length > 32 * MiB || data.toString('base64') !== item.base64) {
        throw new TexError('二进制资源需要有效的 Base64 数据，且不能超过 32 MiB。')
      }
      if (!BINARY[ext].test(data.toString('latin1', 0, 8))) throw new TexError('资源内容与文件类型不匹配。')
    } else {
      throw new TexError('文件类型或内容格式不受支持，请为文本提供 text，为图片、PDF 和字体提供 base64。')
    }
    size += Buffer.byteLength(data)
    if (size > 224 * MiB) throw new TexError('工程总大小不能超过 224 MiB。')
    files.set(file, data)
  }
  if (!sources.has(entry)) throw new TexError('快照中找不到指定的主文件。')
  for (const key of names) {
    let dir = path.posix.dirname(key)
    while (dir !== '.') {
      if (names.has(dir)) throw new TexError('工程内文件和目录重名。')
      dir = path.posix.dirname(dir)
    }
  }
  if (request.engine === 'lualatex' && /^\uFEFF?%&/.test(files.get(entry))) {
    throw new TexError('LuaLaTeX 主文件不能在首行指定其他编译格式。', { file: entry, line: 1 })
  }
  const entryDir = path.posix.dirname(entry)
  const inputs = new Set(['./'])
  for (const file of files.keys()) {
    inputs.add(sourceKey(file))
    inputs.add(sourceKey(file.slice(0, -path.posix.extname(file).length)))
    for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) inputs.add(sourceKey(dir + '/'))
  }
  for (const file of sources) files.set(file, stageReferences(file, files.get(file), entryDir, inputs))
  return { engine: request.engine, entry, entryDir, files, sources }
}

async function stage(build, project, signal) {
  const { root, sourceRoot, cwd } = build
  const output = path.join(cwd, OUT)
  // Mirror subdirectories under the separate output tree for \\include's .aux files.
  const dirs = new Set([output])
  const baseline = new Map()
  for (const [file, data] of project.files) {
    const dest = path.join(sourceRoot, file)
    const dir = path.dirname(dest)
    dirs.add(dir)
    dirs.add(path.join(output, path.dirname(file)))
    if (cwd !== root) {
      dirs.add(path.join(output, INPUT, path.dirname(file)))
      const relative = path.relative(cwd, dir)
      if (!relative.startsWith('..' + path.sep) && relative !== '..') dirs.add(path.join(output, relative))
    }
    baseline.set(sourceKey(dest), Buffer.byteLength(data))
  }
  for (const dir of dirs) {
    signal.throwIfAborted()
    await fs.mkdir(dir, { recursive: true })
    for (let d = dir; d !== root && !baseline.has(sourceKey(d)); d = path.dirname(d)) baseline.set(sourceKey(d), 0)
  }
  for (const [file, data] of project.files) {
    signal.throwIfAborted()
    await fs.writeFile(path.join(sourceRoot, file), data, { flag: 'wx', mode: 0o600, signal })
  }
  return baseline
}

// Resolve only native executables on the host's absolute PATH, before running
// anything in the snapshot. Keep the original executable name for TeX symlinks.
async function executable(name, preferred) {
  const dirs = (process.env.PATH || '').split(path.delimiter)
  if (preferred) dirs.unshift(preferred)
  for (const raw of dirs) {
    const dir = raw.replace(/^"(.*)"$/, '$1')
    if (!path.isAbsolute(dir) || (WINDOWS && !/^[a-z]:[\\/]/i.test(dir))) continue
    const file = path.join(dir, WINDOWS ? `${name}.exe` : name)
    try {
      await fs.access(file, constants.X_OK)
      if ((await fs.stat(file)).isFile()) return file
    } catch { /* Continue looking on PATH. */ }
  }
}

function environment(program, { root, sourceRoot }) {
  // In particular, do not inherit TEXINPUTS, SYNCTEX_EDITOR or SYNCTEX_VIEWER.
  const env = {
    PATH: path.dirname(program), TMP: root, TEMP: root, TMPDIR: root,
    openin_any: 'p', openout_any: 'p', shell_escape: 'f', max_print_line: '2048',
    MIKTEX_CORE_ALLOWUNSAFEINPUTFILES: 'false', MIKTEX_CORE_ALLOWUNSAFEOUTPUTFILES: 'false',
    MIKTEX_CORE_SHELLCOMMANDMODE: 'Forbidden', MIKTEX_MPM_AUTOINSTALL: '0',
  }
  if (sourceRoot && sourceRoot !== root) {
    // Resolve ordinary inputs beside the entry first. The private INPUT prefix
    // is rooted one level higher, then allow legacy project-root references.
    // The empty final component retains the distribution's default paths.
    const dirs = ['.', root, sourceRoot, ''].join(path.delimiter)
    env.TEXINPUTS = env.TEXPICTS = env.TTFONTS = env.OPENTYPEFONTS = dirs
  }
  for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE',
    'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'HOME', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

function killTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (!WINDOWS) {
    try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
    return
  }
  if (!process.env.SystemRoot) return child.kill('SIGKILL')
  // XeLaTeX can have a running xdvipdfmx child. Use the system binary only.
  const killer = spawn(path.join(process.env.SystemRoot, 'System32', 'taskkill.exe'),
    ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore', timeout: 2000 })
  killer.on('error', () => child.kill('SIGKILL'))
  killer.on('close', code => { if (code !== 0) child.kill('SIGKILL') })
}

function execute(program, args, build, controller) {
  const { signal } = controller
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd: build.cwd ?? build.root, env: environment(program, build), stdio: ['ignore', 'pipe', 'pipe'],
      shell: false, windowsHide: true, detached: !WINDOWS,
    })
    const stop = () => killTree(child)
    signal.addEventListener('abort', stop, { once: true })
    const chunks = []
    let size = 0
    function collect(chunk) {
      if (signal.aborted) return
      size += chunk.length
      if (size > MiB) controller.abort(new TexError('编译输出过多，已停止进程。'))
      else chunks.push(chunk)
    }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    child.on('error', () => reject(new TexError('无法启动本地 TeX 工具，请检查安装和执行权限。')))
    child.once('close', code => {
      signal.removeEventListener('abort', stop)
      if (signal.aborted) reject(signal.reason)
      else resolve({ code, output: Buffer.concat(chunks).toString('utf8') })
    })
  })
}

// A periodic budget check bounds ordinary runaway builds. It is not a disk quota.
async function checkOutput(root, baseline) {
  const dirs = [root]
  let count = 0
  let size = 0
  while (dirs.length) {
    const dir = dirs.pop()
    for await (const entry of await fs.opendir(dir)) {
      const file = path.join(dir, entry.name)
      const initial = baseline.get(sourceKey(file))
      if (initial === undefined && ++count > 4096) throw new TexError('编译产生了过多文件，已停止。')
      if (entry.isDirectory()) dirs.push(file)
      else if (entry.isFile()) {
        const stat = await fs.lstat(file).catch(error => {
          if (error.code !== 'ENOENT') throw error
        })
        size += Math.max(0, (stat?.size ?? 0) - (initial ?? 0))
        if (size > 128 * MiB) throw new TexError('编译输出超过 128 MiB，已停止。')
      } else throw new TexError('编译目录中出现了非普通文件。')
    }
  }
}

async function readOutput(root, name, limit) {
  const file = path.join(root, name)
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > limit) {
    throw new TexError(`编译产物无效或超过 ${limit / MiB} MiB。`)
  }
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const current = await handle.stat()
    if (!current.isFile() || current.ino !== stat.ino || current.dev !== stat.dev || current.size !== stat.size) {
      throw new TexError('编译产物已变化，请重新编译。')
    }
    const bytes = new Uint8Array(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset)
      if (!bytesRead) throw new TexError('编译产物不完整，请重新编译。')
      offset += bytesRead
    }
    return bytes
  } finally {
    await handle.close()
  }
}

function knownSource(build, name) {
  // Resolve syntactically, never open a file named by the compiler or SyncTeX.
  const value = name.replaceAll('\\', '/')
  for (const from of [build.cwd, build.sourceRoot, build.root]) {
    const absolute = path.resolve(from, value)
    const relative = path.relative(build.sourceRoot, absolute).split(path.sep).join('/')
    const file = build.sources.get(sourceKey(relative))
    if (file) return file
    if (path.isAbsolute(value)) break
  }
}

function diagnostic(build, output) {
  const first = /^!\s+(.+)$/m.exec(output)?.[1]
  const location = {}
  let detail = first
  for (const match of output.matchAll(/^(.{1,512}?):(\d{1,8}):[ \t]*(.*)$/gm)) {
    const file = knownSource(build, match[1])
    if (!file || !Number(match[2])) continue
    location.file = file
    location.line = Number(match[2])
    detail ||= match[3]
    break
  }
  detail = displayLog(detail || '', build)
  const missing = /File [`'“]([^'’”`\r\n]+)['’”`] not found/i.exec(detail)
  if (missing) return new TexError(`缺少 ${missing[1]}，请检查工程文件或本机 TeX 宏包。`, location)
  if (/Undefined control sequence/i.test(detail)) return new TexError('遇到未定义的命令，请检查拼写和所用宏包。', location)
  return new TexError(detail ? `编译失败，${detail.slice(0, 240)}` : 'TeX 编译失败，请检查编译日志。', location)
}

function displayLog(text, { root, sourceRoot }) {
  for (const [dir, alias] of [[sourceRoot, '.'], [root, '.'], [os.homedir(), '~']]) {
    if (dir && dir !== path.parse(dir).root) text = text.replaceAll(dir, alias).replaceAll(dir.replaceAll('\\', '/'), alias)
  }
  return text.length > 65536 ? `（日志已截取末尾）\n${text.slice(-65536)}` : text
}

async function compile(build, project, controller) {
  const { signal } = controller
  const program = await executable(project.engine)
  if (!program) throw new TexError(`找不到 ${project.engine}，请检查本机 TeX 安装和 PATH。`)
  signal.throwIfAborted()
  build.root = await fs.mkdtemp(path.join(os.tmpdir(), 'margin-tex-'))
  build.sources = new Map([...project.sources].map(file => [sourceKey(file), file]))
  const version = await execute(program, ['--version'], build, controller)
  const miktex = /MiKTeX/i.test(version.output)
  if (version.code || (!miktex && !/TeX Live/i.test(version.output))) {
    throw new TexError('无法识别本机 TeX 发行版，请使用 MiKTeX 或 TeX Live。')
  }
  const lua = project.engine === 'lualatex'
  build.sourceRoot = project.entryDir === '.' ? build.root : path.join(build.root, INPUT)
  build.cwd = path.join(build.sourceRoot, project.entryDir)
  const args = [
    ...(miktex ? ['--disable-installer'] : []),
    ...(lua ? ['--safer', '--nosocket'] : [miktex ? '-dont-parse-first-line' : '-no-parse-first-line']),
    ...(miktex && !lua ? ['-max-print-line=2048'] : []),
    '-no-shell-escape', '-synctex=1', '-interaction=nonstopmode', '-halt-on-error', '-file-line-error',
    '-jobname=margin', `-output-directory=${OUT}`, `./${path.posix.basename(project.entry)}`,
  ]
  const baseline = await stage(build, project, signal)
  project.files.clear()
  let scan
  const monitor = setInterval(() => {
    scan ??= checkOutput(build.root, baseline).catch(error => controller.abort(error)).finally(() => { scan = undefined })
  }, 500)
  try {
    for (let pass = 1; pass <= 2; pass++) {
      const { code, output } = await execute(program, args, build, controller)
      const text = displayLog(output, build)
      build.log += `第 ${pass} 遍 · ${project.engine}\n${text}\n`
      if (code !== 0) throw diagnostic(build, output)
      await checkOutput(build.root, baseline)
      if (pass === 1) {
        // Preserve cross-reference data, but never publish a first-pass PDF or index.
        for (const output of [PDF, SYNC]) await fs.rm(path.join(build.cwd, output), { force: true })
      }
    }
  } finally {
    clearInterval(monitor)
    await scan
  }
  signal.throwIfAborted()
  const pdf = await readOutput(build.cwd, PDF, 64 * MiB).catch(error => {
    if (error.code === 'ENOENT') throw new TexError('没有生成 PDF，请检查文稿是否有可排版的内容。')
    throw error
  })
  if (Buffer.from(pdf.subarray(0, 5)).toString() !== '%PDF-') throw new TexError('引擎没有生成有效的 PDF。')
  build.sync = await syncIndex(build, program).catch(() => undefined)
  if (!build.sync) build.log += '未找到可用的 SyncTeX 定位数据或工具。\n'
  return pdf
}

async function syncIndex(build, program) {
  const tool = await executable('synctex', path.dirname(program))
  if (!tool) return
  const bytes = await readOutput(build.cwd, SYNC, 16 * MiB)
  const contents = await gunzip(bytes, { maxOutputLength: 64 * MiB })
  const tags = new Map()
  // The CLI expects the exact spelling recorded by TeX (absolute in MiKTeX).
  // Exclude installed packages, generated .aux files and unrelated namesakes.
  for (const match of contents.toString('utf8').matchAll(/^Input:\d+:(.{1,1024})$/gm)) {
    const file = knownSource(build, match[1])
    if (file) tags.set(file, match[1])
  }
  if (tags.size) return { tool, tags }
}

const index = value => Number.isInteger(value) && value >= 1 && value <= 10_000_000
const point = value => Number.isFinite(value) && value >= 0 && value <= 1_000_000

async function locate(build, request, controller) {
  const { tool, tags } = build.sync
  const forward = request.action === 'forward'
  let args
  if (forward) {
    if (!hasOnly(request, ['action', 'buildId', 'file', 'line', 'column'])
      || !index(request.line) || !(request.column === 0 || index(request.column))) return []
    const tag = tags.get(build.sources.get(sourceKey(relativeName(request.file))))
    if (!tag) return []
    args = ['view', '-i', `${request.line}:${request.column}:${tag}`, '-o', PDF]
  } else {
    if (!hasOnly(request, ['action', 'buildId', 'page', 'x', 'y'])
      || !index(request.page) || !point(request.x) || !point(request.y)) return []
    args = ['edit', '-o', `${request.page}:${request.x}:${request.y}:${PDF}`]
  }
  const { code, output } = await execute(tool, args, build, controller)
  if (code !== 0) return []
  const pattern = forward ? /^Page:(\d+)\r?\nx:([\d.]+)\r?\ny:([\d.]+)/gm
    : /^Input:(.+)\r?\nLine:(\d+)\r?\nColumn:(-?\d+)/gm
  const results = new Map()
  for (const [, a, b, c] of output.matchAll(pattern)) {
    let item
    if (forward) {
      if (!index(+a) || !point(+b) || !point(+c)) continue
      item = { page: +a, x: +b, y: +c }
    } else {
      const file = knownSource(build, a)
      if (!tags.has(file) || !index(+b)) continue
      item = { file, line: +b }
      if (index(+c)) item.column = +c
    }
    results.set(JSON.stringify(item), item)
    if (results.size === 64) break
  }
  return [...results.values()]
}

// One instance per window. Only the caller can decide whether to trust a project.
// No project paths, output paths, command lines or executables come from disk dialogs here.
function createTexEngine() {
  let active, last, closing
  const directories = new Set()

  async function remove(root) {
    if (!root || !directories.has(root)) return
    try {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 })
      directories.delete(root)
    } catch { /* A busy directory gets another cleanup attempt at disposal. */ }
  }

  async function retire(build) {
    if (!build) return
    for (const task of build.queries) task.controller.abort()
    await Promise.all([...build.queries].map(task => task.promise))
    await remove(build.root)
  }

  async function buildProject(task, request, previous) {
    const build = { id: randomUUID(), log: '', queries: new Set() }
    const { controller } = task
    const { signal } = controller
    const timer = setTimeout(() => controller.abort(new TexError('编译超过 180 秒，已停止。')), 180_000)
    try {
      if (previous) await previous.promise
      signal.throwIfAborted()
      const project = snapshot(request)
      const pdf = await compile(build, project, controller)
      signal.throwIfAborted()
      if (task !== active) throw new TexError(CANCELLED)
      const old = last
      last = build
      directories.add(build.root)
      await retire(old)
      return { ok: true, buildId: build.id, pdf, log: build.log, synctex: !!build.sync }
    } catch (cause) {
      if (build.root) directories.add(build.root)
      await remove(build.root)
      const error = signal.reason ?? cause
      const detail = error instanceof TexError ? error : new TexError('无法完成编译，请检查磁盘空间和临时目录权限。')
      return { ok: false, buildId: build.id, log: build.log || detail.message, synctex: false,
        error: detail.message, ...detail.location }
    } finally {
      clearTimeout(timer)
      if (active === task) active = undefined
    }
  }

  async function query(build, request) {
    if (!build?.sync || request.buildId !== build.id || build.queries.size >= 4) return []
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 4000)
    const task = { controller, promise: locate(build, request, controller).catch(() => []) }
    build.queries.add(task)
    try {
      const results = await task.promise
      return last === build && !closing ? results : []
    } finally {
      clearTimeout(timer)
      build.queries.delete(task)
    }
  }

  async function run(request) {
    if (request?.action === 'forward' || request?.action === 'inverse') return closing ? [] : query(last, request)
    if (request?.action === 'cancel') {
      active?.controller.abort(new TexError(CANCELLED))
      await active?.promise
      return { ok: true }
    }
    if (closing || request?.action !== 'compile') {
      const error = closing ? '编译服务已关闭。' : '不支持此 TeX 请求。'
      return { ok: false, buildId: '', synctex: false, log: error, error }
    }
    const previous = active
    previous?.controller.abort(new TexError(CANCELLED))
    const task = active = { controller: new AbortController() }
    task.promise = buildProject(task, request, previous)
    return task.promise
  }

  function dispose() {
    closing ??= (async () => {
      active?.controller.abort(new TexError(CANCELLED))
      await active?.promise
      await retire(last)
      last = undefined
      await Promise.all([...directories].map(remove))
    })()
    return closing
  }

  return { run, dispose }
}

module.exports = { createTexEngine }
