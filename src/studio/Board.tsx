import { useMemo, useState } from 'react'
import { ArrowUpRight, BarChart3, BookOpen, CheckSquare, ChevronRight, ListTree, MessageSquareText, Plus, ScanSearch, ScrollText, Timer, Trash2 } from 'lucide-react'
import type { Deck } from '../core/model.ts'
import type { Project } from '../core/project.ts'
import { SlideView } from '../deck/SlideView.tsx'
import { IconButton } from '../ui.tsx'
import { budget, checkSlides, manuscriptOutline, progress, sample, slideTitle, threadLocations } from './insights.ts'
import { panels, skills, type Recipe, type View } from './recipe.ts'
import { canRun, emptyData, readData, saveData, type Installation, type WorkData } from './store.ts'

export const icons = {
  outline: ListTree, 'thread-list': MessageSquareText, 'section-progress': BarChart3, evidence: ScrollText,
  'skill-list': BookOpen, checklist: CheckSquare, 'slide-check': ScanSearch, timing: Timer,
}
type Change = (data: WorkData) => boolean

function SlideOutline({deck}: {deck: Deck}) {
  const [selected, select] = useState(0)
  const slide = deck.slides[selected] ?? deck.slides[0]
  return <div className="st-slide-grid">
    <div className="st-pages">{deck.slides.map((s, i) => <button key={s.id} aria-pressed={slide === s} onClick={() => select(i)}>
      <span>{String(i + 1).padStart(2, '0')}</span>{slideTitle(s)}</button>)}</div>
    <div><div className="st-slide" style={{aspectRatio: `${deck.width}/${deck.height}`}}><SlideView deck={deck} slide={slide}/></div>
      <p className="st-muted">{slide.elements.length} 个对象 · {slide.notes || '还没有讲者备注'}</p></div>
  </div>
}

function Outline({project}: {project: Project}) {
  const {content} = project
  if (content.kind === 'deck') return <SlideOutline deck={content}/>
  return <div className="st-lines">{manuscriptOutline(content.source).map(section => <details key={section.start}>
    <summary>{section.title}</summary><p>{section.excerpt || '本节暂无可预览的正文。'}</p></details>)}</div>
}

function SlideChecks({deck}: {deck: Deck}) {
  const [only, filter] = useState(false)
  const pages = useMemo(() => checkSlides(deck), [deck])
  const shown = pages.filter(p => !only || p.overflow.length)
  return <>
    <div className="st-line"><b>{pages.length} 页 · {pages.filter(p => !p.notes).length} 页缺备注</b>
      <label><input type="checkbox" checked={only} onChange={e => filter(e.target.checked)}/>仅列可能溢出的文本框</label></div>
    <p className="st-muted">按框高、字号和文字宽度估算，请在演示软件中复核实际排版。</p>
    {!shown.length && <p className="st-empty">没有发现可能溢出的文本框。</p>}
    <div className="st-lines">{shown.map(p => <div key={p.id}>
      <b>第 {p.index + 1} 页 · {p.title}</b>
      {!only && <p className="st-muted">{p.notes ? '已有备注' : '暂无备注'} · {p.out ? `${p.out} 个对象越界` : '对象在画布内'}</p>}
      {p.overflow.map(el => <p key={el.id} className="st-warn">可能溢出 · {el.text?.slice(0, 120)}</p>)}
    </div>)}</div>
  </>
}

const duration = (s: number) => `${Math.floor(s / 60)} 分 ${s % 60} 秒`
function Timing({deck, data, change, minutes}: {deck: Deck; data: WorkData; change: Change; minutes: number}) {
  const {total, missing, over, seconds} = budget(deck, data, minutes)
  function set(id: string, raw: string) {
    const timings = data.timings.filter(row => row.id !== id)
    if (raw) timings.push({id, seconds: Math.min(86400, Math.max(0, Math.round(Number(raw))))})
    change({...data, timings})
  }
  return <>
    <div className="st-line"><b>合计 {duration(total)} / 预算 {minutes} 分钟</b>
      <span className={over ? 'st-warn' : 'st-muted'}>{over ? `超时 ${duration(over)}` : `剩余 ${duration(minutes * 60 - total)}`}</span></div>
    <progress value={Math.min(total, minutes * 60)} max={minutes * 60}/>
    {missing > 0 && <p className="st-muted">还有 {missing} 页尚未计时。</p>}
    <div className="st-lines">{deck.slides.map((slide, i) => <label className="st-line" key={slide.id}>
      <span>{i + 1} · {slideTitle(slide)}</span>
      <span className="st-inline"><input type="number" min={0} max={86400} placeholder="未填" aria-label={`第 ${i + 1} 页讲述秒数`}
        value={seconds.get(slide.id) ?? ''} onChange={e => set(slide.id, e.target.value)}/>秒</span></label>)}</div>
  </>
}

interface TableProps {data: WorkData; change: Change; owner: boolean}
function Records({kind, data, owner, change}: TableProps & {kind: 'evidence' | 'checklist'}) {
  const [text, setText] = useState(''), [source, setSource] = useState('')
  const list = data.records.filter(row => row.kind === kind)
  const noun = kind === 'checklist' ? '任务' : '证据'
  function patch(id: string, row?: Partial<WorkData['records'][number]>) {
    const records = row ? data.records.map(r => r.id === id ? {...r, ...row} : r) : data.records.filter(r => r.id !== id)
    change({...data, records})
  }
  return <>
    <div className="st-line"><b>{noun} · 完成 {list.filter(row => row.done).length} / {list.length}</b>{owner && <span className="st-muted">责任作者</span>}</div>
    <form className="st-add" onSubmit={e => {
      e.preventDefault()
      if (!text.trim()) return
      const saved = change({...data, records: [...data.records, {id: crypto.randomUUID(), kind, text: text.trim(), source: source.trim(), owner: '', done: false}]})
      if (saved) {setText(''); setSource('')}
    }}>
      <input aria-label={`新增${noun}`} maxLength={240} placeholder={kind === 'evidence' ? '待核查的问题' : '添加一项任务'} value={text} onChange={e => setText(e.target.value)}/>
      {kind === 'evidence' && <input aria-label="依据或来源" placeholder="依据或来源" maxLength={500} value={source} onChange={e => setSource(e.target.value)}/>}
      <button className="secondary" disabled={!text.trim()}><Plus size={15}/>添加</button>
    </form>
    <div className="st-lines">{list.map(row => <div key={row.id} className="st-inline">
      <input type="checkbox" aria-label={`完成${noun} ${row.text}`} checked={row.done} onChange={e => patch(row.id, {done: e.target.checked})}/>
      <div className="grow"><input className="st-cell" aria-label={`${noun}内容`} value={row.text} maxLength={240} onChange={e => patch(row.id, {text: e.target.value})}/>
        {kind === 'evidence' && <input className="st-cell st-muted" aria-label="证据来源" placeholder="补充依据或来源" value={row.source} maxLength={500} onChange={e => patch(row.id, {source: e.target.value})}/>}</div>
      {owner && <input className="st-owner" aria-label="责任作者" placeholder="未分配" value={row.owner} maxLength={48} onChange={e => patch(row.id, {owner: e.target.value})}/>}
      <IconButton label={`删除${noun}`} icon={Trash2} size={15} onClick={() => patch(row.id)}/>
    </div>)}</div>
  </>
}

function Threads({project, summary, data, change, owner}: TableProps & {project: Project; summary: boolean}) {
  const [open, setOpen] = useState(false)
  const locations = useMemo(() => threadLocations(project), [project])
  const {groups, rows, pending} = progress(locations, data)
  const visible = rows.filter(row => !open || !row.done)
  function patch(id: string, fields: {done?: boolean; owner?: string}) {
    const old = data.threads.find(row => row.id === id) ?? {id, owner: ''}
    change({...data, threads: [...data.threads.filter(row => row.id !== id), {...old, ...fields}]})
  }
  return <>
    <div className="st-line"><b>待处理 {pending} 项 · 已完成 {rows.length - pending} 项</b>
      <label><input type="checkbox" checked={open} onChange={e => setOpen(e.target.checked)}/>只看未完成</label></div>
    <p className="st-muted">初始状态跟随原批注。工作台内的标记仅用于此处统计，原批注保持不变。</p>
    {!visible.length && <p className="st-empty">{rows.length ? '所有批注都已处理。' : '还没有批注。可回到编辑器选中内容添加批注。'}</p>}
    {summary ? <div className="st-lines">{groups.filter(group => !open || group.pending).map(group => <div key={group.title}>
      <div className="st-line"><b>{group.title}</b><span>待处理 {group.pending} / {group.total}</span></div>
      <progress value={group.total - group.pending} max={group.total} aria-label={`${group.title}完成进度`}/>
    </div>)}</div> : <div className="st-lines">{visible.map(row => <div key={row.id} className="st-thread">
      <label><input type="checkbox" checked={row.done} onChange={e => patch(row.id, {done: e.target.checked})}/>{row.text}</label>
      {owner && <input className="st-owner" aria-label="责任作者" maxLength={48} placeholder="责任作者" value={row.owner} onChange={e => patch(row.id, {owner: e.target.value})}/>}
      <details><summary>{row.group} · {row.resolved ? '原批注已解决' : '原批注未解决'}</summary>
        <p>{row.quote || '无法确认原位置，请在编辑器中复核。'}</p>
        {data.threads.some(t => t.id === row.id && t.done !== undefined) && <button className="subtle-link" onClick={() => patch(row.id, {done: undefined})}>恢复跟随原批注</button>}
      </details>
    </div>)}</div>}
  </>
}

type Review = (skill?: string) => void
function SkillList({recipe, review}: {recipe: Recipe; review?: Review}) {
  return <>
    <b>Supervisor-Skills · {recipe.skills.length} 项</b>
    <p className="st-muted">{review ? '工作台未连接原包。进入 DSH 授权页核对技能来源与可用性，另行确认发送内容。' : '自制样稿 · 未连接原包。试用期间不会调用 DSH。'}</p>
    <div className="st-lines">{recipe.skills.map(id => <button key={id} className="st-skill" disabled={!review} onClick={() => review?.(id)}>
      <span><b>{skills[id]}</b> <code>{id}</code></span><span>{review ? '前往授权' : '仅预览'} <ArrowUpRight size={14}/></span>
    </button>)}</div>
  </>
}

type Source = {item: Installation; project: Project; review: Review}
export function Board({recipe, live}: {recipe: Recipe; live?: Source}) {
  const [view, select] = useState<View>(recipe.views[0])
  const [trial, reset] = useState(() => live ? undefined : sample(recipe.target === 'deck'))
  const project = live?.project ?? trial!.project
  const [result, update] = useState(() => {
    try {
      const data = live && recipe.capabilities.includes('ownState.write') ? readData(localStorage, live.item, project) : trial?.data ?? emptyData()
      return {data, error: ''}
    } catch (error) {return {data: emptyData(), error: (error as Error).message}}
  })
  const [failure, setFailure] = useState('')
  if (result.error || live && !canRun(live.item, project)) return <p role="alert" className="st-warn">{result.error || '请重新启用工作台。'}</p>
  function change(data: WorkData) {
    try {
      if (live) saveData(localStorage, live.item, project, data)
      update({data, error: ''}); setFailure(''); return true
    } catch (error) {setFailure(`未保存本次修改。${(error as Error).message}`); return false}
  }
  const table = {data: result.data, change, owner: recipe.owner}
  return <div className="st-board">
    <div className="st-line st-context"><span>{live ? '当前项目' : '自制样稿'} <ChevronRight size={12}/> {project.title}</span>
      {trial ? <button className="subtle-link" onClick={() => {
        const fresh = sample(recipe.target === 'deck'); reset(fresh); change(fresh.data)
      }}>重置样稿</button> : <small>正文只读</small>}</div>
    <nav className="st-nav" aria-label="工作台面板">{recipe.views.map(id => {
      const Icon = icons[id]
      return <button key={id} aria-pressed={view === id} onClick={() => select(id)}><Icon size={15}/>{panels[id].name}</button>
    })}</nav>
    {failure && <p className="st-warn" role="alert">{failure}</p>}
    <div className="st-content" key={`${view}-${project.id}`}>
      {view === 'outline' && <Outline project={project}/>}
      {view === 'skill-list' && <SkillList recipe={recipe} review={live?.review}/>}
      {(view === 'section-progress' || view === 'thread-list') && <Threads {...table} project={project} summary={view === 'section-progress'}/>}
      {(view === 'checklist' || view === 'evidence') && <Records {...table} kind={view}/>}
      {project.content.kind === 'deck' && view === 'slide-check' && <SlideChecks deck={project.content}/>}
      {project.content.kind === 'deck' && view === 'timing' && <Timing {...table} deck={project.content} minutes={recipe.budgetMinutes}/>}
    </div>
  </div>
}
