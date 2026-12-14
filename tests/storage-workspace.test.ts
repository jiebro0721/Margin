import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newProject, toBase64 } from '../src/core/project.ts'
import { backupWorkspace, openTab, restoreWorkspace, single } from '../src/core/workspace.ts'

// Node has no IndexedDB. Model the session store's request callbacks, with
// structured clones and transaction-local writes that can be rolled back.
function sessionStore() {
  const state = {records: new Map<string, unknown>(), blobWrites: 0, fail: false}
  function request(read: () => unknown, done: () => void) {
    const handle = {result: undefined as unknown, onsuccess: () => {}}
    queueMicrotask(() => {
      handle.result = read()
      handle.onsuccess()
      done()
    })
    return handle
  }
  function transaction() {
    const changes = new Map(state.records)
    let pending = 0, aborted = false
    const tx = {
      oncomplete: () => {}, onabort: () => {},
      abort() { aborted = true; queueMicrotask(() => tx.onabort()) },
      objectStore: () => ({
        get(key: string) {
          pending++
          return request(() => structuredClone(changes.get(key)), () => {
            if (!--pending && !aborted) {
              state.records = changes
              tx.oncomplete()
            }
          })
        },
        put(value: unknown, key: string) {
          if (value instanceof Blob) state.blobWrites++
          if (state.fail && key === 'last') throw Error('模拟超出磁盘配额')
          changes.set(key, structuredClone(value))
        },
        delete(key: string) { changes.delete(key) },
      }),
    }
    return tx
  }
  const database = {open: () => request(() => ({transaction}), () => {})}
  return {state, database}
}

test('recovery keeps legacy drafts, reuses blobs, survives concurrent replacement and rolls back failed edits', async () => {
  const {state, database} = sessionStore()
  const old = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
  Object.defineProperty(globalThis, 'indexedDB', {value: database, configurable: true})
  try {
    const base64 = toBase64(new Uint8Array(2 * 1024 * 1024).fill(0x35))
    const project = newProject('草稿', {kind: 'manuscript', source: '主文件', tex: {engine: 'xelatex', entry: 'a.ltx',
      files: [{path: 'font.ttf', base64}, {path: 'chapter.tex', text: '\ufeff开头'}, {path: 'copy.ttf', base64}]}})
    project.checkpoints.push({label: '旧版', created: 1, content: project.content, comments: []})
    const tab = openTab(project, {name: 'paper.margin', handle: 'private', digest: 'private'}, true)
    state.records.set('last', {active: tab.key, tabs: [{key: tab.key, project, view: tab.view, dirty: false, name: tab.file!.name}]})
    const legacy = (await restoreWorkspace())!
    assert.deepEqual(legacy.tabs[0].project, project)
    assert.equal(legacy.tabs[0].saved, legacy.tabs[0].project)
    await backupWorkspace(single(tab))
    assert.equal(state.blobWrites, 1)
    assert.ok(JSON.stringify(state.records.get('last')).length < 2048)
    await backupWorkspace(single({...tab, view: {...tab.view, from: 1}}))
    assert.ok(project.content.kind === 'manuscript')
    const edited = {...project, content: {...project.content, source: '已修改'}}
    const next = single({...tab, project: edited})
    await backupWorkspace(next)
    const restored = (await restoreWorkspace())!
    assert.deepEqual(restored.tabs[0].project, edited)
    assert.equal(restored.tabs[0].saved, undefined)
    assert.deepEqual(restored.tabs[0].file, {name: 'paper.margin'})
    await backupWorkspace(restored)
    assert.equal(state.blobWrites, 1)

    // Another window replaced the whole workspace after our last backup.
    state.records = new Map<string, unknown>([['last', {tabs: [], resources: []}], ['binary:unrelated', 'keep']])
    await backupWorkspace(next)
    assert.equal(state.blobWrites, 2)
    assert.equal(state.records.get('binary:unrelated'), 'keep')
    state.fail = true
    await assert.rejects(backupWorkspace(single(openTab(newProject('另存', {kind: 'manuscript', source: ''})))), /配额/)
    assert.deepEqual((await restoreWorkspace())!.tabs[0].project, edited)
    state.fail = false
    await backupWorkspace(single(openTab(newProject('另存', {kind: 'manuscript', source: ''}))))
    assert.deepEqual([...state.records.keys()].sort(), ['binary:unrelated', 'last'])
  } finally {
    if (old) Object.defineProperty(globalThis, 'indexedDB', old)
    else Reflect.deleteProperty(globalThis, 'indexedDB')
  }
})
