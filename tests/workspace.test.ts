import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commit, openTab, travel } from '../src/core/workspace.ts'
import { sampleProject } from '../src/core/examples.ts'
import { decodeProject, encodeProject } from '../src/core/project.ts'

test('typing merges but never crosses an explicit save or a new branch', () => {
  const p = sampleProject(), a = {...p, title: 'A'}, b = {...p, title: 'B'}, c = {...p, title: 'C'}
  const first = commit(openTab(p), a, '输入', true, 1000)
  const second = commit(first, b, '输入', true, 1150)
  assert.equal(second.undo.length, 1)
  const third = commit({...second, saved: b}, c, '输入', true, 1200)
  assert.equal(third.undo.length, 2)
  assert.equal(travel(third, 'undo').project, b)
  assert.equal(travel(travel(third, 'undo', 2), 'redo', 2).project, c)
  assert.equal(commit(travel(third, 'undo'), a, '输入').redo.length, 0)
  assert.deepEqual(decodeProject(encodeProject(p)), p)
})
