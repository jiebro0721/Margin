import { escapeTex } from '../core/tex-text.ts'

export interface Box { x: number; y: number; w: number; h: number }
export interface Word extends Box { text: string; confidence?: number }
export interface LayerItem extends Word { from: number; to: number }
export interface Layer { text: string; items: LayerItem[]; failed?: boolean }
export const whole: Box = {x:0, y:0, w:1, h:1}

export function rotateBox(box: Box, turns: number): Box {
  let {x,y,w,h} = box
  for (let i = 0; i < (turns % 4 + 4) % 4; i++) [x,y,w,h] = [Math.max(0, 1-y-h),x,h,w]
  return {x,y,w,h}
}

export function contains(box: Box, x: number, y: number) {
  return x >= box.x && x <= box.x+box.w && y >= box.y && y <= box.y+box.h
}

/** PDF text items are runs. Guessing character advances could erase a neighbour. */
export function selectLayer({text,items}: Layer, box: Box) {
  if (box.w === 1 && box.h === 1) return {text:text.trim(), items, offset:0}
  const hits = items.filter(item => contains(box, item.x+item.w/2, item.y+item.h/2))
  if (!hits.length) return {text:'', items:hits}
  const start = hits[0].from, end = hits.at(-1)!.to
  const parts = hits.map((hit,i) => {
    const between = i ? text.slice(hits[i-1].to,hit.from) : ''
    return (between.trim() ? '\n' : between) + hit.text
  })
  const candidate = parts.join('').trim()
  const clipped = hits.some(item => item.x < box.x - 0.003 || item.x + item.w > box.x + box.w + 0.003 ||
    item.y < box.y - 0.003 || item.y + item.h > box.y + box.h + 0.003)
  // Only a complete contiguous span can be replaced automatically. For mixed
  // columns, the text is still a useful candidate for a manual insertion.
  if (clipped || text.slice(start,end).trim() !== candidate) return {text:candidate, items:hits}
  const before = text.slice(0,start) + hits[0].text.slice(0,hits[0].text.length-hits[0].text.trimStart().length)
  return {text:candidate, items:hits, offset:escapeTex(before.trimStart()).length}
}

/** Tesseract TSV uses pixel coordinates within the (possibly rotated) crop. */
export function readWords(tsv: string, width: number, height: number) {
  const words: Word[] = []
  let total = 0, count = 0
  for (const line of tsv.split(/\r?\n/)) {
    if (!line.startsWith('5\t')) continue
    const fields = line.split('\t'), text = fields[11]?.trim()
    if (!text || fields.slice(6,10).some(field => !field.trim())) continue
    const [left,top,w,h] = fields.slice(6,10).map(Number)
    if (!(left >= 0 && top >= 0 && w > 0 && h > 0 && left+w <= width && top+h <= height)) continue
    const score = Number(fields[10])
    const confidence = fields[10]?.trim() && score >= 0 && score <= 100 ? score / 100 : undefined
    if (confidence !== undefined) { total += confidence; count++ }
    words.push({text, confidence, x:left/width, y:top/height, w:w/width, h:h/height})
    if (words.length > 15000) throw Error('选区文字过多，请分区识别。')
  }
  return {words, confidence:count ? total/count : undefined}
}

export interface Rules { rows:number[]; cols:number[] }

/** Tesseract may discard digits next to ruled borders. Detect long continuous
 * strokes on the disposable crop and keep the separators for cell assignment. */
export function clearTableRules(pixels: Uint8ClampedArray, width:number, height:number): Rules {
  const rows = new Uint8Array(height), cols = new Uint8Array(width), runs = new Uint16Array(width)
  for (let y = 0; y < height; y++) {
    let rowRun = 0
    for (let x = 0; x < width; x++) {
      const i = (y*width+x)*4
      if (pixels[i]+pixels[i+1]+pixels[i+2] < 570) {
        if (++rowRun > Math.max(40,width*0.55)) rows[y] = 1
        if (++runs[x] > Math.max(40,height*0.55)) cols[x] = 1
      } else {rowRun = 0;runs[x] = 0}
    }
  }
  function separators(flags:Uint8Array, whiten:(at:number) => void) {
    const lines:number[] = []
    for (let start = 0; start < flags.length; start++) {
      if (!flags[start]) continue
      let end = start+1
      while (flags[end]) end++
      if (end-start <= Math.max(8,flags.length*0.015)) {
        lines.push((start+end)/(2*flags.length))
        for (let n = Math.max(0,start-1); n <= Math.min(end,flags.length-1); n++) whiten(n)
      }
      start = end-1
    }
    return lines
  }
  return {
    rows:separators(rows,y => pixels.fill(255,y*width*4,(y+1)*width*4)),
    cols:separators(cols,x => {
      for (let y = 0; y < height; y++) pixels.fill(255,(y*width+x)*4,(y*width+x+1)*4)
    }),
  }
}

export async function cropPage(canvas: HTMLCanvasElement, box: Box, table = false) {
  const left = Math.floor(box.x*canvas.width), top = Math.floor(box.y*canvas.height)
  const crop = document.createElement('canvas')
  crop.width = Math.ceil((box.x+box.w)*canvas.width)-left
  crop.height = Math.ceil((box.y+box.h)*canvas.height)-top
  const context = crop.getContext('2d')
  if (!context || crop.width < 4 || crop.height < 4) throw Error('请框选更大的原页区域。')
  context.drawImage(canvas, -left, -top)
  let rules:Rules | undefined
  if (table) {
    const image = context.getImageData(0,0,crop.width,crop.height)
    rules = clearTableRules(image.data,crop.width,crop.height)
    context.putImageData(image,0,0)
  }
  const blob = await new Promise<Blob | null>(resolve => crop.toBlob(resolve, 'image/png'))
  if (!blob || blob.size > 16 * 1024 * 1024) throw Error('选区图像过大，请缩小识别范围。')
  return {image:new Uint8Array(await blob.arrayBuffer()), width:crop.width, height:crop.height, rules}
}
