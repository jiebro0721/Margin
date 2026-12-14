import {createRequire} from 'node:module'
import {lstat, readdir, readFile, realpath} from 'node:fs/promises'
import path from 'node:path'
import ipc from './ipc.cjs'

const lock = createRequire(import.meta.url)('./supervisor-lock.json')
export const names = Object.keys(lock.skills)
const sources = new Set(['custom', 'user-dsh', 'user-agents', 'project-dsh', 'project-agents', 'bundled'])
const canonical = text => text.replaceAll('\r\n', '\n')
const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' && path.isAbsolute(a) &&
  path.isAbsolute(b) && path.relative(a, b) === ''
const localBase = base => base?.kind === 'directory' && !base.host && typeof base.path === 'string' &&
  path.isAbsolute(base.path) && !/^[\\/]{2}/.test(base.path)

// The only relative paths read here come from the packaged digest lock, never a model argument.
async function verifyFiles(summary, signal) {
  const {name, resourceBase: base} = summary
  const pin = lock.skills[name]
  if (!pin || !localBase(base) || path.basename(base.path) !== name || !sources.has(summary.source) ||
      !samePath(summary.path, path.join(base.path, 'SKILL.md'))) return
  const root = base.path
  const refs = path.join(root, 'references')
  if (!(await lstat(root)).isDirectory() || !samePath(root, await realpath(root)) ||
      !(await lstat(refs)).isDirectory() || (await readdir(root)).sort().join('|') !== 'SKILL.md|references' ||
      JSON.stringify((await readdir(refs)).sort()) !== JSON.stringify(pin.references)) return

  const manifest = []
  let body
  for (const file of ['SKILL.md', ...pin.references.map(name => `references/${name}`)]) {
    const location = path.join(root, file)
    const stat = await lstat(location)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536) return
    const text = canonical(await readFile(location, {encoding: 'utf8', signal}))
    manifest.push([file, ipc.hash(text)])
    if (file === 'SKILL.md') {
      if (!text.startsWith(`---\nname: ${name}\n`)) return
      body = text.slice(text.indexOf('\n---\n', 4) + 5).trim()
    }
  }
  if (!body || ipc.hash(JSON.stringify(manifest)) !== pin.digest) return
  return {bodyHash: ipc.hash(body), root, provider: summary.provider}
}

function unavailable(name, reason) {
  return {info: {name, state: 'unavailable', reason}}
}

async function inspect(ctx, agent, summary, signal, load) {
  const {name} = summary
  const discovered = reason => ({info: {name, state: 'discovered', reason}})
  try {
    if (summary.invocation?.modelInvocable !== true || !ctx.tools.get('skill', agent) || !ctx.tools.get('read', agent)) {
      return discovered('本会话需要允许模型调用此技能，并提供 skill 和 read 工具。')
    }
    if (name === 'deep-research' && !['web_search', 'search_papers', 'literature_search', 'search_arxiv'].some(tool => ctx.tools.get(tool, agent))) {
      return discovered('此技能需要文献检索工具，本会话未发现受支持的检索入口。')
    }
    const proof = await verifyFiles(summary, signal)
    if (!proof) return discovered('同名技能的来源、定义或配套资料未通过版本校验。请核对安装目录和版本。')
    if (load) {
      // Registry validation is only a preflight. It never counts as the Agent loading the skill.
      const skill = await ctx.skills.get(name, {scope: agent, cwd: ctx.workingDirectory.get(agent.session), signal})
      if (skill?.source !== summary.source || !skill?.invocation?.modelInvocable || !samePath(skill.path, summary.path) ||
          !matchesLoad({name, ...proof}, skill)) return discovered('DSH 当前解析的技能与已核对的目录不一致。')
    }
    return {info: {name, state: 'ready', source: lock.source, version: lock.version, digest: lock.skills[name].digest}, proof}
  } catch {
    return discovered('无法读取本机技能的完整定义或配套资料。')
  }
}

export async function checkSkills(ctx, agent, requested, signal) {
  const wanted = requested ? [requested] : names
  try {
    if (!wanted.every(name => names.includes(name)) || ctx.workingDirectory.host(agent.session)) {
      return wanted.map(name => unavailable(name, '仅支持当前本机会话中已安装的十个主技能。'))
    }
    const catalog = await ctx.skills.snapshot({scope: agent, cwd: ctx.workingDirectory.get(agent.session), signal})
    return await Promise.all(wanted.map(name => {
      const summary = catalog.skills.find(row => row.name === name)
      if (!summary || !catalog.complete) return unavailable(name, catalog.complete ? '当前 DSH 会话未发现此技能。' : '当前技能目录未完整加载。')
      return inspect(ctx, agent, summary, signal, !!requested)
    }))
  } catch {
    return wanted.map(name => unavailable(name, '本会话的技能目录不可用。'))
  }
}

// The native DSH skill tool returns this canonical value. Never accept a load claim in model input.
export function matchesLoad(expected, value) {
  return value?.name === expected.name && value.provider === expected.provider && typeof value.content === 'string' &&
    value.resourceBase?.kind === 'directory' && (!value.resourceBase.host || value.resourceBase.host === 'local') &&
    samePath(value.resourceBase.path, expected.root) && ipc.hash(canonical(value.content).trim()) === expected.bodyHash
}
