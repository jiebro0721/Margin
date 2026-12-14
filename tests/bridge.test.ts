import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setImmediate} from 'node:timers/promises'
import type {SessionResult} from '../src/desktop.d.ts'
import {newProject} from '../src/core/project.ts'
import {openReview, decideReview} from '../src/review/review.ts'
import {issueScope, replyFor, revisionOf, taskFor} from '../src/session/scope.ts'
import {examples, parseRecipe} from '../src/studio/recipe.ts'

const require = createRequire(import.meta.url)
const {apply, inject} = require('../bridge/index.js')
const lock = require('../bridge/supervisor-lock.json')
const {createBridge}: {createBridge(): {run(input: unknown): Promise<SessionResult>; dispose(): void}} = require('../desktop/bridge.cjs')
const root = fileURLToPath(new URL('../bridge/', import.meta.url))
const temp = resolve('.cache/bridge-test')
const skillRoot = process.env.MARGIN_TEST_SUPERVISOR_SKILLS
const reviewer = 'pre-submission-reviewer'
const writer = 'paper-writer'

interface Message {id: string; role: string; source: {kind: string}; content: {text: string}[]}
interface Command {name: string; handler(input: unknown): Promise<{kind: string; text: string}>}
interface Tool {name: string; execute(input: unknown, exec: unknown): Promise<unknown>}
interface Registry {get(name: string, agent?: unknown): Tool | undefined; getAll(agent?: unknown): Tool[]}
type Row = {name: string; path: string; provider: string; source: string; resourceBase: {kind: string; path: string}; invocation: {modelInvocable: boolean}}

const summary = (dir: string, name: string): Row => ({name, provider: 'filesystem', source: 'custom',
  invocation: {modelInvocable: true}, path: join(dir, name, 'SKILL.md'), resourceBase: {kind: 'directory', path: join(dir, name)}})

async function load(row: Row) {
  const content = (await readFile(row.path, 'utf8')).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()
  return {...row, content}
}

function environment(t: TestContext, catalog: Row[] = []) {
  const commands = new Map<string, Command>()
  const listeners = new Map<string, (...args: unknown[]) => void>()
  const builtin = new Set(['read', 'skill', 'web_search'])
  const cleanup: (() => void)[] = []
  const messages: Message[] = []
  const agent = {id: randomUUID(), session: {}, followup(message: Message) { messages.push(message) }}
  let registry: Registry
  const skillTool = {name: 'skill'}
  const restricted = new Set<string>()
  const tools = {
    get size() {return registry.getAll(agent).length},
    get: (name: string) => registry.get(name, agent),
    has: (name: string, scope: unknown = agent) => !!registry.get(name, scope),
  }
  let live = agent
  let turn = 1
  const ctx = {
    agents: {get: (id: string) => id === live.id ? live : undefined,
      turnBoundaryOf: () => ({openTurnStartSeq: 1, lastTurn: turn})},
    commands: {register: (command: Command) => commands.set(command.name, command)},
    tools: {include(source: Registry) {registry = source}, get(name: string, scope: unknown) {
      assert.equal(scope, agent)
      if (restricted.has(name)) return undefined
      if (builtin.has(name)) return name === 'skill' ? skillTool : {name}
      return registry.get(name, scope)
    }},
    workingDirectory: {get: () => temp, host: () => undefined},
    skills: {
      snapshot: ({scope}: {scope: unknown}) => {assert.equal(scope, agent); return {complete: true, skills: catalog}},
      get: (name: string) => load(catalog.find(row => row.name === name)!),
    },
    effect: (effect: () => () => void) => cleanup.push(effect()),
    on: (event: string, fn: (...args: unknown[]) => void) => listeners.set(event, fn),
  }
  apply(ctx)
  const desktop = createBridge()
  function unload() { cleanup.splice(0).forEach(dispose => dispose()) }
  t.after(() => { desktop.dispose(); unload() })
  const signal = new AbortController().signal
  const emit = (name: string, ...args: unknown[]) => listeners.get(name)!(...args)
  const command = (name: string) => commands.get(name)!.handler({agent, signal, rawInput: ''})
  async function issue() {
    const response = await command('margin-pair')
    assert.equal(response.kind, 'success', response.text)
    const code = /(?:[A-F\d]{4}-){3}[A-F\d]{4}/.exec(response.text)?.[0]
    assert.ok(code)
    return code
  }
  async function pair() {
    const code = await issue()
    const response = await desktop.run({action: 'pair', code: code.toLowerCase().replaceAll('-', '')})
    assert.equal(response.ok, true, response.error)
    assert.equal(response.sessionId, agent.id)
    return {response, code}
  }
  async function call(name: string, args: unknown, caller: unknown = agent) {
    return tools.get(name)!.execute(args, {agent: caller, signal})
  }
  const poll = async () => (await desktop.run({action: 'poll'})).events
  function observe(name: string, value: unknown, caller = agent, isError = false) {
    emit('tools/result', {name: 'skill', callId: 'call-1', agent: caller, definition: skillTool, toolStep: {}, arguments: {name}, signal}, {isError, value})
  }
  return {command, issue, pair, tools, commands, call, agent, messages, desktop, poll, emit, unload, observe, builtin, restricted,
    replace: () => { live = {...agent} },
    claim(message: Message) { emit('agent/inbox/claimed', {agent, message, turn: ++turn}) }}
}

function task() {
  return {taskId: randomUUID(), documentId: randomUUID(), baseRevision: 3, instruction: '只润色所选段落',
    expires: Date.now() + 600_000, targets: [{id: randomUUID(), label: '标题', text: '数字 100'},
      {id: randomUUID(), label: '摘要', text: '📝不可隐式传输的内容'}]}
}

function change(input: Pick<ReturnType<typeof taskFor>, 'taskId' | 'targets'>) {
  return {taskId: input.taskId, requestId: 'req-1', groups: [{id: 'g1', summary: '精简', dependsOn: [] as string[], ops: [
    {type: 'text.replace', target: input.targets[0].id, expected: input.targets[0].text, value: '100'},
  ]}]}
}

async function fixture(t: TestContext) {
  await mkdir(temp, {recursive: true})
  const folder = await mkdtemp(join(temp, 'skills-'))
  t.after(async () => {
    assert.equal(dirname(resolve(folder)), temp)
    await rm(folder, {recursive: true, force: true})
  })
  return folder
}

test('the local DSH bundle exports its own registration, icon, patch and locales without install scripts', async () => {
  const manifest = require('../bridge/package.json')
  assert.equal(manifest.scripts, undefined)
  assert.equal(manifest.dependencies, undefined)
  assert.equal(manifest.engines.dsh, '^0.3.0-rc.1')
  assert.equal(manifest.exports['.'], './index.js')
  assert.ok((await readFile(join(root, manifest.dsh.bundle.patch), 'utf8')).includes(`name: '${manifest.name}'`))
  assert.ok((await readFile(join(root, manifest.exports['./icon']), 'utf8')).includes('viewBox="0 0 36 36"'))
  for (const language of ['en', 'zh']) assert.match(require(`../bridge/locale/${language}.json`).meta.description, /\/margin-pair/)
  for (const file of manifest.files) if (!file.includes('*')) assert.ok(existsSync(join(root, file)), file)
  assert.deepEqual(inject, ['agents', 'commands', 'tools', 'skills', 'workingDirectory'])
  assert.equal(Object.keys(lock.skills).length, 10)
  assert.equal(Object.keys(lock.skills).flatMap(name => lock.skills[name].references).length, 64)
})

test('a local pairing is single-use, tied to one window and silent until explicit send', async t => {
  const m = environment(t)
  const other = createBridge()
  t.after(() => other.dispose())
  assert.deepEqual(await m.desktop.run({action: 'status'}), {connected: false, ok: true})
  assert.equal((await m.desktop.run({action: 'pair', code: 'http://127.0.0.1'})).code, 'INVALID_CODE')
  assert.equal(m.tools.size, 0)
  const {code, response} = await m.pair()
  assert.equal(response.skills?.length, 10)
  assert.ok(response.skills?.every(s => s.state === 'unavailable'))
  assert.equal((await other.run({action: 'pair', code})).connected, false)
  assert.equal((await other.run({action: 'send', task: task()})).connected, false)
  assert.deepEqual(await m.poll(), [])
  assert.equal((await m.desktop.run({action: 'skills'})).ok, true)
  assert.equal(m.messages.length, 0)
  assert.equal(m.tools.has('margin-pair'), false)
  assert.equal(m.tools.has('margin_accept'), false)
  assert.equal(m.tools.has('margin_task', {...m.agent}), false)
  const input = task()
  const send = () => m.desktop.run({action: 'send', task: input})
  assert.ok((await Promise.all([send(), send()])).every(reply => reply.taskId === input.taskId))
  assert.equal(m.messages.length, 1)
  const message = m.messages[0]
  assert.equal(message.role, 'user')
  assert.deepEqual(message.source, {kind: 'user'})
  assert.ok(message.id && Object.isFrozen(message))
  assert.ok(message.content[0].text.includes(input.instruction))
  for (const privateValue of [code, ...input.targets.map(x => x.text)]) assert.ok(!JSON.stringify(message).includes(privateValue))
  assert.equal((await m.desktop.run({action: 'send', task: {...input, instruction: '不同指令'}})).code, 'DENIED')
  await m.command('margin-disconnect')
  assert.equal(m.tools.size, 0)
  assert.equal((await m.desktop.run({action: 'status'})).connected, false)
  assert.equal((await m.desktop.run({action: 'pair', code})).connected, false)
  await m.pair()
  assert.equal((await send()).code, 'STALE')
  assert.equal(m.messages.length, 1)
})

test('expired or superseded pairing codes and stale agent objects cannot pair or send', async t => {
  const m = environment(t)
  const code = await m.issue()
  const fresh = await m.issue()
  assert.equal((await m.desktop.run({action: 'pair', code})).connected, false)
  t.mock.timers.enable({apis: ['Date'], now: Date.now() + 120001})
  assert.equal((await m.desktop.run({action: 'pair', code: fresh})).connected, false)
  await m.pair()
  m.replace()
  assert.equal((await m.desktop.run({action: 'send', task: task()})).ok, false)
  assert.equal(m.messages.length, 0)
  assert.equal((await m.command('margin-pair')).kind, 'error')
})

test('only the exact Agent reads the bounded snapshot, never extra fields, paths, other targets or grants', async t => {
  const m = environment(t)
  await m.pair()
  const input = task(), {taskId, targets} = input
  m.restricted.add('margin_read')
  assert.equal((await m.desktop.run({action: 'send', task: input})).code, 'DENIED')
  m.restricted.clear()
  for (const invalid of [{...input, token: 'x'}, {...input, direct: true}, {...input, targets: [{...targets[0], path: 'doc'}]},
    {...input, baseRevision: 0}, {...input, targets: [targets[0], targets[0]]}, {...input, instruction: 'x'.repeat(9000)},
    {...input, expires: Date.now() - 1}, {...input, skill: 'unregistered'}, {...input, skill: reviewer}]) {
    assert.equal((await m.desktop.run({action: 'send', task: invalid})).ok, false)
  }
  assert.equal(m.messages.length, 0)
  assert.equal((await m.desktop.run({action: 'send', task: input})).ok, true)
  const args = {taskId, target: targets[1].id, limit: 1}
  const info = await m.call('margin_task', {taskId, message: '读取范围'})
  assert.ok(!JSON.stringify(info).includes(targets[1].text))
  assert.deepEqual(await m.poll(), [{type: 'status', taskId, message: '读取范围'}])
  await assert.rejects(m.call('margin_read', args, {...m.agent}))
  await assert.rejects(m.call('margin_read', {...args, path: 'private'}))
  await assert.rejects(m.call('margin_read', {...args, target: randomUUID()}))
  await assert.rejects(m.call('margin_read', {...args, offset: -1}))
  await assert.rejects(m.call('margin_read', {...args, offset: 1}))
  assert.deepEqual(await m.call('margin_read', args), {target: args.target, text: '📝', offset: 0, nextOffset: 2})
  assert.equal((await m.desktop.run({action: 'cancel', taskId})).ok, true)
  await assert.rejects(m.call('margin_read', args))
  assert.equal(m.messages.length, 1)
})

test('proposals are bound to the snapshot, deduplicated and resolved exclusively by explicit editor receipts', async t => {
  const m = environment(t)
  await m.pair()
  const input = task(), args = change(input), {taskId, requestId} = args
  await m.desktop.run({action: 'send', task: input})
  const group = args.groups[0]
  for (const invalid of [{...args, direct: true}, {...args, documentId: randomUUID()}, {...args, groups: [{...group, dependsOn: ['g1']}]},
    ...[{path: 'x'}, {type: 'tex.replace'}, {target: randomUUID()}, {expected: '别的原文'}, {type: 'raw.write'}, {value: '\ud811'}]
      .map(patch => ({...args, groups: [{...group, ops: [{...group.ops[0], ...patch}]}]}))]) {
    await assert.rejects(m.call('margin_change', invalid))
  }
  const receipt = {taskId, requestId, status: 'accepted', revision: 4}
  assert.equal((await m.desktop.run({action: 'receipt', receipt})).ok, false)
  const result = await m.call('margin_change', args)
  assert.deepEqual(result, {taskId, requestId, status: 'awaiting_receipt'})
  assert.deepEqual(await m.call('margin_change', args), result)
  await assert.rejects(m.call('margin_change', {...args, groups: [{...group, summary: '更换载荷'}]}))
  await assert.rejects(m.call('margin_change', {...args, requestId: 'req-2'}))
  assert.deepEqual(await m.poll(), [{type: 'proposal', taskId, proposal: {protocol: 1, ...args, baseRevision: 3, documentId: input.documentId}}])
  assert.deepEqual(await m.poll(), [])
  assert.equal((await m.desktop.run({action: 'receipt', receipt: {...receipt, status: 'allow-all'}})).ok, false)
  assert.equal((await m.desktop.run({action: 'receipt', receipt})).ok, true)
  assert.deepEqual(await m.call('margin_diff', {taskId, requestId}), receipt)
  assert.deepEqual(await m.call('margin_change', args), receipt)
  assert.equal(m.messages.length, 1)
})

test('editor scopes and review receipts survive a grant, approval and revert over local IPC', async t => {
  const m = environment(t)
  await m.pair()
  const text = '数字 100', hidden = '。未获准内容'
  const base = newProject('测试', {kind: 'manuscript', source: text + hidden})
  const target = {id: randomUUID(), label: '摘要', text, from: 0, to: text.length}
  const scope = issueScope(base, [target], {allowTex: false, direct: false, protectReferences: true, protectNumbers: true}, 5)
  const input = taskFor(scope, '保留数字')
  const {taskId} = input
  const args = change(input), {requestId} = args
  assert.ok((await m.desktop.run({action: 'send', task: input})).ok)
  const index = await m.call('margin_task', {taskId})
  assert.doesNotMatch(JSON.stringify(index), /direct|from|未获准内容/)
  await m.call('margin_change', args)
  const [item] = await m.poll() ?? []
  assert.ok(item?.type === 'proposal')
  const review = openReview(base, scope, item.proposal)
  assert.throws(() => decideReview(review, base, 'direct'))
  const approved = decideReview(review, base, 'accept')
  assert.deepEqual(approved.project.content, {kind: 'manuscript', source: '100' + hidden})
  const reverted = decideReview(approved.review, approved.project, 'revert')
  assert.deepEqual(reverted.project, base)
  for (const decision of [approved, reverted]) {
    const receipt = replyFor(scope, decision.receipt, revisionOf(decision.project))
    assert.equal(receipt?.status, decision === approved ? 'accepted' : 'reverted')
    assert.ok((await m.desktop.run({action: 'receipt', receipt})).ok)
    assert.deepEqual(await m.call('margin_diff', {taskId, requestId}), receipt)
  }
})

test('workbench candidates have no network and no execution, and revoked tasks drop queued events', async t => {
  const m = environment(t)
  await m.pair()
  const input = task(), {taskId} = input
  const workbench = {id: 'review-tracker', name: '审阅追踪', version: '1.0.0', api: 1, views: ['thread-list', 'section-progress'],
    commands: ['anchor.reveal', 'progress.filter'], capabilities: ['threads.read', 'ownState.write'], network: [], storageVersion: 1}
  await m.desktop.run({action: 'send', task: input})
  for (const patch of [{network: ['out']}, {script: 'no'}, {commands: ['approve']}, {capabilities: ['document.write']},
    {name: '<script>'}, {description: 'https://external'}, {views: ['thread-list', 'thread-list']}, {skills: [writer]}]) {
    await assert.rejects(m.call('margin_workbench', {taskId, workbench: {...workbench, ...patch}}))
  }
  await m.call('margin_workbench', {taskId, workbench})
  assert.deepEqual(await m.poll(), [{type: 'workbench', taskId, workbench}])
  for (const recipe of examples) {
    await m.call('margin_workbench', {taskId, workbench: recipe})
    const [item] = await m.poll() ?? []
    assert.ok(item?.type === 'workbench')
    assert.deepEqual(parseRecipe(item.workbench), recipe)
  }
  await m.call('margin_workbench', {taskId, workbench})
  t.mock.timers.enable({apis: ['Date'], now: input.expires + 1})
  await assert.rejects(m.call('margin_task', {taskId}))
  assert.deepEqual(await m.poll(), [])
  m.emit('agent/disposed', {agent: m.agent})
  assert.equal(m.tools.size, 0)
  assert.equal((await m.desktop.run({action: 'status'})).connected, false)
})

test('large UTF-8 frames survive fragmentation and plugin unload revokes the binding', async t => {
  const m = environment(t)
  await m.pair()
  const input = task()
  input.targets[0].text = '字'.repeat(120000)
  assert.equal((await m.desktop.run({action: 'send', task: input})).ok, true)
  await m.call('margin_change', change(input))
  const events = await m.poll()
  assert.equal(events?.length, 1)
  assert.ok(JSON.stringify(events).includes(input.targets[0].text))
  m.unload()
  assert.equal(m.tools.size, 0)
  assert.equal((await m.desktop.run({action: 'status'})).connected, false)
  m.desktop.dispose()
  await setImmediate()
  assert.equal((await m.desktop.run({action: 'pair', code: 'A'.repeat(16)})).connected, false)
})

test('a well-named replacement with fabricated references cannot claim the original skill', async t => {
  const folder = await fixture(t)
  const dir = join(folder, reviewer)
  await mkdir(join(dir, 'references'), {recursive: true})
  for (const file of lock.skills[reviewer].references) await writeFile(join(dir, 'references', file), 'fake')
  const item = summary(folder, reviewer)
  await writeFile(item.path, `---\nname: ${reviewer}\ndescription: fake\n---\nFake`)
  const m = environment(t, [item, {...summary(folder, writer), source: 'untrusted'}])
  const {response} = await m.pair()
  assert.equal(response.skills?.find(s => s.name === reviewer)?.state, 'discovered')
  assert.equal(response.skills?.find(s => s.name === writer)?.state, 'discovered')
  assert.ok(!JSON.stringify(response).includes(folder))
  assert.equal((await m.desktop.run({action: 'send', task: {...task(), skill: reviewer}})).code, 'SKILL_UNAVAILABLE')
  assert.equal(m.messages.length, 0)
  const input = task()
  await m.desktop.run({action: 'send', task: input})
  await assert.rejects(m.call('margin_skill_result', {taskId: input.taskId, raw: '自称已加载'}))
})

test('optional upstream snapshot verifies all ten skills and binds actual native result events to the right task',
  {skip: !skillRoot && 'Set MARGIN_TEST_SUPERVISOR_SKILLS to a separately obtained upstream skills directory'}, async t => {
    const catalog = Object.keys(lock.skills).map(name => summary(resolve(skillRoot!), name))
    const m = environment(t, catalog)
    const {response} = await m.pair()
    assert.deepEqual(response.skills?.filter(s => s.state !== 'ready'), [])
    assert.equal(response.skills?.length, 10)
    for (const name of [reviewer, writer]) {
      const input = {...task(), skill: name}, {taskId} = input
      const answer = await load(catalog.find(item => item.name === name)!)
      const args = {taskId, raw: '模拟成果（未执行模型）'}
      assert.equal((await m.desktop.run({action: 'send', task: input})).ok, true)
      m.observe(name, answer)
      m.claim(m.messages.at(-1)!)
      m.observe(name, answer, {...m.agent})
      m.observe(name, {...answer, content: 'Changed'})
      m.observe(name, answer, m.agent, true)
      await assert.rejects(m.call('margin_skill_result', args))
      await assert.rejects(m.call('margin_change', change(input)))
      assert.deepEqual(await m.poll(), [])
      m.observe(name, answer)
      m.observe(name, answer)
      await m.call('margin_skill_result', args)
      const evidence = {name, source: lock.source, version: lock.version, digest: lock.skills[name].digest, callId: 'call-1'}
      assert.deepEqual(await m.poll(), [
        {type: 'skill', taskId, skill: {...evidence, state: 'loaded'}},
        {type: 'skill', taskId, skill: {...evidence, state: 'result', raw: args.raw}},
      ])
    }
  })

test('optional snapshot detects missing tools, changed dependencies and skill substitution after load',
  {skip: !skillRoot && 'Requires optional upstream fixture'}, async t => {
    const folder = await fixture(t)
    await cp(join(skillRoot!, reviewer), join(folder, reviewer), {recursive: true})
    const row = summary(folder, reviewer)
    const m = environment(t, [row])
    const input = {...task(), skill: reviewer}
    await m.pair()
    m.builtin.delete('read')
    assert.equal((await m.desktop.run({action: 'send', task: input})).code, 'SKILL_UNAVAILABLE')
    m.builtin.add('read')
    assert.equal((await m.desktop.run({action: 'send', task: input})).ok, true)
    m.claim(m.messages[0])
    m.observe(reviewer, await load(row))
    await writeFile(join(row.resourceBase.path, 'references', lock.skills[reviewer].references[0]), 'modified')
    await assert.rejects(m.call('margin_skill_result', {taskId: input.taskId, raw: 'unverified'}))
    const skills = await m.desktop.run({action: 'skills'})
    assert.equal(skills.skills?.find(s => s.name === reviewer)?.state, 'discovered')
  })
