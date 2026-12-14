import { lazy, Suspense, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref, type CSSProperties } from 'react'
import { Bold, BookOpen, ChevronDown, CodeXml, Columns2, FileCode2, Hash, Italic, MessageSquarePlus, PanelLeft, Sigma, Underline, ScanEye } from 'lucide-react'
import { numberUnnumbered, setEquationScope, type EquationSpec } from '../core/equations.ts'
import { manuscriptText, type Project } from '../core/project.ts'
import type { Manuscript } from '../core/model.ts'
import type { CompilationCache } from '../tex/Compilation.tsx'
import { editFile, positionAt } from '../tex/files.ts'
import { fileForBlock, fileSelection, paperThreads, projectionFor, visibleRange, visibleLine, writePaper, type FileRange } from '../tex/project-edit.ts'
import { projectStructure } from './project-structure.ts'
import { ProjectBar, SplitHandle } from './ProjectBar.tsx'
import { tokenize } from '../core/tex-text.ts'
import type { Mode, ViewState } from '../core/workspace.ts'
import { IconButton } from '../ui.tsx'
import { CodeEditor, type CodeHandle } from './CodeEditor.tsx'
import type { PaperActions } from './Editable.tsx'
import { FormulaDialog } from './FormulaDialog.tsx'
import { nextLabel, NumberingDialog } from './Numbering.tsx'
import { addReference, formulaChange, locateFormula, type FormulaTarget } from './equation-edits.ts'
import { inlineFormulas } from './formula.ts'
import { Paper } from './Paper.tsx'
import {wordImages} from '../word/images.ts'
import { Nav } from './Nav.tsx'
import { structure, type Line } from './structure.ts'
import { emptyRun, lineBreak, runText } from './offsets.ts'
import './writer.css'
import './project-editor.css'
import './project-figures.css'

const ProjectView=lazy(()=>import('../Output.tsx').then(m=>({default:m.ProjectView})))

interface Props {
  ref: Ref<WriterHandle>
  body: Manuscript
  project: Project
  view: ViewState
  update: (partial: Partial<ViewState>) => void
  edit: (next: Manuscript, label: string, selection:Partial<ViewState>, typing?:boolean) => void
  sidebar: boolean
  toggleSidebar: () => void
  onComment: () => void
  onThread: (id: string) => void
  status: (message: string) => void
  selectedThread?: string
  onPage: (page: number, count: number) => void
  original: () => void
  onZoom: (value: number) => void
  build?: CompilationCache
  hidePdf?:boolean
  preview?: () => void
  compile: (path?:string,auto?:boolean) => void
}
export interface WriterHandle {
  go: (from: number, to: number,path?:string) => void
  openLine:(path:string,line:number)=>void
  find: () => void
  format: (type: 'textbf'|'textit'|'underline') => void
  openFormula: () => void
  target: () => {from: number; to: number;path?:string}|undefined
}
const modes = [['paper','排版',BookOpen], ['split','并排',Columns2], ['code','源码', CodeXml]] as const
const headings: Record<string,string> = {paragraph: '正文', section: '一级标题', subsection: '二级标题', subsubsection: '三级标题'}
const labels: Record<string,string> = {...headings, title: '文稿标题', author: '作者', abstract: '摘要', date: '日期', caption: '图题', item: '列表', equation: '公式', raw: '源码块', frame: '帧标题',table:'表格',image:'图片'}

function editableRange(line:Line,from:number,to:number) {
  if (line.kind==='image'||line.kind==='raw'||from<line.from||to>line.to) return false
  return line.kind!=='table'||line.table?.rows.some(row=>row.cells.some(cell=>!cell.readonly&&cell.from<=from&&cell.to>=to))
}

export function Writer({ref, body, project, view, update, edit, sidebar, toggleSidebar, onComment, onThread, status,
  selectedThread, onPage, original, onZoom, build, hidePdf, preview, compile}: Props) {
  const projection=useMemo(()=>projectionFor(body),[body])
  const source=projection?.source??body.source
  const {lines, outline, slides, equations} = useMemo(() => projection?projectStructure(body,projection):structure(source), [body,projection,source])
  const [page, setPage] = useState<'outline'|'files'|'search'>(projection?'files':'outline')
  const [revision,refresh]=useState(0)
  const [proof,setProof]=useState<string>()
  const result=projection&&build?.body===body&&build.result.pdf&&build.result.ok?build.result:undefined
  const previousBuild=useRef(result?.buildId)
  useLayoutEffect(()=>{
    if (result&&result.buildId!==previousBuild.current) {
      setProof(result.buildId)
      if (view.mode==='code') update({mode:'split'})
    }
    previousBuild.current=result?.buildId
  },[result])
  const showProof=!!result&&proof===result.buildId&&view.mode!=='code'
  const [current, setCurrent] = useState(0)
  const [formula, setFormula] = useState<FormulaTarget>()
  const [numbering, setNumbering] = useState(false)
  const container = useRef<HTMLDivElement>(null), editor = useRef<CodeHandle>(null)
  const {mode} = view
  const entry=body.tex?.entry??'main.tex'
  const path=projection&&view.texPath&&manuscriptText(body,view.texPath)!==undefined?view.texPath:entry
  const local=manuscriptText(body,path)??body.source
  const localFrom=Math.min(local.length,projection?path===view.texPath?view.texFrom??0:0:view.from)
  const localTo=Math.min(local.length,projection?path===view.texPath?view.texTo??localFrom:0:view.to)
  const mapped=projection&&visibleRange(projection,{path,from:localFrom,to:localTo},view.from)
  const from = Math.min(mapped?.from??view.from, source.length), to = Math.min(mapped?.to??view.to, source.length)
  const pos=useMemo(()=>positionAt(local,localFrom),[local,localFrom])
  const threads=useMemo(()=>projection?paperThreads(projection,entry,project.comments):project.comments,[project.comments,projection,entry])
  const lineAt = (pos: number) => lines.find(line => line.start <= pos && pos < line.end) ?? lines.find(line => line.end === pos)
  const detached=!!projection&&!mapped&&!!view.texPath&&mode!=='paper'
  const active = detached?undefined:lineAt(from) ?? lines[current] ?? lines[0]
  function target() {
    if (showProof) return
    if (projection && localFrom!==localTo) return {path,from:localFrom,to:localTo}
    if (detached) return
    const range=from!==to||!active?{from,to}:{from:active.from,to:active.to}
    return projection?projection.locate(range.from,range.to):range
  }
  const newline = lineBreak(local)
  const auto = useMemo(() => {
    if (!formula) return ''
    if (formula.entry) return formula.entry.autoNumber
    if (!formula.convert && formula.insert !== 'paragraph') return ''
    const a = formula.convert?.start ?? formula.from, b = formula.convert?.end ?? formula.to
    const preview = source.slice(0,a) + '\n\\begin{equation}x\\end{equation}\n' + source.slice(b)
    return structure(preview).equations.entries.find(e => e.start === a+1)?.autoNumber ?? ''
  },[source,formula])
  const jump = useRef<{a: number; b: number; focus: 'code'|'paper'|'none'} | undefined>(undefined)
  const codeJump=useRef<(FileRange & {focus?:boolean})|undefined>(undefined)
  const positions=useRef(new Map<string,FileRange>())
  const lastProjection=useRef(projection)
  function syncCode(r:FileRange,focus=false) {
    positions.current.set(r.path,r)
    codeJump.current={...r,focus}
    return fileSelection(r)
  }

  function select(a: number, b: number, area: 'code'|'paper') {
    if (projection && area==='code') {
      const r={path,from:a,to:b}
      positions.current.set(path,r)
      const match=visibleRange(projection,r,from)
      update({...fileSelection(r),...match})
      if (!match) return
      a=match.from;b=match.to
    } else {
      const r=projection?.locate(a,b)
      if (a === from && b === to && !detached && (!projection||r?.path===path&&r.from===localFrom&&r.to===localTo)) return
      update({from:a,to:b,...(r?syncCode(r):projection?{texPath:path,texFrom:localFrom,texTo:localFrom}:{})})
    }
    const line = lineAt(a)
    if (line) {
      setCurrent(line.index)
      if (mode === 'split' && area === 'code') reveal(line, false)
    }
    if (!projection&&mode === 'split' && area === 'paper') editor.current?.go(a, b)
  }
  function reveal(line: Line, force: boolean) {
    const el = container.current?.querySelector<HTMLElement>(`[data-block="${line.index}"]`)
    if (!el || !container.current) return
    const viewport = container.current.getBoundingClientRect(), block = el.getBoundingClientRect()
    if (force || block.top < viewport.top || block.bottom > viewport.bottom) {
      if (!slides.length&&line.index===0) container.current.scrollTop=0
      else container.current.scrollTop+=block.top-viewport.top-Math.min(80,viewport.height*.18)
    }
    if (force) el.animate([{backgroundColor: '#cde9dd'}, {backgroundColor: 'transparent'}], 1100)
  }
  function go(a: number, b: number, code = false, nextMode = mode, keepFocus = false) {
    if (code && nextMode === 'paper') nextMode = projection||window.innerWidth >= 1150 ? 'split' : 'code'
    setProof(undefined)
    jump.current = {a, b, focus: !keepFocus && (code || nextMode === 'code') ? 'code' : 'none'}
    const r=projection&&fileForBlock(projection,a,b)
    update({from: a, to: b, mode: nextMode,...(r&&syncCode(r,jump.current.focus==='code'))})
  }
  function setMode(next: Mode) {
    if (mode===next&&!showProof) return
    if (projection&&(detached||!view.texPath)) {
      setProof(undefined)
      const r={path,from:localFrom,to:localTo}
      if(next==='paper'&&detached) {
        const line=lines[current]??lines[0]
        if (line) return go(line.from,line.from,false,next)
      }
      update({mode:next,...syncCode(r,next==='code')});return
    }
    go(from, to, false, next)
  }
  function openFile(name:string,requested?:FileRange,paper=false) {
    if (!projection) return
    const text=manuscriptText(body,name)
    if(text===undefined) return status('该文件已从工程移除。')
    const saved=requested??positions.current.get(name)
    const r=saved&&saved.to<=text.length?saved:{path:name,from:0,to:0}
    const match=visibleRange(projection,r,from)
    setProof(undefined)
    const next=paper&&match?(mode==='code'?'split':mode):mode==='paper'?'split':mode
    const block=match&&lineAt(match.from)
    if (block&&match) jump.current={a:match.from,b:match.to,focus:paper?'paper':'code'}
    else if (!requested && !saved && name!==entry) {
      const first=lines.find(l=>projection.locate(l.from)?.path===name)
      if (first) jump.current={a:first.from,b:first.from,focus:'code'}
    }
    update({mode:next,...match,...syncCode(r,!paper||!match)})
    if (window.innerWidth<=760&&sidebar) toggleSidebar()
  }
  function openLine(name:string,n:number) {
    if (!projection) return
    const dest=visibleLine(projection,body,name,n)
    if (!dest) return status('找不到该行，请重新编译后定位。')
    if (dest.paper) {
      const {from:a,to:b}=dest.paper
      const line=lines.find(l=>l.to>=a&&l.from<=b&&l.kind!=='raw'&&l.kind!=='image'&&l.kind!=='equation')
      if (line) {
        const at=Math.max(line.from,a),r=fileForBlock(projection,at,Math.min(b,line.to))
        if (r) return openFile(r.path,{...r,to:r.from},true)
      }
    }
    openFile(name,dest.file);status('这行由命令或样式生成，已定位到对应源码。')
  }
  function inspect(line: Line) {go(line.start, line.end, true)}
  useLayoutEffect(() => {
    const restored=projection&&projection!==lastProjection.current
    lastProjection.current=projection
    const file=codeJump.current
    codeJump.current=undefined
    if (file&&file.path===path) editor.current?.go(file.from,file.to,file.focus)
    const req = jump.current
    if (restored&&!file&&!req) {
      positions.current.set(path,{path,from:localFrom,to:localTo})
      editor.current?.go(localFrom,localTo)
      const line=mapped&&lineAt(from)
      if (line) reveal(line,false)
    }
    if (!req) return
    jump.current = undefined
    const {a, b, focus} = req
    const line = lineAt(a)
    if (line) {
      reveal(line, focus === 'none')
      setCurrent(line.index)
    }
    if (!projection) editor.current?.go(a, b, focus === 'code')
    if (focus !== 'paper' || !container.current) return
    const runs = [...container.current.querySelectorAll<HTMLElement>('[data-run]')]
    const run = runs.find(node => +node.dataset.run! <= a && a <= +node.dataset.end!) ?? (line&&runs.find(node=>+node.dataset.run!>=line.from&&+node.dataset.run!<=line.to))
    if (run) {
      run.focus({preventScroll: true})
      const offset = runText(source.slice(+run.dataset.run!, a)).length
      const node = run.firstChild ?? run
      window.getSelection()?.collapse(node, node === run ? 0 : Math.min(offset, node.textContent!.length))
      if (line) reveal(line, false)
    }
  })
  useLayoutEffect(() => {
    if ((view.from||localFrom) && !jump.current) {
      const line = lineAt(from)
      if (line) reveal(line, true)
      editor.current?.go(localFrom,localTo)
    }
  }, [])
  function changeSource(text:string,a:number,b:number) {
    if (!projection) return edit({...body,source:text},'编辑源码',{from:a,to:b},true)
    const next=editFile(body,path,text),nextProjection=projectionFor(next)!
    lastProjection.current=nextProjection
    const r={path,from:a,to:b}
    const match=visibleRange(nextProjection,r,from)
    positions.current.set(path,r)
    if(match&&mode==='split') jump.current={a:match.from,b:match.to,focus:'code'}
    setProof(undefined)
    edit(next,`编辑源码 · ${path}`,{...fileSelection(r),...match},true)
  }
  function patch(a: number, b: number, value: string, label: string, caret = a + value.length,bulk=false) {
    if (a < 0 || a > b || b > source.length) return
    if (source.slice(a,b)===value) return
    setProof(undefined)
    if (label !== '编辑文字' || !value || value === emptyRun) jump.current = {a: caret, b: caret, focus: mode === 'code' ? 'code' : 'paper'}
    if (!projection) return edit({...body,source:source.slice(0,a)+value+source.slice(b)},label,{from:caret,to:caret},label==='编辑文字')
    try {
      const change=writePaper(body,projection,{from:a,to:b,value},caret,bulk)
      lastProjection.current=projectionFor(change.body)
      if (jump.current) jump.current={...jump.current,a:change.selection.from,b:change.selection.to}
      const {texPath:file,texFrom:pos}=change.selection
      if (file&&pos!==undefined) syncCode({path:file,from:pos,to:pos},mode==='code')
      edit(change.body,`${label} · ${file??path}`,change.selection,label==='编辑文字')
    } catch(error) {
      jump.current=undefined
      if (label==='编辑文字') refresh(r=>r+1)
      status((error as Error).message)
    }
  }
  const actions: PaperActions = {
    patch, select: (a, b) => select(a, b, 'paper'), inspect,
    equation: (a, b) => {
      const line = lineAt(a)
      if (!line) return
      if (line.kind === 'equation' && !line.equation?.editable) return inspect(line)
      setFormula(locateFormula(line,a,b))
    },
    reference: (label,line) => {
      const dest = equations.entries.find(e => e.label === label)
      if (!dest || equations.refs.get(label) === '??') return inspect(line)
      go(dest.from, dest.to)
    },
    enter(line, a, b) {
      if ((line.kind === 'paragraph' && line.start === line.from) || line.kind === 'item') {
        const separator = line.kind === 'item' ? `${newline}\\item ` : newline.repeat(2)
        const suffix = b === line.to ? emptyRun : ''
        const prefix = a === line.from ? emptyRun : ''
        patch(a, b, prefix + separator + suffix, '新建段落', a + prefix.length + separator.length)
      } else if (line.kind.endsWith('section') || line.kind === 'abstract' || line.kind === 'frame') {
        patch(line.end, line.end, newline.repeat(2) + emptyRun, '新建段落', line.end + newline.length * 2)
      } else actions.move(line, 1, false)
    },
    move(line, delta, merge) {
      const dest = lines[line.index + delta]
      if (!dest) return
      const left = delta === -1 ? dest : line, right = delta === -1 ? line : dest
      if (merge && left.kind === 'paragraph' && right.kind === 'paragraph' && !source.slice(left.to, right.from).trim()) {
        patch(left.text === emptyRun ? left.from : left.to, right.text === emptyRun && left.text !== emptyRun ? right.to : right.from, '', '合并段落')
      } else {
        const pos = delta === -1 ? dest.to : dest.from
        jump.current = {a: pos, b: pos, focus: 'paper'}
        const r=projection?.locate(pos)
        update({from: pos, to: pos,...(r&&syncCode(r))})
      }
    },
  }
  function openFormula() {
    if (detached||showProof) return status('请在编辑视图中点选正文或公式。')
    const line = lineAt(from) ?? (from === 0 && !to && mode !== 'code' ? lines.find(l => l.text === emptyRun) : undefined)
    if (line?.kind === 'equation' && to <= line.end) return actions.equation(line.from, line.to)
    if (line?.text === emptyRun) return setFormula({from: line.from, to: line.to, value: '', insert: line.kind === 'paragraph' ? 'paragraph' : 'inline'})
    if (!line || !editableRange(line,from,to)) return status('请先将光标放在一段可编辑的文字中。')
    const a = from - line.from, b = to - line.from
    for (const math of inlineFormulas(line.text)) {
      if (a >= math.end || b <= math.start) continue
      if (a >= math.start && b <= math.end) return actions.equation(line.from + math.from, line.from + math.to)
      return status('选区跨过了公式边界，请单独选择公式或文字。')
    }
    let standalone = line.kind === 'paragraph'
    const tokens = tokenize(line.text)
    for (const token of tokens) {
      if (token.value !== '{' || token.close === undefined) continue
      const inside = (offset: number) => token.end <= offset && offset <= tokens[token.close!].start
      if (inside(a) !== inside(b)) return status('选区跨过了格式边界，请在同一段文字内插入公式。')
      if (inside(a)) standalone = false
    }
    setFormula({from, to, value: source.slice(from, to), insert: standalone ? 'paragraph' : 'inline'})
  }
  function applyFormula(tex: string, display: boolean, spec:EquationSpec) {
    if (!formula) return
    const {next,caret} = formulaChange(source,lineAt(formula.from)!,formula,tex,display,spec)
    setFormula(undefined)
    patch(0,source.length,next,formula.insert ? '插入公式' : '编辑公式',caret,true)
  }
  function updateNumbering(next:string) {
    if (next === source) return
    const line = lineAt(from), updated = line && structure(next).lines[line.index]
    const caret = updated && line ? Math.max(updated.from, Math.min(updated.to,updated.from+from-line.from)) : Math.min(next.length,from)
    patch(0,source.length,next,'调整公式编号',caret,true)
  }
  function numberAll() {
    updateNumbering(numberUnnumbered(source,equations.entries))
  }
  function canReference() {
    const line = lineAt(from)
    if (!line || from !== to || !['paragraph','item','abstract','caption'].includes(line.kind) || from < line.from || from > line.to) return false
    if (line.text === emptyRun) return true
    const at = from-line.from, tokens = tokenize(line.text)
    return !tokens.some((t,i) => {
      if (at <= t.start) return false
      if (t.value === '$' || t.value === '\\(') return t.close === undefined || at < tokens[t.close].end
      if (/^\\(?:eqref|ref)$/.test(t.value)) return at < (tokens[tokens[i+1]?.close ?? i]?.end ?? t.end)
      return t.value.startsWith('\\') && at < t.end
    })
  }
  function format(cmd: 'textbf'|'textit'|'underline') {
    if (showProof) return status('请先回到编辑视图。')
    if (from === to) return status('请先选择要设置格式的文字。')
    if (!active || !editableRange(active,from,to) || active.kind==='equation') return status('请选择同一段落或单元格中的文字。')
    const text = source.slice(from, to), prefix = `\\${cmd}{`
    if (/[{}$]/.test(text)) return status('选区包含公式或嵌套命令，请在源码中编辑。')
    if (source.slice(from - prefix.length, from) === prefix && source[to] === '}') patch(from - prefix.length, to + 1, text, '清除格式')
    else patch(from, to, `${prefix}${text}}`, '设置格式', from + prefix.length + text.length)
  }
  function setHeading(kind: string) {
    if (!active || !(active.kind in headings) || kind === active.kind) return
    const text = kind === 'paragraph' ? active.text : `\\${kind}{${active.text}}`
    patch(active.start, active.end, text, '更改段落样式', active.start + (kind === 'paragraph' ? 0 : kind.length + 2))
  }
  useImperativeHandle(ref, () => ({go:(a,b,name)=>{
    if (!projection) return go(a,b)
    const r={path:name??entry,from:a,to:b},match=visibleRange(projection,r,from)
    if (match) go(match.from,match.to)
    else openFile(r.path,r)
  },openLine,format, openFormula, target, find: () => {if (!sidebar) toggleSidebar(); setPage('search')}}))
  function proofView() {
    if (!result) return compile(path,true)
    if (showProof) return setMode(mode)
    if (mode==='code') update({mode:'split'})
    setProof(result.buildId)
  }
  const split=Math.min(74,Math.max(26,view.split??44))
  return <div className="writer">
    {sidebar && <Nav project={project} source={source} lines={lines} outline={outline} current={current} page={page} setPage={setPage}
      path={path} paths={projection?.paths} openFile={openFile} manage={()=>compile(path)}
      go={(a,b,code) => go(a,b,code,mode,page === 'search')} replace={(a,b,v) => patch(a,b,v,'替换文字')} original={original}/>}
    <div className="writer-main">
      <div className="format-bar" role="toolbar" aria-label="文稿工具">
        <IconButton icon={PanelLeft} label={sidebar ? '收起导航' : '展开导航'} onClick={toggleSidebar}/>
        <div className="bar-divider" />
        <label className="format-select" title="段落样式"><select aria-label="段落样式" value={active?.kind ?? 'paragraph'} disabled={showProof||!active || !(active.kind in headings)} onChange={e => setHeading(e.target.value)}>
          {Object.entries(headings).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
          {active && !(active.kind in headings) && <option value={active.kind}>{labels[active.kind]}</option>}
        </select><ChevronDown size={13}/></label>
        <div className="bar-divider" />
        <div className="type-tools" inert={showProof} onMouseDown={e => e.preventDefault()}>
          <IconButton icon={Bold} label="加粗 (Ctrl+B)" onClick={() => format('textbf')}/>
          <IconButton icon={Italic} label="斜体 (Ctrl+I)" onClick={() => format('textit')}/>
          <IconButton icon={Underline} label="下划线 (Ctrl+U)" onClick={() => format('underline')}/>
          <div className="bar-divider"/>
          <IconButton icon={Sigma} className="insert-formula" label="插入公式" title="插入公式 (Alt+=)" aria-keyshortcuts="Alt+=" onClick={openFormula}><span>公式</span></IconButton>
          <IconButton icon={Hash} className="insert-formula" label="公式编号与引用" onClick={() => setNumbering(true)}><span>编号</span></IconButton>
          <IconButton icon={MessageSquarePlus} label="添加批注 (Ctrl+Alt+M)" onClick={onComment}/>
          <IconButton icon={FileCode2} label="定位到源码" onClick={() => active && inspect(active)}/>
        </div>
        <div className="mode-switch">
          {modes.map(([k,t,Icon]) => {
            const label=k==='paper'&&(projection||preview)?'编辑':t
            return <button key={k} aria-label={label} title={label} aria-pressed={mode === k&&!showProof} onClick={() => setMode(k)}><Icon size={15}/><span>{label}</span></button>
          })}
          {projection&&<button aria-pressed={showProof} aria-label="编译稿" title={result?'查看实际编译稿，点击正文回到编辑':'编译整个工程并核对排版'} onClick={proofView}><ScanEye size={15}/><span>编译稿</span></button>}
          {preview&&<button className="word-final" onClick={preview} title="用 Microsoft Word 预览导出副本" aria-label="Word 排版预览"><BookOpen size={15}/><span>Word 预览</span></button>}
        </div>
      </div>
      {projection&&<ProjectBar path={path} entry={entry} line={pos.line} open={()=>openFile(path,{path,from:localFrom,to:localTo})}
        fresh={!!result} proof={showProof} changed={!!build&&!result} issues={projection.issues} manage={()=>compile(path)}
        show={proofView} mode={mode} detached={detached} main={()=>openFile(entry)}/>}
      <div className={`surfaces mode-${mode}`} style={{'--source-share':`${split}%`} as CSSProperties}>
        {mode !== 'paper' && <CodeEditor key={path} ref={editor} source={local} zoom={mode === 'code' ? view.zoom : 1} onChange={changeSource} onSelect={(a,b) => select(a,b,'code')}/>}
        {mode==='split'&&<SplitHandle value={split} set={split=>update({split})}/>}
        {mode !== 'code' && (showProof?<Suspense fallback={<p>正在加载编译稿…</p>}>{!hidePdf&&<ProjectView key={result.buildId} result={result} cursor={{file:path,...pos}} edit={openLine} back={()=>setMode(mode)}/>}</Suspense>:<Paper key={revision} source={source} lines={lines} slides={slides} zoom={view.zoom} root={container} actions={actions} images={wordImages(project)}
          onPage={(p, n, i) => {setCurrent(i); onPage(p, n)}} onZoom={onZoom} threads={threads} onThread={onThread} selectedThread={selectedThread}/>)}
      </div>
    </div>
    {formula && <FormulaDialog initial={formula.value} insert={formula.insert} entry={formula.entry} auto={auto} suggested={nextLabel(source)} macros={lines[0]?.project?.macros}
      standalone={!!formula.convert || formula.insert === 'paragraph'} close={() => setFormula(undefined)} apply={applyFormula}/>}
    {numbering && <NumberingDialog source={source} index={equations} close={() => setNumbering(false)} canReference={canReference()}
      open={(e,modify) => {setNumbering(false); if (modify) actions.equation(e.from,e.to); else go(e.from,e.to)}}
      changeScope={scope => updateNumbering(setEquationScope(source,scope))} numberAll={numberAll}
      reference={(entry,wrapped) => {
        const {next,caret} = addReference(source,lineAt(from)!,from,entry,nextLabel(source),wrapped)
        setNumbering(false); patch(0,source.length,next,'插入公式引用',caret,true)
      }}/>}
  </div>
}
