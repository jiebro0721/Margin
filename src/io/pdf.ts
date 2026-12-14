import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist'
import type { PDFPageProxy, TextContent } from 'pdfjs-dist/types/src/display/api.d.ts'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { ImportResult, Manuscript } from '../core/model.ts'
import { escapeTex } from '../core/tex.ts'
import { pageMarker, scanPlaceholder } from '../proof/write.ts'
import type { Layer, LayerItem } from '../proof/areas.ts'

GlobalWorkerOptions.workerSrc = workerUrl

// Only the resources bundled with the application may be requested by a PDF.
const resources = import.meta.glob<string>([
  '/node_modules/pdfjs-dist/cmaps/*.bcmap',
  '/node_modules/pdfjs-dist/standard_fonts/{FoxitSymbol,FoxitDingbats}.pfb',
], { query: '?url&no-inline', import: 'default', eager: true })

class LocalBinaryData {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const folder = kind === 'cMapUrl' ? 'cmaps' : 'standard_fonts'
    const url = resources[`/node_modules/pdfjs-dist/${folder}/${filename}`]
    if (!url) throw new Error('未找到所需的本地 PDF 字符资源。')
    const result = await fetch(url)
    if (!result.ok) throw new Error('本地 PDF 字符资源加载失败。')
    return new Uint8Array(await result.arrayBuffer())
  }
}

export async function withPdf<T>(data: Uint8Array, use: (pdf: PDFDocumentProxy) => Promise<T>): Promise<T> {
  if (data.length > 64 * 1024 * 1024) throw new Error('暂时只能打开 64 MiB 以内的 PDF 文件。')
  const task = getDocument({
    // PDF.js transfers the input buffer to the worker. The project still needs its original bytes.
    data: new Uint8Array(data), useWorkerFetch: false, BinaryDataFactory: LocalBinaryData,
    useWasm: false, enableXfa: false, maxImageSize: 32_000_000, canvasMaxAreaInBytes: 64_000_000,
    wasmUrl: new URL(import.meta.env.DEV ? 'node_modules/pdfjs-dist/wasm/' : 'assets/', document.baseURI).href,
  })
  try {
    return await use(await task.promise)
  } catch (error) {
    if (error instanceof Error && error.name === 'PasswordException') throw new Error('请先解除 PDF 的密码保护，再导入。')
    throw error
  } finally {
    await task.destroy()
  }
}

// Keep the import text and the proofreader's UTF-16 offsets in sync. Missing
// text or fonts must not prevent a scanned page from opening for manual entry.
async function readLayer(page: PDFPageProxy, locate = false): Promise<Layer> {
  let content: TextContent
  try { content = await page.getTextContent() }
  catch { return { text: '', items: [], failed: true } }
  const view = page.getViewport({scale: 1})
  const items: LayerItem[] = []
  let text = ''
  for (const item of content.items) {
    if (!('str' in item)) continue
    const value = item.str.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    const from = text.length
    text += value + (item.hasEOL ? '\n' : '')
    if (text.length > 2_000_000) throw Error('PDF 文字层超过 200 万字符，请拆分后导入。')
    if (!locate || !value.trim()) continue
    const [a,b,,,x,y] = item.transform
    const angle = Math.atan2(b,a), dx = Math.cos(angle), dy = Math.sin(angle)
    const ascent = content.styles[item.fontName]?.ascent || 0.8
    // Transform all corners, including the PDF page's own rotation and crop box.
    const points = [0,item.width].flatMap(u => [ascent - 1,ascent].map(v =>
      view.convertToViewportPoint(x + u*dx - v*item.height*dy, y + u*dy + v*item.height*dx)))
    const xs = points.map(p => p[0]/view.width), ys = points.map(p => p[1]/view.height)
    const left = Math.max(0,Math.min(...xs)), top = Math.max(0,Math.min(...ys))
    const w = Math.min(1,Math.max(...xs))-left, h = Math.min(1,Math.max(...ys))-top
    if (w > 0 && h > 0) items.push({ x:left, y:top, w,h, text:value, from, to:from+value.length })
  }
  return {text, items}
}

export async function importPdf(data: Uint8Array): Promise<ImportResult<Manuscript>> {
  return withPdf(data, async pdf => {
    if (pdf.numPages > 1000) throw new Error('PDF 超过 1000 页，请拆分后导入。')
    const pages: string[] = []
    const empty: number[] = []
    let length = 0
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n)
      const { text } = await readLayer(page)
      page.cleanup()
      const content = escapeTex(text.trim())
      length += content.length
      if (length > 2_000_000) throw new Error('PDF 转换后的正文超过 200 万字符，请拆分后导入。')
      if (!content) empty.push(n)
      pages.push(`${pageMarker(n)}\n${content || scanPlaceholder}`)
    }
    const warnings = ['PDF 仅提取文字层，分栏顺序、公式、图片与表格请对照原件核对。']
    if (empty.length) {
      const label = empty.length === pages.length ? '全部页面' : `第 ${empty.slice(0, 12).join('、')}${empty.length > 12 ? ' 等' : ''} 页`
      warnings.unshift(`${label}没有可用文字层。可打开 PDF 校对，框选原页进行本地 OCR 或手录。`)
    }
    const source = `\\documentclass{ctexart}\n\\begin{document}\n${pages.join('\n\n\\newpage\n\n')}\n\\end{document}\n`
    return { content: { kind: 'manuscript', source }, warnings }
  })
}

const latest = new WeakMap<HTMLCanvasElement, symbol>()

export async function renderPdfPage(data: Uint8Array, page: number, canvas: HTMLCanvasElement): Promise<number> {
  return (await renderPage(data, page, canvas, false)).count
}

export async function renderProofPage(data: Uint8Array, page: number, canvas: HTMLCanvasElement) {
  return renderPage(data, page, canvas, true)
}

async function renderPage(data: Uint8Array, page: number, canvas: HTMLCanvasElement, locate: boolean) {
  const request = Symbol()
  latest.set(canvas, request)
  return withPdf(data, async pdf => {
    if (!Number.isInteger(page) || page < 1 || page > pdf.numPages) throw new Error('PDF 页码超出范围。')
    const proxy = await pdf.getPage(page)
    const { width, height } = proxy.getViewport({ scale: 1 })
    const scale = locate ? Math.min(4, 3200 / Math.max(width, height), Math.sqrt(8_000_000 / (width * height)))
      : Math.min(2, 2400 / Math.max(width, height))
    if (!Number.isFinite(scale) || scale <= 0 || width <= 0 || height <= 0) throw new Error('PDF 页面尺寸无效。')
    const viewport = proxy.getViewport({ scale })
    const buffer = document.createElement('canvas')
    buffer.width = Math.ceil(viewport.width)
    buffer.height = Math.ceil(viewport.height)
    await proxy.render({ canvas: buffer, viewport }).promise
    const layer: Layer = locate ? await readLayer(proxy, true) : {text:'', items:[]}
    // A slow page must not overwrite the user's latest selection.
    if (latest.get(canvas) === request) {
      canvas.width = buffer.width
      canvas.height = buffer.height
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('无法创建 PDF 页面画布。')
      ctx.drawImage(buffer, 0, 0)
    }
    return {count: pdf.numPages, layer}
  })
}
