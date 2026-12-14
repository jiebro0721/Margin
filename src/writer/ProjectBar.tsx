import {useLayoutEffect, useRef, useState} from 'react'
import {ArrowUpLeft, ChevronRight, FileCode2, FolderCog, Play, TriangleAlert} from 'lucide-react'
import type {Mode} from '../core/workspace.ts'

interface Props {
  path:string; entry:string; line:number; mode:Mode
  fresh:boolean; proof:boolean; changed:boolean; detached:boolean
  issues:string[]; open:()=>void; main:()=>void; manage:()=>void; show:()=>void
}

export function ProjectBar({path,entry,line,mode,fresh,proof,changed,detached,issues,open,main,manage,show}:Props) {
  const hint=proof?'点击编译稿正文，回到对应位置':detached?'该处请在源码中编辑':
    mode==='code'?'切换到并排可同时编辑正文':'点击正文即可修改，最终排版以编译稿为准'
  return <div className="project-bar">
    {path!==entry&&<button onClick={main} title={`返回主文件 ${entry}`} aria-label="返回主文件"><ArrowUpLeft size={15}/><span>主文件</span></button>}
    <button className="project-path" onClick={open} data-path={path} title={`定位源码 ${path} · 第 ${line} 行`}>
      <FileCode2 size={15}/><bdi dir="rtl">{path}</bdi><ChevronRight size={12}/><small>第 {line} 行</small>
    </button>
    <span className="project-hint" title={hint}>{hint}</span>
    {issues.length>0&&<details className="project-notes" onBlur={e=>{if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open=false}}
      onKeyDown={e=>{if (e.key==='Escape') e.currentTarget.open=false}}>
      <summary aria-label="查看未展开的内容" title="查看未展开的内容"><TriangleAlert size={14}/>{issues.length}</summary>
      <div><strong>请在源码或编译稿中查看</strong>{issues.map((issue,i)=><p key={i}>{issue}</p>)}</div>
    </details>}
    {!proof&&<button className="project-build" onClick={show} title={changed?'修改后需要重新编译':undefined}><Play size={13}/>{fresh?'查看编译稿':changed?'更新编译稿':'编译并预览'}</button>}
    <button aria-label="管理工程文件与编译" title="管理工程文件与编译" onClick={manage}><FolderCog size={16}/></button>
  </div>
}

const clamp=(n:number)=>Math.round(Math.max(26,Math.min(74,n)))
export function SplitHandle({value,set}:{value:number;set:(share:number)=>void}) {
  const ref=useRef<HTMLDivElement>(null)
  const [stacked,stack]=useState(false)
  useLayoutEffect(()=>{
    const host=ref.current!.parentElement!
    const observer=new ResizeObserver(()=>stack(getComputedStyle(host).flexDirection==='column'))
    observer.observe(host)
    return ()=>observer.disconnect()
  },[])
  return <div className="split-handle" ref={ref} role="separator" tabIndex={0} aria-label="调整源码与纸面大小"
    aria-valuemin={26} aria-valuemax={74} aria-valuenow={value} aria-orientation={stacked?'horizontal':'vertical'}
    title="拖动或用方向键调整分栏，双击恢复默认比例" onDoubleClick={()=>set(44)}
    onKeyDown={e=>{
      const delta=({ArrowLeft:-3,ArrowRight:3,ArrowUp:-3,ArrowDown:3} as Record<string,number>)[e.key]
      if (!delta&&e.key!=='Home') return
      e.preventDefault();set(delta?clamp(value+delta):44)
    }}
    onPointerDown={e=>{if(e.button===0) e.currentTarget.setPointerCapture(e.pointerId)}}
    onPointerMove={e=>{
      const el=e.currentTarget
      if (!el.hasPointerCapture(e.pointerId)) return
      const host=el.parentElement!, r=host.getBoundingClientRect()
      const fraction=stacked?(e.clientY-r.top)/r.height:(e.clientX-r.left)/r.width
      host.style.setProperty('--source-share',`${clamp(fraction*100)}%`)
    }}
    onLostPointerCapture={e=>set(clamp(parseFloat(e.currentTarget.parentElement!.style.getPropertyValue('--source-share'))))}/>
}
