import {useEffect, useRef, useState} from 'react'
import type {PdfPoint} from './desktop.d.ts'
import './tex/compilation.css'

export function PdfPage({data,page,marker,ready,point,enabled,zoom,label='编译 PDF',pointTitle}:{data:Uint8Array;page:number;marker?:PdfPoint;ready:(n:number)=>void;point?:(p:PdfPoint)=>void;enabled?:boolean;zoom:number;label?:string;pointTitle?:string}) {
  const canvas = useRef<HTMLCanvasElement>(null), pin = useRef<HTMLDivElement>(null)
  const [size,setSize] = useState<{width:number;height:number}>(), [issue,fail] = useState('')
  useEffect(()=> {
    let live = true
    setSize(undefined); fail('')
    async function render() {
      const {withPdf} = await import('./io/pdf.ts')
      if (!live) return
      await withPdf(data,async pdf => {
        if (!live) return
        ready(pdf.numPages)
        const sheet = await pdf.getPage(page), {width,height} = sheet.getViewport({scale:1})
        const scale = Math.min(2.5,3200/width,4000/height)
        const viewport = sheet.getViewport({scale}), buffer=document.createElement('canvas')
        buffer.width=Math.ceil(viewport.width); buffer.height=Math.ceil(viewport.height)
        await sheet.render({canvas:buffer,viewport}).promise
        const target=canvas.current
        if (!target || !live) return
        target.width=buffer.width; target.height=buffer.height
        target.getContext('2d')!.drawImage(buffer,0,0)
        setSize({width,height})
      })
    }
    render().catch(err => {if (live) fail(String(err))})
    return () => {live=false}
  },[data,page,ready])
  useEffect(()=> {
    if (size && marker?.page===page) pin.current?.scrollIntoView({block:'center',inline:'nearest'})
    else if (size && canvas.current?.parentElement?.parentElement) canvas.current.parentElement.parentElement.scrollTop=0
  },[size,marker,page])
  return <div className="build-paper-view">
    {issue && <p role="alert">{issue}</p>}
    {!size && !issue && <p>正在绘制第 {page} 页…</p>}
    <div className="build-paper" style={{width:`${zoom}%`,visibility:size?'visible':'hidden','--output-zoom':zoom/100} as React.CSSProperties}>
      <canvas ref={canvas} aria-label={label} title={enabled?pointTitle??'单击定位到对应源码行':'PDF 预览'} className={enabled?'locatable':''} onClick={event=>{
        if (!size || !enabled || !point) return
        const rect=event.currentTarget.getBoundingClientRect()
        point({page,x:(event.clientX-rect.left)*size.width/rect.width,y:(event.clientY-rect.top)*size.height/rect.height})
      }}/>
      {size && marker?.page===page && <div ref={pin} className="sync-position" style={{left:`${100*marker.x/size.width}%`,top:`${100*marker.y/size.height}%`}}/>}
    </div>
  </div>
}
