import { useState } from 'react'
import { ArrowDown, ArrowUp, GripVertical, Plus, X } from 'lucide-react'
import { IconButton } from '../ui.tsx'
import { icons } from './Board.tsx'
import { capabilities, commands, compatible, hasOwners, moveView, panels, skillIds, skills, targets, viewIds,
  type Capability, type Design, type Recipe, type View } from './recipe.ts'

const toggle = <T,>(items: T[], item: T) => items.includes(item) ? items.filter(other => item !== other) : [...items, item]
const viewType = 'application/x-margin-studio-view'

export function Designer({draft, change, fixed}: {draft: Design; change: (next: Design) => void; fixed: boolean}) {
  const [over, setOver] = useState<number>()
  const {views, target} = draft
  function patch(fields: Partial<Design>) {change({...draft, ...fields})}
  function move(from: number, to: number) {patch({views: moveView(views, from, to)})}
  function choose(view: View) {
    const next = toggle(views, view)
    patch({views: next, skills: view === 'skill-list' && next.includes(view) ? skillIds : draft.skills})
  }
  const addable = viewIds.filter(id => compatible(id, target) && !views.includes(id))
  return <div className="st-form">
    <div className="st-fields">
      <label>工作台名称<input data-autofocus maxLength={64} value={draft.name} placeholder="例如，组会汇报" onChange={e => patch({name: e.target.value})}/></label>
      <label>适用类型<select value={target} disabled={fixed} onChange={e => patch({target: e.target.value as Design['target']})}>
        {(Object.keys(targets) as Design['target'][]).map(type => <option key={type} value={type} disabled={!views.every(view => compatible(view, type))}>{targets[type]}</option>)}
      </select></label>
    </div>
    <label>起始需求<input maxLength={180} value={draft.description ?? ''} placeholder="描述希望这个工作台帮你做什么" onChange={e => patch({description: e.target.value})}/></label>
    <div className="st-form-grid">
      <div><h4>面板顺序 <span>拖动或用箭头排序</span></h4>
        <div className="st-stack">{views.map((id, index) => {
          const Icon = icons[id], {name} = panels[id]
          return <div className={`st-draggable${over === index ? ' over' : ''}`} key={id} draggable
            onDragStart={e => {e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData(viewType, id)}}
            onDragOver={e => {
              if (!e.dataTransfer.types.includes(viewType)) return
              e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOver(index)
            }}
            onDragEnd={() => setOver(undefined)} onDrop={e => {
              e.preventDefault(); setOver(undefined); move(views.indexOf(e.dataTransfer.getData(viewType) as View), index)
            }}>
            <GripVertical size={15}/><Icon size={16}/><span className="grow">{name}</span>
            <IconButton icon={ArrowUp} label={`上移${name}`} size={14} disabled={!index} onClick={() => move(index, index - 1)}/>
            <IconButton icon={ArrowDown} label={`下移${name}`} size={14} disabled={index === views.length - 1} onClick={() => move(index, index + 1)}/>
            <IconButton icon={X} label={`移除${name}`} size={15} onClick={() => choose(id)}/>
          </div>
        })}{!views.length && <p className="st-empty">从可用面板中选择第一项</p>}</div>
      </div>
      <div><h4>可用面板 <span>{targets[target]}</span></h4>
        <div className="st-stack">{addable.map(id => {
          const Icon = icons[id]
          return <button className="st-add-panel" onClick={() => choose(id)} key={id} aria-label={`添加${panels[id].name}`}>
            <Icon size={17}/><span className="grow">{panels[id].name}<small>{panels[id].detail}</small></span><Plus size={15}/></button>
        })}{!addable.length && <p className="st-muted">已加入全部可用面板。</p>}</div>
      </div>
    </div>
    {hasOwners(views) && <label className="st-option"><input type="checkbox" checked={!!draft.owner} onChange={e => patch({owner: e.target.checked})}/>显示「责任作者」列</label>}
    {views.includes('timing') && <label className="st-option">时长预算（分钟）<input type="number" value={draft.budgetMinutes ?? 10} min={1} max={240}
      onChange={e => patch({budgetMinutes: Number(e.target.value)})}/></label>}
    {views.includes('skill-list') && <details className="st-skill-options"><summary>Supervisor-Skills · 已选择 {draft.skills?.length ?? 0} 项</summary>
      <div>{skillIds.map(id => <label key={id} title={id}><input type="checkbox" checked={draft.skills?.includes(id) ?? false}
        onChange={() => patch({skills: toggle(draft.skills ?? [], id)})}/>{skills[id]}</label>)}</div>
    </details>}
  </div>
}

export function Permissions({recipe, checked = [], change}: {recipe: Recipe; checked?: Capability[]; change?: (caps: Capability[]) => void}) {
  return <div className="st-permissions">{recipe.capabilities.map(id => {
    const [title, detail] = capabilities[id]
    return <label key={id}>
      {change && <input type="checkbox" checked={checked.includes(id)} onChange={() => change(toggle(checked, id))}/>}
      <span><strong>{title}</strong><code>{id}</code><small>{detail}</small></span>
    </label>
  })}</div>
}

export function Composition({recipe}: {recipe: Recipe}) {
  return <>
    <div className="st-info-grid">
      <div><h4>面板与数据来源 <span>{recipe.views.length} 项</span></h4>
        <ol className="st-panel-list">{recipe.views.map(view => {
          const Icon = icons[view], panel = panels[view]
          return <li key={view}><Icon size={17}/><span>{panel.name}<small>{panel.detail}</small></span></li>
        })}</ol>
        {recipe.owner && <p className="st-muted">已添加责任作者列</p>}
        {recipe.views.includes('timing') && <p className="st-muted">时长预算 {recipe.budgetMinutes} 分钟</p>}
        {!!recipe.commands.length && <><h4>可用命令</h4><div className="st-chips">{recipe.commands.map(id => <span key={id} title={id}>{commands[id]}</span>)}</div></>}
      </div>
      <div><h4>权限预览 <span>无网络权限</span></h4><Permissions recipe={recipe}/>
        {!!recipe.skills.length && <details><summary>Supervisor-Skills · {recipe.skills.length} 个原版技能</summary>
          <p className="st-muted">未连接原包，需通过 DSH 核对来源和依赖。</p>
          {recipe.skills.map(id => <p className="st-skill-id" key={id}>{skills[id]} <code>{id}</code></p>)}
        </details>}
      </div>
    </div>
    <details className="st-json"><summary>查看声明式配方 · API {recipe.api}</summary><pre>{JSON.stringify(recipe, null, 2)}</pre></details>
  </>
}
