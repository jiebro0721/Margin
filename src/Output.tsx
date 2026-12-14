import {lazy, Suspense, useEffect, useRef, useState} from 'react'
import {ChevronLeft,ChevronRight,Download,BookOpen, LocateFixed} from 'lucide-react'
import {fromBase64, type Project} from './core/project.ts'
import type {BuildResult,PdfPoint,SourcePoint} from './desktop.d.ts'
import type {ImportResultOfBytes} from './io/manuscript.ts'
import {cleanName,writeFile} from './io/files.ts'
import {Dialog,IconButton} from './ui.tsx'
import {PdfPage} from './PdfPage.tsx'
import './output.css'

const WordPreview=lazy(()=>import('./word/WordPreview.tsx').then(m=>({default:m.WordPreview})))

export type OutputCopy={tab:string;body:Project['content'];kind:'word'|'quick'|'tex';pdf?:Uint8Array;docx?:ImportResultOfBytes}

function PdfPages({pdf,label,locate,position}:{pdf:Uint8Array;label:string;locate?:(p:PdfPoint)=>void;position?:PdfPoint}) {
  const [page,turn]=useState(1),[count,setCount]=useState(1),[zoom,scale]=useState(100)
  useEffect(()=>{if(position)turn(position.page)},[position])
  return <div className="output-pages">
    <div className="build-bar"><strong title={label}>{label}</strong><i/>
      <IconButton icon={ChevronLeft} label="预览上一页" disabled={page<=1} onClick={()=>turn(page-1)}/>
      <span aria-live="polite" className="pdf-counter">{page} / {count}</span>
      <IconButton icon={ChevronRight} label="预览下一页" disabled={page>=count} onClick={()=>turn(page+1)}/>
      <select aria-label="预览缩放" value={zoom} onChange={e=>scale(+e.target.value)}>{[50,75,100,125,150,200].map(z=><option value={z} key={z}>{`${z}%`}</option>)}</select>
    </div>
    <PdfPage data={pdf} page={page} ready={setCount} zoom={zoom} label={label} marker={position} enabled={!!locate} point={locate} pointTitle="单击文字，回到对应段落编辑"/>
  </div>
}

export function ProjectView({result,edit,back,cursor}:{result:BuildResult;edit:(path:string,line:number)=>void;back:()=>void;cursor:SourcePoint}) {
  const [matches,choose]=useState<SourcePoint[]>([]),[issue,tell]=useState(''),[pin,mark]=useState<PdfPoint>()
  const id=useRef(0),sync=!!(result.synctex&&window.margin)
  useEffect(()=>()=>{id.current++},[])
  async function locate(point?:PdfPoint) {
    const key=++id.current, buildId=result.buildId
    choose([]);tell('正在定位…')
    try {
      if(point) {
        const rows=await window.margin!.tex({action:'inverse',buildId,...point})
        if (key!==id.current) return
        if (rows.length===1) return edit(rows[0].file,rows[0].line)
        tell(rows.length?'请选择要编辑的源文件位置。':'这里没有对应的源码行，请点击正文。');choose(rows)
      } else {
        const rows=await window.margin!.tex({action:'forward',buildId,...cursor,column:cursor.column??0})
        if (key!==id.current) return
        if (rows.length) mark(rows[0])
        tell(rows.length?'':'这行没有排版位置，请在正文中选择文字。')
      }
    } catch(error) {if(key===id.current) tell((error as Error).message)}
  }
  return <section className="project-result">
    <PdfPages pdf={result.pdf!} label={sync?'点击正文回到编辑':'编译 PDF'} locate={sync?locate:undefined} position={pin}/>
    {issue&&<div className="project-matches" role="status">{issue}{matches.map(({file,line},i)=><button key={i} onClick={()=>edit(file,line)}>{file} · 第 {line} 行</button>)}</div>}
    <div className="project-pdf-tools"><button onClick={back}><BookOpen size={14}/>回到编辑</button>{sync&&<button onClick={()=>locate()}><LocateFixed size={14}/>定位当前行</button>}</div>
  </section>
}

interface Props {
  project:Project;tab:string;copy?:OutputCopy;quick:()=>Promise<Uint8Array>;remember:(c:OutputCopy)=>void
  close:()=>void;message:(s:string)=>void
}

/** Preview and save share the very same byte arrays. Never regenerate on save. */
export function OutputPreview({project,tab,copy,quick,remember,close,message}:Props) {
  const [issue,fail]=useState(''),[busy,wait]=useState(!copy?.pdf),[confirmed,confirm]=useState<'docx'|'pdf'>()
  const started=useRef(false), body=project.content
  const word=body.kind==='manuscript'&&/\.docx$/i.test(project.original?.name??'')
  const warnings=copy?.docx?.warnings??[]
  async function prepare(editorPdf=false) {
    wait(true);fail('');confirm(undefined)
    try {
      if (word&&!editorPdf) {
        const docx=copy?.docx??await (await import('./io/manuscript.ts')).exportDocx(body.source,fromBase64(project.original!.base64))
        const next:OutputCopy={tab,body,kind:'word',docx}
        remember(next)
        if (!window.margin?.wordPrint) throw Error('精确分页需要 Windows 桌面版和 Microsoft Word。')
        const pdf=await window.margin.wordPrint(docx.data)
        if (pdf) remember({...next,pdf})
        else fail('已取消调用 Word。')
      } else {
        await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()))
        remember({tab,body,kind:'quick',pdf:await quick(),docx:copy?.docx})
      }
    } catch(err) {fail((err as Error).message)}
    finally {wait(false)}
  }
  useEffect(()=>{if(!started.current&&!copy?.pdf){started.current=true;void prepare()}},[])
  async function save(kind:'docx'|'pdf') {
    const bytes=kind==='docx'?copy?.docx?.data:copy?.pdf
    if (!bytes||busy) return
    if (warnings.length&&confirmed!==kind) {confirm(kind);return}
    wait(true)
    try {
      const file=await writeFile(`${cleanName(project.title)}.${kind}`,bytes)
      if (file) {message(`已导出 ${file.name}`);close()}
    } catch(err) {fail((err as Error).message)}
    finally {wait(false)}
  }
  const editorPdf=word&&copy?.kind==='quick'
  return <Dialog wide title={editorPdf?'编辑视图 PDF':word?'Word 排版预览':'导出预览'} close={()=>{if (!busy) close()}} tools={<div className="build-header">
    {editorPdf&&<button className="secondary" disabled={busy} onClick={()=>prepare()}>用 Word 重新排版</button>}
    {copy?.docx&&<button className="secondary" disabled={busy} onClick={()=>save('docx')}>导出 DOCX</button>}
    <button className="primary" disabled={busy||!copy?.pdf} onClick={()=>save('pdf')}><Download size={15}/>导出 PDF</button>
  </div>}>
    <div className="output-dialog">
      {!!warnings.length&&<details className="output-warning" open={!!confirmed}><summary>{warnings.length} 条转换提示{confirmed?'，请核对后再次点击导出':''}</summary>{warnings.map((w,i)=><p key={i}>{w}</p>)}</details>}
      {!!issue&&<div className="output-warning" role="alert">{issue} {!copy?.pdf&&<><button className="subtle-link" onClick={()=>prepare()} disabled={busy}>重试</button>
        {word&&window.margin&&<button className="subtle-link" onClick={()=>prepare(true)} disabled={busy}>改用编辑视图生成 PDF（分页可能不同）</button>}</>}</div>}
      {copy?.pdf?<PdfPages pdf={copy.pdf} label={editorPdf?'编辑视图 PDF · 与 Word 分页可能不同':copy.kind==='word'?'Microsoft Word · 导出副本':copy.kind==='tex'?'编译 PDF':'打印 PDF'}/>
        :busy?<div role="status" className="build-blank">{word?'正在为导出副本调用 Microsoft Word 排版…':'正在生成打印预览…'}</div>
        :copy?.docx&&<Suspense fallback={<p>正在读取导出副本…</p>}><WordPreview data={copy.docx.data}/></Suspense>}
    </div>
  </Dialog>
}
