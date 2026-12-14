import {lazy, Suspense, useEffect, useRef, useState} from 'react'
import {ChevronLeft,ChevronRight,Download,Play,FileText} from 'lucide-react'
import {fromBase64, type Project} from './core/project.ts'
import type {Manuscript} from './core/model.ts'
import type {ImportResultOfBytes} from './io/manuscript.ts'
import {cleanName,writeFile} from './io/files.ts'
import {Dialog,IconButton} from './ui.tsx'
import {PdfPage} from './PdfPage.tsx'
import './output.css'

const WordPreview=lazy(()=>import('./word/WordPreview.tsx').then(m=>({default:m.WordPreview})))

export type OutputCopy={tab:string;body:Project['content'];kind:'word'|'quick'|'tex';pdf?:Uint8Array;docx?:ImportResultOfBytes}

function PdfPages({pdf,label}:{pdf:Uint8Array;label:string}) {
  const [page,turn]=useState(1),[count,setCount]=useState(1),[zoom,scale]=useState(100)
  return <div className="output-pages">
    <div className="build-bar"><strong>{label}</strong><i/>
      <IconButton icon={ChevronLeft} label="预览上一页" disabled={page<=1} onClick={()=>turn(page-1)}/>
      <span aria-live="polite">{page} / {count}</span>
      <IconButton icon={ChevronRight} label="预览下一页" disabled={page>=count} onClick={()=>turn(page+1)}/>
      <select aria-label="预览缩放" value={zoom} onChange={e=>scale(+e.target.value)}>{[50,75,100,125,150,200].map(z=><option value={z} key={z}>{`${z}%`}</option>)}</select>
    </div>
    <PdfPage data={pdf} page={page} ready={setCount} zoom={zoom} label={label}/>
  </div>
}

export function ProjectView({body,title,pdf,outdated,compile,files}:{body:Manuscript;title:string;pdf?:Uint8Array;outdated:boolean;compile:()=>void;files:()=>void}) {
  const tree=body.tex!
  if (pdf) return <PdfPages pdf={pdf} label="已编译 · 导出使用此 PDF"/>
  const count=(re:RegExp)=>tree.files.filter(f=>re.test(f.path)).length
  const cls=body.source.match(/^[ \t]*\\documentclass(?:\[[^\]]*\])?\s*\{([^}]+)\}/m)?.[1]
  return <div className="project-overview"><article>
    <div className="project-eyebrow"><FileText size={21}/>LaTeX 工程 · {tree.engine==='xelatex'?'XeLaTeX':tree.engine==='lualatex'?'LuaLaTeX':'pdfLaTeX'}</div>
    <h2>{title}</h2><code>{tree.entry}</code>
    <dl>{[['文档类',cls||'由入口指定'],['工程文件',tree.files.length+1],['类与样式',count(/\.(cls|sty|clo|def|cfg)$/i)],['字体文件',count(/\.(ttf|otf|ttc)$/i)]].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <p>{outdated?'源文件已修改，请重新编译以更新预览。':'首次预览需要在本机编译。'}编译将加载工程中的子文件、字体和自定义样式。预览与 PDF 导出共用同一份编译结果。</p>
    <div className="project-actions"><button className="primary" onClick={compile}><Play size={15}/>{outdated?'重新编译并预览':'编译并预览'}</button><button className="secondary" onClick={files}>查看文件</button></div>
  </article></div>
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
