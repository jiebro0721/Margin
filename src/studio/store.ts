import { z } from 'zod'
import { parseRecipe, type Capability, type Recipe } from './recipe.ts'
import type { Project } from '../core/project.ts'

export type Scope = 'personal' | 'project'
export interface Installation {scope: Scope; recipe: Recipe; projects: string[]}
export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
const prefix = 'margin.studio.1.'
const catalogKey = (scope: Scope, projectId: string) => prefix + JSON.stringify(['catalog', scope, scope === 'project' ? projectId : ''])
const dataKey = (item: Installation, projectId: string) => prefix + JSON.stringify(['data', item.scope, item.recipe.id, projectId])
const stored = z.array(z.strictObject({recipe: z.unknown(), projects: z.array(z.string().min(1).max(256))}))

export function readCatalog(store: Store, projectId: string): Installation[] {
  try {
    return (['project', 'personal'] as const).flatMap(scope => {
      const raw = store.getItem(catalogKey(scope, projectId)) ?? '[]'
      const entries = stored.parse(JSON.parse(raw)).map(({recipe, projects}) => ({scope, recipe: parseRecipe(recipe), projects}))
      if (new Set(entries.map(item => item.recipe.id)).size !== entries.length) throw Error()
      return entries
    })
  } catch { throw Error('无法读取本机工作台配置。已停止写入，仍可试用样稿与下载配方。') }
}

export const matches = (recipe: Recipe, project: Project) => recipe.target === 'any' || recipe.target === project.content.kind
export const canRun = (item: Installation, project: Project) => matches(item.recipe, project) && item.projects.includes(project.id)

// Availability can be personal, but approval is scoped to one project and one exact recipe.
// On any configuration change, approvals for other projects must be collected again.
export function install(scope: Scope, input: unknown, project: Project, confirmed: Capability[], previous?: Installation): Installation {
  const recipe = parseRecipe(input)
  if (previous && (previous.scope !== scope || previous.recipe.id !== recipe.id)) throw Error('工作台标识或安装范围已改变。')
  if (!matches(recipe, project)) {
    if (scope !== 'personal' || confirmed.length) throw Error('请在适用的项目中逐项授权。')
    return {scope, recipe, projects: []}
  }
  if (confirmed.length !== recipe.capabilities.length || !recipe.capabilities.every(cap => confirmed.includes(cap))) {
    throw Error('请逐项确认此配方需要的全部权限。')
  }
  const prior = previous && JSON.stringify(previous.recipe) === JSON.stringify(recipe) ? previous.projects : []
  return {scope, recipe, projects: [...new Set([...prior, project.id])]}
}

/** A new import may not silently replace a same-ID installation or inherit its grants. */
export function updateCatalog(store: Store, projectId: string, current: Installation[], previous: Installation | undefined, next?: Installation) {
  const scope = (previous ?? next)!.scope
  const before = current.filter(item => item.scope === scope)
  const disk = readCatalog(store, projectId).filter(item => item.scope === scope)
  if (JSON.stringify(before) !== JSON.stringify(disk) || (previous && !before.includes(previous))) {
    throw Error('本机配置已变化，请重新打开创造模式后再试。')
  }
  const after = before.filter(item => item !== previous)
  if (next) {
    if (after.some(item => item.recipe.id === next.recipe.id)) throw Error('此范围内已有同一标识的工作台。请复制并改造后安装。')
    after.push(next)
  }
  const encoded = JSON.stringify(after.map(({recipe, projects}) => ({recipe, projects})))
  store.setItem(catalogKey(scope, projectId), encoded)
  const other = current.filter(item => item.scope !== scope)
  return scope === 'project' ? [...after, ...other] : [...other, ...after]
}

const key = z.string().min(1).max(256)
const owner = z.string().max(48)
const dataSchema = z.strictObject({
  threads: z.array(z.strictObject({id: key, owner, done: z.boolean().optional()})),
  records: z.array(z.strictObject({id: key, kind: z.enum(['checklist', 'evidence']), text: z.string().max(240),
    source: z.string().max(500), owner, done: z.boolean()})),
  timings: z.array(z.strictObject({id: key, seconds: z.int().min(0).max(86400)})),
})
export type WorkData = z.infer<typeof dataSchema>
export const emptyData = (): WorkData => ({threads: [], records: [], timings: []})

function assertAccess(store: Store, item: Installation, project: Project) {
  if (!canRun(item, project) || !item.recipe.capabilities.includes('ownState.write')) throw Error('此工作台尚未获准读写本项目数据。')
  const current = readCatalog(store, project.id).find(entry => entry.scope === item.scope && entry.recipe.id === item.recipe.id)
  if (!current || !canRun(current, project) || JSON.stringify(current.recipe) !== JSON.stringify(item.recipe)) {
    throw Error('此工作台已停用或改动。请重新打开创造模式。')
  }
}
export function readData(store: Store, item: Installation, project: Project): WorkData {
  assertAccess(store, item, project)
  try {
    const raw = store.getItem(dataKey(item, project.id))
    return raw === null ? emptyData() : dataSchema.parse(JSON.parse(raw))
  } catch { throw Error('当前工作台的数据无法读取，原记录保持不变。') }
}
export function saveData(store: Store, item: Installation, project: Project, data: WorkData) {
  assertAccess(store, item, project)
  store.setItem(dataKey(item, project.id), JSON.stringify(dataSchema.parse(data)))
}
export function deleteData(store: Store, item: Installation, projectId: string) {
  store.removeItem(dataKey(item, projectId))
}
