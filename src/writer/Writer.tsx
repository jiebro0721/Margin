import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref, type ReactNode } from 'react'
import { Bold, BookOpen, ChevronDown, CodeXml, Columns2, FileCode2, Hash, Italic, MessageSquarePlus, PanelLeft, Sigma, Underline } from 'lucide-react'
import { numberUnnumbered, setEquationScope, type EquationSpec } from '../core/equations.ts'
import type { Project } from '../core/project.ts'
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

interface Props {
  ref: Ref<WriterHandle>
  source: string
  project: Project
  view: ViewState
  update: (partial: Partial<ViewState>) => void
  edit: (next: string, label: string, from: number, to: number) => void
  sidebar: boolean
  toggleSidebar: () => void
  onComment: () => void
  onThread: (id: string) => void
  status: (message: string) => void
  selectedThread?: string
  onPage: (page: number, count: number) => void
  original: () => void
  onZoom: (value: number) => void
  output?: ReactNode
  preview?: () => void
  compile?: (path?:string) => void
}
export interface WriterHandle {
  go: (from: number, to: number) => void
  find: () => void
  format: (type: 'textbf'|'textit'|'underline') => void
  openFormula: () => void
  target: () => {from: number; to: number}
}
const modes = [['paper','排版',BookOpen], ['split','并排',Columns2], ['code','源码', CodeXml]] as const
const headings: Record<string,string> = {paragraph: '正文', section: '一级标题', subsection: '二级标题', subsubsection: '三级标题'}
const labels: Record<string,string> = {...headings, title: '文稿标题', author: '作者', abstract: '摘要', date: '日期', caption: '图题', item: '列表', equation: '公式', raw: '源码块', frame: '帧标题',table:'表格',image:'图片'}

function editableRange(line:Line,from:number,to:number) {
  if (line.kind==='image'||line.kind==='raw'||from<line.from||to>line.to) return false
  return line.kind!=='table'||line.table?.rows.some(row=>row.cells.some(cell=>!cell.readonly&&cell.from<=from&&cell.to>=to))
}

export function Writer({ref, source, project, view, update, edit, sidebar, toggleSidebar, onComment, onThread, status,
  selectedThread, onPage, original, onZoom, output, preview, compile}: Props) {
  const {lines, outline, slides, equations} = useMemo(() => structure(source), [source])
  const [page, setPage] = useState<'outline'|'files'|'search'>(output?'files':'outline')
  const [current, setCurrent] = useState(0)
  const [formula, setFormula] = useState<FormulaTarget>()
  const [numbering, setNumbering] = useState(false)
  const container = useRef<HTMLDivElement>(null), editor = useRef<CodeHandle>(null)
  const {mode} = view
  const from = Math.min(view.from, source.length), to = Math.min(view.to, source.length)
  const lineAt = (pos: number) => lines.find(line => line.start <= pos && pos < line.end) ?? lines.find(line => line.end === pos)
  const active = lineAt(from) ?? lines[current] ?? lines[0]
  const target = () => from !== to || !active ? {from, to} : {from: active.from, to: active.to}
  const newline = lineBreak(source)
  const auto = useMemo(() => {
    if (!formula) return ''
    if (formula.entry) return formula.entry.autoNumber
    if (!formula.convert && formula.insert !== 'paragraph') return ''
    const a = formula.convert?.start ?? formula.from, b = formula.convert?.end ?? formula.to
    const preview = source.slice(0,a) + '\n\\begin{equation}x\\end{equation}\n' + source.slice(b)
    return structure(preview).equations.entries.find(e => e.start === a+1)?.autoNumber ?? ''
  },[source,formula])
  const jump = useRef<{a: number; b: number; focus: 'code'|'paper'|'none'} | undefined>(undefined)

  function select(a: number, b: number, area: 'code'|'paper') {
    if (a === from && b === to) return
    update({from: a, to: b})
    const line = lineAt(a)
    if (line) {
      setCurrent(line.index)
      if (mode === 'split' && area === 'code') reveal(line, false)
    }
    if (mode === 'split' && area === 'paper') editor.current?.go(a, b)
  }
  function reveal(line: Line, force: boolean) {
    const el = container.current?.querySelector<HTMLElement>(`[data-block="${line.index}"]`)
    if (!el || !container.current) return
    const viewport = container.current.getBoundingClientRect(), block = el.getBoundingClientRect()
    if (force || block.top < viewport.top || block.bottom > viewport.bottom) {
      if (line.index < 4 && !slides.length) container.current.scrollTop = 0
      else el.scrollIntoView({block: force ? 'start' : 'nearest'})
    }
    if (force) el.animate([{backgroundColor: '#cde9dd'}, {backgroundColor: 'transparent'}], 1100)
  }
  function go(a: number, b: number, code = false, nextMode = mode, keepFocus = false) {
    if (code && nextMode === 'paper') nextMode = window.innerWidth >= 1150 ? 'split' : 'code'
    jump.current = {a, b, focus: !keepFocus && (code || nextMode === 'code') ? 'code' : 'none'}
    update({from: a, to: b, mode: nextMode})
  }
  function setMode(next: Mode) {if (mode !== next) go(from, to, false, next)}
  function inspect(line: Line) {go(line.start, line.end, true)}
  useLayoutEffect(() => {
    const req = jump.current
    if (!req) return
    jump.current = undefined
    const {a, b, focus} = req
    const line = lineAt(a)
    if (line) {
      if (focus !== 'paper') reveal(line, focus === 'none')
      setCurrent(line.index)
    }
    editor.current?.go(a, b, focus === 'code')
    if (focus !== 'paper' || !container.current) return
    const runs = [...container.current.querySelectorAll<HTMLElement>('[data-run]')]
    const run = runs.find(node => +node.dataset.run! <= a && a <= +node.dataset.end!)
    if (run) {
      run.focus({preventScroll: true})
      const offset = runText(source.slice(+run.dataset.run!, a)).length
      const node = run.firstChild ?? run
      window.getSelection()?.collapse(node, node === run ? 0 : Math.min(offset, node.textContent!.length))
      if (line) reveal(line, false)
    }
  })
  useLayoutEffect(() => {
    if (view.from && !jump.current) {
      const line = lineAt(view.from)
      if (line) reveal(line, true)
      editor.current?.go(view.from, view.to)
    }
  }, [])
  function patch(a: number, b: number, value: string, label: string, caret = a + value.length) {
    if (a < 0 || a > b || b > source.length) return
    const next = source.slice(0, a) + value + source.slice(b)
    if (next === source) return
    if (label !== '编辑文字' || !value || value === emptyRun) jump.current = {a: caret, b: caret, focus: mode === 'code' ? 'code' : 'paper'}
    edit(next, label, caret, caret)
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
        update({from: pos, to: pos})
      }
    },
  }
  function openFormula() {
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
    patch(0,source.length,next,formula.insert ? '插入公式' : '编辑公式',caret)
  }
  function updateNumbering(next:string) {
    if (next === source) return
    const line = lineAt(from), updated = line && structure(next).lines[line.index]
    const caret = updated && line ? Math.max(updated.from, Math.min(updated.to,updated.from+from-line.from)) : Math.min(next.length,from)
    edit(next,'调整公式编号',caret,caret)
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
  useImperativeHandle(ref, () => ({go, format, openFormula, target, find: () => {if (!sidebar) toggleSidebar(); setPage('search')}}))
  return <div className="writer">
    {sidebar && <Nav project={project} source={source} lines={lines} outline={outline} current={current} page={page} setPage={setPage} openFile={compile}
      go={(a,b,code) => go(a,b,code||!!output,mode,page === 'search')} replace={(a,b,v) => patch(a,b,v,'替换文字')} original={original}/>}
    <div className="writer-main">
      <div className="format-bar" role="toolbar" aria-label="文稿工具">
        <IconButton icon={PanelLeft} label={sidebar ? '收起导航' : '展开导航'} onClick={toggleSidebar}/>
        <div className="bar-divider" />
        {output ? <button className="secondary" onClick={()=>compile?.()}><FileCode2 size={15}/>编辑工程文件</button> : <>
        <label className="format-select" title="段落样式"><select aria-label="段落样式" value={active?.kind ?? 'paragraph'} disabled={!active || !(active.kind in headings)} onChange={e => setHeading(e.target.value)}>
          {Object.entries(headings).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
          {active && !(active.kind in headings) && <option value={active.kind}>{labels[active.kind]}</option>}
        </select><ChevronDown size={13}/></label>
        <div className="bar-divider" />
        <div className="type-tools" onMouseDown={e => e.preventDefault()}>
          <IconButton icon={Bold} label="加粗 (Ctrl+B)" onClick={() => format('textbf')}/>
          <IconButton icon={Italic} label="斜体 (Ctrl+I)" onClick={() => format('textit')}/>
          <IconButton icon={Underline} label="下划线 (Ctrl+U)" onClick={() => format('underline')}/>
          <div className="bar-divider"/>
          <IconButton icon={Sigma} className="insert-formula" label="插入公式" title="插入公式 (Alt+=)" aria-keyshortcuts="Alt+=" onClick={openFormula}><span>公式</span></IconButton>
          <IconButton icon={Hash} className="insert-formula" label="公式编号与引用" onClick={() => setNumbering(true)}><span>编号</span></IconButton>
          <IconButton icon={MessageSquarePlus} label="添加批注 (Ctrl+Alt+M)" onClick={onComment}/>
          <IconButton icon={FileCode2} label="定位到源码" onClick={() => active && inspect(active)}/>
        </div>
        </>}
        <div className="mode-switch">
          {modes.map(([k,t,Icon]) => {
            const label=k==='paper'&&output?'工程':k==='paper'&&preview?'编辑':t
            return <button key={k} aria-label={label} title={label} aria-pressed={mode === k} onClick={() => setMode(k)}><Icon size={15}/><span>{label}</span></button>
          })}
          {preview&&<button className="word-final" onClick={preview} title="用 Microsoft Word 预览导出副本" aria-label="Word 排版预览"><BookOpen size={15}/><span>Word 预览</span></button>}
        </div>
      </div>
      <div className={`surfaces mode-${mode}`}>
        {mode !== 'paper' && <CodeEditor ref={editor} source={source} zoom={mode === 'code' ? view.zoom : 1} onChange={(s,a,b) => edit(s,'编辑源码',a,b)} onSelect={(a,b) => select(a,b,'code')}/>}
        {mode !== 'code' && (output??<Paper source={source} lines={lines} slides={slides} zoom={view.zoom} root={container} actions={actions} images={wordImages(project)}
          onPage={(p, n, i) => {setCurrent(i); onPage(p, n)}} onZoom={onZoom} threads={project.comments} onThread={onThread} selectedThread={selectedThread}/>)}
      </div>
    </div>
    {formula && <FormulaDialog initial={formula.value} insert={formula.insert} entry={formula.entry} auto={auto} suggested={nextLabel(source)}
      standalone={!!formula.convert || formula.insert === 'paragraph'} close={() => setFormula(undefined)} apply={applyFormula}/>}
    {numbering && <NumberingDialog source={source} index={equations} close={() => setNumbering(false)} canReference={canReference()}
      open={(e,modify) => {setNumbering(false); if (modify) actions.equation(e.from,e.to); else go(e.from,e.to)}}
      changeScope={scope => updateNumbering(setEquationScope(source,scope))} numberAll={numberAll}
      reference={(entry,wrapped) => {
        const {next,caret} = addReference(source,lineAt(from)!,from,entry,nextLabel(source),wrapped)
        setNumbering(false); patch(0,source.length,next,'插入公式引用',caret)
      }}/>}
  </div>
}
