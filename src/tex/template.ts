import { unzipSync, zipSync } from 'fflate'
import type { Manuscript, TexEngine, TexFile } from '../core/model.ts'
import { texText as textFile, toBase64 } from '../core/project.ts'
import { beamerFrames } from '../core/tex.ts'
import { afterOptions, escapeTex, skipSpace, tokenize, type Token } from '../core/tex-text.ts'
import { snapshot } from './files.ts'

const MiB = 1024 * 1024
const maxBytes = 32 * MiB, maxFile = 16 * MiB, maxText = 8 * MiB, maxCount = 512
const binaryFile = /\.(?:png|jpe?g|pdf|otf|ttf|ttc)$/i
const cache = /^(?:\.|_minted(?:-|$)|(?:__MACOSX|node_modules|_margin_build|build|dist|out|cache|tmp|__pycache__|history)$)/i
const badEntry = /(?:^|\/)[-&%]|[{}#$^%]/
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', {fatal: true})

function checkPath(path: string) {
  if (!path || path.length > 220 || path.split('/').length > 16 || /[<>:"\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ud800-\udfff\ufffd]/u.test(path) ||
      path.split('/').some(p => !p || p.trim() !== p || p.endsWith('.') || /^(__proto__|constructor|prototype)$/i.test(p) ||
        /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(p))) {
    throw Error('工程包含不安全的路径，请检查绝对路径、上级目录和文件名。')
  }
}

/** Count and validate even entries that will be skipped. Never extract onto disk. */
function inventory() {
  const names = new Set<string>(), files = new Set<string>(), dirs = new Set<string>()
  let bytes = 0, skipped = 0
  function accept(name: string, size: number, directory = false) {
    const path = directory ? name.slice(0, -1) : name
    checkPath(path)
    const key = path.normalize('NFC').toUpperCase()
    if (names.has(key) || !directory && dirs.has(key)) throw Error('工程路径重复或大小写冲突。')
    names.add(key)
    if (directory) dirs.add(key)
    else files.add(key)
    for (let pos = key.indexOf('/'); pos >= 0; pos = key.indexOf('/', pos + 1)) {
      const dir = key.slice(0, pos)
      if (files.has(dir)) throw Error('工程路径中有同名文件和目录。')
      dirs.add(dir)
    }
    bytes += size
    if (names.size > maxCount || !Number.isSafeInteger(size) || size < 0 || size > maxFile || bytes > maxBytes) {
      throw Error(`工程超出上限。最多 ${maxCount} 项，单文件 ${maxFile / MiB} MiB，合计 ${maxBytes / MiB} MiB。`)
    }
    if (directory) return false
    if (textFile.test(path) && size > maxText) throw Error('单个文本文件不能超过 8 MiB。')
    if (path.split('/').some(part => cache.test(part)) || !(textFile.test(path) || binaryFile.test(path))) {
      skipped++
      return false
    }
    return true
  }
  return {accept, get skipped() { return skipped }}
}

function binary(data: string, limit: number) {
  if (data.length > Math.ceil(limit / 3) * 4) throw Error('文件超过大小上限。')
  if (!data || data.length % 4 || !/^[a-z0-9+/]*={0,2}$/i.test(data)) throw Error('工程中的二进制文件编码无效。')
  const decoded = atob(data)
  if (btoa(decoded) !== data) throw Error('工程中的二进制文件编码无效。')
  if (decoded.length > limit) throw Error('文件超过大小上限。')
  const bytes = new Uint8Array(decoded.length)
  for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i)
  return bytes
}

function readZip(zip: TexFile) {
  checkPath(zip.path)
  if (!zip.base64 || zip.text !== undefined) throw Error('请选择有效的 ZIP 压缩包。')
  const data = binary(zip.base64, maxBytes)
  const index = inventory(), sizes = new Map<string, number>(), hiddenDirs = new Set<string>()
  let hidden = 0
  const contents = unzipSync(data, {
    filter({name, size, originalSize, compression, attrs}) {
      const mode = attrs >>> 28
      if (mode && mode !== 4 && mode !== 8 || mode === 4 && !name.endsWith('/')) throw Error('ZIP 中含链接或特殊文件。')
      if (!Number.isSafeInteger(size) || size < 0 || ![0, 8].includes(compression) ||
          !compression && size !== originalSize || originalSize > MiB && originalSize > size * 300) {
        throw Error('ZIP 的压缩方式、长度或压缩比异常。')
      }
      const directory = name.endsWith('/')
      const accepted = index.accept(name, originalSize, directory)
      if (attrs & 2) {
        if (directory) hiddenDirs.add(name.toUpperCase())
        else if (accepted) hidden++
        return false
      }
      if (!accepted) return false
      sizes.set(name, originalSize)
      return true
    },
  })
  const files: TexFile[] = []
  for (const [path, size] of sizes) {
    // A ZIP directory record may come after its children.
    if (hiddenDirs.size && [...hiddenDirs].some(dir => path.toUpperCase().startsWith(dir))) { hidden++; continue }
    const bytes = contents[path]
    if (bytes?.length !== size) throw Error('ZIP 文件长度不一致。')
    if (textFile.test(path)) {
      try { files.push({path, text: decoder.decode(bytes)}) }
      catch { throw Error(`请将 ${path} 另存为 UTF-8。`) }
    } else files.push({path, base64: toBase64(bytes)})
  }
  return {files, skipped: index.skipped + hidden}
}

function checkedFiles(input: TexFile[], archive?: Record<string, Uint8Array>) {
  const index = inventory(), files: TexFile[] = []
  for (const {path, text, base64} of input) {
    if (typeof text === 'string' && base64 === undefined) {
      if (text.length > maxText) throw Error('单个文本文件不能超过 8 MiB。')
      const data = encoder.encode(text)
      if (!index.accept(path, data.length)) continue
      if (!textFile.test(path) || /[\0\ud800-\udfff]/u.test(text)) throw Error(`无法按文本读取 ${path}。`)
      files.push({path, text})
      if (archive) archive[path] = data
    } else if (typeof base64 === 'string' && text === undefined) {
      const data = binary(base64, maxFile)
      if (!index.accept(path, data.length)) continue
      if (!binaryFile.test(path)) throw Error(`请使用 UTF-8 文本保存 ${path}。`)
      files.push({path, base64})
      if (archive) archive[path] = data
    } else throw Error('工程文件内容不完整。')
  }
  if (archive && index.skipped) throw Error('工程包含不支持导出的文件，请检查文件列表。')
  return {files, skipped: index.skipped}
}

function allFiles(body: Manuscript): TexFile[] {
  const {entry, files} = snapshot(body)
  if (!/\.tex$/i.test(entry) || badEntry.test(entry)) throw Error('请指定合法的 .tex 入口。')
  return files
}

/** The live editor owns the entry. Never fall back to a stale copy in the tree. */
export function texArchive(body: Manuscript): Uint8Array {
  const archive: Record<string, Uint8Array> = Object.create(null)
  checkedFiles(allFiles(body), archive)
  return zipSync(archive, {level: 3})
}

function group(tokens: Token[], source: string, start: number) {
  const i = skipSpace(tokens, start), end = tokens[i]?.close
  if (tokens[i]?.value !== '{' || end === undefined) return
  return {value: source.slice(tokens[i].end, tokens[end].start).trim(), end}
}

/** Dense delimiters can turn a short file into millions of token objects. On overflow
 * keep the source intact for copying but do not offer a partial reconstruction. */
function limitedTokens(source: string) {
  if (source.length > 250_000) {
    const separators = /[\\%${}\[\]*<]|\s+/g
    let count = 0
    while (separators.test(source)) if (++count === 250_000) return tokenize(source.slice(0, separators.lastIndex))
  }
  return tokenize(source)
}

function hasClass(source: string) {
  if (!source.includes('\\documentclass')) return false
  const tokens = limitedTokens(source)
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].value === '\\documentclass') return true
    if (tokens[i].value === '{') i = tokens[i].close ?? i
  }
  return false
}

export interface TexProject {
  files: TexFile[]
  entries: string[]
  preferred?: string
  engine?: TexEngine
  skipped: number
}

/** A directory or archive can contain several independent documents. */
export function parseTexProject(input: TexFile[] | Manuscript): TexProject {
  const current = !Array.isArray(input)
  const selected = current ? allFiles(input) : input
  let zip: ReturnType<typeof readZip> | undefined
  if (!current && selected.length === 1 && /\.zip$/i.test(selected[0].path)) {
    try { zip = readZip(selected[0]) }
    catch (e) {
      if (e instanceof Error && 'code' in e) throw Error('无法解压 ZIP，请检查压缩包是否完整，或改选文件夹。')
      throw e
    }
  }
  const {files, skipped} = checkedFiles(zip?.files ?? selected)
  const preferred = current ? selected[0].path : undefined
  const entries = files.filter(f => /\.tex$/i.test(f.path) && !badEntry.test(f.path) && (f.path === preferred || hasClass(f.text!))).map(f => f.path)
  if (!entries.length) throw Error('没有找到含 \\documentclass 的入口。若只选了子文件，请补选主文件或整个工程。')
  return {files, entries, preferred, engine: current ? input.tex?.engine : undefined, skipped: skipped + (zip?.skipped ?? 0)}
}

type Kind = 'source' | 'class' | 'style' | 'font' | 'graphic' | 'bib' | 'data'
export interface TexDependency {
  from: string
  kind: Kind
  name: string
  status: 'local' | 'system' | 'missing' | 'external' | 'dynamic'
  path?: string
}

const commands = new Map<string, Kind>()
for (const [kind, names] of Object.entries({
  source: 'input include subfile import subimport includefrom subincludefrom',
  class: 'documentclass LoadClass LoadClassWithOptions',
  style: 'usepackage RequirePackage RequirePackageWithOptions usetheme usecolortheme usefonttheme useinnertheme useoutertheme bibliographystyle',
  graphic: 'includegraphics includepdf pgfimage',
  bib: 'bibliography addbibresource addglobalbib addsectionbib',
  font: 'setmainfont setsansfont setmonofont setmathfont setCJKmainfont setCJKsansfont setCJKmonofont',
  data: 'lstinputlisting inputminted pgfplotstableread',
})) for (const name of names.split(' ')) commands.set('\\' + name, kind as Kind)

const extensions: Record<Kind, string[]> = {
  source: ['tex', 'ltx', 'tikz', 'pgf', 'def', 'bbl'], class: ['cls'], style: ['sty'], graphic: ['pdf', 'png', 'jpg', 'jpeg'],
  bib: ['bib'], font: ['otf', 'ttf', 'ttc'], data: ['csv', 'dat', 'txt'],
}
const directoryOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1)

/** Only look up names in the selected set. An unresolved system package is not a missing local file. */
function resolve(files: Map<string, TexFile>, entry: string, from: string, kind: Kind, name: string,
    command: string, graphics: string[]): TexDependency {
  const info = {from, kind, name: name.slice(0, 240) || command}
  if (/^(?:[a-z]+:|[/~|]|\\\\)|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(name)) return {...info, status: 'external'}
  if (!name || name.length > 240 || /[\\{}$%#^<>|\x00-\x1f]/.test(name)) return {...info, status: 'dynamic'}
  const suffixes = command === '\\bibliographystyle' ? ['bst'] : extensions[kind]
  const paths = [directoryOf(entry), directoryOf(from)]
  if (kind === 'graphic') for (const dir of graphics) paths.push(directoryOf(entry) + dir)
  for (const dir of new Set(paths)) {
    const path = (dir + name).replace(/(^|\/)\.\//g, '$1')
    for (const file of [path, ...suffixes.map(ext => path + '.' + ext)]) {
      if (files.has(file) && suffixes.some(ext => file.toLowerCase().endsWith('.' + ext))) return {...info, path: file, status: 'local'}
    }
  }
  const system = !name.includes('/') && (kind === 'style' && !/\.(?:sty|bst)$/i.test(name) ||
    kind === 'font' && !binaryFile.test(name) || kind === 'class' && /^(?:(?:ctex|scr)?(?:art(?:icle)?|book|rep(?:ort)?|beamer)|letter|memoir|standalone|elsarticle|IEEEtran|amsart|acmart|revtex[\d-]*)$/.test(name))
  return {...info, status: system ? 'system' : 'missing'}
}

function references(tokens: Token[], source: string, i: number, kind: Kind) {
  const cmd = tokens[i].value
  const arg = afterOptions(tokens, i + 1)
  const first = group(tokens, source, arg)
  let name = first?.value ?? ''
  if (first && /^\\(?:(?:sub)?(?:import|includefrom)|inputminted)$/.test(cmd)) {
    const second = group(tokens, source, first.end + 1)
    name = second ? (cmd === '\\inputminted' ? '' : first.value) + second.value : ''
  } else if (!first && cmd === '\\input') name = tokens[arg]?.value ?? ''
  if (kind === 'font' && first) {
    const after = skipSpace(tokens, first.end + 1)
    const options = source.slice(tokens[i].end, tokens[arg].start) + (tokens[after]?.value === '[' && tokens[after].close !== undefined
      ? source.slice(tokens[after].start, tokens[tokens[after].close!].end) : '')
    name = (options.match(/\bPath\s*=\s*\{?([^,\]}]+)/i)?.[1]?.trim() ?? '') + name
  }
  const theme = /^\\use(\w*theme)$/.exec(cmd)
  return (kind === 'style' || cmd === '\\bibliography' ? name.split(',') : [name])
    .map(s => (theme ? 'beamer' + theme[1] : '') + s.trim().replace(/^"(.*)"$/, '$1'))
}

function detectEngine(source: string): TexEngine {
  const hint = /^\s*%\s*!\s*tex\s+(?:ts-)?program\s*=\s*(xelatex|pdflatex|lualatex)\b/im.exec(source.slice(0, 4096))
  if (hint) return hint[1].toLowerCase() as TexEngine
  if (/\\directlua\b|\b(?:luacode|luatexja|luaotfload)\b/i.test(source)) return 'lualatex'
  return /ctex|fontspec|xeCJK|\\set(?:CJK)?mainfont|[\u3400-\u9fff]/i.test(source) ? 'xelatex' : 'pdflatex'
}

export interface StructureItem {
  kind: 'part' | 'chapter' | 'section' | 'subsection' | 'subsubsection' | 'frame' | 'figure' | 'table'
  from: string
  title?: string
  steps?: number
}

function boundaries(tokens: Token[]) {
  let begin = -1, end = -1, classes = 0, depth = 0
  for (let i = 0; i < tokens.length; i++) {
    const {value, env, close} = tokens[i]
    if (value === '{') depth++
    if (value === '}' && --depth < 0) return
    if (value === '\\documentclass' && (depth || begin !== -1 || ++classes !== 1)) return
    if (env === 'document') {
      if (value === '\\begin' && !depth && begin === -1 && close !== undefined) {
        begin = i
        end = close
      } else if (value !== '\\end' || i !== end || depth) return
    }
  }
  if (!depth && classes === 1 && begin >= 0 && end > begin) return {begin, end}
}

const identity = /^\\(?:title|subtitle|author|thanks|date|institute|affiliation|address|email|url|department|college|school|university|student\w*|advisor|supervisor|logo|titlegraphic|signature|name|hypersetup|pdf\w+|fancy\w*|[lcr](?:head|foot)|markboth|markright|pagestyle|watermark\w*|keywords)$/i
const dynamic = /^\\(?:[egx]?def|(?:re)?newcommand|providecommand|(?:Re)?NewDocumentCommand|csname|AtBeginDocument|AtEndDocument|newenvironment|let|directlua|write|special|catcode|expandafter)$/

/** Rebuild known directives. A preamble slice could also contain metadata, hooks and entire old articles. */
const named = /^\\(?:documentclass|usepackage|(?:LoadClass|RequirePackage)(?:WithOptions)?|ProvidesClass|ProvidesPackage|NeedsTeXFormat|use(?:color|font|inner|outer)?theme)$/
const option = /^(?:(?:a[345]|b[45]|letter|legal|executive)paper|(?:1[012]|[89])pt|landscape|portrait|titlepage|notitlepage|onecolumn|twocolumn|twoside|oneside|openright|openany|fleqn|leqno|draft|final|UTF8|zihao=-?\d|fontset=(?:windows|mac|fandol|none)|scheme=(?:plain|chinese)|aspectratio=(?:43|149|169|1610)|professionalfonts|mathserif|svgnames|dvipsnames|table|colorlinks|hidelinks|unicode|numbers|sort&compress|english|center(?:ing)?|includehead(?:foot)?|includefoot|(?:margin|left|right|top|bottom|headheight|headsep|footskip|bindingoffset|hmargin|vmargin)=\d+(?:\.\d+)?(?:mm|cm|in|em|pt))$/i

function layoutCommand(tokens: Token[], source: string, i: number, omitted: Set<string>) {
  const cmd = tokens[i].value, at = afterOptions(tokens, i + 1), arg = group(tokens, source, at)
  if (!arg || arg.value.length > 512) return
  const a = arg.value, prefix = source.slice(tokens[i].end, tokens[at].start).trim()
  const second = group(tokens, source, arg.end + 1)
  const b = second?.value ?? ''
  const safeOptions = (s: string) => s.split(',').every(part => option.test(part.trim()))
  if (named.test(cmd) && a.split(',').every(n => /^(?:[\p{L}\p{N}_-]+\/)*[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(n.trim()))) {
    const valid = prefix.startsWith('[') && prefix.endsWith(']') && safeOptions(prefix.slice(1, -1))
    if (prefix && !valid) omitted.add(`${cmd} 的可选参数`)
    return `${cmd}${valid ? prefix : ''}{${a}}`
  }
  if (cmd === '\\geometry' && safeOptions(a) || cmd === '\\pgfplotsset' && /^compat=\d+(?:\.\d+)?$/.test(a) ||
      cmd === '\\linespread' && /^\d(?:\.\d+)?$/.test(a) || cmd === '\\pagestyle' && /^(?:plain|headings|empty|fancy)$/.test(a)) return `${cmd}{${a}}`
  if (cmd === '\\setlength' && /^\\(?:parindent|parskip|textwidth|textheight|oddsidemargin|evensidemargin|topmargin|headheight|headsep|footskip|columnsep)$/.test(a) &&
      /^-?\d+(?:\.\d+)?(?:pt|in|cm|mm|em|ex)$/.test(b)) return `${cmd}{${a}}{${b}}`
  if (cmd === '\\setbeamertemplate' && /^(?:navigation symbols|footline|headline)$/.test(a) && second && !b) return `${cmd}{${a}}{}`
  if (cmd === '\\setbeamercolor' && /^(?:title|frametitle|structure|normal text|background canvas|alerted text|block (?:title|body))$/.test(a)
    && b.split(',').every(v => /^(?:bg|fg)\s*=\s*[a-z][\w!-]*$/i.test(v.trim()))) return `${cmd}{${a}}{${b}}`
  if (cmd === '\\definecolor' && second && /^[a-z][\w-]*$/i.test(a)) {
    const c = group(tokens, source, second.end + 1)?.value
    if (c && (b === 'HTML' && /^[a-f\d]{6}$/i.test(c) || /^(?:rgb|RGB|cmyk|gray)$/.test(b) && /^[\d., ]+$/.test(c))) return `${cmd}{${a}}{${b}}{${c}}`
  }
  if (/^\\(?:(?:re)?newcommand|providecommand)$/.test(cmd) && /^\\[a-zA-Z]+$/.test(a) && !identity.test(a)) {
    const count = skipSpace(tokens, arg.end + 1), end = tokens[count]?.close
    if (tokens[count]?.value !== '[' || end !== count + 2 || !/^[1-9]$/.test(tokens[count + 1].value)) return
    const value = group(tokens, source, end + 1)?.value
    if (value && value.length < 256 && /#[1-9]/.test(value) &&
        /^(?:\\(?:textbf|emph|textit|texttt|underline|mathbf|mathrm|mathit|mathcal|mathbb|vec|hat|frac|sqrt|boldsymbol|overline)|#[1-9]|[{}() .,+\-])+$/.test(value)) {
      return `${cmd}{${a}}[${tokens[count + 1].value}]{${value}}`
    }
  }
}

export function analyzeTexProject(project: TexProject, entry = project.preferred ?? (project.entries.length === 1 ? project.entries[0] : '')) {
  if (!project.entries.includes(entry)) throw Error('请选择一个入口文件。')
  const files = new Map(project.files.map(file => [file.path, file]))
  const source = files.get(entry)!.text!, tokens = limitedTokens(source), bounds = boundaries(tokens)
  const engine = entry === project.preferred && project.engine || detectEngine(source)
  const body: Manuscript = {kind: 'manuscript', source, tex: {entry, engine, files: project.files.filter(f => f.path !== entry)}}
  const dependencies: TexDependency[] = [], structure: StructureItem[] = [], styles: TexFile[] = []
  const layout: string[] = [], graphics: string[] = []
  const risks = new Set<string>(), omitted = new Set<string>(), visited = new Set<string>()
  const root = directoryOf(entry)
  let documentClass = '', cover = false, titlePage = false, truncated = false, tokenCount = 0
  let blocked = bounds ? '' : '无法确认文档类和完整的 document 边界，不能安全分离正文。'

  function scan(path: string, parts: Token[], includeBody: boolean, style: boolean, level: number) {
    if (visited.has(path)) return
    tokenCount += parts.length
    if (level > 48 || tokenCount > 750_000) { truncated = true; return }
    visited.add(path)
    const text = files.get(path)!.text!, main = path === entry
    const directives: string[] = main ? layout : []
    if ((parts.at(-1)?.end ?? 0) < text.length) truncated = true
    const frames = includeBody && !truncated && /\\(?:begin\s*\{\s*frame\s*\}|frame\b)/.test(text)
      ? new Map(beamerFrames(text).map(frame => [frame.start, frame])) : undefined
    let depth = 0, frameEnd = 0, definitionName = -1
    for (let i = 0; i < parts.length; i++) {
      const {value: cmd, env, start} = parts[i]
      if (main && bounds && i > bounds.end) break
      if (cmd === '{') depth++
      if (cmd === '}') depth--
      if (!cmd.startsWith('\\')) continue
      const inBody = includeBody && (!main || !!bounds && i > bounds.begin)
      const inLayout = !depth && (style || main && !!bounds && i < bounds.begin)
      if (identity.test(cmd) || dynamic.test(cmd)) risks.add(cmd)
      if (i === definitionName) continue
      if (/^\\(?:[egx]?def|(?:re)?newcommand|providecommand|(?:Re)?NewDocumentCommand|let)$/.test(cmd)) definitionName = afterOptions(parts, i + 1)
      if (main && !depth && cmd === '\\documentclass') documentClass = group(parts, text, afterOptions(parts, i + 1))?.value ?? ''
      if (inBody && !depth) {
        if (cmd === '\\begin' && env === 'titlepage') titlePage = true
        if (cmd === '\\maketitle' || cmd === '\\titlepage' || titlePage) cover = true
        const frame = frames?.get(start)
        if (frame) {
          frameEnd = frame.end
          const page = /\\(?:titlepage|maketitle)\b/.test(text.slice(start, frame.end))
          if (page) cover = true
          else structure.push({kind: 'frame', from: path, title: frame.title, steps: frame.steps})
        } else if (start >= frameEnd && /^\\(?:part|chapter|section|subsection|subsubsection)$/.test(cmd)) {
          const title = group(parts, text, afterOptions(parts, i + 1))?.value
          structure.push({kind: cmd.slice(1) as StructureItem['kind'], from: path, title})
        } else if (start >= frameEnd && cmd === '\\begin' && env && /^(?:figure|table)\*?$/.test(env)) {
          structure.push({kind: env.startsWith('figure') ? 'figure' : 'table', from: path})
        }
        if (structure.length > 1000) { truncated = true; return }
      }
      if (cmd === '\\graphicspath') {
        const arg = group(parts, text, i + 1)
        if (arg) for (const dir of arg.value.matchAll(/\{([^{}\\]+)\}/g)) {
          if (graphics.length >= 32) break
          if (dir[1].length <= 240 && !dir[1].includes('..')) graphics.push(dir[1])
        }
      }
      const safe = inLayout ? layoutCommand(parts, text, i, omitted) : undefined
      if (safe) directives.push(safe)
      else if (inLayout) {
        omitted.add(cmd)
        if (cmd === '\\documentclass' || /^\\(?:catcode|csname|if\w*|else|fi|let|endinput|begin|end|directlua)$/.test(cmd)) {
          blocked ||= `导言或本地样式中有 ${cmd}，无法可靠判断版式边界。`
        }
      }
      const kind = commands.get(cmd)
      if (!kind) continue
      for (const name of references(parts, text, i, kind)) {
        if (dependencies.length >= 2000) { truncated = true; return }
        const dep = resolve(files, entry, path, kind, name, cmd, graphics)
        dependencies.push(dep)
        if (inLayout && kind === 'font' && dep.status === 'system' && /^[\p{L}\p{N} -]{1,100}$/u.test(name)) {
          directives.push(`${cmd}{${name}}`)
          omitted.delete(cmd)
        }
        if (dep.status === 'external' || dep.status === 'dynamic') risks.add(cmd)
        const local = dep.path
        if (local && !truncated && !depth && !visited.has(local) && (kind === 'source' || kind === 'style' || kind === 'class')) {
          const useStyle = !!safe && kind !== 'source' && /\.(?:cls|sty)$/i.test(local)
          scan(local, limitedTokens(files.get(local)!.text!), inBody && kind === 'source', useStyle, level + 1)
        }
      }
    }
    if (style) {
      if (!path.startsWith(root) || !directives.length) blocked ||= '本地样式无法单独保留，请检查类文件和宏定义。'
      else styles.push({path: path.slice(root.length), text: directives.join('\n') + '\n'})
    }
  }
  scan(entry, tokens, true, false, 0)
  if (truncated) blocked = '工程较复杂，静态分析未完成，不能安全分离正文。'
  const beamer = /beamer/i.test(documentClass) || structure.some(item => item.kind === 'frame')
  const missing = dependencies.filter(d => d.status === 'missing')
  return {body, entry, engine, documentClass, beamer, dependencies, missing, structure, cover, titlePage, layout, styles,
    risks: [...risks], omitted: [...omitted], skipped: project.skipped, truncated, blocked}
}

export type TexAnalysis = ReturnType<typeof analyzeTexProject>
export interface TemplateOptions {
  mode?: 'layout' | 'structure' | 'copy' | 'open'
  engine?: TexEngine
  keepTitles?: boolean
  keepSteps?: boolean
  include?: number[]
  resources?: string[]
}

/** Opt-in titles are displayed as plain text. Never move commands from a heading into the new document. */
export function plainHeading(title?: string) {
  if (title && title.length <= 160 && !/[\\{}%#\x00-\x1f]/.test(title)) return title.trim()
}

export function templateResources(info: TexAnalysis) {
  return [...new Set(info.dependencies.flatMap(d => d.path && ['graphic', 'bib', 'font'].includes(d.kind) ? [d.path] : []))]
}

export function generateTemplate(info: TexAnalysis, options: TemplateOptions = {}) {
  const {mode = 'layout', engine = info.engine} = options
  const warnings: string[] = []
  if (mode === 'open' || mode === 'copy') {
    if (mode === 'copy') warnings.push('完整副本含旧正文、身份信息和全部已导入文件，分享前请逐一核对。')
    if (info.skipped) warnings.push(`已跳过 ${info.skipped} 个隐藏、缓存或不支持的文件。`)
    if (info.missing.length) warnings.push(`有 ${info.missing.length} 处工程依赖缺失，请检查目录和文件名。`)
    if (info.truncated) warnings.push('静态分析未完成，请手动核对依赖。')
    if (info.dependencies.some(d => d.status === 'external' || d.status === 'dynamic')) warnings.push('源码含外部或动态路径，导入时未读取这些文件。')
    const tex = info.body.tex!
    const body: Manuscript = {kind: 'manuscript', source: info.body.source, tex: {...tex, engine, files: tex.files.map(f => ({...f}))}}
    return {body, warnings}
  }
  if (info.blocked) throw Error(info.blocked)
  const structured = mode === 'structure', included = new Set(options.include)
  const files = info.styles.map(f => ({...f}))
  const selected = new Set(structured ? options.resources : [])
  const allow = new Set(templateResources(info))
  for (const file of info.body.tex!.files) if (selected.has(file.path) && allow.has(file.path)) {
    files.push({...file, path: file.path.slice(directoryOf(info.entry).length)})
  }
  const chinese = /ctex/i.test(info.documentClass)
  const title = chinese ? '未命名文稿' : 'Untitled'
  const blank = '\\mbox{}'
  const lines = [...info.layout, `\\title{${title}}`, '\\author{}', '\\date{}', '', '\\begin{document}']
  if (info.cover) {
    if (info.beamer) lines.push('\\begin{frame}\n  \\titlepage\n\\end{frame}')
    else if (info.titlePage) lines.push('\\begin{titlepage}', '  \\centering\\vspace*{\\fill}', `  {\\LARGE ${title}\\par}`, '  \\vfill', '\\end{titlepage}')
    else lines.push('\\maketitle')
  }
  function frame(heading: string, steps: number) {
    lines.push('', `\\begin{frame}{${heading}}`, `  ${blank}`)
    for (let i = 1; i < Math.min(steps, 32); i++) lines.push('  \\pause', `  ${blank}`)
    lines.push('\\end{frame}')
  }
  let count = 0, frameCount = 0
  if (structured) info.structure.forEach(({kind, title, steps}, index) => {
    if (options.include && !included.has(index)) return
    const old = options.keepTitles && plainHeading(title)
    const heading = old ? escapeTex(old) : `${chinese ? '标题' : 'Heading'} ${index + 1}`
    if (kind === 'frame') {
      frameCount++
      frame(heading, options.keepSteps ? steps ?? 1 : 1)
    } else if (kind === 'figure') lines.push('', '\\begin{figure}', '  \\centering\\fbox{\\rule{0pt}{3cm}\\rule{.7\\linewidth}{0pt}}', '\\end{figure}')
    else if (kind === 'table') lines.push('', '\\begin{table}', '  \\centering\\begin{tabular}{ll}', '    & \\\\', '  \\end{tabular}', '\\end{table}')
    else lines.push('', `\\${kind}{${heading}}`, blank)
    count++
  })
  if (info.beamer && !frameCount) frame(chinese ? '标题' : 'Heading', 1)
  else if (!count) lines.push('', blank)
  lines.push('', '\\end{document}', '')
  if (info.omitted.some(cmd => !/^\\(?:title|author|date)$/.test(cmd)) || info.styles.length || info.titlePage) warnings.push('仅重建了可识别的版式指令。请检查宏、封面、页眉页脚和本地样式。')
  if (info.missing.some(d => d.kind === 'class' || d.kind === 'style')) warnings.push('原稿缺少文档类或样式，请检查新稿的版式依赖。')
  if (structured && options.keepTitles) warnings.push('保留的章节或帧标题可能含原稿信息，请核对。')
  if (files.length > info.styles.length) warnings.push('附带的图片、字体或文献未做净化，可能含身份信息。请按需重新引用。')
  const roots = new Set(files.map(file => file.path.split('/')[0].toLowerCase()))
  let entry = 'main.tex'
  for (let i = 1; roots.has(entry); i++) entry = `main-${i}.tex`
  const body: Manuscript = {kind: 'manuscript', source: lines.join('\n'), tex: {engine, entry, files}}
  return {body, warnings}
}
