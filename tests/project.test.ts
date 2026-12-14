import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changeSuggestion, decodeProject, encodeProject, fromBase64, located, newProject, textAnchor, toBase64, updateContent } from '../src/core/project.ts'

function sample() {
  const source = '一🌨二、三、三。'
  const p = newProject('样例', {kind: 'manuscript', source})
  p.comments.push({id: 'a', anchor: textAnchor(source, 5, 6), text: '调整', created: 1, replies: [], resolved: false,
    suggestion: {state: 'pending', before: '三', after: '第三'}})
  return p
}

test('review rebase uses UTF-16 ranges, not a global replace; local revert keeps later edits', () => {
  const p = updateContent(sample(), {kind: 'manuscript', source: '新一🌨二、三、三。'})
  assert.equal(located(p.content, p.comments[0].anchor), true)
  const accepted = changeSuggestion(p, 'a', 'accepted')
  assert.deepEqual(accepted.content, {kind: 'manuscript', source: '新一🌨二、第三、三。'})
  const more = updateContent(accepted, {kind: 'manuscript', source: '新一🌨二、第三、三。四'})
  assert.deepEqual(changeSuggestion(more, 'a', 'reverted').content, {kind: 'manuscript', source: '新一🌨二、三、三。四'})
})

test('overlap is a conflict, not a guess, even with repeated text available', () => {
  const p = updateContent(sample(), {kind: 'manuscript', source: '一🌨二、四、三。'})
  assert.equal(located(p.content, p.comments[0].anchor), false)
  assert.throws(() => changeSuggestion(p, 'a', 'accepted'), /已变化/)
})

test('adding a package and changing an equation keeps an untouched comment between both edits', () => {
  const source = '\\documentclass{article}\n\\begin{document}\nKeep the comment in its original paragraph.\n\\[a\\]\n\\end{document}'
  const project = newProject('编号', {kind:'manuscript',source})
  const start = source.indexOf('comment')
  project.comments.push({id:'test',anchor:textAnchor(source,start,start+7),text:'保留',created:1,replies:[],resolved:false})
  const next = updateContent(project, {kind:'manuscript',source:source.replace('\\begin','\\usepackage{amsmath}\n\\begin').replace('\\[a\\]','\\begin{equation}a\\tag{A}\\end{equation}')})
  assert.ok(located(next.content,next.comments[0].anchor))
})

test('project round trip includes binary provenance, rejects unknown versions and external images', () => {
  const data = crypto.getRandomValues(new Uint8Array(60001))
  const p = {...sample(), original: {name: '稿件.docx', base64: toBase64(data)}}
  assert.deepEqual(decodeProject(encodeProject(p)), p)
  assert.deepEqual(fromBase64(p.original.base64), data)
  assert.throws(() => decodeProject(new TextEncoder().encode('{"version":2}')), /版本/)
  assert.throws(() => encodeProject(newProject('不可信', {kind: 'deck', width: 100, height: 100,
    slides: [{id: 's', background: '#fff', elements: [{id: 'p', x: 0, y: 0, width: 100, height: 100,
      type: 'image', src: 'https://example.com/p.png'}]}]})), /完整性/)
})
