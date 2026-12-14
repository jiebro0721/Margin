import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, BookOpen, Check, CircleAlert, CopyPlus, Download, FileUp, Folder, LayoutGrid, LockKeyhole, PencilRuler, Play, Plus, Power, Presentation, RotateCcw, Settings2, ShieldCheck, Trash2, UserRound } from 'lucide-react'
import type { Project } from '../core/project.ts'
import { writeFile } from '../io/files.ts'
import { Dialog, IconButton } from '../ui.tsx'
import { Board } from './Board.tsx'
import { Composition, Designer, Permissions } from './Designer.tsx'
import { copyRecipe, designRecipe, examples, parseRecipe, recipeLimit, targets, type Capability, type Design, type Recipe } from './recipe.ts'
import { canRun, deleteData, install, matches, readCatalog, readData, updateCatalog, type Installation, type Scope } from './store.ts'
import './studio.css'

interface Props {project: Project; close: () => void; review: (skill?: string) => void; candidate?: unknown}
interface Choice {recipe: Recipe; source: '内置示例' | '我的工作台' | '导入配方' | 'Agent 候选'; item?: Installation}
type Page = 'overview' | 'live' | 'trial' | 'design' | 'confirm' | 'remove'
interface Edit {design: Design; action: '新建工作台' | '复制并改造' | '微调' | '恢复内置版本' | '更新配方'}
const scopes = {project: '仅本项目', personal: '个人'}
const symbols = {deck: Presentation, manuscript: BookOpen, any: LayoutGrid}
const builtIn = (recipe: Recipe): Choice => ({recipe, source: '内置示例'})
const installed = (item: Installation): Choice => ({recipe: item.recipe, item, source: '我的工作台'})
const startPage = (choice: Choice, project: Project) => choice.item && canRun(choice.item, project) ? 'live' : 'overview'
const description = (error: unknown) => error instanceof Error ? error.message : '本机操作失败，请检查存储空间。'

function load(project: Project, candidate: unknown) {
  let items: Installation[] = [], warning = '', error = ''
  try {items = readCatalog(localStorage, project.id)} catch (e) {warning = description(e)}
  const active = candidate === undefined && items.find(item => canRun(item, project))
  let choice = active ? installed(active) : builtIn(examples.find(recipe => matches(recipe, project))!)
  if (candidate !== undefined) {
    try {choice = {source: 'Agent 候选', recipe: parseRecipe(candidate)}}
    catch (e) {error = `未接纳 Agent 候选。${description(e)}`}
  }
  return {choice, items, warning, error}
}

export function Studio(props: Props) {
  return <Workspace key={props.project.id} {...props}/>
}

function Workspace({project, close, review, candidate}: Props) {
  const [initial] = useState(() => load(project, candidate))
  const [items, setItems] = useState(initial.items), [choice, setChoice] = useState(initial.choice)
  const [page, show] = useState<Page>(() => startPage(choice, project)), [back, setBack] = useState<Page>('overview')
  const [edit, setEdit] = useState<Edit>()
  const [error, setError] = useState(initial.error), [status, report] = useState('')
  const [scope, chooseScope] = useState<Scope>('project'), [checked, check] = useState<Capability[]>([])
  const [erase, setErase] = useState(false)
  const input = useRef<HTMLInputElement>(null), scroll = useRef<HTMLDivElement>(null)
  const lastCandidate = useRef(candidate)
  const original = choice.recipe
  const item = edit && (edit.action === '新建工作台' || edit.action === '复制并改造') ? undefined : choice.item
  const active = !!item && canRun(item, project)
  const factory = item && examples.find(example => example.id === item.recipe.id)
  let recipe = original, invalid = ''
  if (edit) {
    try {recipe = designRecipe(edit.design)} catch (e) {invalid = description(e)}
  }
  const focused = edit?.design ?? original
  const Symbol = symbols[focused.target]
  const usable = matches(recipe, project)
  const selectedId = `${choice.source}-${recipe.id}-${item?.scope}`
  const collision = !item && items.find(entry => entry.scope === scope && entry.recipe.id === recipe.id)
  const pending = page === 'confirm' || page === 'remove'

  function navigate(next: Page) {
    setError(''); report(''); show(next)
    if (scroll.current) scroll.current.scrollTop = 0
  }
  function choose(next: Choice) {
    setEdit(undefined); setChoice(next); navigate(startPage(next, project))
  }
  function preview(input: unknown, source: '导入配方' | 'Agent 候选') {
    try {choose({source, recipe: parseRecipe(input)})}
    catch (e) {setError(`未接纳${source}。${description(e)}`)}
  }
  useEffect(() => {
    if (candidate !== lastCandidate.current && candidate !== undefined) preview(candidate, 'Agent 候选')
    lastCandidate.current = candidate
  }, [candidate])

  async function importFile(file: File) {
    try {
      if (file.size > recipeLimit) throw Error('配方上限为 32 KiB。')
      preview(new TextDecoder('utf-8', {fatal: true}).decode(await file.arrayBuffer()), '导入配方')
    } catch (e) {setError(description(e))}
  }
  async function download(data = false) {
    try {
      const payload = data && item ? {id: recipe.id, storageVersion: recipe.storageVersion, data: readData(localStorage, item, project)} : parseRecipe(recipe)
      const file = await writeFile(`${recipe.id}.${data ? 'data' : 'workbench'}.json`, new TextEncoder().encode(JSON.stringify(payload, null, 2)))
      if (file) report(`${window.margin ? '已导出' : '已请求下载'} ${file.name}`)
    } catch (e) {setError(description(e))}
  }
  function design(action: Edit['action']) {
    let draft: Design = original
    if (action === '新建工作台') draft = {name: '', id: `custom-${crypto.randomUUID()}`, target: project.content.kind, views: []}
    if (action === '复制并改造') draft = copyRecipe(recipe)
    if (action === '恢复内置版本' && factory) draft = factory
    if (action === '微调' && choice.item) draft = {...original, version: original.version.replace(/\d+$/, n => String(Number(n) + 1))}
    setEdit({action, design: draft}); navigate('design')
  }
  function confirm() {
    check([]); chooseScope(item?.scope ?? (usable ? 'project' : 'personal')); setBack(page); navigate('confirm')
  }
  function replace(current: Installation) {
    setChoice(installed(current)); setEdit({action: '更新配方', design: recipe})
    check([]); setBack('design'); navigate('confirm')
  }
  function commit() {
    try {
      const next = install(scope, recipe, project, checked, item)
      setItems(updateCatalog(localStorage, project.id, items, item, next)); choose(installed(next))
      report(usable ? '已在本项目启用' : '已安装，打开适用项目后可启用')
    } catch (e) {setError(description(e))}
  }
  function stop(remove: boolean) {
    if (!item) return
    try {
      const next = remove ? undefined : {...item, projects: []}
      setItems(updateCatalog(localStorage, project.id, items, item, next))
      choose(next ? installed(next) : builtIn(factory ?? examples.find(example => matches(example, project))!))
      if (remove && erase) deleteData(localStorage, item, project.id)
      report(remove ? `已卸载，${erase ? '已删除' : '已保留'}本项目的工作台数据` : '已停用并撤销工作台的本地权限')
    } catch (e) {setError(description(e))}
  }
  function card(option: Choice) {
    const {recipe: entry, item: saved} = option, Icon = symbols[entry.target]
    const state = saved && (canRun(saved, project) ? '已启用' : saved.projects.length ? '本项目未启用' : '已停用')
    return <button key={`${saved?.scope}-${entry.id}`} aria-pressed={!edit && choice.item === saved && original === entry} onClick={() => choose(option)}>
      <Icon size={17}/><span>{entry.name}<small>{saved ? `${scopes[saved.scope]} · ${state}` : `${targets[entry.target]} · ${entry.views.length} 个面板`}</small></span>
    </button>
  }
  return <Dialog wide title="创造模式" close={close} tools={<div className="st-tag"><LayoutGrid size={15}/>工作台</div>}>
    <div className="studio">
      <aside>
        <button className="primary" onClick={() => design('新建工作台')}><Plus size={16}/>新建工作台</button>
        <button className="secondary" onClick={() => input.current?.click()}><FileUp size={16}/>导入配方</button>
        <input ref={input} type="file" hidden aria-label="选择 JSON 配方" accept=".json,application/json" onChange={e => {
          const file = e.target.files?.[0]; e.target.value = ''; if (file) void importFile(file)
        }}/>
        <h4>内置示例</h4>{examples.map(example => card(builtIn(example)))}
        <h4>我的工作台 <span>{items.length}</span></h4>{items.map(saved => card(installed(saved)))}
        {!items.length && <p>安装后会出现在这里。</p>}
        <div className="grow"/><p className="st-local"><LockKeyhole size={14}/>配置与数据分开存于本机，配方不含数据和授权。</p>
      </aside>
      <section>
        <header className="st-heading">
          <div className="st-mark"><Symbol size={23}/></div>
          <div className="grow"><span>{edit?.action ?? choice.source} · {item ? scopes[item.scope] : targets[focused.target]} · v{focused.version ?? '1.0.0'}</span>
            <h3>{focused.name || '未命名工作台'}</h3></div>
          {!pending && <IconButton icon={Download} label="下载配方" disabled={!!invalid} onClick={() => void download()}/>}
          {!pending && !edit && <>
            <button className="secondary" onClick={() => design('微调')}><Settings2 size={15}/>微调</button>
            <button className="secondary" onClick={() => design('复制并改造')}><CopyPlus size={15}/>复制并改造</button></>}
        </header>
        {!pending && !edit && <nav className="st-tabs" aria-label="工作台模式">
          {active && <button aria-pressed={page === 'live'} onClick={() => navigate('live')}><LayoutGrid size={15}/>使用工作台</button>}
          <button aria-pressed={page === 'overview'} onClick={() => navigate('overview')}><PencilRuler size={15}/>查看它是怎么做的</button>
          <button aria-pressed={page === 'trial'} onClick={() => navigate('trial')}><Play size={14}/>样稿试用</button>
        </nav>}
        {(error || initial.warning) && <div className="st-alert" role="alert"><CircleAlert size={16}/>{error || initial.warning}</div>}
        <div className="st-scroll" ref={scroll}>
          {page === 'overview' && <>
            {(choice.source === 'Agent 候选' || choice.source === '导入配方') && <p className="st-info">{choice.source} · 仅供预览，尚未安装或授权。</p>}
            <p className="st-description">{recipe.description || '通过下列面板组织当前项目中的工作。'}</p>
            <Composition recipe={recipe}/>
          </>}
          {page === 'trial' && <><p className="st-info">样稿试用 · 只使用内置示例，离开试用后放弃修改。</p><Board key={`trial-${selectedId}`} recipe={recipe}/></>}
          {page === 'live' && active && item && <Board key={`live-${selectedId}`} recipe={item.recipe} live={{project, item, review}}/>}
          {page === 'design' && edit && <Designer draft={edit.design} fixed={!!item} change={next => {report(''); setEdit({...edit, design: next})}}/>}
          {page === 'confirm' && <>
            <h4><ShieldCheck size={17}/>安装范围与权限</h4>
            <div className="st-scopes">{(['project', 'personal'] as const).map(id => {
              const Icon = id === 'project' ? Folder : UserRound
              return <button key={id} disabled={item ? item.scope !== id : id === 'project' && !usable} aria-pressed={scope === id}
                onClick={() => {chooseScope(id); check([])}}><Icon size={18}/><span>{scopes[id]}<small>{id === 'project' ? '仅此项目可用' : '各项目分别确认权限'}</small></span></button>
            })}</div>
            {collision && <p className="st-warn">标识已用于「{collision.recipe.name}」v{collision.recipe.version}。可打开已有版本，或「复制并改造」另建一份。</p>}
            <p className="st-muted">{recipe.id} · {recipe.views.length} 个面板 · 无网络权限</p>
            {!collision && <p className="st-info">{usable ? `请逐项确认「${project.title}」中的权限。工作台不能改写正文或自行发送给 DSH。` : `当前项目类型不适用。仅安装到个人工作台，打开${targets[recipe.target]}后再授权。`}</p>}
            {edit && item && <p className="st-warn">将替换「{item.recipe.name}」v{item.recipe.version}，保留独立数据。其他项目需要重新授权。</p>}
            <Permissions recipe={recipe} checked={checked} change={usable && !collision ? check : undefined}/>
            {!!recipe.skills.length && <p className="st-muted">原版技能仍需单独连接与授权。{recipe.skills.join(' · ')}</p>}
          </>}
          {page === 'remove' && <>
            <h4>卸载「{recipe.name}」？</h4>
            <p className="st-muted">将移除此{scope === 'personal' ? '个人' : '项目'}工作台的面板、命令与本地授权。稿件、批注和版本历史不受影响。已经交给 DSH 的任务请在原会话管理。</p>
            <label className="st-option"><input type="checkbox" checked={erase} onChange={e => setErase(e.target.checked)}/>同时永久删除当前项目中的工作台数据</label>
            <p className="st-muted">默认保留数据。在相同范围重新安装同一标识并授权后可继续使用。其他项目的数据会保留。</p>
          </>}
        </div>
        <footer>
          {page === 'confirm' ? <>
            <button className="secondary" onClick={() => navigate(back)}><ArrowLeft size={15}/>返回</button><div className="grow"/>
            {collision ? <>
              {usable && collision.recipe.target === recipe.target && JSON.stringify(collision.recipe) !== JSON.stringify(recipe) &&
                <button className="secondary" onClick={() => replace(collision)}>审查更新</button>}
              <button className="primary" onClick={() => choose(installed(collision))}>打开已安装版本</button></> :
              <button className="primary" disabled={!!initial.warning || !!invalid || usable && checked.length !== recipe.capabilities.length} onClick={commit}>
                <Check size={16}/>{!usable ? '仅安装，暂不启用' : !item ? '安装并启用' : edit ? '保存并启用' : '确认启用'}</button>}
          </> : page === 'remove' ? <>
            <button className="danger" onClick={() => stop(true)}><Trash2 size={15}/>确认卸载</button><button className="secondary" onClick={() => navigate(back)}>取消</button>
          </> : edit ? <>
            <button className="secondary" onClick={() => choose(choice)}>取消</button>
            <span className="st-muted grow" role="status">{invalid ? focused.name && focused.views.length ? invalid : '填写名称并选择面板' : status}</span>
            {page === 'trial' ? <button className="secondary" onClick={() => navigate('design')}>返回编辑</button> :
              <button className="secondary" disabled={!!invalid} onClick={() => navigate('trial')}><Play size={14}/>样稿试用</button>}
            <button className="primary" disabled={!!invalid} onClick={confirm}><ShieldCheck size={15}/>预览权限</button>
          </> : <>
            {item && <><IconButton label="卸载工作台" icon={Trash2} onClick={() => {
              setErase(false); chooseScope(item.scope); setBack(page); navigate('remove')
            }}/>
              {factory && <IconButton label="恢复内置版本" icon={RotateCcw} onClick={() => design('恢复内置版本')}/>}
              {active && recipe.capabilities.includes('ownState.write') && <button className="subtle-link" onClick={() => void download(true)}>导出数据</button>}
            </>}
            <span className="grow st-muted" role="status">{status || (item ? active ? '本项目已启用' : usable ? '本项目未启用' : `适用于${targets[recipe.target]}` : '先试用样稿，安装时再确认权限。')}</span>
            {item && !!item.projects.length && <button className="secondary" title="停用并撤销所有项目中的本地授权" onClick={() => stop(false)}><Power size={15}/>停用</button>}
            {!active && (!item || usable) && <button className="primary" disabled={!!initial.warning} onClick={confirm}><ShieldCheck size={16}/>{item ? '启用工作台' : '安装工作台'}</button>}
          </>}
        </footer>
      </section>
    </div>
  </Dialog>
}
