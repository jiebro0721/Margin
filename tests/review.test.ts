import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { JSDOM } from 'jsdom'
import { act, createElement, StrictMode } from 'react'
import { newProject, textAnchor, updateContent, type Project } from '../src/core/project.ts'
import { escapeTex } from '../src/core/tex-text.ts'
import { textDiff } from '../src/review/diff.ts'
import {
  decideReview, editProposal, openReview, reviewChanges, ReviewError, type Scope, type Target,
} from '../src/review/review.ts'

const manuscript = (source: string) => newProject('测试稿', {kind: 'manuscript', source})
const range = (id: string, text: string, from = 0): Target => ({id, text, label: `第 ${id} 段`, from, to: from + text.length})
const op = (target: Target, value: string, type = 'text.replace') => ({target: target.id, type, expected: target.text, value})
const group = (id: string, ops: ReturnType<typeof op>[], dependsOn: string[] = []) => ({id, summary: `修改 ${id}`, dependsOn, ops})
function grant(project: Project, targets: Target[], options: Partial<Scope> = {}): Scope {
  return {taskId: 'task1', documentId: project.id, baseRevision: 3, expires: Date.now() + 120_000, targets,
    direct: false, allowTex: false, protectNumbers: true, protectReferences: true, ...options}
}
const propose = ({taskId, documentId, baseRevision}: Scope, ...groups: ReturnType<typeof group>[]) =>
  ({taskId, documentId, baseRevision, protocol: 1, requestId: 'req1', groups})
const fail = (code: string) => (e: unknown) => e instanceof ReviewError && e.code === code
function fixture(text = '甲', value = '新甲', options: Partial<Scope> = {}, type = 'text.replace') {
  const p = manuscript(text), a = range('a', text), scope = grant(p, [a], options)
  const operation = op(a, value, type), proposal = propose(scope, group('g', [operation]))
  const review = openReview(p, scope, proposal)
  return {p, a, operation, scope, proposal, review}
}

test('only strict protocol 1 requests can address registered targets in the signed task and revision', () => {
  const {p, scope, proposal, operation} = fixture()
  const parse = (input: unknown) => openReview(p, scope, input)
  for (const input of [null, [], {}, {...proposal, requestId: ''}, {...proposal, groups: []},
    {...proposal, baseRevision: '3'}, {...proposal, groups: [{id: 'g', summary: 'a', ops: [operation]}]}]) {
    assert.throws(() => parse(input), ReviewError)
  }
  for (const input of [{...proposal, direct: true}, {...proposal, protocol: 2},
    {...proposal, groups: [{...proposal.groups[0], extra: true}]},
    propose(scope, group('g', [{...operation, type: 'path.write'}])),
    propose(scope, group('g', [{...operation, path: 'file'} as typeof operation]))]) {
    assert.throws(() => parse(input), fail('UNSUPPORTED'))
  }
  assert.throws(() => parse({...proposal, taskId: 'task2'}), fail('DENIED'))
  assert.throws(() => parse({...proposal, documentId: 'other'}), fail('DENIED'))
  assert.throws(() => parse({...proposal, baseRevision: 2}), fail('STALE'))
  assert.throws(() => parse(propose(scope, group('g', [{...operation, target: 'missing'}]))), fail('DENIED'))
  assert.throws(() => parse(propose(scope, group('g', [{...operation, value: '\ud800'}]))), fail('VALIDATION_FAILED'))
})

test('ambiguous physical ranges, duplicate IDs and cyclic or missing dependencies are refused', () => {
  const p = manuscript('甲乙丙'), a = range('a', '甲乙'), b = range('b', '乙丙', 1), c = range('c', '丙', 2)
  const scope = grant(p, [a, b, c])
  const g = group('g', [op(a, '甲')]), h = group('h', [op(c, '丁')])
  for (const proposal of [propose(scope, g, {...h, id: 'g'}), propose(scope, g, group('h', [op(b, '丁')])),
    propose(scope, g, group('h', [op(a, '戊')]))]) assert.throws(() => openReview(p, scope, proposal), fail('AMBIGUOUS'))
  for (const proposal of [propose(scope, {...g, dependsOn: ['h']}), propose(scope, {...g, dependsOn: ['g']}),
    propose(scope, {...g, dependsOn: ['h']}, {...h, dependsOn: ['g']})]) {
    assert.throws(() => openReview(p, scope, proposal), fail('VALIDATION_FAILED'))
  }
  assert.throws(() => openReview(p, {...scope, targets: [a, a]}, propose(scope, g)), fail('AMBIGUOUS'))
})

test('literal text is escaped in manuscript source, raw TeX needs a separate grant, receipts contain only metadata', () => {
  const literal = '\\textbf{实际结果} # % ~$ & _ ^'
  for (const allowTex of [true, false]) {
    const {p, review} = fixture('私密原文', literal, {allowTex})
    const result = decideReview(review, p, 'accept')
    assert.deepEqual(result.project.content, {kind: 'manuscript', source: escapeTex(literal)})
    assert.doesNotMatch(JSON.stringify(result.receipt), /原文|实际结果|修改 g/)
    assert.equal(result.receipt.status, 'APPLIED')
    const raw = fixture('私密原文', literal, {allowTex}, 'tex.replace')
    const apply = () => decideReview(raw.review, raw.p, 'accept')
    if (allowTex) assert.deepEqual(apply().project.content, {kind: 'manuscript', source: literal})
    else assert.throws(apply, fail('DENIED'))
  }
})

test('numbers and references retain sign, units, order and multiplicity, including selections inside a citation', () => {
  for (const [text, value] of [['增长 2.5\\%', '增长 -2.5\\%'], ['1 和 2', '2 和 1'], ['1 和 1', '改为 1'], ['5％', '5'],
    ['文献[12]', '文献 12'], ['见\\citep[页]{abc}', '见\\citep[页]{xyz}'], ['\\eqref{a}', '\\eqref{b}'], ['\\label{x}', '']]) {
    const sample = fixture(text, value, {allowTex: true}, 'tex.replace')
    assert.throws(() => decideReview(sample.review, sample.p, 'accept'), fail('DENIED'))
    const editable = fixture(text, value, {allowTex: true, protectNumbers: false, protectReferences: false}, 'tex.replace')
    assert.equal(decideReview(editable.review, editable.p, 'accept').receipt.status, 'APPLIED')
  }
  const p = manuscript('见\\cite{old}。'), a = range('a', 'old', 7), scope = grant(p, [a])
  const review = openReview(p, scope, propose(scope, group('g', [op(a, 'new')])))
  assert.equal(reviewChanges(review, p)[0].issue?.code, 'DENIED')
  assert.throws(() => decideReview(review, p, 'accept'), fail('DENIED'))
})

test('a literal selection cannot rename a surrounding TeX command or erase structure', () => {
  const p = manuscript('\\textbf{甲}'), a = range('a', 'textbf', 1), b = range('b', '甲', 8)
  const scope = grant(p, [a, b]), review = openReview(p, scope, propose(scope, group('rename', [op(a, 'emph')]), group('edit', [op(b, '乙')])))
  assert.throws(() => decideReview(review, p, 'accept', 'rename'), fail('DENIED'))
  assert.deepEqual(decideReview(review, p, 'accept', 'edit').project.content, {kind: 'manuscript', source: '\\textbf{乙}'})
  const raw = fixture('\\textbf{甲}', '乙')
  assert.throws(() => decideReview(raw.review, raw.p, 'accept'), fail('DENIED'))
})

test('a whole direct request fails atomically, then a human can correct a draft and revalidate before accepting', () => {
  const p = manuscript('甲乙2'), a = range('a', '甲'), b = range('b', '乙2', 1), scope = grant(p, [a, b], {direct: true})
  const proposal = propose(scope, group('g', [op(a, '新甲'), op(b, '乙3')]))
  const review = openReview(p, scope, proposal)
  for (const action of ['direct', 'accept'] as const) assert.throws(() => decideReview(review, p, action), fail('DENIED'))
  assert.deepEqual(p.content, {kind: 'manuscript', source: '甲乙2'})
  assert.equal(review.decisions.size, 0)
  const corrected = editProposal(review, 'b', '新乙2')
  assert.throws(() => decideReview(corrected, p, 'direct'), fail('DENIED'))
  const applied = decideReview(corrected, p, 'accept')
  assert.deepEqual(applied.project.content, {kind: 'manuscript', source: '新甲新乙2'})
  assert.throws(() => decideReview(applied.review, applied.project, 'direct'), fail('DENIED'))
  assert.throws(() => editProposal(applied.review, 'a', ''), fail('VALIDATION_FAILED'))
})

test('UTF-16 offsets track disjoint edits and comments, and reversing dependencies restores the original', () => {
  const source = '🌨甲，保留，甲。', p = manuscript(source)
  p.comments.push({id: 'c', anchor: textAnchor(source, 4, 6), created: 1, replies: [], resolved: false, text: '保留'})
  const a = range('a', '甲', 2), b = range('b', '甲', 7), scope = grant(p, [a, b])
  const proposal = propose(scope, group('second', [op(b, '乙')], ['first']), group('first', [op(a, '新甲')]))
  const review = openReview(p, scope, proposal)
  assert.throws(() => decideReview(review, p, 'accept', 'second'), fail('DENIED'))
  const rejected = decideReview(review, p, 'reject', 'first')
  assert.equal(rejected.project, p)
  assert.throws(() => decideReview(rejected.review, p, 'accept'), fail('DENIED'))
  const reopened = decideReview(rejected.review, p, 'reopen', 'first')
  const first = decideReview(reopened.review, p, 'accept', 'first')
  const second = decideReview(first.review, first.project, 'accept', 'second')
  assert.equal(second.receipt.pending, 0)
  assert.deepEqual(second.project.content, {kind: 'manuscript', source: '🌨新甲，保留，乙。'})
  assert.deepEqual(second.project.comments[0].anchor, {type: 'text', from: 5, to: 7, quote: '保留'})
  assert.throws(() => decideReview(second.review, second.project, 'revert', 'first'), fail('DENIED'))
  const oneLeft = decideReview(second.review, second.project, 'revert', 'second')
  assert.deepEqual(decideReview(oneLeft.review, oneLeft.project, 'revert', 'first').project, p)
  const bulk = decideReview(review, p, 'accept')
  assert.deepEqual(bulk.project, second.project)
  assert.deepEqual(decideReview(bulk.review, bulk.project, 'revert').project, p)
})

test('adjacent deletions can be restored in either order even when their positions coincide', () => {
  const p = manuscript('abc'), a = range('a', 'a'), b = range('b', 'b', 1), scope = grant(p, [b, a])
  const review = openReview(p, scope, propose(scope, group('b', [op(b, '')]), group('a', [op(a, '')])))
  const cancelling = openReview(p, scope, propose(scope, group('g', [op(a, 'ab'), op(b, '')])))
  assert.throws(() => decideReview(cancelling, p, 'accept'), fail('VALIDATION_FAILED'))
  const cleared = decideReview(review, p, 'accept')
  assert.deepEqual(cleared.project.content, {kind: 'manuscript', source: 'c'})
  for (const first of ['a', 'b']) {
    const step = decideReview(cleared.review, cleared.project, 'revert', first)
    assert.deepEqual(decideReview(step.review, step.project, 'revert').project, p)
  }
})

test('version, expected text, document, expiry and user edits are rechecked even for a reversal', () => {
  const {p, scope, proposal, review} = fixture('原文', '提案', {direct: true})
  const changed = updateContent(p, {kind: 'manuscript', source: '当前稿'})
  assert.throws(() => decideReview(review, changed, 'direct'), fail('STALE'))
  assert.throws(() => decideReview(review, {...p}, 'direct'), fail('STALE'))
  assert.throws(() => decideReview(review, manuscript('原文'), 'accept'), fail('DENIED'))
  assert.throws(() => decideReview(review, p, 'accept', 'g', scope.expires), fail('DENIED'))
  const {target, current, after} = reviewChanges(review, changed)[0].changes[0]
  assert.deepEqual([target.text, current, after], ['原文', '当前稿', '提案'])
  proposal.groups[0].ops[0].expected = '伪造原文'
  assert.throws(() => decideReview(openReview(p, scope, proposal), p, 'accept'), fail('STALE'))
  const accepted = decideReview(review, p, 'direct')
  const local = updateContent(accepted.project, {kind: 'manuscript', source: '人的新内容'})
  assert.throws(() => decideReview(accepted.review, local, 'revert'), fail('STALE'))
  assert.deepEqual(local.content, {kind: 'manuscript', source: '人的新内容'})
})

test('PPT fields match by slide and element, respect locks, leave styles alone and restore absent optional fields', () => {
  const p = newProject('演示', {kind: 'deck', width: 960, height: 540, slides: [{id: 's', background: '#fff', elements: [
    {id: 'e', type: 'rect', x: 12, y: 20, width: 150, height: 20, text: '原文', bold: true},
    {id: 'img', type: 'image', x: 1, y: 1, width: 10, height: 10},
  ]}]})
  const a = {id: 'a', slideId: 's', elementId: 'e', label: '标题', text: '原文'}, b = {id: 'b', slideId: 's', label: '备注', text: ''}
  const scope = grant(p, [a, b], {allowTex: true, direct: true})
  const proposal = propose(scope, group('g', [op(a, 'A & B'), op(b, '说明%')]))
  const review = openReview(p, scope, proposal), accepted = decideReview(review, p, 'direct')
  const deck = accepted.project.content
  assert.equal(deck.kind, 'deck')
  assert.equal(deck.slides[0].elements[0].text, 'A & B')
  assert.equal(deck.slides[0].elements[0].bold, true)
  assert.equal(deck.slides[0].notes, '说明%')
  assert.deepEqual(decideReview(accepted.review, accepted.project, 'revert').project, p)
  const locked = structuredClone(p)
  assert.equal(locked.content.kind, 'deck')
  locked.content.slides[0].elements[0].locked = true
  assert.throws(() => decideReview(review, locked, 'direct'), fail('DENIED'))
  assert.throws(() => decideReview(accepted.review, updateContent(accepted.project, {...deck, slides: [{...deck.slides[0], elements: []}]}), 'revert'), fail('STALE'))
  const raw = propose(scope, group('g', [op(a, 'B', 'tex.replace')]))
  assert.throws(() => decideReview(openReview(p, scope, raw), p, 'accept'), fail('DENIED'))
  const img = {...scope, targets: [{...a, elementId: 'img'}, b]}
  assert.throws(() => decideReview(openReview(p, img, proposal), p, 'accept'), fail('UNSUPPORTED'))
})

test('grapheme diff preserves line endings, emoji and long text without losing any characters', () => {
  const long = Array.from({length: 1000}, (_, n) => `第${n}句。`).join('')
  const pairs = [['甲乙丙丁', '甲新丙旧'], ['a\r\n👩‍🔬e\u0301', 'a\n👩‍🎨é'], ['旧' + long + '。', '新' + long + '！'], ['', '新增'], ['删除', '']]
  for (const [before, after] of pairs) {
    const d = textDiff(before, after)
    assert.equal(d.before.map(r => r.text).join(''), before)
    assert.equal(d.after.map(r => r.text).join(''), after)
    assert.equal(d.before.filter(r => !r.changed).map(r => r.text).join(''), d.after.filter(r => !r.changed).map(r => r.text).join(''))
  }
  assert.deepEqual(textDiff('甲乙丙丁', '甲新丙旧').after.filter(r => r.changed).map(r => r.text), ['新', '旧'])
  assert.equal(textDiff('👩‍🔬', '👩‍🎨').before[0].text, '👩‍🔬')
})

test('StrictMode and reopening apply once, preserve conflicts, show slide previews and recheck the live grant', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>')
  const hooks = registerHooks({load(url, context, next) {
    return url.endsWith('.css') ? {format: 'module', shortCircuit: true, source: 'export {}'} : next(url, context)
  }})
  const original = {window: globalThis.window, document: globalThis.document}
  Object.assign(globalThis, {window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true})
  try {
    const {ReviewDiff} = await import('../src/review/ReviewDiff.tsx')
    const {createRoot} = await import('react-dom/client')
    const el = document.getElementById('root')!, root = createRoot(el)
    const {scope, p, proposal} = fixture('原稿', '新稿', {direct: true})
    const commits: Project[] = [], receipts: Record<string, unknown>[] = []
    const props = {base: p, project: p, scope, proposal, commit: (next: Project) => commits.push(next), receipt: (data: Record<string, unknown>) => receipts.push(data)}
    const render = (project: Project) => act(() => root.render(createElement(StrictMode, null, createElement(ReviewDiff, {...props, project}))))
    try {
      await render(p)
      assert.equal(commits.length, 1)
      await render(commits[0])
      assert.equal(el.querySelector('del')?.textContent, '原')
      assert.equal(el.querySelector('ins')?.textContent, '新')
      await act(() => root.render(null))
      await render(commits[0])
      const undo = [...el.querySelectorAll('button')].find(b => b.textContent === '撤回本组')!
      await act(() => undo.click())
      assert.equal(commits[1], p)
      await act(() => root.render(null))
      await render(p)
      assert.deepEqual(receipts.map(r => r.status), ['APPLIED', 'REVERTED'])
      assert.doesNotMatch(JSON.stringify(receipts), /原稿|新稿/)
      await render(updateContent(p, {kind: 'manuscript', source: '我的稿件'}))
      assert.equal(el.querySelectorAll('.mrv-conflict .mrv-column').length, 3)
      assert.equal(el.querySelector('.mrv-current .mrv-text')?.textContent, '我的稿件')
      await act(() => root.render(null))
      const deck = newProject('演示稿', {kind: 'deck', width: 960, height: 540, slides: [{id: 's', background: '#fff', elements: [
        {id: 'e', type: 'text', x: 10, y: 20, width: 300, height: 50, text: '旧标题'},
      ]}]})
      const item = {id: 'a', slideId: 's', elementId: 'e', label: '首页', text: '旧标题'}
      const permission = grant(deck, [item]), change = propose(permission, group('g', [op(item, '新标题')]))
      const slideProps = {...props, base: deck, project: deck, scope: permission, proposal: change}
      await act(() => root.render(createElement(ReviewDiff, slideProps)))
      assert.deepEqual([...el.querySelectorAll('.mrv-frame .mdk-copy')].map(node => node.textContent), ['旧标题', '新标题'])
      assert.equal(el.querySelectorAll('.mrv-frame > span').length, 2)
      assert.equal(receipts.at(-1)?.status, 'PENDING')
      // An in-place grant change between preview and click must be caught even without a React render.
      permission.targets = []
      const accept = [...el.querySelectorAll('button')].find(b => b.textContent === '接受本组')!
      await act(() => accept.click())
      assert.equal(commits.length, 2)
      assert.equal(receipts.at(-1)?.status, 'DENIED')
      await act(() => root.render(null))
      await act(() => root.render(createElement(ReviewDiff, {...props, proposal: {...proposal, groups: []}})))
      assert.equal(receipts.at(-1)?.requestId, 'req1')
      assert.equal(receipts.at(-1)?.status, 'VALIDATION_FAILED')
      assert.equal(commits.length, 2)
    } finally {await act(() => root.unmount())}
  } finally {
    hooks.deregister()
    dom.window.close()
    Object.assign(globalThis, original)
    Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
  }
})
