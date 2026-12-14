import { byteLimit, projectByteLimit, decodeProject, newProject, toBase64 } from '../core/project.ts'
import { openTab } from '../core/workspace.ts'
import { escapeTex } from '../core/tex.ts'
import type { DesktopDocument, DesktopFile } from '../desktop.d.ts'
import type { ImportResult } from '../core/model.ts'

export const fileTypes = '.margin,.zip,.tex,.ltx,.txt,.docx,.pdf,.pptx'
function checkSize(name: string, length: number) {
  const limit=/\.margin$/i.test(name)?projectByteLimit:/\.zip$/i.test(name)?240*1024**2:byteLimit
  if (length>limit) throw Error(`文件太大，目前限 ${limit/1024**2} MiB。`)
}
export function cleanName(name: string) {
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 140).trim().replace(/[. ]+$/, '') || '未命名'
}
export async function readLocal(file: File): Promise<DesktopDocument> {
  checkSize(file.name,file.size)
  return {data: new Uint8Array(await file.arrayBuffer()), name: file.name}
}

export async function importFile({name, data, handle, digest}: DesktopDocument) {
  const extension = name.split('.').pop()?.toLowerCase()
  checkSize(name,data.byteLength)
  if (extension === 'margin') return openTab(decodeProject(data), {name, handle, digest}, true)
  const title = cleanName(name.replace(/\.[^.]+$/, ''))
  let imported: ImportResult
  switch (extension) {
    case 'ltx': case 'tex':
    case 'txt': {
      let source: string
      try { source = new TextDecoder('utf-8', {fatal: true}).decode(data) }
      catch { throw Error('未识别出 UTF-8 文本。请将源文件另存为 UTF-8 后打开。') }
      if (source.includes('\0')) throw Error('检测到二进制内容，无法按文本打开。')
      if (extension === 'txt') source = `\\documentclass[UTF8]{ctexart}\n\\begin{document}\n${escapeTex(source)}\n\\end{document}\n`
      if (source.length > 2_000_000) throw Error('暂不支持超过 200 万字符的单篇文稿。')
      imported = {content: {kind: 'manuscript', source}, warnings: []}
      break
    }
    case 'docx': imported = await (await import('./manuscript.ts')).importDocx(data); break
    case 'pdf': imported = await (await import('./pdf.ts')).importPdf(data); break
    case 'pptx': imported = await (await import('./pptx.ts')).importPptx(data); break
    default: throw Error('请打开 Margin、TeX、TXT、DOCX、PDF 或 PPTX 文件。')
  }
  const p = newProject(title, imported.content)
  p.original = {name, base64: toBase64(data)}
  p.warnings = imported.warnings
  return openTab(p)
}

export async function writeFile(name: string, data: Uint8Array, existing?: DesktopFile): Promise<DesktopFile | null> {
  if (window.margin && /\.(?:zip|pdf)$/i.test(name)) return window.margin.saveBuild({name,data})
  if (window.margin) return window.margin.save({name, data, handle: existing?.handle, digest: existing?.digest})
  const url = URL.createObjectURL(new Blob([new Uint8Array(data)], {type: 'application/octet-stream'}))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
  return {name}
}
