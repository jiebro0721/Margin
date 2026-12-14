import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {ArrowRight, BookOpen, ChevronLeft, ChevronRight, Crosshair, FileCode, FilePlus2, FolderArchive, Image, Paperclip, Play, Save, Square, Terminal, Trash2, Undo2, Redo2} from 'lucide-react'
import type {Manuscript, TexEngine} from '../core/model.ts'
import type {BuildResult, PdfPoint, SourcePoint} from '../desktop.d.ts'
import {cleanName, writeFile} from '../io/files.ts'
import {Dialog, IconButton} from '../ui.tsx'
import {CodeEditor, type CodeHandle} from '../writer/CodeEditor.tsx'
import {appendFile, editFile, lineAt, positionAt, readAttachment, snapshot, treeOf} from './files.ts'
import {texArchive} from './template.ts'
import './compilation.css'

export interface CompilationCache {body:Manuscript;result:BuildResult;tab:string}
interface Props {
  body:Manuscript; title:string; tab:string; initialOffset:number; cache?:CompilationCache
  remember:(next:CompilationCache)=>void; edit:(body:Manuscript,label:string)=>void; close:()=>void; save:()=>Promise<boolean>
  undo?:()=>void; redo?:()=>void; template:()=>void
}

function PdfPage({data,page,marker,ready,point,enabled,zoom}:{data:Uint8Array;page:number;marker?:PdfPoint;ready:(n:number)=>void;point:(p:PdfPoint)=>void;enabled:boolean;zoom:number}) {
  const canvas = useRef<HTMLCanvasElement>(null), pin = useRef<HTMLDivElement>(null)
  const [size,setSize] = useState<{width:number;height:number}>(), [issue,fail] = useState('')
  useEffect(()=> {
    let live = true
    setSize(undefined); fail('')
    async function render() {
      const {withPdf} = await import('../io/pdf.ts')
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
    <div className="build-paper" style={{width:`${zoom}%`,visibility:size?'visible':'hidden'}}>
      <canvas ref={canvas} aria-label="编译 PDF" title={enabled?'单击定位到对应源码行':'PDF 预览'} className={enabled?'locatable':''} onClick={event=>{
        if (!size || !enabled) return
        const rect=event.currentTarget.getBoundingClientRect()
        point({page,x:(event.clientX-rect.left)*size.width/rect.width,y:(event.clientY-rect.top)*size.height/rect.height})
      }}/>
      {size && marker?.page===page && <div ref={pin} className="sync-position" style={{left:`${100*marker.x/size.width}%`,top:`${100*marker.y/size.height}%`}}/>}
    </div>
  </div>
}

export function Compilation({body,title,tab,cache,remember,edit,close,save,initialOffset,undo,redo,template}:Props) {
  const tree = treeOf(body), files = useMemo(()=>snapshot(body).files,[body])
  const start=Math.max(0,Math.min(body.source.length,initialOffset))
  const [path,select]=useState(tree.entry), [offset,move]=useState(start)
  const current=files.find(f=>f.path===path) ?? files[0], text=current.text
  const file=current.path, pos=useMemo(()=>positionAt(text??'',offset),[text,offset])
  const [job,setJob]=useState<'compiling'|'writing'|'reading'>()
  const [draft,create]=useState<string>(), [deleting,askDelete]=useState(false)
  const [last,finish]=useState<CompilationCache|undefined>(cache),[log,showLog]=useState(false)
  const [notice,tell]=useState(''),[page,turn]=useState(1),[count,setCount]=useState(1),[zoom,scale]=useState(100)
  const [pin,mark]=useState<PdfPoint>(),[matches,found]=useState<SourcePoint[]>([])
  const pending=useRef<readonly [number,number]|undefined>([start,start]),editor=useRef<CodeHandle>(null),input=useRef<HTMLInputElement>(null)
  const currentBody=useRef<Manuscript|undefined>(body)
  useLayoutEffect(()=>{currentBody.current=body;return ()=>{currentBody.current=undefined}},[body])
  const sequence=useRef(0), busy=!!job, compiling=job==='compiling'
  const fresh=cache?.body === body && cache.tab===tab && last?.result.ok && last.result.buildId===cache.result.buildId
  const sync=!!(fresh && !busy && cache?.result.synctex)
  useEffect(()=>{sequence.current++; found([]); mark(undefined); tell('')},[body])
  useEffect(()=>()=>{sequence.current++},[])
  useLayoutEffect(()=>{
    if (pending.current && editor.current) {editor.current.go(...pending.current,true);pending.current=undefined}
  },[file,text])
  function choose(name:string, at?:readonly [number,number]) {
    askDelete(false); select(name); move(at?.[0]??0); create(undefined)
    if (name===file) editor.current?.go(...(at??[0,0] as const),true)
    else pending.current=at??[0,0]
  }
  function go(target:SourcePoint) {
    const source=files.find(f=>f.path===target.file)?.text
    const range=source===undefined?undefined:lineAt(source,target.line)
    if (!range) return tell('该定位结果未匹配到当前工程的源码行。')
    choose(target.file,range); tell(`已定位到 ${target.file} · 第 ${target.line} 行`)
  }
  async function locate(point?:PdfPoint) {
    if (!sync || !window.margin || !cache) return
    const id=++sequence.current, buildId=cache.result.buildId
    found([]); tell('正在定位…')
    try {
      if (point) {
        const rows=await window.margin.tex({action:'inverse',buildId,...point})
        if (id!==sequence.current) return
        if (!rows.length) return tell('这里没有对应的源码。请点击一行文字。')
        mark(point)
        if (rows.length===1) go(rows[0]); else {found(rows);tell('有多条源码位置，请选择一处。')}
      } else {
        const rows=await window.margin.tex({action:'forward',buildId,file,...pos})
        if (id!==sequence.current) return
        if (!rows.length) return tell('这行没有排版位置，请把光标放到正文。')
        turn(rows[0].page); mark(rows[0]); tell(`第 ${pos.line} 行 → PDF 第 ${rows[0].page} 页${rows.length>1?' · 首个匹配':''}`)
      }
    } catch (err) {if (id===sequence.current) tell((err as Error).message)}
  }
  async function compile() {
    if (!window.margin || busy) return
    sequence.current++; setJob('compiling'); tell(''); found([]); mark(undefined); showLog(false)
    try {
      const result=await window.margin.tex({action:'compile',...snapshot(body)})
      if (!currentBody.current) return
      const next={body,tab,result}
      finish(next)
      if (result.ok && result.pdf) {
        remember(next);turn(1);setCount(1)
        tell(currentBody.current!==body?'编译期间稿件已修改，请重新编译。':result.synctex?'编译成功 · 单击 PDF 可返回源码':'编译成功 · 此次没有 SyncTeX 索引')
      } else {showLog(true);tell(result.error??'编译失败')}
    } catch (err) {tell((err as Error).message)}
    finally {setJob(undefined)}
  }
  async function output(kind:'pdf'|'zip') {
    if (busy) return
    setJob('writing')
    try {
      const data=kind==='zip'?texArchive(body):fresh?cache?.result.pdf:undefined
      if (!data) return tell('请先编译最新稿件。')
      const result=await writeFile(`${cleanName(title)}.${kind}`,data)
      tell(result ? `${window.margin?'已导出':'已请求下载'} ${result.name}` : '已取消导出')
    } catch (e) {tell((e as Error).message)} finally {setJob(undefined)}
  }
  function apply(next:Manuscript,label:string) {askDelete(false);edit(next,label)}
  async function add(attachment?:File) {
    if (busy) return
    setJob('reading')
    try {
      const item=attachment?await readAttachment(attachment):{path:draft!.trim(),text:''}
      if (currentBody.current!==body) return
      apply(appendFile(body,item),'加入工程文件');choose(item.path)
    } catch(e) {tell((e as Error).message)} finally {setJob(undefined)}
  }
  async function saveProject() {
    if (busy) return
    setJob('writing')
    try {tell(await save()?'工程已保存':'保存未完成，请检查文件名和保存位置。')} finally {setJob(undefined)}
  }
  const status=busy?compiling?'正在本机编译…':'正在处理文件…':notice || (cache&&!fresh?'上次 PDF 仅供对照，请重新编译。':sync?'SyncTeX 已就绪 · 单击 PDF 返回源码':'源文件的修改会保存在当前工程。')
  return <Dialog wide title="工程与编译" close={()=>{if(compiling) void window.margin?.tex({action:'cancel'});close()}} tools={<div className="build-header">
    <IconButton icon={Undo2} label="撤销工程修改" disabled={!undo||busy} onClick={undo}/><IconButton icon={Redo2} label="重做工程修改" disabled={!redo||busy} onClick={redo}/>
    <button className="secondary" disabled={busy} onClick={saveProject}><Save size={14}/>保存工程</button>
    <button className="secondary" disabled={busy} onClick={()=>output('zip')}><FolderArchive size={14}/>工程 ZIP</button>
    <button className="secondary" disabled={busy||!fresh} onClick={()=>output('pdf')}>导出编译 PDF</button>
    <select aria-label="编译引擎" value={tree.engine} disabled={busy} onChange={e=>apply({...body,tex:{...tree,engine:e.target.value as TexEngine}},'切换编译引擎')}>
      <option value="xelatex">XeLaTeX</option><option value="pdflatex">pdfLaTeX</option><option value="lualatex">LuaLaTeX</option>
    </select>
    {compiling?<button className="secondary" onClick={()=>window.margin?.tex({action:'cancel'})}><Square size={13}/>停止编译</button>:
      <button className="primary" disabled={busy||!window.margin} onClick={compile}><Play size={14}/>编译</button>}
  </div>}>
    <section className="build-workspace" onKeyDown={e=>{
      if (!(e.ctrlKey||e.metaKey) || e.nativeEvent.isComposing || e.target instanceof HTMLInputElement) return
      const key=e.key.toLowerCase()
      if (key==='s') void saveProject()
      else if (key==='enter') void compile()
      else if (key==='z'||key==='y') {if (!busy) (key==='y'||e.shiftKey?redo:undo)?.()}
      else return
      e.preventDefault()
    }}>
      <div className="build-main">
        <aside><div className="build-bar"><strong>工程文件</strong><span>{files.length}</span><i/>
          <IconButton icon={FilePlus2} label="新建子文件" disabled={busy} onClick={()=>create('')}/>
          <IconButton icon={Paperclip} label="添加文件或资源" disabled={busy} onClick={()=>input.current?.click()}/>
          <input hidden type="file" ref={input} accept=".tex,.ltx,.sty,.cls,.clo,.def,.bib,.bst,.bbl,.bbx,.cbx,.lbx,.dtx,.tikz,.pgf,.csv,.dat,.txt,.png,.jpg,.jpeg,.pdf,.otf,.ttf,.ttc" onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void add(f)}}/>
        </div>
        {draft!==undefined && <form className="build-new" onSubmit={e=>{e.preventDefault();void add()}}><input autoFocus value={draft} aria-label="子文件相对路径" placeholder="章节/引言.tex" onChange={e=>create(e.target.value)}/><button disabled={busy||!draft.trim()} aria-label="创建子文件"><ArrowRight size={16}/></button></form>}
        <div className="build-list">{files.map(f=><button key={f.path} title={f.path} aria-pressed={file===f.path} onClick={()=>choose(f.path)}>
          {f.text!==undefined?<FileCode size={15}/>:<Image size={15}/>}<span>{f.path}</span>{tree.entry===f.path && <small>主</small>}</button>)}</div>
        <button className="secondary build-template" disabled={busy} onClick={template}><BookOpen size={14}/>用它新建</button></aside>
        <div className="build-editor"><div className="build-bar"><b title={file}>{file}</b><i/>
          {file!==tree.entry && <IconButton icon={Trash2} label="移除子文件" disabled={busy} onClick={()=>askDelete(!deleting)}/>}
          {text!==undefined && <button className="subtle-link" disabled={!sync} onClick={()=>locate()}><Crosshair size={14}/>定位 PDF</button>}
        </div>
          {deleting && <div className="build-confirm">仅从工作副本移除，引用需自行修改。<button onClick={()=>{apply({...body,tex:{...tree,files:tree.files.filter(f=>f.path!==file)}},'移除子文件');choose(tree.entry)}}>确定移除</button></div>}
          {text!==undefined?<div className="build-code" inert={job==='reading'}><CodeEditor key={file} ref={editor} source={text} zoom={.94} onSelect={move} onChange={(next,from)=>{move(from); apply(editFile(body,file,next),`编辑 ${file}`)}}/></div>:
            <div className="build-blank">{current.base64 && /\.(?:png|jpe?g)$/i.test(file) && <img alt="工程资源" src={`data:image/${/png$/i.test(file)?'png':'jpeg'};base64,${current.base64}`}/>}只读资源 · {Math.ceil((current.base64?.length??0)*.75/1024)} KiB</div>}
          {text!==undefined && <div className="build-cursor">行 {pos.line}　列 {pos.column+1}　·　UTF-8</div>}
        </div>
        <div className="build-result"><div className="build-bar"><strong>{cache&&!fresh?'上次 PDF':'编译 PDF'}</strong><i/>
          {cache && <><IconButton icon={ChevronLeft} label="编译上一页" disabled={page===1} onClick={()=>turn(page-1)}/>{page} / {count}<IconButton icon={ChevronRight} label="编译下一页" disabled={page>=count} onClick={()=>turn(page+1)}/>
            <select aria-label="编译预览比例" value={zoom} onChange={e=>scale(+e.target.value)}>{[75,100,125,150,200].map(z=><option key={z} value={z}>{z===100?'适应宽度':`${z}%`}</option>)}</select></>}
        </div>
        {cache?.result.pdf ? <PdfPage key={cache.result.buildId} data={cache.result.pdf} marker={pin} page={page} ready={setCount} point={p=>locate(p)} enabled={sync} zoom={zoom}/> :
          <div className="build-blank"><FileCode size={36} strokeWidth={1.3}/><strong>从 {tree.entry} 开始排版</strong><p>选择本机已安装的 TeX 引擎，确认来源后按 Ctrl + Enter 编译。PDF 会出现在这里。</p></div>}
        {!!matches.length && <div className="sync-matches">{matches.map((m,i)=><button key={i} onClick={()=>{go(m);found([])}}>{m.file} · 第 {m.line} 行</button>)}</div>}
        </div>
      </div>
      {log && last && <div className="build-log">{!last.result.ok && last.body===body && last.result.line && <button onClick={()=>go({file:last.result.file??tree.entry,line:last.result.line!})}>转到 {last.result.file??tree.entry} 第 {last.result.line} 行</button>}<pre>{last.result.log}</pre></div>}
      <div className="build-footer"><span role="status" title={status}>{status}</span>{last && <button aria-pressed={log} onClick={()=>showLog(!log)}><Terminal size={15}/>编译日志</button>}</div>
      <p className="build-trust">{window.margin?'只编译可信工程。首次运行或源码改变时需要确认。临时副本禁用 shell escape 和自动安装，仍有本机文件访问风险。':'真实编译需要 Margin 桌面版及本机 TeX 环境。'}</p>
    </section>
  </Dialog>
}
