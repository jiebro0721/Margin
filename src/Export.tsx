import { useState } from 'react'
import { ArrowRight, FileCode2, FileText, FolderArchive, Presentation, Printer } from 'lucide-react'
import type { Project } from './core/project.ts'
import { fromBase64 } from './core/project.ts'
import { Dialog } from './ui.tsx'
import { cleanName, writeFile } from './io/files.ts'
import { structure } from './writer/structure.ts'
import { Paper } from './writer/Paper.tsx'
import { SlideView } from './deck/DeckEditor.tsx'
import { isBeamer } from './core/tex.ts'
import type {OutputCopy} from './Output.tsx'
import {wordImages} from './word/images.ts'

type Format = 'tex'|'pdf'|'docx'|'pptx'|'zip'
export function Export({project: p, onClose, onPrint, message, compile, preview, copy, requiresBuild}: {project: Project; onClose: () => void; onPrint: () => Promise<boolean>; message: (s:string) => void;compile:()=>void;preview:()=>void;copy?:OutputCopy;requiresBuild:boolean}) {
  const body = p.content
  const word=body.kind==='manuscript'&&/\.docx$/i.test(p.original?.name??'')
  const multiple=body.kind==='manuscript'&&!!body.tex?.files.length
  const needsPdf=!copy?.pdf&&(requiresBuild||word)
  const [format, pick] = useState<Format>(body.kind === 'deck' ? 'pptx' : 'pdf')
  const [busy, setBusy] = useState(false), [error, showError] = useState('')
  const [pending, prepare] = useState<{warnings: string[]; data: Uint8Array}>()
  const choices = body.kind === 'deck' ? ['pptx','pdf'] as const : multiple?['pdf','tex','zip'] as const:['pdf','docx','tex','zip'] as const
  const info = {
    pdf: [Printer, 'PDF', copy?.pdf ? word&&copy.kind==='quick'?'保存编辑视图的打印预览。当前未使用 Word 排版，分页可能与 DOCX 不同。':`直接保存本次${copy.kind==='word'?' Word 排版':copy.kind==='tex'?'编译':'打印'}预览使用的 PDF。` :
      word?'先用本机 Microsoft Word 为当前 DOCX 副本分页。核对预览后可保存同一份 PDF。':
      requiresBuild?'请先编译当前工程。PDF 会包含入口实际引用的子文件、字体和样式。':
      body.kind === 'deck' ? '每张幻灯片一页。不含编辑控件、批注和备注。' :
      `使用当前快速排版，不运行 TeX。复杂宏和图表可能显示为源码，分页与原稿可能不同。${isBeamer(body.source) ? '每帧合并分步输出。' : ''}`],
    tex: [FileCode2, 'LaTeX 源码', '导出 UTF-8 格式的主文件。未嵌入外部字体、子文件和图片。'],
    zip: [FolderArchive, '工程源码包', '包含入口、全部子文件和资源。分享前请检查未引用的文件、注释与作者信息。'],
    pptx: [Presentation, 'PowerPoint', '有 PPTX 原件时优先回填副本，保留母版、图表和动画。请核对改动的对象与可能保留的隐藏信息。'],
    docx: [FileText, 'Word 文档', '有 Word 原件时先尝试局部回填。无法安全回填的内容将在重建前列出。检查副本是否带有原件的作者和隐藏信息。'],
  } as const
  async function exportNow() {
    setBusy(true); showError('')
    try {
      const name = `${cleanName(p.title)}.${format}`
      if (format === 'pdf') {
        if (needsPdf) return word?preview():compile()
        if (copy?.pdf) {
          if (copy.docx?.warnings.length&&!pending) {prepare({data:copy.pdf,warnings:copy.docx.warnings});return}
          if (!await writeFile(name,copy.pdf)) return
        } else if (!await onPrint()) return
      } else {
        let data = pending?.data
        if (!data && body.kind === 'deck') {
          const original = p.original && /\.pptx$/i.test(p.original.name) ? fromBase64(p.original.base64) : undefined
          const result = await (await import('./io/pptx.ts')).exportPptxCopy(body,original)
          if (result.warnings.length) {prepare(result);return}
          data = result.data
        }
        else if (!data && body.kind === 'manuscript') {
          if (format === 'tex') data = new TextEncoder().encode(body.source)
          else if (format === 'zip') data = await (await import('./tex/import.ts')).packTex(body)
          else {
            const original = !copy?.docx&&word ? fromBase64(p.original!.base64) : undefined
            const result = copy?.docx??await (await import('./io/manuscript.ts')).exportDocx(body.source, original)
            if (result.warnings.length) {prepare(result); return}
            data = result.data
          }
        }
        if (!data || !await writeFile(name, data)) return
      }
      message(window.margin ? `已导出 ${name}` : format === 'pdf' ? '已打开打印窗口' : `已请求下载 ${name}`)
      onClose()
    } catch (err) {showError((err as Error).message)}
    finally {setBusy(false)}
  }
  return <Dialog title="导出副本" close={() => {if (!busy) onClose()}}>
    <div className="export-choices">{choices.map(f => {
      const [Icon, name] = info[f]
      return <button key={f} disabled={busy} aria-pressed={format === f} onClick={() => {pick(f); prepare(undefined); showError('')}}><Icon/>{name}<small>.{f}</small></button>
    })}</div>
    <p className="explanation">{info[format][2]}</p>
    {multiple&&<p className="explanation">多文件工程请使用编译 PDF 或完整源码包。Word 转换暂不展开子文件。</p>}
    {format==='pdf'&&!needsPdf&&window.margin&&<button className="subtle-link" disabled={busy} onClick={preview}>查看导出预览 →</button>}
    {format==='docx'&&word&&<button className="subtle-link" disabled={busy} onClick={preview}>Word 排版预览 →</button>}
    {body.kind==='manuscript' && !word&&!requiresBuild&&format==='pdf' && <button className="subtle-link" disabled={busy} onClick={compile}>前往工程与编译 →</button>}
    {pending && <div className="warning-list"><b>导出前请确认</b>{pending.warnings.map((w,i) => <p key={i}>{w}</p>)}</div>}
    {error && <p role="alert" className="notice">{error}</p>}
    <div className="dialog-actions"><button className="secondary" disabled={busy} onClick={onClose}>取消</button><button className="primary" disabled={busy} onClick={exportNow}>{busy ? '正在处理…' : pending ? '仍导出副本' : format==='pdf'&&needsPdf?word?'Word 排版预览':'编译并预览':`导出 ${format.toUpperCase()}`}<ArrowRight size={15}/></button></div>
  </Dialog>
}

export function PrintDocument({project}: {project: Project}) {
  const {content}=project
  if (content.kind === 'deck') return <div className="print-host print-slides">
    <style>{`@page {size: ${content.width}px ${content.height}px; margin: 0;}`}</style>
    {content.slides.map(slide => <div key={slide.id} style={{width: content.width, height:content.height}}><SlideView deck={content} slide={slide}/></div>)}
  </div>
  const {lines, slides} = structure(content.source)
  return <div className="print-host"><style>{`@page {size: ${slides.length ? '960px 540px' : 'A4'}; margin:0;}`}</style>
    <Paper source={content.source} zoom={1} lines={lines} slides={slides} images={wordImages(project)} /></div>
}
