import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { sampleProject } from '../src/core/examples.ts'
import { budget, checkSlides, progress, sample, threadLocations } from '../src/studio/insights.ts'
import { copyRecipe, designRecipe, examples, moveView, parseRecipe, recipeLimit, skillIds } from '../src/studio/recipe.ts'
import { canRun, deleteData, emptyData, install, readCatalog, readData, saveData, updateCatalog, type Store } from '../src/studio/store.ts'

function memory(): Store {
  const values = new Map<string, string>()
  return {getItem: key => values.get(key) ?? null, setItem: (key, text) => values.set(key, text), removeItem: key => values.delete(key)}
}

const tracker = {id: 'review-tracker', version: '1.0.0', api: 1, views: ['thread-list', 'section-progress'],
  commands: ['anchor.reveal', 'progress.filter'], capabilities: ['threads.read', 'ownState.write'], network: [], storageVersion: 1}

test('portable recipes round trip through the same parser as a minimal agent proposal', () => {
  assert.equal(parseRecipe(tracker).name, tracker.id)
  for (const recipe of examples) {
    const copy = parseRecipe(JSON.stringify(recipe))
    assert.deepEqual(copy, recipe)
    assert.deepEqual(designRecipe(copy), recipe)
    const modified = copyRecipe(recipe)
    assert.notEqual(modified.id, recipe.id)
    assert.deepEqual(modified.views, recipe.views)
    assert.notEqual(modified.views, recipe.views)
  }
  assert.deepEqual(examples[0].skills, skillIds)
  assert.equal(skillIds.length, 10)
  assert.ok(skillIds.includes('pre-submission-reviewer') && skillIds.includes('paper-writer'))
  assert.deepEqual(examples[1].skills, [])
})

test('untrusted recipes cannot add commands, links, code, state or permissions, or underdeclare reads', () => {
  for (const patch of [
    {network: ['https://example.com']}, {id: '../mine'}, {name: 'javascript:alert(1)'}, {description: 'https://example.com'},
    {name: '<script>run()</script>'}, {js: 'alert(1)'}, {url: '//example.com'}, {data: {}}, {projects: ['*']}, {approved: true},
    {views: []}, {views: ['thread-list', 'thread-list']}, {views: ['unknown']}, {api: 2}, {storageVersion: 2},
    {commands: ['anchor.reveal']}, {commands: [...tracker.commands, 'document.edit']},
    {capabilities: []}, {capabilities: ['threads.read', 'threads.read']}, {capabilities: [...tracker.capabilities, 'document.read']},
    {skills: ['paper-writer']}, {skills: ['unknown']}, {budgetMinutes: 0}, {budgetMinutes: 30.5},
  ]) assert.throws(() => parseRecipe({...tracker, ...patch}), JSON.stringify(patch))
  assert.throws(() => parseRecipe('{'), /JSON/)
  assert.throws(() => parseRecipe('中'.repeat(recipeLimit / 2)), /32 KiB/)
  assert.throws(() => parseRecipe({...examples[0], skills: ['not-a-real-skill']}))
  assert.throws(() => parseRecipe({...examples[1], target: 'manuscript'}))
})

test('editing the ordered panel list recomputes the smallest command and capability sets', () => {
  const original = examples[0]
  const views = moveView(original.views, 2, 0)
  assert.equal(views[0], 'evidence')
  assert.equal(original.views[0], 'section-progress')
  assert.equal(moveView(views, -1, 1), views)
  const slim = designRecipe({...original, views: ['evidence'], owner: true})
  assert.deepEqual(slim.commands, ['evidence.add'])
  assert.deepEqual(slim.capabilities, ['ownState.write'])
  assert.deepEqual(slim.skills, [])
  assert.equal(slim.owner, true)
  const outline = designRecipe({...slim, views: ['outline']})
  assert.equal(outline.owner, false)
  assert.deepEqual(outline.capabilities, ['document.read'])
  assert.throws(() => designRecipe({...original, views: ['timing']}))
})

test('every project confirms permissions separately, including after a personal recipe changes', () => {
  const store = memory(), a = sampleProject(), b = sampleProject(), recipe = examples[0]
  assert.throws(() => install('project', recipe, a, []), /逐项/)
  assert.throws(() => install('project', recipe, a, ['threads.read', 'threads.read', 'threads.read', 'threads.read']), /逐项/)
  const first = install('personal', recipe, a, recipe.capabilities)
  const list = updateCatalog(store, a.id, [], undefined, first)
  assert.equal(canRun(first, a), true)
  assert.equal(canRun(readCatalog(store, b.id)[0], b), false)
  assert.throws(() => readData(store, first, b))
  assert.throws(() => updateCatalog(store, b.id, list, undefined, first), /已有/)
  const second = install('personal', recipe, b, recipe.capabilities, first)
  const before = updateCatalog(store, b.id, list, first, second)
  assert.equal(canRun(second, a), true)
  const changed = designRecipe({...recipe, views: [...recipe.views, 'checklist']})
  const replacement = install('personal', changed, b, changed.capabilities, second)
  updateCatalog(store, b.id, before, second, replacement)
  assert.equal(canRun(replacement, a), false)
  assert.equal(canRun(replacement, b), true)
  assert.throws(() => updateCatalog(store, a.id, list, first), /已变化/)
  assert.throws(() => install('project', examples[1], a, []), /适用/)
  assert.equal(canRun(install('personal', examples[1], a, []), a), false)
})

test('private data stays out of the project, recipe, duplicate, and other scopes, and survives uninstall until erased', () => {
  const store = memory(), project = sampleProject(), frozen = JSON.stringify(project), recipe = parseRecipe(tracker)
  const first = install('project', recipe, project, recipe.capabilities)
  let items = updateCatalog(store, project.id, [], undefined, first)
  const data = emptyData()
  data.threads.push({id: project.comments[0].id, owner: '责任作者甲', done: true})
  saveData(store, first, project, data)
  assert.deepEqual(readData(store, first, project), data)
  assert.deepEqual(readCatalog(store, 'other'), [])
  assert.ok(!JSON.stringify(items).includes('责任作者甲'))
  const copy = install('project', copyRecipe(recipe), project, recipe.capabilities)
  items = updateCatalog(store, project.id, items, undefined, copy)
  assert.deepEqual(readData(store, copy, project), emptyData())
  const other = install('personal', recipe, project, recipe.capabilities)
  items = updateCatalog(store, project.id, items, undefined, other)
  assert.deepEqual(readData(store, other, project), emptyData())
  const stopped = {...first, projects: []}
  items = updateCatalog(store, project.id, items, first, stopped)
  assert.throws(() => readData(store, stopped, project))
  assert.throws(() => readData(store, first, project))
  assert.throws(() => saveData(store, first, project, data))
  items = updateCatalog(store, project.id, items, stopped)
  assert.throws(() => readData(store, first, project))
  const restored = install('project', recipe, project, recipe.capabilities)
  updateCatalog(store, project.id, items, undefined, restored)
  assert.deepEqual(readData(store, restored, project), data)
  deleteData(store, restored, project.id)
  assert.deepEqual(readData(store, restored, project), emptyData())
  assert.equal(JSON.stringify(project), frozen)
})

test('sample, chapter statistics and detached locations are independent of the real manuscript', () => {
  const {project, data} = sample(false), {project: other} = sample(false)
  const rows = threadLocations(project)
  assert.deepEqual(rows.map(row => row.group), ['开篇', '1 · 研究背景', '4 · 结论'])
  assert.equal(progress(rows, data).pending, 2)
  data.threads.push({id: rows[1].id, owner: 'A', done: true})
  assert.equal(progress(rows, data).groups[1].pending, 0)
  assert.equal(project.comments[1].resolved, false)
  const anchor = project.comments[1].anchor
  assert.ok(anchor.type === 'text')
  anchor.detached = true
  assert.equal(threadLocations(project)[1].group, '待定位')
  assert.equal(threadLocations(other)[1].group, '1 · 研究背景')
})

test('delivery checks and speaking time use actual slides and exclude removed pages', () => {
  const {project, data} = sample(true), deck = project.content
  assert.ok(deck.kind === 'deck')
  assert.equal(budget(deck, data, 10).over, 30)
  assert.equal(budget(deck, data, 11).over, 0)
  assert.deepEqual(checkSlides(deck).map(result => result.overflow.length), [0, 1, 0])
  deck.slides[0].elements[0].x = -10
  assert.equal(checkSlides(deck)[0].out, 1)
  deck.slides.splice(0, 1)
  assert.equal(budget(deck, data, 10).total, 540)
  data.timings.pop()
  assert.equal(budget(deck, data, 10).missing, 1)
})

test('Studio requires explicit candidate approval and an independent click to open DSH review', async t => {
  const dom = new JSDOM('<main></main>', {url: 'https://margin.test'})
  const {window} = dom, {document, localStorage} = window
  window.HTMLDialogElement.prototype.showModal = function () {this.open = true}
  window.HTMLDialogElement.prototype.close = function () {this.open = false}
  for (const [name, value] of Object.entries({window, document, localStorage, IS_REACT_ACT_ENVIRONMENT: true})) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, {value, configurable: true})
    t.after(() => {if (previous) Object.defineProperty(globalThis, name, previous); else Reflect.deleteProperty(globalThis, name)})
  }
  // Node runs the actual component with a DOM. CSS is handled by Vite in the app.
  const css = registerHooks({load(url, ctx, next) {
    if (url.endsWith('.css')) return {format: 'module', source: 'export {}', shortCircuit: true}
    return next(url, ctx)
  }})
  const {Studio} = await import('../src/studio/Studio.tsx').finally(() => css.deregister())
  const {createRoot} = await import('react-dom/client')
  const root = createRoot(document.querySelector('main')!)
  const project = sampleProject(), calls: (string | undefined)[] = []
  const candidate = {...examples[0], id: 'candidate', name: '候选演示'}
  const button = (name: string) => {
    const found = [...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(name) || b.getAttribute('aria-label') === name)
    assert.ok(found, `missing button ${name}`)
    return found
  }
  const click = (name: string) => act(async () => {button(name).click()})
  const render = (offer: unknown) => act(() => root.render(createElement(Studio, {project, close() {}, candidate: offer, review: skill => calls.push(skill)})))
  try {
    await render(candidate)
    assert.match(document.body.textContent, /Agent 候选/)
    await click('样稿试用'); await click('论文技能')
    assert.equal(button('投稿前预审').disabled, true)
    assert.equal(localStorage.length, 0)
    await click('安装工作台')
    assert.ok(button('安装并启用').disabled)
    const checks = [...document.querySelectorAll<HTMLInputElement>('.st-permissions input')]
    assert.equal(checks.length, candidate.capabilities.length)
    for (const checkbox of checks) {
      assert.equal(checkbox.checked, false)
      assert.ok(button('安装并启用').disabled)
      await act(() => checkbox.click())
    }
    assert.equal(localStorage.length, 0)
    await click('安装并启用'); await click('论文技能')
    assert.deepEqual(calls, [])
    await click('投稿前预审')
    assert.deepEqual(calls, ['pre-submission-reviewer'])
    await render({...candidate, version: '2.0.0'})
    await click('安装工作台'); await click('审查更新')
    assert.ok(button('保存并启用').disabled)
    assert.equal(readCatalog(localStorage, project.id)[0].recipe.version, '1.0.0')
    await click('返回'); await click('取消')
    await click('停用')
    assert.equal(document.querySelector('.st-board'), null)
    await click('启用工作台')
    assert.ok(button('确认启用').disabled)
    await click('返回'); await click('卸载工作台'); await click('确认卸载')
    assert.equal(readCatalog(localStorage, project.id).length, 0)

    await click('PPT 工作台'); await click('复制并改造'); await click('添加时长预算')
    const drop = new window.Event('drop', {bubbles: true, cancelable: true})
    Object.defineProperty(drop, 'dataTransfer', {value: {getData: () => 'timing'}})
    await act(() => {document.querySelector('.st-draggable')!.dispatchEvent(drop)})
    assert.match(document.querySelector('.st-draggable')!.textContent, /时长预算/)
    await click('样稿试用')
    assert.match(document.body.textContent, /超时 0 分 30 秒/)
    let file: {name: string; data: Uint8Array} | undefined
    Object.defineProperty(window, 'margin', {value: {save(payload: NonNullable<typeof file>) {file = payload; return {name: payload.name}}}})
    await click('下载配方')
    assert.ok(file)
    assert.match(file.name, /\.workbench\.json$/)
    const exported = parseRecipe(new TextDecoder().decode(file.data))
    assert.notEqual(exported.id, examples[1].id)
    assert.equal(exported.views[0], 'timing')
    assert.equal(readCatalog(localStorage, project.id).length, 0)
    assert.deepEqual(calls, ['pre-submission-reviewer'])
  } finally {await act(() => root.unmount()); window.close()}
})
