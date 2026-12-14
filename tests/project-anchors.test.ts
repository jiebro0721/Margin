import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Manuscript } from '../src/core/model.ts'
import {
  changeSuggestion, decodeProject, encodeProject, located, manuscriptText, newProject, textAnchor, updateContent,
  type Project, type Thread,
} from '../src/core/project.ts'
import { commit, openTab, travel } from '../src/core/workspace.ts'
import { threadLocations } from '../src/studio/insights.ts'
import { editFile } from '../src/tex/files.ts'

const source = '🌨 结论。再次写下结论。'
const from = source.indexOf('结论'), to = from + 2
const first = '章节一/正文.tex', second = '章节二/正文.tex'

function fixture() {
  const body = {kind: 'manuscript', source, tex: {entry: '论文.tex', engine: 'xelatex', files: [
    {path: first, text: source}, {path: second, text: source}, {path: '空.bib', text: ''}, {path: '图.png', base64: 'AA=='},
  ]}, regions: [{page: 1, x: 0, y: 0, w: 1, h: 1, method: 'text', text: '结论', tex: '结论', from, to, locked: false}]} satisfies Manuscript
  const project = newProject('批注', body)
  const thread = (id: string, path?: string): Thread => ({id, text: '复核', anchor: textAnchor(source, from, to, path),
    created: 0, replies: [], resolved: false})
  project.comments = [thread('entry'), thread('first', first), thread('second', second)]
  project.comments[1].suggestion = {before: '结论', after: '初步结果', state: 'pending'}
  return {body, project}
}

function manuscript(project: Project) {
  assert.ok(project.content.kind === 'manuscript')
  return project.content
}

test('file lookup distinguishes the entry, empty text, missing files and binary attachments', () => {
  const {body} = fixture()
  const changed = editFile(body, first, '子文件')
  assert.equal(manuscriptText(changed), source)
  assert.equal(manuscriptText(changed, body.tex.entry), source)
  assert.equal(manuscriptText(changed, first), '子文件')
  assert.equal(manuscriptText(changed, '空.bib'), '')
  assert.ok(located(changed, textAnchor('', 0, 0, '空.bib')))
  for (const path of ['正文.tex', '图.png', '']) {
    assert.equal(manuscriptText(changed, path), undefined)
    assert.equal(located(changed, textAnchor('', 0, 0, path)), false)
  }
  assert.equal(located(changed, textAnchor(source, from, to, first)), false)
  assert.equal(located(changed, textAnchor(source, from, to, body.tex.entry)), false)
})

test('each file rebases its own UTF-16 offsets and only the entry moves proof regions', () => {
  const {body, project} = fixture()
  const prefix = '新🌿\r\n'
  const child = editFile(body, first, prefix + source)
  const changed = updateContent(project, child)
  assert.equal(changed.comments[0], project.comments[0])
  assert.equal(changed.comments[2], project.comments[2])
  assert.equal(manuscript(changed).regions, body.regions)
  const both = editFile({...child, source: '序' + source}, second, source.slice(2))
  const next = updateContent(project, both)
  assert.deepEqual(next.comments.map(c => c.anchor), [
    textAnchor('序' + source, from + 1, to + 1),
    textAnchor(prefix + source, from + prefix.length, to + prefix.length, first),
    textAnchor(source.slice(2), from - 2, to - 2, second),
  ])
  assert.ok(next.comments.every(c => located(next.content, c.anchor)))
  assert.equal(manuscript(next).regions![0].from, from + 1)
  assert.deepEqual(decodeProject(encodeProject(next)), next)
  const mainOnly = updateContent(next, {kind: 'manuscript', source})
  assert.equal(mainOnly.comments[1], next.comments[1])
  assert.equal(mainOnly.comments[2], next.comments[2])
})

test('overlapping edits detach even when the entry, sibling and later text match the quote', () => {
  const {body, project} = fixture()
  const changed = updateContent(project, editFile(body, first, source.replace('结论', '假设')))
  assert.deepEqual(changed.comments[1].anchor, {...project.comments[1].anchor, detached: true})
  assert.equal(located(changed.content, changed.comments[1].anchor), false)
  assert.throws(() => changeSuggestion(changed, 'first', 'accepted'), /已变化/)
  assert.equal(changeSuggestion(changed, 'first', 'rejected').content, changed.content)
  assert.deepEqual(threadLocations(project).map(t => t.group), ['开篇', first, second])
  const row = threadLocations(changed)[1]
  assert.equal(row.group, '待定位')
  assert.equal(row.quote, '')
})

test('accept and revert edit only the addressed child and preserve later local changes', () => {
  const {body, project} = fixture()
  const later = source.lastIndexOf('结论')
  project.comments.push({...project.comments[0], id: 'later', anchor: textAnchor(source, later, later + 2, first)})
  const accepted = changeSuggestion(project, 'first', 'accepted')
  const text = source.replace('结论', '初步结果')
  assert.deepEqual(accepted.content, editFile(body, first, text))
  assert.deepEqual(accepted.comments[1].anchor, textAnchor(text, from, to + 2, first))
  assert.deepEqual(accepted.comments[3].anchor, textAnchor(text, later + 2, later + 4, first))
  const edited = updateContent(accepted, editFile(manuscript(accepted), first, '序' + text))
  const reverted = changeSuggestion(decodeProject(encodeProject(edited)), 'first', 'reverted')
  assert.deepEqual(reverted.content, editFile(body, first, '序' + source))
  assert.deepEqual(reverted.comments[1].anchor, textAnchor('序' + source, from + 1, to + 1, first))
  assert.ok(reverted.comments.every(c => located(reverted.content, c.anchor)))
  assert.equal(body.tex.files[0].text, source)
})

test('removing a file detaches permanently until undo or restoring its own saved snapshot', () => {
  const {body, project} = fixture()
  project.checkpoints.push({label: '初稿', created: 1, content: body, comments: project.comments})
  const removed = updateContent(project, {...body, tex: {...body.tex, files: body.tex.files.slice(1)}})
  assert.deepEqual(removed.comments[1].anchor, {...project.comments[1].anchor, detached: true})
  assert.equal(located(body, removed.comments[1].anchor), false)
  const added = updateContent(removed, body)
  assert.throws(() => changeSuggestion(added, 'first', 'accepted'), /已变化/)
  const undo = travel(commit(openTab(project), removed, '移除子文件'), 'undo')
  assert.equal(undo.project, project)
  assert.equal(travel(undo, 'redo').project, removed)
  const reopened = decodeProject(encodeProject(removed))
  const {content, comments} = reopened.checkpoints[0]
  assert.ok(located(content, comments[1].anchor))
  const restored = changeSuggestion({...reopened, content, comments}, 'first', 'accepted')
  assert.deepEqual(restored.content, editFile(body, first, source.replace('结论', '初步结果')))
})

test('packed snapshots keep the offsets of each revision despite sharing file payloads', () => {
  const {body, project} = fixture()
  body.tex.files.push({path: '附录.txt', text: 'a'.repeat(4 * 1024 * 1024)})
  project.checkpoints.push({label: '初稿', created: 1, content: body, comments: project.comments})
  const saved = encodeProject(updateContent(project, editFile(body, first, '新版' + source)))
  assert.equal(new TextDecoder().decode(saved.subarray(0, 8)), 'MARGIN2\n')
  const reopened = decodeProject(saved), initial = reopened.checkpoints[0]
  assert.deepEqual(reopened.comments[1].anchor, textAnchor('新版' + source, from + 2, to + 2, first))
  assert.deepEqual(initial.comments[1].anchor, project.comments[1].anchor)
  assert.ok(located(initial.content, initial.comments[1].anchor))
})

test('project and checkpoint validation reject invalid paths and unlocatable live child anchors', () => {
  const {body, project} = fixture()
  const anchor = textAnchor(source, from, to, first)
  for (const patch of [{path: '../正文.tex', detached: true}, {path: '图.png', detached: true}, {path: body.tex.entry},
    {path: '不存在.tex'}, {path: '空.bib'}, {quote: '错'}, {from: to, to: from}]) {
    const comments = [{...project.comments[1], anchor: {...anchor, ...patch}}]
    for (const p of [{...project, comments}, {...project, checkpoints: [{label: '历史', created: 1, content: body, comments}]}]) {
      assert.throws(() => encodeProject(p), /完整性/)
      assert.throws(() => decodeProject(new TextEncoder().encode(JSON.stringify(p))), /工程结构/)
    }
  }
})
