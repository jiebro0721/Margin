import type {TexSelection} from '../desktop.d.ts'
import type {Manuscript, TexFile} from '../core/model.ts'
import {texText, texLimits, toBase64} from '../core/project.ts'
import {parseTexProject, texArchive, type TexProject} from './template.ts'

function archiveTask<T>(task:object, transfer:Transferable[]=[]):Promise<T> {
  const worker=new Worker(new URL('./archive.worker.ts',import.meta.url),{type:'module'})
  return new Promise<T>((resolve,reject)=>{
    worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data.value)
    worker.onerror=worker.onmessageerror=()=>reject(Error('处理工程包失败，请检查压缩包，或选择工程目录。'))
    worker.postMessage(task,transfer)
  }).finally(()=>worker.terminate())
}

export async function loadTex(input:TexSelection):Promise<TexProject> {
  if (Array.isArray(input)) return parseTexProject(input)
  if ('files' in input) {
    const project=parseTexProject(input.files)
    return {...project,skipped:project.skipped+input.skipped,archives:input.archives}
  }
  const {data}=input
  return typeof Worker==='undefined'?parseTexProject(data):archiveTask({kind:'open',data},[data.buffer])
}
export async function packTex(body:Manuscript):Promise<Uint8Array> {
  return typeof Worker==='undefined'?texArchive(body):archiveTask({kind:'pack',body})
}

// Drag-and-drop only receives read access to entries inside the chosen folder.
export async function droppedFolder(root: FileSystemDirectoryEntry):Promise<TexSelection> {
  const candidates: {entry:FileSystemFileEntry;path:string;archive?:string}[]=[]
  const files: TexFile[]=[], archives=new Set<string>()
  let skipped=0, walked=0, total=0
  async function visit(folder:FileSystemDirectoryEntry, prefix:string, depth:number) {
    if (depth>16) throw Error('目录太深，请选择更具体的工程文件夹。')
    const reader=folder.createReader()
    while (true) {
      const batch=await new Promise<FileSystemEntry[]>((ok,fail)=>reader.readEntries(ok,fail))
      if (!batch.length) break
      for (const entry of batch) {
        if (++walked>16000) throw Error('目录中项目过多，请缩小导入范围。')
        if (/^(?:\.|_minted(?:-|$)|(?:__MACOSX|node_modules|_margin_build|_margin_src|build|dist|out|cache|tmp|__pycache__|history)$)/i.test(entry.name)) {skipped++;continue}
        const path=prefix+entry.name
        if (entry.isDirectory) await visit(entry as FileSystemDirectoryEntry,path+'/',depth+1)
        else if (entry.isFile && (texText.test(path)||/\.(?:png|jpe?g|pdf|otf|ttf|ttc)$/i.test(path))) {
          const archive=prefix.split('/').find(part=>/^(archives?|backups?|备份|归档)$/i.test(part))
          candidates.push({entry:entry as FileSystemFileEntry,path,archive})
        } else skipped++
      }
    }
  }
  await visit(root,'',1)
  const active=candidates.some(c=>!c.archive&&/\.(tex|ltx)$/i.test(c.path))
  for (const {path,entry,archive} of candidates) {
    if (active&&archive) {archives.add(archive);skipped++;continue}
    const file=await new Promise<File>((ok,fail)=>entry.file(ok,fail))
    const text=texText.test(path)
    total+=file.size
    if (file.size>(text?texLimits.text:texLimits.binary)||total>texLimits.total||files.length>=texLimits.files) throw Error(`工程文件超出限制，请检查 ${path} 或选择更具体的子目录。`)
    const bytes=new Uint8Array(await file.arrayBuffer())
    if (text) {
      try {
        const value=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
        if (value.includes('\0')) throw Error()
        files.push({path,text:value})
      } catch {
        if (/\.(?:dat|txt|csv)$/i.test(path)) {skipped++;continue}
        throw Error(`请将 ${path} 转换为 UTF-8。`)
      }
    } else if (bytes.length) files.push({path,base64:toBase64(bytes)})
    else skipped++
  }
  return {files:files.sort((a,b)=>a.path.localeCompare(b.path)),skipped,archives:[...archives]}
}
