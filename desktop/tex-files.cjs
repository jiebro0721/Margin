const fs = require('node:fs/promises')
const path = require('node:path')
const { readDocument, DocumentError } = require('./files.cjs')

const MiB = 1024 * 1024
const text = /\.(?:tex|ltx|sty|cls|clo|def|bib|bst|bbl|bbx|cbx|lbx|dtx|tikz|pgf|csv|dat|txt)$/i
const resource = /\.(?:png|jpe?g|pdf|otf|ttf|ttc)$/i
const skip = /^(?:\.|_minted(?:-|$)|(?:__MACOSX|node_modules|build|dist|out|cache|tmp|__pycache__|history|_margin_build)$)/i

async function readTexSelection(kind, selected) {
  if (!path.isAbsolute(selected)) throw new DocumentError('请选择本机文件或目录。')
  const stat = await fs.lstat(selected)
  const files = []
  let bytes = 0, walked = 0
  async function add(file, relative) {
    const isText = text.test(relative)
    const limit = (isText ? 8 : kind === 'zip' ? 32 : 16) * MiB
    const check = size => {
      if (size > limit || bytes + size > 32 * MiB || files.length >= 512) {
        throw new DocumentError('工程导入上限为 512 个文件、合计 32 MiB。单个文本限 8 MiB，单个资源限 16 MiB。')
      }
    }
    check((await fs.lstat(file)).size)
    const data = await readDocument(file)
    check(data.length)
    bytes += data.length
    if (isText) {
      let value
      try { value = new TextDecoder('utf-8',{fatal:true}).decode(data) }
      catch { throw new DocumentError(`无法按 UTF-8 读取 ${relative}，请先转换文件编码。`) }
      if (value.includes('\0')) throw new DocumentError(`检测到二进制文本 ${relative}。`)
      files.push({path: relative, text: value})
    } else files.push({path: relative, base64: Buffer.from(data).toString('base64')})
  }
  if (kind === 'folder' && stat.isDirectory()) {
    const root = await fs.realpath(selected)
    async function visit(dir, depth) {
      if (depth > 16 || ++walked > 2048) throw new DocumentError('目录太大，请选择更具体的工程文件夹。')
      if (await fs.realpath(dir) !== dir) throw new DocumentError('工程目录发生变化，请重新选择。')
      const entries = await fs.opendir(dir)
      for await (const entry of entries) {
        if (++walked > 4096) throw new DocumentError('目录中项目过多，请缩小导入范围。')
        if (entry.isSymbolicLink() || skip.test(entry.name)) continue
        const file = path.join(dir, entry.name)
        if (entry.isDirectory()) await visit(file, depth+1)
        if (entry.isFile() && (text.test(entry.name) || resource.test(entry.name))) {
          const relative = path.relative(root,file).split(path.sep).join('/')
          await add(file,relative)
        }
      }
    }
    await visit(root, 1)
    if (!files.some(f => /\.tex$/i.test(f.path))) throw new DocumentError('目录中没有找到 .tex 文件。')
  } else if (stat.isFile() && (kind === 'file' && /\.tex$/i.test(selected) || kind === 'zip' && /\.zip$/i.test(selected))) {
    await add(selected,path.basename(selected))
  } else throw new DocumentError('请选择相应类型的普通文件或目录，不支持链接。')
  return files.sort((a,b) => a.path.localeCompare(b.path))
}

function createTexPicker(choose) {
  let busy = false
  return async kind => {
    if (!['file','zip','folder'].includes(kind) || busy) throw new DocumentError('请选择一项工程导入方式。')
    busy = true
    try {
      const folder = kind === 'folder'
      const selected = await choose({title:folder ? '选择 LaTeX 工程目录' : '选择 LaTeX 源文件或压缩包',
        properties:[folder ? 'openDirectory' : 'openFile','dontAddToRecent'],
        ...(!folder ? {filters:[{name:'LaTeX', extensions:[kind === 'zip' ? 'zip' : 'tex']}]} : {})})
      return selected.canceled ? null : await readTexSelection(kind, selected.filePaths[0])
    } finally { busy = false }
  }
}
module.exports = { createTexPicker, readTexSelection }
