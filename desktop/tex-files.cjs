const fs = require('node:fs/promises')
const path = require('node:path')
const { readDocument, DocumentError } = require('./files.cjs')

const MiB = 1024 * 1024
const text = /\.(?:tex|ltx|sty|cls|clo|def|cfg|fd|ldf|ist|bib|bst|bbl|bbx|cbx|lbx|dtx|tikz|pgf|csv|dat|txt)$/i
const resource = /\.(?:png|jpe?g|pdf|otf|ttf|ttc)$/i
const skip = /^(?:\.|_minted(?:-|$)|(?:__MACOSX|node_modules|build|dist|out|cache|tmp|__pycache__|history|_margin_build|_margin_src)$)/i
const backup = /^(?:archives?|backups?|备份|归档)$/i

async function readTexSelection(kind, selected, report = {skipped:0, archives:[]}) {
  if (!path.isAbsolute(selected)) throw new DocumentError('请选择本机文件或目录。')
  const stat = await fs.lstat(selected)
  const files = []
  let bytes = 0, walked = 0
  async function add(file, relative) {
    const isText = text.test(relative)
    const limit = (isText ? 8 : 32) * MiB
    const check = size => {
      if (size > limit) throw new DocumentError(`${relative} 超过单文件上限 ${limit / MiB} MiB。`)
      if (bytes + size > 224 * MiB || files.length >= 2048) throw new DocumentError('工程超出 2048 个文件或 224 MiB，请选择包含所需依赖的子目录。')
    }
    check((await fs.lstat(file)).size)
    const data = await readDocument(file)
    check(data.length)
    if (!isText && !data.length) {report.skipped++;return}
    bytes += data.length
    if (isText) {
      let value
      try { value = new TextDecoder('utf-8',{fatal:true}).decode(data) }
      catch { if (/\.(?:dat|txt|csv)$/i.test(relative)) {report.skipped++;return}; throw new DocumentError(`无法按 UTF-8 读取 ${relative}，请先转换文件编码。`) }
      if (value.includes('\0') && /\.(?:dat|txt|csv)$/i.test(relative)) {report.skipped++;return}
      if (value.includes('\0')) throw new DocumentError(`检测到二进制文本 ${relative}。`)
      files.push({path: relative, text: value})
    } else files.push({path: relative, base64: Buffer.from(data).toString('base64')})
  }
  if (kind === 'folder' && stat.isDirectory()) {
    const root = await fs.realpath(selected)
    const found = []
    async function visit(dir, depth) {
      if (depth > 16) throw new DocumentError('目录太深，请选择更具体的工程文件夹。')
      if (await fs.realpath(dir) !== dir) throw new DocumentError('工程目录发生变化，请重新选择。')
      const entries = await fs.opendir(dir)
      for await (const entry of entries) {
        if (++walked > 16000) throw new DocumentError('目录中项目过多，请缩小导入范围。')
        if (entry.isSymbolicLink() || skip.test(entry.name)) {report.skipped++;continue}
        const file = path.join(dir, entry.name)
        if (entry.isDirectory()) await visit(file, depth+1)
        else if (entry.isFile() && (text.test(entry.name) || resource.test(entry.name))) {
          const relative = path.relative(root,file).split(path.sep).join('/')
          found.push({file,relative,archive:relative.split('/').slice(0,-1).find(p=>backup.test(p))})
        } else report.skipped++
      }
    }
    await visit(root, 1)
    // Drop historical sibling copies before reading their fonts. Explicitly
    // choosing the archive itself still opens it as a normal project.
    const active = found.some(f=>!f.archive && /\.(?:tex|ltx)$/i.test(f.relative))
    for (const {file,relative,archive} of found) {
      if (active && archive) {
        if (!report.archives.includes(archive)) report.archives.push(archive)
        report.skipped++;continue
      }
      if (await fs.realpath(path.dirname(file)) !== path.dirname(file)) throw new DocumentError('工程路径发生变化，请重新选择。')
      await add(file,relative)
    }
    if (!files.some(f => /\.(tex|ltx)$/i.test(f.path))) throw new DocumentError('目录中没有找到 .tex 或 .ltx 文件。请选择项目根目录。')
  } else if (stat.isFile() && kind === 'zip' && /\.zip$/i.test(selected)) {
    return [{path:path.basename(selected),base64:Buffer.from((await readDocument(selected)).buffer).toString('base64')}]
  } else if (stat.isFile() && kind === 'file' && /\.(tex|ltx)$/i.test(selected)) {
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
        ...(!folder ? {filters:[{name:'LaTeX', extensions:kind === 'zip' ? ['zip'] : ['tex','ltx']}]} : {})})
      if (selected.canceled) return null
      const file = selected.filePaths[0]
      if (kind === 'zip') {
        if (!/\.zip$/i.test(file)) throw new DocumentError('请选择 ZIP 压缩包。')
        return {name:path.basename(file),data:await readDocument(file)}
      }
      const report = {skipped:0, archives:[]}
      const files = await readTexSelection(kind,file,report)
      return {files,...report}
    } finally { busy = false }
  }
}
module.exports = { createTexPicker, readTexSelection }
