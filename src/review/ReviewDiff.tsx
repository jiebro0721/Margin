import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, CheckCheck, CircleAlert, Copy, PencilLine, RotateCcw, Undo2, X } from 'lucide-react'
import type { Deck, Slide } from '../core/model.ts'
import type { Project } from '../core/project.ts'
import { placement, SlideView } from '../deck/SlideView.tsx'
import { renderFormula } from '../writer/formula.ts'
import { textDiff, type Run } from './diff.ts'
import {
  decideReview, editProposal, openReview, replaceSlideFields, reviewChanges, ReviewError,
  type Action, type Change, type GroupDiff, type Review, type Scope,
} from './review.ts'
import './review.css'

type Props = {
  project: Project
  base?: Project
  scope: Scope
  proposal: unknown
  commit: (next: Project, label: string) => void
  receipt: (data: Record<string, unknown>) => void
}
const labels = {pending: '待审阅', accepted: '已应用', rejected: '已拒绝', reverted: '已撤回'}
const verbs = {direct: '按授权应用', accept: '接受', reject: '拒绝', revert: '撤回', reopen: '重新审阅'}
const errorOf = (e: unknown) => e instanceof ReviewError ? e : new ReviewError('VALIDATION_FAILED', '未能完成校验，请核对任务后重试。')

function Column({title, runs, spaces, tone}: {title: string; runs?: Run[]; spaces: boolean; tone: 'before' | 'after' | 'current'}) {
  const Tag = tone === 'before' ? 'del' : tone === 'after' ? 'ins' : 'mark'
  return <div className={`mrv-column mrv-${tone}`}>
    <strong>{title}</strong>
    <div className="mrv-text" dir="auto">{!runs?.length ? <i>{runs ? '空白' : '目标已无法定位'}</i> : runs.map((run, i) => {
      const text = spaces ? run.text.replaceAll(' ', '·').replaceAll('\t', '⇥').replaceAll('\r', '␍').replaceAll('\n', '↵\n') : run.text
      return run.changed ? <Tag key={i}>{text}</Tag> : text
    })}</div>
  </div>
}

function formula(value: string) {
  if (value.length > 4096) return
  const match = value.trim().match(/^(?:\$\$([\s\S]+)\$\$|\$([^$]+)\$|\\\[([\s\S]+)\\\]|\\\(([\s\S]+)\\\))$/)
  if (match) return renderFormula(match.slice(1).find(Boolean)!)
}

function CompareText({change, accepted, spaces}: {change: Change; accepted: boolean; spaces: boolean}) {
  const {target, op, after, current} = change
  const before = target.text
  const conflict = change.stale || current !== (accepted ? after : before) || op.expected !== before
  const pair = useMemo(() => textDiff(before, after), [before, after])
  const local = useMemo(() => conflict && current !== undefined ? textDiff(accepted ? after : before, current).after : undefined,
    [accepted, after, before, current, conflict])
  const math = useMemo(() => op.type === 'tex.replace' && !conflict ? [formula(before), formula(after)] : [], [before, after, op.type, conflict])
  return <>
    <div className={`mrv-compare${conflict ? ' mrv-conflict' : ''}`}>
      <Column title={conflict ? '基线' : '修改前'} runs={pair.before} spaces={spaces} tone="before"/>
      {conflict && <Column title="当前稿" runs={local} spaces={spaces} tone="current"/>}
      <Column title={accepted ? '已应用的改动' : '提案'} runs={pair.after} spaces={spaces} tone="after"/>
    </div>
    {op.expected !== before && <details className="mrv-extra"><summary>查看提案中不匹配的原文</summary><div className="mrv-text">{op.expected || '空白'}</div></details>}
    {math.length === 2 && math.every(Boolean) && <div className="mrv-compare mrv-formula" aria-label="公式排版对比">
      {math.map((html, i) => <div key={i} dangerouslySetInnerHTML={{__html: html!}}/>)}
    </div>}
  </>
}

function SlidePair({deck, slide, changes}: {deck: Deck; slide: Slide; changes: Change[]}) {
  const ids = new Set(changes.filter(c => c.target.slideId === slide.id).map(c => c.target.elementId))
  return <details className="mrv-slide" open>
    <summary>第 {deck.slides.indexOf(slide) + 1} 页 · 版面对比</summary>
    <div className="mrv-compare">{[true, false].map(reverse => <div className={`mrv-column mrv-${reverse ? 'before' : 'after'}`} key={String(reverse)}>
      <strong>{reverse ? '修改前' : '修改后'}</strong>
      <div className="mrv-frame" style={{aspectRatio: `${deck.width}/${deck.height}`}}>
        <SlideView deck={deck} slide={replaceSlideFields(slide, changes, reverse)}/>
        {slide.elements.filter(el => ids.has(el.id)).map(el => <span key={el.id} style={placement(el, deck)}/>)}
      </div>
    </div>)}</div>
  </details>
}

function Detail({change, decision, spaces, edit}: {
  change: Change; decision: GroupDiff['decision']; spaces: boolean; edit: (id: string, value: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [recovery, setRecovery] = useState(false)
  const {target, op, issue, value, after} = change
  const accepted = decision === 'accepted'
  const altered = value !== op.value
  const type = op.type === 'tex.replace' ? 'TeX 源码' : target.slideId && !target.elementId ? '备注' : '文字'
  return <section className="mrv-detail">
    <div className="mrv-detail-head">
      <span className="mrv-type">{type}</span><b>{target.label}</b>
      {altered && <span>已手改</span>}
      {op.type === 'text.replace' && after !== value && <span>已转义 TeX 特殊字符</span>}
      <div className="grow"/>
      {decision === 'pending' && <button type="button" className="mrv-tool" aria-pressed={editing} onClick={() => setEditing(!editing)}>
        <PencilLine size={13}/>{editing ? '收起编辑' : '手动修改'}</button>}
      <button type="button" className="mrv-tool" aria-expanded={recovery} onClick={() => setRecovery(!recovery)}>
        <Copy size={13}/>{recovery ? '收起副本' : accepted ? '恢复副本' : '提案副本'}</button>
    </div>
    <CompareText change={change} accepted={accepted} spaces={spaces}/>
    {editing && decision === 'pending' && <div className="mrv-edit">
      <label>调整{type} · 接受前可在上方核对实际写入内容
        <textarea aria-label={`修改提案 ${target.label}`} rows={3} maxLength={256000} value={value} onChange={e => edit(target.id, e.target.value)}/></label>
      {altered && <button type="button" className="mrv-tool" onClick={() => edit(target.id, op.value)}><RotateCcw size={13}/>还原建议</button>}
    </div>}
    {recovery && <label className="mrv-edit">{accepted ? '修改前的内容' : '提案写入内容'} · 可复制到编辑器手动合并
      <textarea readOnly rows={3} value={accepted ? target.text : after} onFocus={e => e.currentTarget.select()}/></label>}
    {issue && <p className="mrv-warning"><CircleAlert size={14}/>{issue.message}</p>}
  </section>
}

type Act = (action: Action, groupId?: string) => void

function GroupCard({diff, index, project, spaces, act, edit}: {
  diff: GroupDiff; index: number; project: Project; spaces: boolean; act: Act; edit: (id: string, value: string) => void
}) {
  const {group, changes, issue, waiting, decision} = diff
  const accepted = decision === 'accepted', pending = decision === 'pending', blocked = !!issue || !!waiting.length
  const deck = project.content.kind === 'deck' ? project.content : undefined
  const slideIds = new Set(changes.filter(c => c.target.elementId && c.current !== undefined).map(c => c.target.slideId))
  return <article className="mrv-group" aria-label={`修改组 ${index + 1}`} data-state={decision}>
    <div className="mrv-group-head">
      <span className="mrv-index">{String(index + 1).padStart(2, '0')}</span>
      <h3>{group.summary}</h3>
      <span className="mrv-status">{labels[decision]}</span>
    </div>
    {group.dependsOn.length > 0 && <p className="mrv-related">依赖组 {group.dependsOn.join('、')}</p>}
    {deck && deck.slides.filter(s => slideIds.has(s.id)).map(slide => <SlidePair key={slide.id} deck={deck} slide={slide} changes={changes}/>)}
    {changes.map(c => <Detail key={c.target.id} change={c} decision={decision} edit={edit} spaces={spaces}/>)}
    <div className="mrv-group-actions">
      <div className="mrv-reasons">
        {(pending || accepted) && issue && !changes.some(c => c.issue === issue) && <p className="mrv-warning"><CircleAlert size={14}/>{issue.message}</p>}
        {(pending || accepted) && waiting.length > 0 && <p>请先{accepted ? '撤回' : '接受'}{waiting.map(g => `「${g.summary}」`).join('、')}</p>}
        <span>{group.id} · {changes.length} 处改动</span>
      </div>
      {pending ? <>
        <button type="button" className="secondary" onClick={() => act('reject', group.id)}><X size={14}/>{issue?.code === 'STALE' ? '保留我的' : '拒绝本组'}</button>
        <button type="button" className="primary" disabled={blocked} onClick={() => act('accept', group.id)}><Check size={15}/>接受本组</button>
      </> : accepted ? <button type="button" disabled={blocked} className="secondary" onClick={() => act('revert', group.id)}><Undo2 size={15}/>撤回本组</button>
        : <button type="button" className="secondary" onClick={() => act('reopen', group.id)}><RotateCcw size={14}/>重新审阅</button>}
    </div>
  </article>
}

// Preserve group decisions when the same live task panel is reopened. A new grant gets an independent session.
const sessions = new WeakMap<Scope, Review>()

function requestId(input: unknown) {
  if (!input || typeof input !== 'object' || !('requestId' in input)) return
  const id = input.requestId
  return typeof id === 'string' && /^[^\s\x00-\x1f\x7f]{1,256}$/.test(id) ? id : undefined
}

function checkSession(session: Review, scope: Scope, input: unknown, base?: Project) {
  const parsed = openReview(session.base, scope, input)
  if ((base && base !== session.base) || JSON.stringify(parsed.scope) !== JSON.stringify(session.scope)) {
    throw new ReviewError('DENIED', '任务授权已变化，请核对后重新发起。')
  }
  if (JSON.stringify(parsed.proposal) !== JSON.stringify(session.proposal)) {
    throw new ReviewError('DENIED', '同一请求编号对应了不同提案，请重新发起任务。')
  }
}

function ReviewSession({project, base, scope, proposal, commit, receipt}: Props) {
  const [state, setState] = useState<Review | ReviewError>(() => {
    const existing = sessions.get(scope)
    try {
      const initial = openReview(base ?? project, scope, proposal)
      return existing?.proposal.requestId === initial.proposal.requestId ? existing : initial
    } catch (e) {return errorOf(e)}
  })
  const [spaces, setSpaces] = useState(false)
  const [message, setMessage] = useState('')
  const [expired, setExpired] = useState(() => Date.now() >= scope.expires)
  const notified = useRef(false)
  const session = state instanceof ReviewError ? undefined : state
  const bindingError = useMemo(() => {
    if (!session) return
    try {checkSession(session, scope, proposal, base)} catch (e) {return errorOf(e)}
  }, [session?.scope, scope, proposal, base])
  const diffs = useMemo(() => {
    if (!session || bindingError) return []
    try {return reviewChanges(session, project)} catch (e) {return errorOf(e)}
  }, [session, project, expired, bindingError])
  const invalid = state instanceof ReviewError ? state : diffs instanceof ReviewError ? diffs : bindingError
  function remember(review: Review) {
    sessions.set(scope, review)
    setState(review)
  }
  function report(error: ReviewError) {
    setMessage(error.message)
    receipt({status: error.code, taskId: scope.taskId, requestId: requestId(proposal)})
  }
  function act(action: Action, groupId?: string) {
    if (!session || invalid) return
    try {
      checkSession(session, scope, proposal, base)
      if (sessions.get(scope) && sessions.get(scope) !== session) throw new ReviewError('STALE', '审阅状态已变化，请重新打开任务。')
      const result = decideReview(session, project, action, groupId)
      if (result.project !== project) {
        if (Date.now() >= scope.expires) throw new ReviewError('DENIED', '授权已到期，请重新发起任务。')
        commit(result.project, `Agent · ${verbs[action]} ${result.receipt.groupIds.length} 组改动`)
      }
      remember(result.review)
      setMessage(`已${verbs[action]} ${result.receipt.groupIds.length} 组改动`)
      receipt(result.receipt)
    } catch (e) {report(errorOf(e))}
  }
  function edit(id: string, value: string) {
    if (!session) return
    try {remember(editProposal(session, id, value)); setMessage('')}
    catch (e) {setMessage(errorOf(e).message)}
  }
  useEffect(() => {
    if (expired) return
    const timer = window.setTimeout(() => setExpired(true), Math.min(2_147_483_647, Math.max(0, scope.expires - Date.now())))
    return () => window.clearTimeout(timer)
  }, [scope.expires, expired])
  useEffect(() => {
    // StrictMode replays effects. Claim the grant before either the callback or a re-render can re-enter.
    if (notified.current) return
    notified.current = true
    if (invalid) {report(invalid); return}
    if (!session || sessions.get(scope) === session) return
    sessions.set(scope, session)
    if (Date.now() >= scope.expires) {report(new ReviewError('DENIED', '授权已到期，请重新发起任务。')); return}
    if (scope.direct) act('direct')
    else receipt({status: 'PENDING', taskId: scope.taskId, requestId: session.proposal.requestId, pending: session.proposal.groups.length})
  }, [])
  if (invalid || !session || diffs instanceof ReviewError) return <section className="mrv mrv-error" role="alert">
    <CircleAlert size={20}/><div><strong>无法应用提案</strong><p>{invalid?.message}</p><small>{invalid?.code}</small></div>
  </section>
  const pending = diffs.filter(d => d.decision === 'pending'), applied = diffs.filter(d => d.decision === 'accepted')
  const blocked = pending.some(d => d.issue || d.waiting.some(g => !pending.some(p => p.group.id === g.id)))
  return <section className="mrv" aria-label="修改对比">
    <div className="mrv-toolbar">
      <strong>{diffs.length} 组 · {diffs.reduce((n, d) => n + d.changes.length, 0)} 处改动</strong>
      <span>{pending.length} 待审阅　{applied.length} 已应用</span>
      <div className="grow"/>
      <button type="button" className="mrv-tool" aria-pressed={spaces} onClick={() => setSpaces(!spaces)}>显示空白</button>
      {applied.length > 1 && <button type="button" className="secondary" disabled={applied.some(d => !!d.issue)} onClick={() => act('revert')}><Undo2 size={14}/>全部撤回</button>}
      {pending.length > 0 && <>
        <button type="button" className="secondary" onClick={() => act('reject')}>全部拒绝</button>
        <button type="button" className="primary" disabled={blocked} onClick={() => act('accept')}><CheckCheck size={16}/>全部接受</button>
      </>}
    </div>
    <div className="mrv-meta" role="status" aria-live="polite">
      <span>{scope.direct ? '授权直改' : '先审阅'} · 基线版本 {scope.baseRevision}</span>
      <span>{expired ? '授权已到期，可复制内容手动恢复' : message}</span>
    </div>
    <div className="mrv-list">
      {diffs.map((diff, index) => <GroupCard key={diff.group.id} diff={diff} index={index} project={project} spaces={spaces} act={act} edit={edit}/>)}
    </div>
  </section>
}

export function ReviewDiff(props: Props) {
  return <ReviewSession key={JSON.stringify([props.scope.taskId, requestId(props.proposal)])} {...props}/>
}
