import {useEffect, useMemo, useRef, useState, type ComponentType} from 'react'
import type {TexFile} from '../core/model.ts'
import {fromBase64} from '../core/storage.ts'
import {readableText} from '../core/tex-table.ts'
import {inlineFormulas} from '../writer/formula.ts'
import type {ProjectFigure} from './figures.ts'

interface Preview {
  users: number
  width?: number
  height?: number
  pending?: Promise<Blob | undefined>
  blob?: Blob
}

const previews = new WeakMap<TexFile, Preview>()
const recent = new Set<Preview>()
let cachedBytes = 0
let queue = Promise.resolve()

// Keep dimensions for stable pagination, but cap the encoded previews kept
// across scrolls. Entries in the eviction queue never retain the source file.
function remember(preview: Preview, blob: Blob) {
  const limit = 24 * 1024 * 1024
  if (blob.size > limit) return
  cachedBytes += blob.size
  preview.blob = blob
  recent.add(preview)
  for (const old of recent) {
    if (cachedBytes <= limit) break
    cachedBytes -= old.blob!.size
    delete old.blob
    recent.delete(old)
  }
}

function rasterSize(bytes: Uint8Array, format: 'png' | 'jpeg') {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (format === 'png') return {width: view.getUint32(16), height: view.getUint32(20)}
  // Dimensions in a JPEG precede the first scan, in a Start Of Frame segment.
  for (let i = 2; i + 4 < bytes.length && bytes[i] === 0xff;) {
    while (bytes[i] === 0xff) i++
    const marker = bytes[i++], length = view.getUint16(i)
    if (marker === 0xda || marker === 0xd9 || length < 2 || i + length > bytes.length) break
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && length >= 8) {
      return {width: view.getUint16(i + 5), height: view.getUint16(i + 3)}
    }
    i += length
  }
  throw Error('无法读取 JPEG 尺寸。')
}

async function decode(file: TexFile, format: ProjectFigure['format'], preview: Preview) {
  if (!preview.users) return
  const bytes = fromBase64(file.base64!)
  if (format !== 'pdf') {
    const {width, height} = rasterSize(bytes, format)
    if (!width || !height || width * height > 32_000_000) throw Error('图片尺寸超出预览范围。')
    preview.width = width
    preview.height = height
    return new Blob([bytes], {type: 'image/' + format})
  }
  const {renderPdfPage} = await import('../io/pdf.ts')
  if (!preview.users) return
  const canvas = document.createElement('canvas')
  try {
    await renderPdfPage(bytes, 1, canvas)
    preview.width = canvas.width
    preview.height = canvas.height
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(Error('无法生成首页预览。'))))
  } finally { canvas.width = canvas.height = 0 }
}

// Coalesce repeated references and limit work to one full decode at a time.
function load(file: TexFile, format: ProjectFigure['format'], preview: Preview) {
  if (preview.blob) {
    recent.delete(preview)
    recent.add(preview)
    return Promise.resolve(preview.blob)
  }
  if (!preview.pending) {
    const pending = queue.then(() => decode(file, format, preview))
    preview.pending = pending.finally(() => {delete preview.pending})
    queue = preview.pending.then(blob => {if (blob) remember(preview, blob)}, () => {})
  }
  return preview.pending
}

function Media({figure}: {figure: ProjectFigure}) {
  const {file, format, width} = figure
  const host = useRef<HTMLSpanElement>(null)
  const [image, setImage] = useState<{file: TexFile; url?: string}>()
  useEffect(() => {
    const node = host.current!
    const preview: Preview = previews.get(file) ?? {users: 0}
    previews.set(file, preview)
    let active = false, disposed = false, url: string | undefined, revision = 0
    function visible(show: boolean) {
      if (show === active || disposed) return
      active = show
      const request = ++revision
      if (!show) {
        preview.users--
        if (url) URL.revokeObjectURL(url)
        url = undefined
        setImage(undefined)
        return
      }
      preview.users++
      load(file, format, preview).then(blob => {
        if (request !== revision || !blob) return
        url = URL.createObjectURL(blob)
        setImage({file, url})
      }).catch(() => {if (request === revision) setImage({file})})
    }
    let observer: IntersectionObserver | undefined
    if (typeof IntersectionObserver === 'undefined') visible(true)
    else {
      observer = new IntersectionObserver(entries => visible(entries.at(-1)!.isIntersecting),
        {root: node.closest('.paper-viewport'), rootMargin: '750px 0px'})
      observer.observe(node)
    }
    return () => {observer?.disconnect(); visible(false); disposed = true}
  }, [file, format])
  const preview = previews.get(file)
  const ratio = preview?.width && preview.height ? `${preview.width}/${preview.height}` : '2/1'
  const current = image?.file === file ? image : undefined
  return <span ref={host} className="project-figure-media" style={{width, aspectRatio: ratio,
    maxWidth: !width && format !== 'pdf' ? preview?.width : undefined}}>
    {current?.url ? <img className="paper-image" src={current.url} alt={file.path} decoding="async" draggable={false}
      onError={() => setImage({file})}/> : <span className="paper-missing">{current ? `无法预览 ${file.path}` : '正在载入图片…'}</span>}
  </span>
}

type Formula = ComponentType<{tex: string; inline: boolean; readable: boolean}>

export function ProjectFigureView({figure, open, Formula,number}: {figure: ProjectFigure; open?: () => void; Formula: Formula;number?:string}) {
  const {caption, file, format} = figure
  const label = useMemo(() => {
    if (!caption) return
    const parts = [], text = (s: string) => s.replace(/\S[\s\S]*\S|\S/, chunk => readableText(chunk))
    let start = 0
    for (const math of inlineFormulas(caption)) {
      parts.push(text(caption.slice(start, math.start)), <Formula key={math.start} tex={caption.slice(math.from, math.to)} inline readable/>)
      start = math.end
    }
    return [...parts, text(caption.slice(start))]
  }, [caption, Formula])
  const content = <><Media figure={figure}/>{label && <span className="project-figure-caption">{number&&<strong>{number}　</strong>}{label}</span>}</>
  if (!open) return <span className="project-figure">{content}</span>
  return <button className="project-figure" type="button" onClick={open}
    title={`查看图片源码 · ${file.path}${format === 'pdf' ? '（第 1 页）' : ''}`}>{content}</button>
}
