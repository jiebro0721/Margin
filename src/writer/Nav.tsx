import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, FileText, Files, ListTree, Search, X, FileCode2, BookOpen, Replace } from 'lucide-react'
import type { Project } from '../core/project.ts'
import type { Heading, Line } from './structure.ts'
import { IconButton } from '../ui.tsx'

interface Props {
  project: Project
  source: string
  lines: Line[]
  outline: Heading[]
  current: number
  page: 'outline'|'files'|'search'
  setPage: (page: Props['page']) => void
  go: (from: number, to: number, code?: boolean) => void
  replace: (a: number, b: number, value: string) => void
  original: () => void
  openFile?: (path:string) => void
  path?:string
  paths?:string[]
  manage?:()=>void
}

export function Nav({project, source, lines, outline, current, page, setPage, go, replace, original,openFile,path,paths,manage}: Props) {
  const tree=project.content.kind==='manuscript'?project.content.tex:undefined
  const [collapsed, collapse] = useState<number[]>([])
  const [needle, find] = useState(''), [replacement, change] = useState('')
  const [hit, select] = useState(-1)
  const [filter,filterFiles]=useState('')
  const list=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    const host=list.current, row=host?.querySelector<HTMLElement>('[aria-current="true"]')
    if (host&&row) {
      const {top,bottom}=row.getBoundingClientRect(),bounds=host.getBoundingClientRect()
      if(top<bounds.top || bottom>bounds.bottom) host.scrollTop+=top-bounds.top-36
    }
  },[page,path])
  const hits = [] as number[]
  if (needle) {
    let pos = source.indexOf(needle)
    while (pos !== -1 && hits.length < 1000) {hits.push(pos); pos = source.indexOf(needle, pos + needle.length)}
  }
  useEffect(() => {select(-1)}, [needle])
  const currentHit = Math.min(Math.max(0, hit), hits.length - 1)
  function jump(n: number) {
    if (!hits.length) return
    const i = (n + hits.length) % hits.length
    select(i)
    go(hits[i], hits[i] + needle.length, true)
  }
  const visible = outline.filter((heading, i) => {
    for (let j = i - 1, depth = heading.depth; depth > 0 && j >= 0; j--) {
      if (outline[j].depth < depth) {
        if (collapsed.includes(outline[j].index)) return false
        depth = outline[j].depth
      }
    }
    return true
  })
  const active = visible.findLast(h => h.index <= current) ?? visible[0]
  return <aside className="nav-pane" aria-label="文稿导航">
    <div className="nav-tabs">
      <button aria-pressed={page === 'outline'} onClick={() => setPage('outline')}><ListTree/>大纲</button>
      <button aria-pressed={page === 'files'} onClick={() => setPage('files')}><Files/>文件</button>
      <IconButton icon={Search} label="查找与替换 (Ctrl+F)" aria-pressed={page === 'search'} onClick={() => setPage('search')}/>
    </div>
    {page === 'outline' && <div className="nav-body">
      <div className="nav-label">{outline.some(h => h.steps) ? '演示帧' : '文档大纲'}<span>{outline.length}</span></div>
      {!outline.length && <p className="empty-note">添加章节标题后，就可以在这里跳转了。</p>}
      {visible.map(h => {
        const parent = (outline[outline.indexOf(h) + 1]?.depth ?? -1) > h.depth
        const folded = collapsed.includes(h.index), Chevron = folded ? ChevronRight : ChevronDown
        const line = lines[h.index]
        return <div key={h.index} className={`outline-row${h === active ? ' active' : ''}${h.depth ? ' nested' : ''}`} style={{paddingLeft: 5 + h.depth * 19}}>
          {parent ? <IconButton icon={Chevron} label={`${folded ? '展开' : '折叠'}${h.text}`} size={14} onClick={() => collapse(folded ? collapsed.filter(t => t !== h.index) : [...collapsed, h.index])}/> : <span className="outline-spacer"/>}
          <button title={h.text} onClick={() => go(line.from, line.to)}>
            {h.number && <span>{h.number}</span>}<span>{h.text || '无标题'}</span>{!!h.steps && <small>{h.steps} 步</small>}
          </button>
        </div>
      })}
    </div>}
    {page==='files'&&paths&&<div className="project-filter"><Search size={14}/><input type="search" aria-label="筛选源文件" placeholder="查找文件名或路径" value={filter} onChange={e=>filterFiles(e.target.value)}/></div>}
    {page === 'files' && <div className="nav-body file-list" ref={list}>
      {tree&&paths&&openFile?<ProjectFiles files={tree.files} entry={tree.entry} used={paths} active={path} filter={filter} open={openFile}/> : <>
        <div className="nav-label">工作文件</div>
        <button onClick={() => go(0, 0, true)} title={tree?.entry}><FileCode2/><span>{tree?.entry??'main.tex'}</span></button>
      </>}
      {project.original && <><div className="nav-label">只读原件</div><button title={project.original.name} onClick={original}><FileText/><span>{project.original.name}</span></button></>}
      {!!project.warnings.length && <><div className="nav-label">转换说明</div>{project.warnings.map((w, i) => <p className="empty-note" key={i}>{w}</p>)}</>}
    </div>}
    {page==='files'&&paths&&tree&&<button className="nav-compare manage-project" onClick={manage}><Files size={15}/>管理全部 {tree.files.length+1} 个文件</button>}
    {page === 'search' && <div className="nav-body find-panel">
      <div className="nav-label">查找与替换<IconButton icon={X} size={14} label="关闭查找" onClick={() => setPage('outline')}/></div>
      <input autoFocus aria-label="查找" value={needle} placeholder={paths?'在整篇文稿中查找':'在源码中查找'} onChange={e => find(e.target.value)} onKeyDown={e => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter') {e.preventDefault(); jump(e.shiftKey ? currentHit - 1 : hit < 0 ? 0 : currentHit + 1)}
        if (e.key === 'Escape') setPage('outline')
      }} />
      <input aria-label="替换为" value={replacement} placeholder="替换为" onChange={e => change(e.target.value)} />
      <div className="find-actions"><span>{currentHit + 1} / {hits.length}{hits.length === 1000 ? '+' : ''} 处</span><button disabled={!hits.length} onClick={() => replace(hits[currentHit], hits[currentHit] + needle.length, replacement)}><Replace size={14}/>替换</button></div>
      {hits.map((p, i) => <button key={p} className={`find-result${i === currentHit ? ' active' : ''}`} onClick={() => jump(i)}>{source.slice(Math.max(p-6,0), p)}<mark>{needle}</mark>{source.slice(p+needle.length, p+needle.length+12)}</button>)}
    </div>}
    {project.original && <button className="nav-compare" onClick={original}><BookOpen size={16}/>对照原件</button>}
  </aside>
}

function ProjectFiles({entry,files,used,active,filter,open}:{entry:string;files:{path:string;text?:string}[];used:string[];active?:string;filter:string;open:(path:string)=>void}) {
  const query=filter.trim().toLowerCase(), matches=(s:string)=>s.toLowerCase().includes(query)
  const rest=files.filter(f=>f.text!==undefined&&matches(f.path)&&!used.includes(f.path)).map(f=>f.path)
  const groups:[string,string[]][]=[['主文件',[entry].filter(matches)],['已引用',used.filter(p=>p!==entry&&matches(p))],['其他源码与样式',rest]]
  if (!groups.some(([,items])=>items.length)) return <p className="empty-note">没有匹配的源码文件。图片与字体可在下方的文件管理中查看。</p>
  return groups.map(([label,items])=>items.length>0&&<div key={label} className="project-nav-group">
    <div className="nav-label">{label}<span>{items.length}</span></div>
    {items.map(name=><button key={name} title={name} className="project-nav-file" aria-current={name===active?'true':undefined} onClick={()=>open(name)}><FileCode2/><span>{name.split('/').at(-1)}{name.includes('/')&&<small>{name.slice(0,name.lastIndexOf('/'))}</small>}</span></button>)}
  </div>)
}
