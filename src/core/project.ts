import { z } from 'zod'
import type { Deck, DocumentBody, Manuscript, SlideElement } from './model.ts'
import { checkpointLimit, packProject, projectByteLimit, texLimits, unpackProject, validResources } from './storage.ts'

export { byteLimit, fromBase64, projectByteLimit, texLimits, toBase64 } from './storage.ts'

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
  return parts.length <= 16 && !parts.some(part=>/^_margin_(?:build|src)$/i.test(part)) &&
    !/[<>:"\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name) && parts.every(part => part && part === part.trim() && !part.endsWith('.') &&
      !/^(?:__proto__|prototype|constructor)$/i.test(part) && !/^(?:con|prn|aux|nul|conin\$|conout\$|com[\d¹²³]|lpt[\d¹²³]) *(?:\.|$)/i.test(part))
})
export const texText = /\.(?:tex|ltx|sty|cls|clo|def|cfg|fd|ldf|ist|bib|bst|bbl|bbx|cbx|lbx|dtx|tikz|pgf|csv|dat|txt)$/i
// validResources checks the exact byte counts and encoding across all snapshots.
const textPath = texPath.regex(texText)
const textFile = z.strictObject({path:textPath,text:z.string().max(texLimits.text)})
const binaryFile = z.strictObject({path:texPath.regex(/\.(?:png|jpe?g|pdf|otf|ttf|ttc)$/i),
  base64:z.string().min(4).max(Math.ceil(texLimits.binary/3)*4)})
export function distinctPaths(paths:string[]) {
  const names = new Set(paths.map(path => path.normalize('NFC').toUpperCase()))
  if (names.size !== paths.length) return false
  for (const path of names) {
    for (let i=path.indexOf('/');i>=0;i=path.indexOf('/',i+1)) if (names.has(path.slice(0,i))) return false
  }
  return true
}
const tree = z.strictObject({entry:texPath.regex(/\.(?:tex|ltx)$/i),engine:z.enum(['xelatex','pdflatex','lualatex']),
  files:z.array(z.union([textFile,binaryFile])).max(texLimits.files-1)}).refine(t => distinctPaths([t.entry,...t.files.map(f=>f.path)]))
const manuscript = z.strictObject({kind:z.literal('manuscript'),source:z.string(),tex:tree.optional(),regions:z.array(region).max(10000).optional()})
  .refine(m => !m.regions || m.regions.every(r => r.to <= m.source.length && (r.locked || m.source.slice(r.from,r.to) === r.tex)))
const content: z.ZodType<DocumentBody> = z.union([manuscript, deck])
const anchor = z.discriminatedUnion('type', [
  z.strictObject({type: z.literal('text'), path: textPath.optional(), from: offset, to: offset, quote: z.string(), detached: z.boolean().optional()}),
  z.strictObject({type: z.literal('slide'), slideId: id, ids: z.array(id)}),
])
const thread = z.strictObject({
  id, anchor, text: z.string(), created: z.number(), replies: z.array(z.string()), resolved: z.boolean(),
  suggestion: z.strictObject({before: z.string(), after: z.string(), state: z.enum(['pending', 'accepted', 'rejected', 'reverted'])}).optional(),
})
const snapshot = z.strictObject({content, comments: z.array(thread).refine(distinct)})
  // Detached comments retain the old path even after a child file is removed.
  .refine(({content, comments}) => comments.every(({anchor: a}) => a.type !== 'text' || a.path === undefined ||
    (content.kind === 'manuscript' && a.from <= a.to && (a.detached || located(content, a)))))
const project = snapshot.safeExtend({
  format: z.literal('margin'), version: z.literal(1), id, title: id,
  warnings: z.array(z.string()),
  original: z.strictObject({name: id, base64: z.string()}).optional(),
  checkpoints: z.array(snapshot.safeExtend({label: id, created: z.number()})).max(checkpointLimit),
})
export type Project = z.infer<typeof project>
export type Thread = z.infer<typeof thread>
export type Anchor = z.infer<typeof anchor>
export type TextAnchor = Extract<Anchor, {type: 'text'}>

export function newProject(title: string, content: DocumentBody): Project {
  return {format: 'margin', version: 1, id: crypto.randomUUID(), title, content, warnings: [], comments: [], checkpoints: []}
}

export function encodeProject(value: Project) {
  // Validate before replacing a good file, not just on the next open.
  const result = project.safeParse(value)
  if (!result.success || !validResources(result.data)) throw Error('工程数据未通过完整性检查，未覆盖磁盘文件。')
  return packProject(result.data)
}

export function decodeProject(data: Uint8Array): Project {
  if (data.byteLength > projectByteLimit) throw Error('暂时只能打开 320 MiB 以内的工程。')
  let value: unknown
  try { value = unpackProject(data) }
  catch { throw Error('工程无法读取，请确认打开的是有效的 .margin 文件。') }
  if (value && typeof value === 'object' && 'version' in value && value.version !== 1) {
    throw Error('不支持这个版本的 Margin 工程，原文件没有改动。')
  }
  const result = project.safeParse(value)
  if (!result.success || !validResources(result.data)) throw Error('工程结构不完整或含不支持的内容，已停止打开。')
  return result.data
}

export function manuscriptText(body: Manuscript, path?: string): string | undefined {
  if (path === undefined || path === body.tex?.entry) return body.source
  return body.tex?.files.find(file => file.path === path)?.text
}

export function textAnchor(source: string, from: number, to: number, path?: string): TextAnchor {
  const anchor: TextAnchor = {type: 'text', from, to, quote: source.slice(from, to)}
  if (path !== undefined) anchor.path = path
  return anchor
}

function anchoredText(body: Manuscript, anchor: TextAnchor): string | undefined {
  // Only pathless anchors address the entry. A former child may become the entry.
  if (anchor.detached || (anchor.path !== undefined && anchor.path === body.tex?.entry)) return
  const source = manuscriptText(body, anchor.path)
  if (source !== undefined && anchor.from >= 0 && anchor.to >= anchor.from && anchor.to <= source.length &&
    source.slice(anchor.from, anchor.to) === anchor.quote) return source
}

export function located(content: DocumentBody, anchor: Anchor): boolean {
  if (anchor.type === 'slide') {
    const slide = content.kind === 'deck' && content.slides.find(s => s.id === anchor.slideId)
    return !!slide && anchor.ids.every(id => slide.elements.some(item => item.id === id))
  }
  return content.kind === 'manuscript' && anchoredText(content, anchor) !== undefined
}

function editRange(a: string, b: string) {
  let start = 0, end = a.length
  const delta = b.length - a.length
  while (start < a.length && a[start] === b[start]) start++
  while (end > start && end + delta > start && a[end - 1] === b[end + delta - 1]) end--
  return {a, b, start, end, delta}
}

function moveAnchor(t: TextAnchor, edit: ReturnType<typeof editRange>): TextAnchor {
  const {a, b, start, end, delta} = edit
  if (t.to <= start) return t
  if (t.from >= end) return delta ? {...t, from: t.from + delta, to: t.to + delta} : t
  // A package insertion plus an edit later in the body can enclose untouched
  // comments. Keep one only when its full context survives unambiguously.
  if (t.quote && t.from >= start && t.to <= end) {
    const left = Math.max(start,t.from-24), right = Math.min(end,t.to+24)
    const context = a.slice(left,right), found = b.indexOf(context,start)
    if (context.length >= t.quote.length + 8 && a.indexOf(context) === left && a.lastIndexOf(context) === left &&
        found >= 0 && found + context.length <= end + delta && b.lastIndexOf(context) === found && b.indexOf(context) === found) {
      const shift = found - left
      return {...t, from: t.from + shift, to: t.to + shift}
    }
  }
  return {...t, detached: true}
}

/** Map one contiguous edit per file. Proof regions always belong to the entry. */
export function updateContent(p: Project, next: DocumentBody): Project {
  if (p.content.kind !== next.kind) throw Error('不能在原工程里更换文档类型。')
  if (p.content.kind !== 'manuscript' || next.kind !== 'manuscript') return {...p, content: next}
  const previous = p.content
  next = {...previous, ...next}
  if (previous.source === next.source && previous.tex === next.tex && previous.regions === next.regions) return p
  if (!p.comments.length && !previous.regions?.length) return {...p,content:next}
  const main = previous.source === next.source ? undefined : editRange(previous.source, next.source)
  if (main && next.regions && next.regions === previous.regions) {
    const {start, end, delta} = main
    // An explicit proofreader replacement supplies its own anchors. Other
    // edits crossing a region invalidate its permission to replace text again.
    next.regions = next.regions.map(r => {
      if (r.to <= start) return r
      if (r.from >= end) return {...r, from:r.from+delta, to:r.to+delta}
      return {...r,from:Math.min(r.from,start),to:Math.max(end,r.to)+delta,locked:true}
    })
  }
  // An absent edit means unchanged; null means the text file disappeared.
  const children = new Map<string, ReturnType<typeof editRange> | null>()
  if (previous.tex?.files !== next.tex?.files && p.comments.some(c => c.anchor.type === 'text' && c.anchor.path !== undefined)) {
    const files = new Map(next.tex?.files.map(file => [file.path, file.text]))
    for (const {path, text} of previous.tex?.files ?? []) {
      const after = files.get(path)
      if (text !== undefined && after !== text) children.set(path, after === undefined ? null : editRange(text, after))
    }
  }
  let comments = p.comments
  for (const [index, c] of p.comments.entries()) {
    const t = c.anchor
    if (t.type !== 'text' || t.detached) continue
    const edit = t.path === undefined ? main : children.get(t.path)
    if (edit === undefined) continue
    const anchor = edit === null ? {...t, detached: true} : moveAnchor(t, edit)
    if (anchor === t) continue
    if (comments === p.comments) comments = p.comments.slice()
    comments[index] = {...c, anchor}
  }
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
    const source = anchoredText(p.content, target)
    if (source === undefined || target.quote !== (revert ? edit.after : edit.before)) {
      throw Error('原文已变化，不会覆盖你的修改。请重新选择文本并核对。')
    }
    const value = revert ? edit.before : edit.after
    const text = source.slice(0, target.from) + value + source.slice(target.to)
    if (target.path === undefined) result = updateContent(p, {...p.content, source: text})
    else {
      const tex = p.content.tex!
      const files = tex.files.map(file => file.path === target.path ? {...file, text} : file)
      result = updateContent(p, {...p.content, tex: {...tex, files}})
    }
    newAnchor = textAnchor(text, target.from, target.from + value.length, target.path)
  }
  return {...result, comments: result.comments.map(c => c.id !== id ? c : {
    ...c, resolved: true, anchor: newAnchor, suggestion: {...edit, state: action},
  })}
}
