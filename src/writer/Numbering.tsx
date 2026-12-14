import { useState } from 'react'
import { ArrowUpRight, Hash, Link2, Pencil, Search } from 'lucide-react'
import type { EquationEntry, EquationScope, EquationSpec, NumberMode } from '../core/equations.ts'
import { Dialog, IconButton } from '../ui.tsx'
import { MathDisplay } from './Editable.tsx'
import type { structure } from './structure.ts'
import { displayEquation } from '../core/equations.ts'

type Index = ReturnType<typeof structure>['equations']
export function nextLabel(source: string) {
  const labels = new Set(Array.from(source.matchAll(/\\(?:label|eqref|ref)\s*\{\s*(eq:\d+)\s*\}/g),m => m[1]))
  let id = 1
  while (labels.has(`eq:${id}`)) id++
  return `eq:${id}`
}

export function NumberOptions({spec, change, auto, suggested}: {
  spec: EquationSpec; change:(spec:EquationSpec) => void; auto:string; suggested:string
}) {
  return <div className="formula-number" role="group" aria-label="独立公式编号">
    <label><Hash size={15}/>公式编号
      <select aria-label="公式编号" value={spec.mode} onChange={e => change({...spec, mode:e.target.value as NumberMode})}>
        <option value="auto">自动编号</option><option value="custom">自定义</option><option value="none">不编号</option>
      </select>
    </label>
    {spec.mode === 'custom' && <><input aria-label="自定义序号" value={spec.tag} placeholder="如 A.1" maxLength={64} className="formula-tag" onChange={e => change({...spec,tag:e.target.value})}/>
      <label><input type="checkbox" checked={!spec.star} onChange={e => change({...spec,star:!e.target.checked})}/>括号</label></>}
    {spec.mode === 'none' ? <span>独立居中，无序号</span> : <><label className="formula-label">引用标签
      <input aria-label="引用标签" spellCheck={false} value={spec.label} placeholder={`可选，如 ${suggested}`} onChange={e => change({...spec,label:e.target.value})}/></label>
      <output aria-label="序号预览">{spec.mode === 'auto' ? auto : spec.star ? spec.tag : `(${spec.tag})`}</output></>}
  </div>
}

export function NumberingDialog({source,index,canReference,close,open,changeScope,numberAll,reference}: {
  source:string; index:Index; canReference:boolean; close:() => void; open:(entry:EquationEntry,edit:boolean) => void
  changeScope:(scope:EquationScope) => void; numberAll:() => void; reference:(entry:EquationEntry,wrapped:boolean) => void
}) {
  const [query, setQuery] = useState(''), [error,setError] = useState(''), [wrapped,setWrapped] = useState(true)
  const filter = query.trim().toLowerCase()
  const rows = index.entries.filter(ent => !filter || `${ent.label} ${ent.number} ${source.slice(ent.from,ent.to)}`.toLowerCase().includes(filter))
  const [limit, setLimit] = useState(50)
  const missing = index.entries.filter(ent => ent.editable && ent.mode === 'none').length
  const act = (fn:() => void) => {try {setError(''); fn()} catch (err) {setError((err as Error).message)}}
  return <Dialog wide title="公式编号与引用" close={close}>
    <div className="number-manager">
      <div className="number-policy"><label>自动编号规则<select aria-label="自动编号规则" value={index.scope} onChange={e => act(() => changeScope(e.target.value as EquationScope))}>
        <option value="continuous">全文连续 (1)</option><option value="section">按节 (1.1)</option><option value="chapter">按章 (1.1)</option>
      </select></label>
        <span>{index.entries.length} 个独立公式</span>
        <button className="secondary" disabled={!missing} onClick={() => act(numberAll)}><Hash size={14}/>为 {missing} 个未编号公式补号</button>
      </div>
      <div className="number-search"><Search size={15}/><input data-autofocus aria-label="查找公式" value={query} placeholder="输入序号、引用标签或 LaTeX" onChange={e => {setQuery(e.target.value); setLimit(50)}}/>
        <label><input type="checkbox" checked={wrapped} onChange={e => setWrapped(e.target.checked)}/>引用带括号</label>
      </div>
      {error && <div role="alert">{error}</div>}
      {!!index.issues.length && <div className="number-issues">{index.issues.map((message,i) => <div key={i}>{message}</div>)}</div>}
      <div className="number-list">
        {!rows.length && <div className="number-empty">{index.entries.length ? '没有找到对应的公式。' : '在“公式”中选择“独立成行”即可设置编号。'}</div>}
        {rows.slice(0,limit).map(entry => {
          const enabled = canReference && entry.mode !== 'none' && (!!entry.label || entry.editable) && index.refs.get(entry.label) !== '??'
          return <div className="number-row" key={entry.start}>
            <button className="number-jump" title="定位到公式" onClick={() => open(entry,false)}>
              <strong>{entry.number || '无编号'}</strong><span><MathDisplay tex={displayEquation(source.slice(entry.from,entry.to))} inline/></span>
              <code>{entry.label || (entry.editable ? '未设标签' : '多行公式')}</code><ArrowUpRight size={14}/>
            </button>
            <IconButton icon={Pencil} label={entry.editable ? '编辑公式与编号' : '在源码中编辑'} onClick={() => open(entry,true)}/>
            <button className="secondary" disabled={!enabled} onClick={() => act(() => reference(entry,wrapped))}><Link2 size={14}/>插入引用</button>
          </div>
        })}
        {rows.length > limit && <button className="secondary" onClick={() => setLimit(limit+50)}>查看更多</button>}
      </div>
      <div className="dialog-actions"><span>{canReference ? '插入引用时，缺少标签的独立公式将自动获得标签。' : '将光标放在正文文字中，再从这里插入引用。'}</span>
        <button className="primary" onClick={close}>完成</button></div>
    </div>
  </Dialog>
}
