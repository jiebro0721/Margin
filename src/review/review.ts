import { z } from 'zod'
import type { Deck, Slide, SlideElement } from '../core/model.ts'
import { updateContent, type Project } from '../core/project.ts'
import { escapeTex } from '../core/tex-text.ts'

const id = z.string().min(1).max(256).regex(/^[^\s\x00-\x1f\x7f]+$/)
const offset = z.int().nonnegative()
const text = z.string().max(256_000).regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff]*$/u)
const targetSchema = z.object({
  id, label: z.string(), text, from: offset.optional(), to: offset.optional(), slideId: id.optional(), elementId: id.optional(),
})
const context = {taskId: id, documentId: id, baseRevision: offset}
const scopeSchema = z.object({
  ...context, targets: z.array(targetSchema).min(1), expires: offset,
  allowTex: z.boolean(), protectNumbers: z.boolean(), protectReferences: z.boolean(), direct: z.boolean(),
})
const operation = z.strictObject({type: z.enum(['text.replace', 'tex.replace']), target: id, expected: text, value: text})
const proposalSchema = z.strictObject({
  protocol: z.literal(1), requestId: id, ...context,
  groups: z.array(z.strictObject({
    id, summary: z.string().max(1024).refine(s => !!s.trim()), dependsOn: z.array(id).max(100),
    ops: z.array(operation).min(1).max(500),
  })).min(1).max(100),
})

export type Target = z.infer<typeof targetSchema>
export type Scope = z.infer<typeof scopeSchema>
type Proposal = z.infer<typeof proposalSchema>
type Group = Proposal['groups'][number]
type Operation = Group['ops'][number]
type Code = 'STALE' | 'AMBIGUOUS' | 'DENIED' | 'UNSUPPORTED' | 'VALIDATION_FAILED'

/** The message is always generated locally. Never echo untrusted fields or document text in a receipt. */
export class ReviewError extends Error {
  constructor(readonly code: Code, message: string) { super(message) }
}

type Decision = 'pending' | 'accepted' | 'rejected' | 'reverted'
type Range = {from: number; to: number}
export interface Review {
  scope: Scope
  proposal: Proposal
  targets: Map<string, Target>
  ranges: Map<string, Range>
  contextRanges: Map<string, Range>
  decisions: Map<string, Decision>
  edits: Map<string, string>
  base: Project
  head: Project
}

function checkBinding({scope, proposal}: Pick<Review, 'scope' | 'proposal'>, project: Project) {
  if (scope.documentId !== project.id || proposal.taskId !== scope.taskId || proposal.documentId !== scope.documentId) {
    throw new ReviewError('DENIED', '提案与当前任务或文档不相符，请从原任务重新发送。')
  }
  if (scope.baseRevision !== proposal.baseRevision) throw new ReviewError('STALE', '提案基于其他版本，请用当前稿重新发起任务。')
}

/** Only the editor can designate positions. A proposal can reference a position once, by opaque ID. */
export function openReview(base: Project, grant: Scope, input: unknown): Review {
  const permission = scopeSchema.safeParse(grant)
  if (!permission.success) throw new ReviewError('DENIED', '授权范围无效，请重新选择内容。')
  const parsed = proposalSchema.safeParse(input)
  if (!parsed.success) {
    if (parsed.error.issues.some(i => i.code === 'unrecognized_keys' || i.path.at(-1) === 'protocol' || i.path.at(-1) === 'type')) {
      throw new ReviewError('UNSUPPORTED', '协议、操作或字段不受支持。请仅提交协议 1 的文字或 TeX 替换。')
    }
    throw new ReviewError('VALIDATION_FAILED', '提案格式或长度无效。请检查必填项、修改组和替换内容。')
  }
  const scope = permission.data, proposal = parsed.data
  checkBinding({scope, proposal}, base)
  const targets = new Map(scope.targets.map(t => [t.id, t]))
  const groups = new Map(proposal.groups.map(g => [g.id, g]))
  if (targets.size !== scope.targets.length || groups.size !== proposal.groups.length) {
    throw new ReviewError('AMBIGUOUS', '修改组或授权目标编号重复，请重新分组。')
  }
  const visited = new Set<string>(), path = new Set<string>()
  function visit(groupId: string) {
    if (visited.has(groupId)) return
    const group = groups.get(groupId)
    if (!group || path.has(groupId) || new Set(group.dependsOn).size !== group.dependsOn.length) {
      throw new ReviewError('VALIDATION_FAILED', '组间依赖缺失、重复或循环，请重新分组。')
    }
    path.add(groupId)
    group.dependsOn.forEach(visit)
    path.delete(groupId)
    visited.add(groupId)
  }
  const used = new Set<string>(), addresses = new Set<string>(), ranges = new Map<string, Range>()
  let size = 0
  for (const group of proposal.groups) {
    visit(group.id)
    for (const op of group.ops) {
      size += op.expected.length + op.value.length
      if (size > 2_000_000 || used.size >= 500) throw new ReviewError('VALIDATION_FAILED', '改动过多，请拆分为较小的任务。')
      const t = targets.get(op.target)
      if (!t) throw new ReviewError('DENIED', '提案包含未授权的目标。请仅使用本次任务分配的目标编号。')
      if (used.has(t.id)) throw new ReviewError('AMBIGUOUS', '同一目标出现多次，请合并为一次替换。')
      used.add(t.id)
      if (base.content.kind === 'manuscript') {
        if (t.slideId || t.elementId || t.from === undefined || t.to === undefined || t.to < t.from || t.to - t.from !== t.text.length) {
          throw new ReviewError('DENIED', '文稿授权范围无效，请重新选择文本。')
        }
        ranges.set(t.id, {from: t.from, to: t.to})
      } else {
        if (!t.slideId || t.from !== undefined || t.to !== undefined) throw new ReviewError('DENIED', '请重新选择幻灯片目标。')
        const key = JSON.stringify([t.slideId, t.elementId])
        if (addresses.has(key)) throw new ReviewError('AMBIGUOUS', '多个目标指向同一个幻灯片字段，请合并改动。')
        addresses.add(key)
      }
    }
  }
  const ordered = [...ranges.values()].sort((a, b) => a.from - b.from)
  if (ordered.some((r, i) => i && (r.from < ordered[i - 1].to || r.from === ordered[i - 1].from))) {
    throw new ReviewError('AMBIGUOUS', '文稿范围重叠，请合并或重新划分目标。')
  }
  const contextRanges = base.content.kind === 'manuscript' ? extendRanges(base.content.source, ranges, scope) : new Map<string, Range>()
  return {scope, proposal, targets, ranges, contextRanges, decisions: new Map(), edits: new Map(), base, head: base}
}

// Compare ordered occurrences including multiplicity, signs, percentages and optional citation parameters.
const numbers = /[+−-]?(?:\p{Nd}+(?:[.,，．]\p{Nd}+)*|[.．]\p{Nd}+)(?:[eE][+−-]?\p{Nd}+)?(?:\\?[%％‰])?/gu
const references = /\\(?:(?=[a-z]*(?:cite|ref))[a-z]+|label|bibitem|bibliography|tag|url)\*?(?:\s*\[[^\[\]]*\])*\s*\{[^{}]*\}|[\[【［]\s*[\p{Nd}@][^\[\]【】［］\r\n]*[\]】］]|https?:\/\/[^\s<>]+/giu

/** Extend the read-only check around a selection inside a protected token. Never widen the write range. */
function extendRanges(source: string, ranges: Map<string, Range>, scope: Scope) {
  const ordered = [...ranges].sort(([, a], [, b]) => a.from - b.from)
  const context = new Map<string, Range>()
  for (const pattern of [scope.protectNumbers && numbers, scope.protectReferences && references]) {
    if (!pattern) continue
    let first = 0
    for (const match of source.matchAll(pattern)) {
      const start = match.index, end = start + match[0].length
      while (first < ordered.length && ordered[first][1].to < start) first++
      if (first === ordered.length) break
      for (let i = first; i < ordered.length && ordered[i][1].from <= end; i++) {
        const [id, range] = ordered[i]
        if (range.from <= start && end <= range.to) continue
        const r = context.get(id) ?? range
        context.set(id, {from: Math.min(start, r.from), to: Math.max(end, r.to)})
      }
    }
  }
  return context
}

function different(a: string, b: string, pattern: RegExp) {
  if (a === b) return false
  const right = b.matchAll(pattern)
  for (const match of a.matchAll(pattern)) if (match[0] !== right.next().value?.[0]) return true
  return !right.next().done
}

function protection(scope: Scope, before: string, after: string) {
  if (scope.protectNumbers && different(before, after, numbers)) return new ReviewError('DENIED', '改动触及受保护的数字，请保留原数值。')
  if (scope.protectReferences && different(before, after, references)) return new ReviewError('DENIED', '改动触及受保护的引用或标签，请保留原引用。')
}

function checkSource(review: Review, target: Target, after: string, literal: boolean) {
  const content = review.base.content, from = target.from!, to = target.to!
  if (content.kind !== 'manuscript') return
  const source = content.source
  if (literal) {
    // Escaping the value alone cannot prevent a selection such as the letters after a backslash
    // from renaming the surrounding control word, or removing the syntax of a formatted range.
    let name = from
    while (name > 0 && /[a-zA-Z@]/.test(source[name - 1])) name--
    let slash = name
    while (slash > 0 && source[slash - 1] === '\\') slash--
    const touchesCommand = (name - slash) % 2 && (from === name || /^[a-zA-Z@]/.test(target.text) || /^[a-zA-Z@]/.test(after || source[to] || ''))
    const unescaped = target.text.replace(/\\(?:[{}#$%&_]|text(?:backslash|asciitilde|asciicircum)\{\})/g, '')
    if (touchesCommand || /[\\{}$%&#^_~]/.test(unescaped)) {
      return new ReviewError('DENIED', '选区包含 TeX 结构。请只选正文，或单独授权并提交 TeX 替换。')
    }
  }
  const span = review.contextRanges.get(target.id)
  if (span) return protection(review.scope, source.slice(span.from, span.to), source.slice(span.from, from) + after + source.slice(to, span.to))
}

export interface Change {
  op: Operation
  target: Target
  value: string
  after: string
  current?: string
  range?: Range
  stale?: boolean
  issue?: ReviewError
}
export interface GroupDiff {
  group: Group
  decision: Decision
  changes: Change[]
  issue?: ReviewError
  waiting: Group[]
}

/** A changed head is for comparison only. Expand the current excerpt when the changed span is inside it. */
function currentRange(head: Project, project: Project) {
  if (head.content.kind !== 'manuscript' || project.content.kind !== 'manuscript') return (r: Range) => r
  const old = head.content.source, now = project.content.source
  if (old === now) return (r: Range) => r
  let start = 0, end = old.length
  const delta = now.length - old.length
  while (start < old.length && old[start] === now[start]) start++
  while (end > start && end + delta > start && old[end - 1] === now[end + delta - 1]) end--
  return ({from, to}: Range) => {
    if (from === 0 && to === old.length) return {from: 0, to: now.length}
    if (to <= start) return {from, to}
    if (from >= end) return {from: from + delta, to: to + delta}
    if (from <= start && to >= end) return {from, to: to + delta}
    // Multiple changes straddle the old target. Do not guess a new location or show unrelated text.
    return undefined
  }
}

function readField(deck: Deck, target: Target): Pick<Change, 'current' | 'issue'> {
  const slide = deck.slides.find(s => s.id === target.slideId)
  if (!slide) return {issue: new ReviewError('STALE', '幻灯片已移除，请重新选择。')}
  if (!target.elementId) return {current: slide.notes ?? ''}
  const el = slide.elements.find(e => e.id === target.elementId)
  if (!el) return {issue: new ReviewError('STALE', '对象已移除，请重新选择。')}
  if (!['text', 'rect', 'ellipse'].includes(el.type)) return {issue: new ReviewError('UNSUPPORTED', '该对象不支持文字编辑。')}
  return {current: el.text ?? '', issue: el.locked ? new ReviewError('DENIED', '对象已锁定。请先在幻灯片中核对锁定状态。') : undefined}
}

/** Re-read every target for both the preview and the final transaction. */
export function reviewChanges(review: Review, project: Project, now = Date.now()): GroupDiff[] {
  checkBinding(review, project)
  const {scope, proposal, decisions} = review, content = project.content
  const locate = currentRange(review.head, project)
  const active = (id: string) => decisions.get(id) === 'accepted'
  return proposal.groups.map(group => {
    const decision = decisions.get(group.id) ?? 'pending'
    const accepted = decision === 'accepted'
    const changes = group.ops.map((op): Change => {
      const target = review.targets.get(op.target)!, value = review.edits.get(op.target) ?? op.value
      const after = op.type === 'text.replace' && !target.slideId ? escapeTex(value) : value
      const change: Change = {op, target, value, after, stale: project !== review.head}
      if (target.slideId && content.kind === 'deck') Object.assign(change, readField(content, target))
      else if (!target.slideId && content.kind === 'manuscript') {
        const range = locate(review.ranges.get(target.id)!)
        change.range = range
        if (range && range.to <= content.source.length) change.current = content.source.slice(range.from, range.to)
      }
      if (op.expected !== target.text) change.issue = new ReviewError('STALE', '提案依据与授权原文不符，请按原文重做。')
      if (change.current !== (accepted ? after : target.text)) {
        change.issue ??= new ReviewError('STALE', '此处已有其他修改。保留当前稿，或复制所需内容后手动合并。')
      }
      if (op.type === 'tex.replace' && (!scope.allowTex || target.slideId)) {
        change.issue = new ReviewError('DENIED', '本次授权不允许在这里写入 TeX 源码。')
      }
      if (target.text === after) change.issue ??= new ReviewError('VALIDATION_FAILED', '此项没有实际变化，请调整或拒绝本组。')
      change.issue ??= protection(scope, target.text, after)
      change.issue ??= checkSource(review, target, after, op.type === 'text.replace')
      return change
    })
    const waiting = proposal.groups.filter(g => accepted
      ? active(g.id) && g.dependsOn.includes(group.id)
      : !active(g.id) && group.dependsOn.includes(g.id))
    let issue = changes.find(c => c.issue)?.issue
    if (now >= scope.expires) issue = new ReviewError('DENIED', '授权已到期。请重新发起任务，或手动复制需要保留的内容。')
    if (project !== review.head) issue ??= new ReviewError('STALE', '工作稿版本已变化，请核对差异后从当前稿重新发起任务。')
    return {group, decision, changes, waiting, issue}
  })
}

export function editProposal(review: Review, targetId: string, value: string): Review {
  const group = review.proposal.groups.find(g => g.ops.some(op => op.target === targetId))
  if (!group || (review.decisions.get(group.id) ?? 'pending') !== 'pending' || !text.safeParse(value).success) {
    throw new ReviewError('VALIDATION_FAILED', '无法修改该项。请检查长度、控制字符与处理状态。')
  }
  const edits = new Map(review.edits)
  if (group.ops.find(op => op.target === targetId)!.value === value) edits.delete(targetId)
  else edits.set(targetId, value)
  return {...review, edits}
}

/** Shared by the slide preview and commit so that the preview also includes shape text and notes. */
export function replaceSlideFields(slide: Slide, changes: Change[], reverse: boolean, base?: Slide): Slide {
  const relevant = changes.filter(c => c.target.slideId === slide.id)
  if (!relevant.length) return slide
  const get = (c: Change) => reverse ? c.target.text : c.after
  const replacements = new Map(relevant.map(c => [c.target.elementId, c]))
  const next = {...slide, elements: slide.elements.map(el => {
    const c = replacements.get(el.id)
    if (!c) return el
    const nextEl: SlideElement = {...el, text: get(c)}
    if (reverse && base && base.elements.find(e => e.id === el.id)?.text === undefined) delete nextEl.text
    return nextEl
  })}
  const note = replacements.get(undefined)
  if (note) {
    next.notes = get(note)
    if (reverse && base && base.notes === undefined) delete next.notes
  }
  return next
}

function writeChanges(review: Review, changes: Change[], reverse: boolean) {
  const {head, ranges, base} = review, content = head.content
  if (content.kind === 'deck') {
    const original = base.content
    const slides = content.slides.map(s => replaceSlideFields(s, changes, reverse,
      original.kind === 'deck' ? original.slides.find(b => b.id === s.id) : undefined))
    return {head: updateContent(head, {...content, slides}), ranges}
  }
  const values = new Map(changes.map(c => [c.target.id, reverse ? c.target.text : c.after]))
  const nextRanges = new Map<string, Range>()
  let delta = 0, next = head
  const parts: string[] = []
  let at = 0
  // Ties arise when adjacent deletions collapse to the same offset. Preserve their baseline order.
  const ordered = [...ranges].sort(([a], [b]) => review.targets.get(a)!.from! - review.targets.get(b)!.from!)
  for (const [id, {from, to}] of ordered) {
    const value = values.get(id), length = value?.length ?? to - from
    nextRanges.set(id, {from: from + delta, to: from + delta + length})
    delta += length - (to - from)
    if (value !== undefined && !head.comments.length) {
      parts.push(content.source.slice(at, from), value)
      at = to
    }
  }
  let source = content.source
  if (!head.comments.length) {
    source = parts.join('') + source.slice(at)
    next = updateContent(next, {kind: 'manuscript', source})
  } else {
    // Map comments over each contiguous edit independently, keeping intervening comments attached.
    for (const [id, {from, to}] of ordered.reverse()) {
      const value = values.get(id)
      if (value === undefined) continue
      source = source.slice(0, from) + value + source.slice(to)
      next = updateContent(next, {kind: 'manuscript', source})
    }
  }
  if (!reverse) {
    if (content.source === source) throw new ReviewError('VALIDATION_FAILED', '这些修改相互抵消，请重新分组。')
    // A selection can start inside a citation or numeric token. Check the surrounding source too.
    const issue = protection(review.scope, content.source, source)
    if (issue) throw issue
  }
  if (base.content.kind === 'manuscript' && source === base.content.source) next = base
  return {head: next, ranges: nextRanges}
}

export type Action = 'direct' | 'accept' | 'reject' | 'revert' | 'reopen'

/** Return a single immutable transaction. The caller commits its project exactly once, after all checks. */
export function decideReview(review: Review, project: Project, action: Action, groupId?: string, now = Date.now()) {
  const {scope, proposal} = review
  const diffs = reviewChanges(review, project, now)
  if (action === 'direct' && (!scope.direct || groupId || review.edits.size || review.decisions.size)) {
    throw new ReviewError('DENIED', '本次任务不能自动应用，请逐组审阅。')
  }
  const selected = diffs.filter(d => groupId ? d.group.id === groupId :
    d.decision === (action === 'revert' ? 'accepted' : 'pending'))
  if (!selected.length) throw new ReviewError('VALIDATION_FAILED', '没有可处理的修改组。')
  const ids = new Set(selected.map(d => d.group.id))
  const decisions = new Map(review.decisions)
  for (const d of selected) {
    const eligible = action === 'revert' ? d.decision === 'accepted' : action === 'reopen'
      ? d.decision === 'rejected' || d.decision === 'reverted' : d.decision === 'pending'
    if (!eligible) throw new ReviewError('VALIDATION_FAILED', '修改组状态已变化，请重新核对。')
    if (action !== 'reject' && action !== 'reopen') {
      if (d.issue) throw d.issue
      if (d.waiting.some(g => !ids.has(g.id))) throw new ReviewError('DENIED', '请先处理关联的修改组。')
    }
    decisions.set(d.group.id, action === 'reject' ? 'rejected' : action === 'revert' ? 'reverted' : action === 'reopen' ? 'pending' : 'accepted')
  }
  const changes = selected.flatMap(d => d.changes)
  const writes = action !== 'reject' && action !== 'reopen'
  const next = {...review, decisions, ...(writes && writeChanges(review, changes, action === 'revert'))}
  const status = action === 'reject' ? 'REJECTED' : action === 'revert' ? 'REVERTED' : action === 'reopen' ? 'PENDING' : 'APPLIED'
  return {review: next, project: writes ? next.head : project, receipt: {
    status, requestId: proposal.requestId, taskId: scope.taskId, documentId: scope.documentId, baseRevision: scope.baseRevision,
    groupIds: [...ids], targetIds: changes.map(c => c.target.id), pending: diffs.filter(d => (decisions.get(d.group.id) ?? 'pending') === 'pending').length,
  }}
}
