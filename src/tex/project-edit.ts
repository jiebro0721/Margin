import type {Manuscript} from '../core/model.ts'
import {manuscriptText, type Thread} from '../core/project.ts'
import {textDiff} from '../review/diff.ts'
import {editFile, lineAt} from './files.ts'
import {projectSource, type Projection} from './projection.ts'

export interface FileRange {path:string; from:number; to:number}
export interface Range {from:number; to:number}

// Keep only the live projection. Undo history can hold many versions of large projects.
let recent: {tree:WeakRef<NonNullable<Manuscript['tex']>>; source:string; projection:Projection} | undefined
export function projectionFor(body:Manuscript) {
  if (!body.tex?.files.length) return
  // updateContent can copy a body while preserving the immutable source and file tree.
  if (recent?.tree.deref()!==body.tex || recent.source!==body.source) {
    recent={tree:new WeakRef(body.tex),source:body.source,projection:projectSource(body)}
  }
  return recent.projection
}

export function fileSelection({path,from,to}:FileRange) {
  return {texPath:path,texFrom:from,texTo:to}
}

/** For navigation only. A line may contain both invisible macro wrappers and visible text. */
export function visibleRange(p:Projection,r:FileRange,near?:number):Range|undefined {
  const exact=p.position(r.path,r.from,r.to,near)
  if (exact) return exact
  let best:Range|undefined, score=-1
  for (const span of p.spans) {
    if (span.path!==r.path) continue
    const from=Math.max(span.from,r.from), to=Math.min(span.to,r.to)
    if (to<=from) continue
    const offset=span.start-span.from
    const size=p.source.slice(from+offset,to+offset).trim().length
    if (size>score) {best={from:from+offset,to:to+offset};score=size}
  }
  return best
}

export function visibleLine(p:Projection,body:Manuscript,path:string,line:number) {
  const text=manuscriptText(body,path)
  const range=text!==undefined&&lineAt(text,line)
  if (!range) return
  const file={path,from:range[0],to:range[1]}
  return {file,paper:visibleRange(p,file)}
}

export function fileForBlock(p:Projection,a:number,b:number):FileRange|undefined {
  const exact=p.locate(a,b)
  if (exact) return exact
  const span=p.spans.find(s=>s.start<b&&s.end>a)
  if (!span) return p.locate(a)
  const base=span.from-span.start
  return {path:span.path,from:Math.max(a,span.start)+base,to:Math.min(b,span.end)+base}
}

export function paperThreads(p:Projection,entry:string,comments:Thread[]):Thread[] {
  const result:Thread[]=[]
  for (const thread of comments) {
    const {anchor}=thread
    if (anchor.type!=='text'||anchor.detached||thread.resolved) continue
    const range=p.position(anchor.path??entry,anchor.from,anchor.to)
    if (range) result.push({...thread,anchor:{...anchor,...range}})
  }
  return result
}

type Replacement=Range & {value:string}
const boundary='这项修改跨越文件或命令边界。请分段修改，或直接在对应源码中编辑。'

// Some formula operations also insert a package in the preamble or rename distant references.
// Derive a bounded set of disjoint edits, then verify the entire result before committing any.
function changes(before:string,after:string):Replacement[] {
  const diff=textDiff(before,after), edits:Replacement[]=[]
  let a=0,b=0,pos=0,offsetA=0,offsetB=0
  while (a<diff.before.length || b<diff.after.length) {
    const left=diff.before[a],right=diff.after[b]
    if (!left?.changed && !right?.changed) {
      if (!left || !right) throw Error(boundary)
      // Pure insertions and deletions split a common run on one side only.
      const length=Math.min(left.text.length-offsetA,right.text.length-offsetB)
      if (left.text.slice(offsetA,offsetA+length)!==right.text.slice(offsetB,offsetB+length)) throw Error(boundary)
      pos+=length;offsetA+=length;offsetB+=length
      if (offsetA===left.text.length) {a++;offsetA=0}
      if (offsetB===right.text.length) {b++;offsetB=0}
      continue
    }
    const end=pos+(left?.changed?left.text.length:0)
    edits.push({from:pos,to:end,value:right?.changed?right.text:''})
    if (left?.changed) a++
    if (right?.changed) b++
    pos=end
  }
  return edits
}

function resolve(p:Projection,{from,to,value}:Replacement) {
  let file=p.locate(from,to)
  if (!file) {
    // A text run may abut an included fragment. Preserve all untouched delimiters and
    // never use a nearest-neighbour match when writing a source file.
    const text=p.source.slice(from,to)
    let start=0,end=0
    while (start<Math.min(text.length,value.length)&&text[start]===value[start]) start++
    while (end<Math.min(text.length,value.length)-start&&text.at(-1-end)===value.at(-1-end)) end++
    file=p.locate(from+start,to-end)
    value=value.slice(start,value.length-end)
  }
  if (!file) throw Error(boundary)
  return {...file,value}
}

export function writePaper(body:Manuscript,p:Projection,edit:Replacement,caret:number,bulk=false) {
  const edits=bulk?changes(p.source,edit.value):[edit]
  const files=new Map<string,Replacement[]>()
  for (const change of edits) {
    const {path,...r}=resolve(p,change)
    const list=files.get(path)??[]
    files.set(path,list);list.push(r)
  }
  let next=body
  for (const [path,list] of files) {
    let text=manuscriptText(body,path)
    if (text===undefined) throw Error(boundary)
    let limit=text.length
    for (const r of list.sort((a,b)=>b.from-a.from)) {
      if (r.from<0||r.from>r.to||r.to>limit) throw Error(boundary)
      text=text.slice(0,r.from)+r.value+text.slice(r.to)
      limit=r.from
    }
    next=editFile(next,path,text)
  }
  const projected=projectionFor(next)!
  if (bulk && projected.source!==edit.value) throw Error(boundary)
  let at=Math.max(0,Math.min(projected.source.length,caret))
  let local=projected.locate(at)
  // Repeated includes all change at once. Follow the occurrence being edited even if
  // an earlier occurrence grew, and keep an end-of-run caret in its original file.
  if (!bulk && caret>=edit.from && caret<=edit.from+edit.value.length) {
    const target=p.locate(edit.from,edit.to)
    if (target) {
      const offset=target.from+caret-edit.from
      const mapped=projected.position(target.path,offset,offset,at)
      if (mapped) {at=mapped.from;local={path:target.path,from:offset,to:offset}}
    }
  }
  return {body:next,selection:{from:at,to:at,...(local&&fileSelection(local))}}
}
