import type {Manuscript, TexFile, TexTree} from '../core/model.ts'
import {distinctPaths, texLimits, texPath, texText, toBase64} from '../core/project.ts'

export function treeOf(body:Manuscript):TexTree {
  return body.tex ?? {entry:'main.tex',engine:'xelatex',files:[]}
}
export function snapshot(body:Manuscript) {
  const tree = treeOf(body)
  return {entry:tree.entry,engine:tree.engine,files:[{path:tree.entry,text:body.source},...tree.files] as TexFile[]}
}
export function editFile(body:Manuscript,path:string,text:string):Manuscript {
  const tree = treeOf(body)
  if (path === tree.entry) return {...body,source:text}
  if (!tree.files.some(file => file.path === path && file.text !== undefined)) throw Error('无法编辑这个文件。')
  return {...body,tex:{...tree,files:tree.files.map(file => file.path === path ? {path,text} : file)}}
}
export function appendFile(body:Manuscript,file:TexFile):Manuscript {
  const tree = treeOf(body)
  if (!texPath.safeParse(file.path).success || file.path.split('/').some(part => /^(?:\.|_minted(?:-|$)|(?:__MACOSX|node_modules|build|dist|out|cache|tmp|__pycache__|history)$)/i.test(part))) throw Error('请使用工程内的相对路径，目录之间用 / 分隔。')
  if (file.text !== undefined ? !texText.test(file.path) : !/\.(?:png|jpe?g|pdf|otf|ttf|ttc)$/i.test(file.path)) throw Error('请选择支持的源文件、图片、PDF 或字体。')
  if (!distinctPaths([tree.entry,...tree.files.map(f=>f.path),file.path])) throw Error('已有同名文件或目录。')
  if (tree.files.length >= texLimits.files-1 || projectBytes([...snapshot(body).files,file]) > texLimits.total) throw Error('工程最多 2048 个文件，合计 224 MiB。')
  return {...body,tex:{...tree,files:[...tree.files,file]}}
}
export async function readAttachment(file:File):Promise<TexFile> {
  const path = file.name
  if (!file.size || file.size > (texText.test(path) ? texLimits.text : texLimits.binary)) throw Error('请添加非空文件，文本限 8 MiB，资源限 32 MiB。')
  const data = new Uint8Array(await file.arrayBuffer())
  if (!texText.test(path)) return {path,base64:toBase64(data)}
  const text = new TextDecoder('utf-8',{fatal:true}).decode(data)
  if (text.includes('\0')) throw Error('无法识别该文本。')
  return {path,text}
}
export function projectBytes(files: TexFile[]) {
  const encoder=new TextEncoder()
  return files.reduce((sum,f)=>sum+(f.base64 ? f.base64.length/4*3-(f.base64.endsWith('==')?2:f.base64.endsWith('=')?1:0) : encoder.encode(f.text).length),0)
}
export function positionAt(text:string, offset:number) {
  const before = text.slice(0, offset)
  return {line:before.split(/\r\n?|\n/).length,column:before.length-1-Math.max(before.lastIndexOf('\n'),before.lastIndexOf('\r'))}
}
export function lineAt(text:string, line:number) {
  let start=0, n=1
  for (const eol of text.matchAll(/\r\n?|\n/g)) {
    if (n++ === line) return [start,eol.index] as const
    start=eol.index+eol[0].length
  }
  if (n === line) return [start,text.length] as const
}
