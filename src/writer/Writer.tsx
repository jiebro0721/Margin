import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react'
import { Bold, BookOpen, ChevronDown, CodeXml, Columns2, FileCode2, Italic, MessageSquarePlus, PanelLeft, PenLine, Sigma, Underline } from 'lucide-react'
import type { Project } from '../core/project.ts'
import type { Mode, ViewState } from '../core/workspace.ts'
import { Dialog, IconButton } from '../ui.tsx'
import { CodeEditor, type CodeHandle } from './CodeEditor.tsx'
import { MathDisplay, type PaperActions } from './Editable.tsx'
import { Paper } from './Paper.tsx'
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
}
export interface WriterHandle {
  go: (from: number, to: number) => void
  find: () => void
  format: (type: 'textbf'|'textit'|'underline') => void
  target: () => {from: number; to: number}
}
const modes = [['paper','排版',BookOpen], ['split','并排',Columns2], ['code','源码', CodeXml]] as const
const headings: Record<string,string> = {paragraph: '正文', section: '一级标题', subsection: '二级标题', subsubsection: '三级标题'}
const labels: Record<string,string> = {...headings, title: '文稿标题', author: '作者', abstract: '摘要', date: '日期', caption: '图题', item: '列表', equation: '公式', raw: '源码块', frame: '帧标题'}

export function Writer({ref, source, project, view, update, edit, sidebar, toggleSidebar, onComment, onThread, status,
  selectedThread, onPage, original, onZoom}: Props) {
  const {lines, outline, slides} = useMemo(() => structure(source), [source])
  const [page, setPage] = useState<'outline'|'files'|'search'>('outline')
  const [current, setCurrent] = useState(0)
  const [formula, setFormula] = useState<{from: number; to: number; value: string; insert?: boolean}>()
  const container = useRef<HTMLDivElement>(null), editor = useRef<CodeHandle>(null)
  const {mode} = view
  const from = Math.min(view.from, source.length), to = Math.min(view.to, source.length)
  const lineAt = (pos: number) => lines.find(line => line.start <= pos && pos <= line.end)
  const active = lineAt(from) ?? lines[current] ?? lines[0]
  const target = () => from !== to || !active ? {from, to} : {from: active.from, to: active.to}
  const newline = lineBreak(source)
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
    equation: (a, b) => setFormula({from: a, to: b, value: source.slice(a, b)}),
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
  function format(cmd: 'textbf'|'textit'|'underline') {
    if (from === to) return status('请先选择要设置格式的文字。')
    if (!active || from < active.from || to > active.to || ['raw', 'equation'].includes(active.kind)) return status('请在同一个文本段落中选择。')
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
  useImperativeHandle(ref, () => ({go, format, target, find: () => {if (!sidebar) toggleSidebar(); setPage('search')}}))
  return <div className="writer">
    {sidebar && <Nav project={project} source={source} lines={lines} outline={outline} current={current} page={page} setPage={setPage}
      go={(a,b,code) => go(a,b,code,mode,page === 'search')} replace={(a,b,v) => patch(a,b,v,'替换文字')} original={original}/>}
    <div className="writer-main">
      <div className="format-bar" role="toolbar" aria-label="文稿工具">
        <IconButton icon={PanelLeft} label={sidebar ? '收起导航' : '展开导航'} onClick={toggleSidebar}/>
        <div className="bar-divider" />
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
          <IconButton icon={Sigma} label="插入公式" onClick={() => {
            if (active?.kind === 'equation') return actions.equation(active.from, active.to)
            const line = lineAt(from)
            if (!line || from < line.from || to > line.to || line.kind === 'raw') return status('请先将光标放在一段可编辑的文字中。')
            setFormula({from, to: line.text === emptyRun ? line.to : to, value: source.slice(from, to), insert: true})
          }}/>
          <IconButton icon={MessageSquarePlus} label="添加批注 (Ctrl+Alt+M)" onClick={onComment}/>
          <IconButton icon={FileCode2} label="定位到源码" onClick={() => active && inspect(active)}/>
        </div>
        <div className="mode-switch">
          {modes.map(([k,t,Icon]) => <button key={k} aria-label={t} title={t} aria-pressed={mode === k} onClick={() => setMode(k)}><Icon size={15}/><span>{t}</span></button>)}
        </div>
      </div>
      <div className={`surfaces mode-${mode}`}>
        {mode !== 'paper' && <CodeEditor ref={editor} source={source} zoom={mode === 'code' ? view.zoom : 1} onChange={(s,a,b) => edit(s,'编辑源码',a,b)} onSelect={(a,b) => select(a,b,'code')}/>}
        {mode !== 'code' && <Paper source={source} lines={lines} slides={slides} zoom={view.zoom} root={container} actions={actions}
          onPage={(p, n, i) => {setCurrent(i); onPage(p, n)}} onZoom={onZoom} threads={project.comments} onThread={onThread} selectedThread={selectedThread}/>}
      </div>
    </div>
    {formula && <Dialog title={formula.insert ? '插入行内公式' : '编辑公式'} close={() => setFormula(undefined)}>
      <textarea data-autofocus aria-label="公式源码" className="formula-input" rows={4} placeholder="例如：E = mc^2" value={formula.value} onChange={e => setFormula({...formula, value: e.target.value})}/>
      <div className="formula-preview"><MathDisplay tex={formula.value}/></div>
      <div className="dialog-actions"><button className="secondary" onClick={() => setFormula(undefined)}>取消</button>
        <button className="primary" disabled={!formula.value.trim()} onClick={() => {
          patch(formula.from, formula.to, formula.insert ? `$${formula.value}$` : formula.value, '编辑公式')
          setFormula(undefined)
        }}><PenLine size={15}/>应用</button></div>
    </Dialog>}
  </div>
}
