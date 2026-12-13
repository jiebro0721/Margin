import { useState } from 'react'
import { ArrowRight, FileCode2, FileText, Presentation, Printer } from 'lucide-react'
import type { Project } from './core/project.ts'
import { fromBase64 } from './core/project.ts'
import { Dialog } from './ui.tsx'
import { cleanName, writeFile } from './io/files.ts'
import { structure } from './writer/structure.ts'
import { Paper } from './writer/Paper.tsx'
import { SlideView } from './deck/DeckEditor.tsx'
import { isBeamer } from './core/tex.ts'

type Format = 'tex'|'pdf'|'docx'|'pptx'
export function Export({project: p, onClose, onPrint, message}: {project: Project; onClose: () => void; onPrint: () => Promise<boolean>; message: (s:string) => void}) {
  const body = p.content
  const [format, pick] = useState<Format>(body.kind === 'deck' ? 'pptx' : 'pdf')
  const [busy, setBusy] = useState(false), [error, showError] = useState('')
  const [pending, prepare] = useState<{warnings: string[]; data: Uint8Array}>()
  const choices = body.kind === 'deck' ? ['pptx','pdf'] as const : ['pdf','docx','tex'] as const
  const info = {
    pdf: [Printer, 'PDF', body.kind === 'deck' ? '每张幻灯片一页。不含编辑控件、批注和备注。' :
      `使用当前快速排版，不运行 TeX。复杂宏和图表可能显示为源码，分页与原稿可能不同。${isBeamer(body.source) ? '每帧合并分步输出。' : ''}`],
    tex: [FileCode2, 'LaTeX 源码', '导出 UTF-8 格式的主文件。未嵌入外部字体、子文件和图片。'],
    pptx: [Presentation, 'PowerPoint', '以可编辑对象重建演示，保留讲者备注。主题、动画、组合关系和复杂图表不保证还原。'],
    docx: [FileText, 'Word 文档', '有 Word 原件时先尝试局部回填；无法安全回填的内容将在重建前列出。检查副本是否带有原件的作者和隐藏信息。'],
  } as const
  async function exportNow() {
    setBusy(true); showError('')
    try {
      const name = `${cleanName(p.title)}.${format}`
      if (format === 'pdf') {
        if (!await onPrint()) return
      } else {
        let data = pending?.data
        if (!data && body.kind === 'deck') data = await (await import('./io/pptx.ts')).exportPptx(body)
        else if (!data && body.kind === 'manuscript') {
          if (format === 'tex') data = new TextEncoder().encode(body.source)
          else {
            const original = p.original && /\.docx$/i.test(p.original.name) ? fromBase64(p.original.base64) : undefined
            const result = await (await import('./io/manuscript.ts')).exportDocx(body.source, original)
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
    {pending && <div className="warning-list"><b>导出前请确认</b>{pending.warnings.map((w,i) => <p key={i}>{w}</p>)}</div>}
    {error && <p role="alert" className="notice">{error}</p>}
    <div className="dialog-actions"><button className="secondary" disabled={busy} onClick={onClose}>取消</button><button className="primary" disabled={busy} onClick={exportNow}>{busy ? '正在处理…' : pending ? '仍导出副本' : `导出 ${format.toUpperCase()}`}<ArrowRight size={15}/></button></div>
  </Dialog>
}

export function PrintDocument({project: {content}}: {project: Project}) {
  if (content.kind === 'deck') return <div className="print-host print-slides">
    <style>{`@page {size: ${content.width}px ${content.height}px; margin: 0;}`}</style>
    {content.slides.map(slide => <div key={slide.id} style={{width: content.width, height:content.height}}><SlideView deck={content} slide={slide}/></div>)}
  </div>
  const {lines, slides} = structure(content.source)
  return <div className="print-host"><style>{`@page {size: ${slides.length ? '960px 540px' : 'A4'}; margin:0;}`}</style>
    <Paper source={content.source} zoom={1} lines={lines} slides={slides} /></div>
}
