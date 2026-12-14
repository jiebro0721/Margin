import { z } from 'zod'
import type { Deck, DocumentBody, SlideElement } from './model.ts'

export const byteLimit = 64 * 1024 * 1024
const id = z.string().min(1).max(256)
const position = z.number().min(-1e6).max(1e6)
const offset = z.int().nonnegative()
const color = z.string().regex(/^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$|^transparent$/i)
const element: z.ZodType<SlideElement> = z.strictObject({
  id, type: z.enum(['text', 'rect', 'ellipse', 'line', 'image']),
  x: position, y: position, width: position.nonnegative(), height: position.nonnegative(),
  rotation: position.optional(), fill: color.optional(), stroke: color.optional(),
  strokeWidth: position.nonnegative().optional(), color: color.optional(),
  fontSize: position.nonnegative().optional(), fontFamily: z.string().max(512).optional(),
  bold: z.boolean().optional(), italic: z.boolean().optional(), align: z.enum(['left', 'center', 'right']).optional(),
  locked: z.boolean().optional(), text: z.string().optional(),
  src: z.string().regex(/^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/]+=*$/i).optional(),
})
const distinct = (items: {id: string}[]) => new Set(items.map(item => item.id)).size === items.length
const deck: z.ZodType<Deck> = z.strictObject({
  kind: z.literal('deck'), width: position.positive(), height: position.positive(),
  slides: z.array(z.strictObject({ id, background: color, notes: z.string().optional(),
    elements: z.array(element).max(10_000).refine(distinct) })).min(1).max(3000).refine(distinct),
})
const fraction = z.number().min(0).max(1)
const region = z.strictObject({page:z.int().positive(),x:fraction,y:fraction,w:fraction.positive(),h:fraction.positive(),
  method:z.string().max(512), confidence:fraction.optional(), text:z.string(),tex:z.string(),locked:z.boolean(),from:offset,to:offset,
}).refine(r => r.x+r.w <= 1.000001 && r.y+r.h <= 1.000001 && r.from <= r.to)
export const texPath = z.string().min(1).max(220).refine(name => {
  const parts = name.split('/')
  return parts.length <= 16 && parts[0].toLowerCase() !== '_margin_build' &&
    !/[<>:"\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name) && parts.every(part => part && part === part.trim() && !part.endsWith('.') &&
      !/^(?:__proto__|prototype|constructor)$/i.test(part) && !/^(?:con|prn|aux|nul|conin\$|conout\$|com[\d¹²³]|lpt[\d¹²³]) *(?:\.|$)/i.test(part))
})
export const texText = /\.(?:tex|ltx|sty|cls|clo|def|bib|bst|bbl|bbx|cbx|lbx|dtx|tikz|pgf|csv|dat|txt)$/i
const textFile = z.strictObject({path:texPath.regex(texText),text:z.string().refine(s => !s.includes('\0') && new TextEncoder().encode(s).length <= 8*1024*1024)})
const binaryFile = z.strictObject({path:texPath.regex(/\.(?:png|jpe?g|pdf|otf|ttf|ttc)$/i),
  base64:z.string().min(4).max(Math.ceil(32*1024*1024/3)*4).regex(/^[a-z0-9+/]+={0,2}$/i).refine(s => s.length % 4 === 0)})
export function distinctPaths(paths:string[]) {
  const names = new Set(paths.map(path => path.normalize('NFC').toUpperCase()))
  if (names.size !== paths.length) return false
  for (const path of names) {
    for (let i=path.indexOf('/');i>=0;i=path.indexOf('/',i+1)) if (names.has(path.slice(0,i))) return false
  }
  return true
}
const tree = z.strictObject({entry:texPath.regex(/\.tex$/i),engine:z.enum(['xelatex','pdflatex','lualatex']),
  files:z.array(z.union([textFile,binaryFile])).max(511)}).refine(t => distinctPaths([t.entry,...t.files.map(f=>f.path)]))
const manuscript = z.strictObject({kind:z.literal('manuscript'),source:z.string(),tex:tree.optional(),regions:z.array(region).max(10000).optional()})
  .refine(m => !m.regions || m.regions.every(r => r.to <= m.source.length && (r.locked || m.source.slice(r.from,r.to) === r.tex)))
const content: z.ZodType<DocumentBody> = z.union([manuscript, deck])
const anchor = z.discriminatedUnion('type', [
  z.strictObject({type: z.literal('text'), from: offset, to: offset, quote: z.string(), detached: z.boolean().optional()}),
  z.strictObject({type: z.literal('slide'), slideId: id, ids: z.array(id)}),
])
const thread = z.strictObject({
  id, anchor, text: z.string(), created: z.number(), replies: z.array(z.string()), resolved: z.boolean(),
  suggestion: z.strictObject({before: z.string(), after: z.string(), state: z.enum(['pending', 'accepted', 'rejected', 'reverted'])}).optional(),
})
const snapshot = z.strictObject({content, comments: z.array(thread).refine(distinct)})
const project = snapshot.extend({
  format: z.literal('margin'), version: z.literal(1), id, title: id,
  warnings: z.array(z.string()),
  original: z.strictObject({name: id, base64: z.string().regex(/^[a-z0-9+/]*={0,2}$/i)}).optional(),
  checkpoints: z.array(snapshot.extend({label: id, created: z.number()})).max(25),
})
export type Project = z.infer<typeof project>
export type Thread = z.infer<typeof thread>
export type Anchor = z.infer<typeof anchor>
export type TextAnchor = Extract<Anchor, {type: 'text'}>

export function newProject(title: string, content: DocumentBody): Project {
  return {format: 'margin', version: 1, id: crypto.randomUUID(), title, content, warnings: [], comments: [], checkpoints: []}
}

export function encodeProject(value: Project) {
  const data = new TextEncoder().encode(JSON.stringify(value))
  if (data.byteLength > byteLimit) throw Error('工程超过 64 MiB。请减少版本快照或大图后再保存。')
  // Validate before replacing a good file, not just on the next open.
  if (!project.safeParse(value).success) throw Error('工程数据未通过完整性检查，未覆盖磁盘文件。')
  return data
}

export function decodeProject(data: Uint8Array): Project {
  if (data.byteLength > byteLimit) throw Error('暂时只能打开 64 MiB 以内的工程。')
  let value: unknown
  try { value = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(data)) }
  catch { throw Error('工程无法读取，请确认打开的是有效的 .margin 文件。') }
  if (value && typeof value === 'object' && 'version' in value && value.version !== 1) {
    throw Error('不支持这个版本的 Margin 工程，原文件没有改动。')
  }
  const result = project.safeParse(value)
  if (!result.success) throw Error('工程结构不完整或含不支持的内容，已停止打开。')
  return result.data
}

export function toBase64(data: Uint8Array) {
  const parts = []
  for (let i = 0; i < data.length; i += 0x6000) parts.push(btoa(String.fromCharCode(...data.subarray(i, i + 0x6000))))
  return parts.join('')
}
export const fromBase64 = (encoded: string) => Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0))

export function textAnchor(source: string, from: number, to: number): TextAnchor {
  return {type: 'text', from, to, quote: source.slice(from, to)}
}

export function located(content: DocumentBody, anchor: Anchor): boolean {
  if (anchor.type === 'slide') {
    const slide = content.kind === 'deck' && content.slides.find(s => s.id === anchor.slideId)
    return !!slide && anchor.ids.every(id => slide.elements.some(item => item.id === id))
  }
  return content.kind === 'manuscript' && !anchor.detached && anchor.to >= anchor.from && anchor.to <= content.source.length &&
    content.source.slice(anchor.from, anchor.to) === anchor.quote
}

/** Map one contiguous edit. An overlap is not permission to rewrite the new text. */
export function updateContent(p: Project, next: DocumentBody): Project {
  if (p.content.kind !== next.kind) throw Error('不能在原工程里更换文档类型。')
  if (p.content.kind !== 'manuscript' || next.kind !== 'manuscript') return {...p, content: next}
  const previous = p.content
  next = {...previous, ...next}
  const a = p.content.source, b = next.source
  if (a === b) return previous.tex === next.tex && previous.regions === next.regions ? p : {...p,content:next}
  if (!p.comments.length && !previous.regions?.length) return {...p,content:next}
  let start = 0, end = a.length
  const delta = b.length - a.length
  while (start < a.length && a[start] === b[start]) start++
  while (end > start && end + delta > start && a[end - 1] === b[end + delta - 1]) end--
  if (next.regions && next.regions === previous.regions) {
    // An explicit proofreader replacement supplies its own anchors. Other
    // edits crossing a region invalidate its permission to replace text again.
    next.regions = next.regions.map(r => {
      if (r.to <= start) return r
      if (r.from >= end) return {...r, from:r.from+delta, to:r.to+delta}
      return {...r,from:Math.min(r.from,start),to:Math.max(end,r.to)+delta,locked:true}
    })
  }
  const comments = p.comments.map(c => {
    const t = c.anchor
    if (t.type !== 'text' || t.detached) return c
    if (t.to <= start) return c
    if (t.from >= end) return {...c, anchor: {...t, from: t.from + delta, to: t.to + delta}}
    // A package insertion plus an edit later in the body can enclose untouched
    // comments. Keep one only when its full context survives unambiguously.
    if (t.quote && t.from >= start && t.to <= end) {
      const left = Math.max(start,t.from-24), right = Math.min(end,t.to+24)
      const context = a.slice(left,right), found = b.indexOf(context,start)
      if (context.length >= t.quote.length + 8 && a.indexOf(context) === left && a.lastIndexOf(context) === left &&
          found >= 0 && found + context.length <= end + delta && b.lastIndexOf(context) === found && b.indexOf(context) === found) {
        const shift = found - left
        return {...c, anchor: {...t, from: t.from + shift, to: t.to + shift}}
      }
    }
    return {...c, anchor: {...t, detached: true}}
  })
  return {...p, content: next, comments}
}

export function changeSuggestion(p: Project, id: string, action: 'accepted' | 'rejected' | 'reverted'): Project {
  const current = p.comments.find(t => t.id === id)
  if (!current?.suggestion || current.anchor.type !== 'text' || p.content.kind !== 'manuscript') throw Error('未找到对应文本。')
  const {anchor: target, suggestion: edit} = current
  const revert = action === 'reverted'
  if (edit.state !== (revert ? 'accepted' : 'pending')) throw Error('这条建议已处理。')
  let result = p, newAnchor = target
  if (action !== 'rejected') {
    if (!located(p.content, target) || target.quote !== (revert ? edit.after : edit.before)) {
      throw Error('原文已变化，不会覆盖你的修改。请重新选择文本并核对。')
    }
    const value = revert ? edit.before : edit.after
    const source = p.content.source.slice(0, target.from) + value + p.content.source.slice(target.to)
    result = updateContent(p, {...p.content, source})
    newAnchor = textAnchor(source, target.from, target.from + value.length)
  }
  return {...result, comments: result.comments.map(c => c.id !== id ? c : {
    ...c, resolved: true, anchor: newAnchor, suggestion: {...edit, state: action},
  })}
}
