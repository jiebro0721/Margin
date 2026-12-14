import { z } from 'zod'

export const skills = {
  'pre-submission-reviewer': '投稿前预审',
  'idea-evaluator': '评估选题',
  'deep-research': '文献调研',
  'vibe-research-workflow': '研究流程',
  'tech-paper-template': '技术论文结构',
  'benchmark-paper-template': '基准论文结构',
  'intro-drafter': '引言草稿',
  'paper-writer': '正文写作',
  'paper-polish': '选段润色',
  'figure-designer': '图件设计',
} as const

export const capabilities = {
  'document.read': ['读取稿件结构', '在本机查看章节与段落摘要，或演示页面、对象和备注。'],
  'threads.read': ['读取批注与位置', '查看批注、引用的原文、解决状态及所在章节或页码。'],
  'ownState.write': ['读写工作台数据', '在本机读取和保存本项目的清单、证据、时长与状态，包括卸载时保留的记录。'],
  'skills.request': ['打开 DSH 授权页', '仅带入选中的技能名称。每次发送前另行确认内容与范围。'],
} as const
export const commands = {
  'anchor.reveal': '展开批注位置', 'progress.filter': '筛选进度', 'evidence.add': '整理证据',
  'checklist.edit': '编辑清单', 'skill.review': '选择技能', 'overflow.filter': '筛选溢出风险', 'timing.edit': '设置每页秒数',
} as const
export type Capability = keyof typeof capabilities
export type Skill = keyof typeof skills
export type Command = keyof typeof commands

// One closed registry for both the editor and the importer. No recipe field is executable.
export const panels = {
  outline: {name: '稿件大纲', detail: '查看章节摘要或演示样页', reads: ['document.read'], actions: []},
  'thread-list': {name: '批注清单', detail: '查看引用，独立标记处理状态', reads: ['threads.read', 'ownState.write'], actions: ['anchor.reveal', 'progress.filter']},
  'section-progress': {name: '分组统计', detail: '按章节或页面统计待处理批注', reads: ['threads.read', 'ownState.write'], actions: ['progress.filter']},
  evidence: {name: '证据表', detail: '为问题补充依据与来源', reads: ['ownState.write'], actions: ['evidence.add']},
  checklist: {name: '任务清单', detail: '自定事项与完成进度', reads: ['ownState.write'], actions: ['checklist.edit']},
  'skill-list': {name: '论文技能', detail: '选择 Supervisor-Skills 原版技能', reads: ['skills.request'], actions: ['skill.review']},
  'slide-check': {name: '交付检查', detail: '检查越界、备注和文字溢出风险', reads: ['document.read'], actions: ['overflow.filter']},
  timing: {name: '时长预算', detail: '逐页填写讲述秒数并提示超时', reads: ['document.read', 'ownState.write'], actions: ['timing.edit']},
} as const satisfies Record<string, {name: string; detail: string; reads: Capability[]; actions: Command[]}>
export type View = keyof typeof panels
export const viewIds = Object.keys(panels) as View[]
export const skillIds = Object.keys(skills) as Skill[]
export const targets = {manuscript: '文稿', deck: 'PPT', any: '通用'} as const
export const compatible = (view: View, target: keyof typeof targets) =>
  view === 'slide-check' || view === 'timing' ? target === 'deck' : view !== 'skill-list' || target === 'manuscript'

const unique = <T,>(items: T[]) => new Set(items).size === items.length
const same = <T,>(a: T[], b: T[]) => a.length === b.length && b.every(item => a.includes(item))
const choices = <T extends string,>(keys: T[]) => z.array(z.enum(keys)).max(keys.length).refine(unique)
const label = (max: number) => z.string().trim().min(1).max(max).refine(value =>
  !/[<>\\\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|\/\/|\b(?:[a-z][\w+.-]*:|www\.)/i.test(value))
const schema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/), api: z.literal(1), storageVersion: z.literal(1),
  version: z.string().regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/), network: z.tuple([]),
  name: label(64).optional(), description: label(180).optional(), target: z.enum(['any', 'manuscript', 'deck']).default('any'),
  views: choices(viewIds), commands: choices(Object.keys(commands) as Command[]),
  capabilities: choices(Object.keys(capabilities) as Capability[]), skills: choices(skillIds).default([]),
  owner: z.boolean().default(false), budgetMinutes: z.int().min(1).max(240).default(10),
})
export type Recipe = z.infer<typeof schema> & {name: string}
export type Design = Pick<Recipe, 'id' | 'name' | 'target' | 'views'> & Partial<Pick<Recipe, 'description' | 'version' | 'owner' | 'skills' | 'budgetMinutes'>>
export const hasOwners = (views: View[]) => views.some(view => ['thread-list', 'checklist', 'evidence'].includes(view))

function requirements(views: View[]) {
  const capabilities = new Set<Capability>(), commands = new Set<Command>()
  for (const view of views) {
    panels[view].reads.forEach(cap => capabilities.add(cap))
    panels[view].actions.forEach(cmd => commands.add(cmd))
  }
  return {capabilities: [...capabilities], commands: [...commands]}
}

export const recipeLimit = 32 * 1024
export function parseRecipe(input: unknown): Recipe {
  if (typeof input === 'string') {
    if (input.length > recipeLimit || new TextEncoder().encode(input).length > recipeLimit) throw Error('配方上限为 32 KiB。')
    try { input = JSON.parse(input) } catch { throw Error('无法读取配方，请检查 JSON 格式。') }
  }
  const result = schema.safeParse(input)
  if (!result.success) throw Error('只接受版本 1 的声明式配方。请检查字段、名称和版本，移除脚本、外链或未知指令。')
  const recipe = result.data
  const {views, target} = recipe
  if (!views.length || !views.every(view => compatible(view, target))) throw Error('请至少选择一个适用于该稿件类型的面板。')
  if (!!recipe.skills.length !== views.includes('skill-list')) throw Error('论文技能面板需要至少一个受支持的技能，移除面板时也要移除技能。')
  if (recipe.owner && !hasOwners(views)) throw Error('责任作者列需要批注、任务或证据面板。')
  const required = requirements(views)
  if (!same(recipe.capabilities, required.capabilities) || !same(recipe.commands, required.commands)) {
    throw Error('配方声明的权限或命令与所选面板不匹配。')
  }
  return {...recipe, name: recipe.name ?? recipe.id}
}

// Never copy unrecognized fields, project data or approvals from an existing installation.
export function designRecipe(design: Design): Recipe {
  const {id, name, description, views, target, version = '1.0.0'} = design
  return parseRecipe({id, name, description: description?.trim() || undefined, views, target, version,
    api: 1, storageVersion: 1, network: [], ...requirements(views),
    skills: views.includes('skill-list') ? design.skills : [], owner: hasOwners(views) && !!design.owner,
    budgetMinutes: views.includes('timing') ? design.budgetMinutes : undefined})
}
export function copyRecipe(recipe: Recipe) {
  return designRecipe({...recipe, version: '1.0.0', id: `custom-${crypto.randomUUID()}`, name: `${recipe.name.slice(0, 58)} · 副本`})
}
export function moveView(views: View[], from: number, to: number) {
  if (from === to || from < 0 || from >= views.length || to < 0 || to >= views.length) return views
  const next = [...views]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

export const examples = [
  designRecipe({id: 'paper-review', name: '论文工作台', description: '按章节跟进预审问题，核对证据，再选择原版技能。',
    target: 'manuscript', views: ['section-progress', 'thread-list', 'evidence', 'skill-list', 'outline'], skills: skillIds}),
  designRecipe({id: 'slide-delivery', name: 'PPT 工作台', description: '逐页对照大纲与样页，跟进批注，检查交付风险。',
    target: 'deck', views: ['outline', 'slide-check', 'thread-list', 'checklist']}),
]
