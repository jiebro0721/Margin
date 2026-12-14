import type { Project } from '../core/project.ts'
import type { ViewState } from '../core/workspace.ts'
import { parseTex } from '../core/tex.ts'
import type { Scope, Target } from '../review/review.ts'

const versions=new WeakMap<Project,number>()
let serial=Date.now()
export function revisionOf(project:Project) {
  if (!versions.has(project)) versions.set(project,++serial)
  return versions.get(project)!
}
export type Choice = Target & {selected?:boolean;category:string}
const blockNames:Record<string,string>={title:'标题',section:'章节',subsection:'小节',subsubsection:'小节',abstract:'摘要',paragraph:'正文',equation:'公式',caption:'题注',item:'列表项',frame:'演示帧',raw:'源码',author:'作者',date:'日期'}
export function choicesFor(project:Project,view:ViewState) {
  const body=project.content, choices:Choice[]=[]
  if (body.kind==='deck') {
    body.slides.forEach((slide,i)=>{
      const category=`第 ${i+1} 页`
      slide.elements.forEach((el,j)=>{
        if (el.locked || el.text===undefined || !el.text.trim()) return
        choices.push({id:crypto.randomUUID(),slideId:slide.id,elementId:el.id,text:el.text,category,
          label:`${category} · 对象 ${j+1}`,selected:slide.id===view.slideId && view.selected.includes(el.id)})
      })
      if (slide.notes?.trim()) choices.push({id:crypto.randomUUID(),slideId:slide.id,category,text:slide.notes,label:`${category} · 备注`})
    })
    return choices
  }
  // The session currently offers targets in the entry only. Virtual paper offsets
  // and selections in a child file are never authorizations for unrelated text.
  const source=body.source, tree=body.tex?.files.length?body.tex:undefined
  const local=tree && view.texPath!==undefined
  const valid=local&&view.texPath===tree.entry&&view.texFrom!==undefined&&view.texTo!==undefined
  const a=local?valid?view.texFrom!:-1:view.from
  const b=local?valid?view.texTo!:-1:view.to
  const from=Math.min(a,b,source.length), to=Math.min(Math.max(a,b),source.length)
  if (to>from) choices.push({id:crypto.randomUUID(),from,to,text:source.slice(from,to),category:'选区',label:'当前选区',selected:true})
  let section=0, prev=-1
  for (const block of parseTex(source)) {
    if (block.kind==='section') section++
    if (block.to<=block.from || block.from<prev || !block.text.trim() || block.kind==='raw') continue
    if (from<to && block.from<to && block.to>from) continue
    const category=section?`第 ${section} 节`:'开篇'
    choices.push({id:crypto.randomUUID(),from:block.from,to:block.to,text:source.slice(block.from,block.to),category,
      label:`${category} · ${blockNames[block.kind]} ${choices.length+1}`,selected:from===to && from>=block.from && from<=block.to})
    prev=block.to
  }
  return choices
}

export function issueScope(base:Project,targets:Target[],options:Pick<Scope,'allowTex'|'direct'|'protectNumbers'|'protectReferences'>,minutes:number):Scope {
  if (![5,15,30].includes(minutes)) throw Error('请选择有效的授权时长。')
  if (targets.length>256 || targets.some(t=>t.text.length>256000)) throw Error('请缩小授权范围。每次最多 256 项，每项最多 25.6 万字符。')
  if (options.direct && !targets.length) throw Error('没有可改写的对象。')
  if (options.allowTex && base.content.kind!=='manuscript') throw Error('仅文稿可授权修改 TeX。')
  return {...options,targets,taskId:crypto.randomUUID(),documentId:base.id,baseRevision:revisionOf(base),expires:Date.now()+minutes*60000}
}

/** Only these public fields cross the bridge. Never send placement, local grant or project snapshot. */
export function taskFor(scope:Scope,instruction:string,skill?:string) {
  const {taskId,documentId,baseRevision,targets,expires,allowTex,protectNumbers,protectReferences}=scope
  const task={taskId,documentId,baseRevision,instruction:instruction.trim(),expires,allowTex,protectNumbers,protectReferences,
    targets:targets.map(({id,label,text})=>({id,label,text})),...(skill?{skill}:{})}
  if (!task.instruction || task.instruction.length>8192) throw Error('请填写 8192 字以内的指令。')
  if (new TextEncoder().encode(JSON.stringify(task)).length>1024*1024-512) throw Error('发送内容超过 1 MiB，请缩小选区。')
  return task
}

export function replyFor(scope:Scope,data:Record<string,unknown>,revision:number) {
  if (!data.requestId || data.taskId!==scope.taskId) return
  const status=data.status==='APPLIED'?data.pending?'partial':'accepted':data.status==='REJECTED'?data.pending?'partial':'rejected':
    data.status==='REVERTED'?'reverted':data.status==='PENDING'?'pending':'denied'
  return {taskId:scope.taskId,requestId:String(data.requestId),status,revision,
    message:`${String(data.status)} · ${Array.isArray(data.groupIds)?data.groupIds.length:0} 组 · ${Number(data.pending??0)} 待审阅`}
}
