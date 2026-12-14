import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { BookmarkPlus, Check, CheckCheck, ChevronLeft, ChevronRight, Clock3, CornerUpLeft, History, MessageSquareText, Plus, RotateCcw, SendHorizontal, X } from 'lucide-react'
import { changeSuggestion, fromBase64, located, type Anchor, type Project, type Thread } from './core/project.ts'
import type { Tab } from './core/workspace.ts'
import { plainTex, parseTex } from './core/tex.ts'
import { IconButton } from './ui.tsx'
import { SlideView } from './deck/DeckEditor.tsx'
import type { DocumentBody } from './core/model.ts'
import { importFile } from './io/files.ts'

export type Panel = 'comments'|'history'|'original'
const WordPreview = lazy(()=>import('./word/WordPreview.tsx').then(m=>({default:m.WordPreview})))
interface Props {
  panel: Panel
  close: () => void
  tab: Tab
  save: (p: Project, label: string) => void
  selected?: string
  draft?: Anchor
  cancel: () => void
  add: () => void
  jump: (t: Thread) => void
  travel: (count: number) => void
  status: (message: string) => void
  inspectOriginal: () => void
}
function address(p: Project, a: Anchor) {
  if (a.type === 'text') return a.quote || '插入点'
  const i = p.content.kind === 'deck' ? p.content.slides.findIndex(s => s.id === a.slideId) : -1
  return `第 ${i === -1 ? '—' : i + 1} 张幻灯片${a.ids.length ? ` · ${a.ids.length} 个对象` : ''}`
}
const stamp = (t: number) => new Date(t).toLocaleString('zh-CN', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false})

function NewComment({draft, save, cancel, tab}: Pick<Props,'save'|'cancel'|'draft'|'tab'>) {
  const [value, set] = useState(''), [after, suggest] = useState<string>()
  const p = tab.project
  if (!draft) return null
  const ok = located(p.content, draft) && !!value.trim() && (after == null || draft.type === 'text' && !!after.trim() && after !== draft.quote)
  function submit() {
    if (!draft || !ok) return
    const comment: Thread = {id: crypto.randomUUID(), text: value.trim(), replies: [], created: Date.now(), resolved: false, anchor: draft}
    if (after !== undefined && draft.type === 'text') comment.suggestion = {before: draft.quote, after, state: 'pending'}
    save({...p, comments: [comment, ...p.comments]}, '新建批注')
    cancel()
  }
  return <div className="compose">
    <blockquote>{address(p, draft)}</blockquote>
    <textarea autoFocus rows={3} placeholder="写下你的批注…" aria-label="批注内容" value={value} onChange={e => set(e.target.value)}
      onKeyDown={e => {if (e.key === 'Escape') cancel(); if (e.ctrlKey && e.key === 'Enter' && !e.nativeEvent.isComposing) submit()}}/>
    {draft.type === 'text' && !!draft.quote && <button className="subtle-link" onClick={() => suggest(after === undefined ? draft.quote : undefined)}>{after === undefined ? '＋ 附上替换建议' : '移除建议'}</button>}
    {after !== undefined && <textarea rows={2} value={after} aria-label="建议替换为" onChange={e => suggest(e.target.value)}/>}
    {!located(p.content, draft) && <p className="notice">选区已变化，请重新选择后批注。</p>}
    <div className="dialog-actions"><button className="secondary" onClick={cancel}>取消</button><button className="primary" disabled={!ok} onClick={submit}>添加批注</button></div>
  </div>
}

function Comments(props: Props) {
  const {tab: {project: p}, draft, save, add, jump, selected, status} = props
  const [done, toggle] = useState(false)
  const [reply, choose] = useState(''), [text, set] = useState('')
  const items = p.comments.filter(c => c.resolved === done)
  const refs = useRef(new Map<string, HTMLElement>())
  useEffect(() => {if (draft) toggle(false)}, [draft])
  useEffect(() => {
    if (!selected) return
    const c = p.comments.find(c => c.id === selected)
    if (c && c.resolved !== done) {toggle(c.resolved); return}
    refs.current.get(selected)?.scrollIntoView({block: 'nearest'})
  }, [selected])
  function patch(id: string, partial: Partial<Thread>, label: string) {
    save({...p, comments: p.comments.map(t => t.id === id ? {...t, ...partial} : t)}, label)
  }
  function decide(t: Thread, action: 'rejected'|'accepted'|'reverted') {
    try {save(changeSuggestion(p, t.id, action), {rejected: '拒绝建议', accepted: '采纳建议', reverted: '撤回建议'}[action])}
    catch (err) {status((err as Error).message)}
  }
  return <>
    <div className="review-filter"><button aria-pressed={!done} onClick={() => toggle(false)}>未解决 <span>{p.comments.filter(c => !c.resolved).length}</span></button>
      <button aria-pressed={done} onClick={() => toggle(true)}>已解决</button><IconButton icon={Plus} label="新建批注" onClick={add}/></div>
    <div className="comments-scroll">
      {!!draft && <NewComment {...props}/>}
      {!items.length && !draft && <div className="panel-empty"><MessageSquareText size={26}/>{done ? '还没有已解决的批注' : '当前没有待处理的批注'}{!done && <button className="secondary" onClick={add}>添加批注</button>}</div>}
      {items.map(t => {
        const linked = located(p.content, t.anchor), s = t.suggestion
        return <article key={t.id} ref={node => {if (node) refs.current.set(t.id, node); else refs.current.delete(t.id)}} className={`thread${selected === t.id ? ' selected' : ''}`}>
          <div className="thread-header"><div className={`avatar${t.id === 'sample-point' ? ' warm' : ''}`}>{t.created ? '我' : t.id === 'sample-time' ? '林' : '陈'}</div>
            <strong>{t.created ? '我' : t.id === 'sample-time' ? '林清' : '陈方'}</strong><span>{t.created ? stamp(t.created) : '示例批注'}</span>
            <IconButton icon={done ? RotateCcw : Check} label={done ? '重新打开' : '标记为已解决'} onClick={() => patch(t.id, {resolved: !done}, done ? '重开批注' : '解决批注')}/>
          </div>
          <button className="quoted" title="定位批注" onClick={() => jump(t)}>{!linked && <b>待定位 · </b>}{t.anchor.type==='text'&&t.anchor.path&&<small className="thread-path" title={t.anchor.path}>{t.anchor.path}</small>}{address(p, t.anchor)}</button>
          <p>{t.text}</p>
          {s && <div className="proposal">
            <div className="changes"><del aria-label="原文">{s.before}</del><ins aria-label="建议">{s.after}</ins></div>
            {s.state === 'pending' ? <div className="accept-row"><button className="accept" disabled={!linked} onClick={() => decide(t, 'accepted')}><Check size={14}/>采纳</button>
              <button onClick={() => decide(t,'rejected')}>拒绝</button></div> :
              <div className="resolved-row"><CheckCheck size={15}/>{{accepted:'已采纳', rejected:'已拒绝', reverted:'已撤回'}[s.state]}
                {s.state === 'accepted' && <button className="subtle-link" onClick={() => decide(t, 'reverted')}>仅撤回此处</button>}</div>}
          </div>}
          {t.replies.map((msg, i) => <p className="reply" key={i}><b>我：</b>{msg}</p>)}
          {reply === t.id ? <form onSubmit={e => {e.preventDefault(); if (text.trim()) {patch(t.id,{replies:[...t.replies, text.trim()]},'回复批注'); choose('')}}}>
            <input aria-label="回复内容" placeholder="回复…" autoFocus value={text} onChange={e => set(e.target.value)} onKeyDown={e => {if (e.key === 'Escape') choose('')}}/>
            <button type="submit" aria-label="发送回复"><SendHorizontal size={16}/></button>
          </form> : <button className="reply-button" onClick={() => {choose(t.id); set('')}}><CornerUpLeft size={13}/>回复</button>}
        </article>
      })}
    </div>
  </>
}

function Versions({tab, save, travel, status}: Props) {
  const [label, set] = useState('')
  const p = tab.project
  return <div className="versions">
    <form onSubmit={e => {
      e.preventDefault()
      if (p.checkpoints.length >= 25) return status('每份工程最多 25 个命名版本。')
      save({...p, checkpoints: [{label: label.trim() || `版本 ${p.checkpoints.length + 1}`, content: p.content, comments: p.comments, created: Date.now()}, ...p.checkpoints]}, '保存版本')
      set('')
    }}><input placeholder="版本名称" aria-label="版本名称" maxLength={100} value={label} onChange={e => set(e.target.value)}/>
      <button className="secondary" type="submit"><BookmarkPlus size={15}/>保存版本</button></form>
    {p.checkpoints.map((rev, i) => <div className="checkpoint" key={i}><b>{rev.label}</b><span>{stamp(rev.created)}</span>
      <button className="subtle-link" onClick={() => save({...p, content: rev.content, comments: rev.comments}, '恢复命名版本')}>恢复</button>
      <IconButton icon={X} size={14} label="删除版本" onClick={() => save({...p, checkpoints: p.checkpoints.filter((_, index) => index !== i)}, '删除命名版本')}/></div>)}
    <div className="nav-label">本次编辑</div>
    {!tab.undo.length && <p className="empty-note">还没有编辑记录。命名版本会保存在工程内。</p>}
    {[...tab.undo].reverse().map((rev, i) => <button className="history-row" key={i} title="撤销至这次操作前" onClick={() => travel(i+1)}>
      <Clock3 size={15}/>{rev.label}<span>{rev.at ? new Date(rev.at).toLocaleTimeString('zh-CN', {hour12:false}) : ''}</span></button>)}
  </div>
}

function Original({original,inspect}: {original: NonNullable<Project['original']>;inspect:()=>void}) {
  const [page, setPage] = useState(1), [count, setCount] = useState(1)
  const [content, setContent] = useState<DocumentBody>(), [error, setError] = useState('')
  const canvas = useRef<HTMLCanvasElement>(null)
  const pdf = /\.pdf$/i.test(original.name), docx=/\.docx$/i.test(original.name), pptx=/\.pptx$/i.test(original.name)
  const data = useMemo(()=>fromBase64(original.base64),[original])
  useEffect(() => {
    let cancelled = false
    async function render() {
      if (pdf) {
        const {renderPdfPage} = await import('./io/pdf.ts')
        if (!canvas.current) return
        const n = await renderPdfPage(data, page, canvas.current)
        if (!cancelled) setCount(n)
      } else if (!docx && !content) {
        const body = (await importFile({data, name: original.name})).project.content
        if (!cancelled) {setContent(body); if (body.kind === 'deck') setCount(body.slides.length)}
      }
    }
    render().catch(err => {if (!cancelled) setError(String(err))})
    return () => {cancelled = true}
  }, [original, page])
  return <div className="original-pane">
    <b>{original.name}</b><p className="empty-note">{pdf ? '原始 PDF · 只读' : docx ? 'Word 原件 · 根据文档样式和分节预览，分页可能有差异' : '导入时的内容 · 只读近似排版'}</p>
    {(pdf || pptx) && <button className="secondary inspect-source" onClick={inspect}>{pdf?'OCR 与表格校对':'查看母版、图表与动画'}</button>}
    {docx && <div className="original-text word-original"><Suspense fallback="正在读取版式…"><WordPreview data={data}/></Suspense></div>}
    {error && <p>{error}</p>}
    {count > 1 && <div className="original-nav"><IconButton icon={ChevronLeft} label="原件上一页" onClick={() => setPage(page-1)} disabled={page <= 1}/>{page} / {count}<IconButton icon={ChevronRight} label="原件下一页" onClick={() => setPage(page+1)} disabled={page >= count}/></div>}
    {pdf && <canvas ref={canvas}/>}
    {content?.kind === 'deck' && <div style={{aspectRatio: `${content.width}/${content.height}`}}><SlideView deck={content} slide={content.slides[page-1]}/></div>}
    {content?.kind === 'manuscript' && <div className="original-text">{parseTex(content.source).map((b, i) => <div key={i} className={'kind-'+b.kind}>{plainTex(b.text)}</div>)}</div>}
  </div>
}

export function Inspector(props: Props) {
  const {tab, panel, close} = props
  const HeadingIcon = panel === 'history' ? History : MessageSquareText
  return <aside className={`inspector panel-${panel}`}>
    <div className="inspector-heading"><HeadingIcon size={17}/>{{history:'版本历史', comments:'批注', original:'对照原件'}[panel]}<IconButton icon={X} label="关闭侧栏" onClick={close}/></div>
    {panel === 'comments' ? <Comments {...props}/> : panel === 'history' ? <Versions {...props}/> : tab.project.original && <Original original={tab.project.original} inspect={props.inspectOriginal}/>}
  </aside>
}
