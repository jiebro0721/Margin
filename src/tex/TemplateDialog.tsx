import { useMemo, useState } from 'react'
import { Archive, ChevronRight, Files, FileText, FolderOpen, ShieldAlert } from 'lucide-react'
import type { Manuscript, TexEngine, TexFile } from '../core/model.ts'
import { Dialog } from '../ui.tsx'
import { analyzeTexProject, generateTemplate, parseTexProject, plainHeading, templateResources,
  type TemplateOptions, type TexAnalysis, type TexDependency, type TexProject } from './template.ts'
import './template.css'

interface Props {
  initial?: Manuscript
  mode: 'open' | 'template'
  create: (body: Manuscript, title: string, warnings: string[]) => void
  close: () => void
}

const sources = [
  ['file', FileText, 'TeX 文件', '只读取一个 .tex 入口'],
  ['folder', FolderOpen, '工程文件夹', '含子文件、样式和资源'],
  ['zip', Archive, 'ZIP 压缩包', '在内存中读取工程'],
] as const
const choices = [
  ['layout', '只取版式', '用空白内容替换正文与署名'],
  ['structure', '保留结构', '选择章节、图表位置或演示帧'],
  ['copy', '完整副本', '包含旧正文与全部导入文件'],
] as const
const structureLabels = {part: '篇', chapter: '章', section: '节', subsection: '小节', subsubsection: '子节', frame: '帧', figure: '图位', table: '空表'}
const kinds = {class: '文档类', source: '子文件', style: '样式', font: '字体', graphic: '图片', bib: '文献', data: '数据'}
const statuses = {local: '已找到', system: '本机待核验', missing: '缺失', external: '外部路径', dynamic: '动态引用'}
const message = (e: unknown) => e instanceof Error ? e.message : '无法读取工程，请检查文件格式。'
const toggle = <T,>(list: T[], item: T) => list.includes(item) ? list.filter(x => x !== item) : [...list, item]

function prepare(input: Manuscript | TexFile[]): {project?: TexProject; entry?: string; error?: string} {
  try {
    const project = parseTexProject(input)
    return {project, entry: project.preferred ?? (project.entries.length === 1 ? project.entries[0] : '')}
  } catch (e) { return {error: message(e)} }
}

export function TemplateDialog({initial, mode, create, close}: Props) {
  const [selection, select] = useState<ReturnType<typeof prepare>>(() => initial ? prepare(initial) : {})
  const [busy, setBusy] = useState(false)
  const {project, entry, error} = selection
  const analysis = useMemo(() => {
    if (!project || !entry) return {}
    try { return {info: analyzeTexProject(project, entry)} }
    catch (e) { return {error: message(e)} }
  }, [project, entry])
  async function pick(kind: 'file' | 'folder' | 'zip') {
    setBusy(true)
    try {
      const input = await window.margin?.pickTex(kind)
      if (input) select(prepare(input))
    } catch (e) { select({error: message(e)}) }
    finally { setBusy(false) }
  }
  const title = mode === 'open' ? '打开 LaTeX 工程' : '基于现有 LaTeX 文档新建'
  const tools = project && !initial && <button className="subtle-link template-reset" onClick={() => select({})}>重新选择</button>
  const entrySelect = project && <label className="template-entry">入口文件
    <select aria-label="入口文件" value={entry ?? ''} onChange={e => select({project, entry: e.target.value})}>
      {!entry && <option value="" disabled>请选择入口</option>}
      {project.entries.map(path => <option key={path}>{path}</option>)}
    </select>
  </label>
  return <Dialog wide={!!analysis.info} title={title} tools={tools} close={close}>
    {!analysis.info ? <div className="template-source">
      {project ? <>
        <p>找到 {project.entries.length} 个文档入口。选择这次要编辑的主文件。</p>
        {entrySelect}
      </> : <>
        <p>选择本地来源。预览只分析文件，不运行 TeX 或读取外部路径。</p>
        <div className="new-options">{sources.map(([kind, Icon, name, hint]) =>
          <button key={kind} aria-label={`选择${kind === 'folder' ? '' : ' '}${name}`} data-autofocus={kind === 'file' || undefined}
            disabled={busy || !window.margin?.pickTex} onClick={() => pick(kind)}>
            <Icon size={23}/><strong>{name}</strong><span>{hint}</span>
          </button>)}</div>
        {!window.margin?.pickTex && <p>请使用桌面版选择本地工程。</p>}
      </>}
      {busy && <p role="status">正在读取工程…</p>}
      {(error || analysis.error) && <p className="notice" role="alert">{error || analysis.error}</p>}
    </div> : <Review key={entry} mode={mode} info={analysis.info} create={create} close={close} entrySelect={entrySelect}/>}
  </Dialog>
}

function StructureOptions({info, options, change}: {
  info: TexAnalysis; options: TemplateOptions; change: (patch: TemplateOptions) => void
}) {
  const items = info.structure, include = options.include ?? items.map((_, i) => i)
  const resources = templateResources(info), selected = options.resources ?? []
  return <div className="template-options">
    {items.length ? <>
      <label><input type="checkbox" checked={!!options.keepTitles} onChange={e => change({keepTitles: e.target.checked})}/>保留章节与帧的纯文本标题</label>
      {info.beamer && <label><input type="checkbox" checked={!!options.keepSteps} onChange={e => change({keepSteps: e.target.checked})}/>保留分步（每帧最多 32 步）</label>}
      <details open><summary>已选结构 · {include.length} / {items.length}</summary>
        {items.map((item, i) => <label key={i} title={item.from}>
          <input type="checkbox" checked={include.includes(i)} onChange={() => change({include: toggle(include, i)})}/>
          <span>{structureLabels[item.kind]} {i + 1}　{plainHeading(item.title) ?? (item.title ? '使用占位标题' : '')}
            {(item.steps ?? 0) > 1 && ` · ${item.steps} 步`}</span>
        </label>)}
      </details>
    </> : <p>没有识别出可复用的章节、图表或帧。</p>}
    {!!resources.length && <details><summary>附带文献与资源 · {selected.length} / {resources.length}</summary>
      <p>勾选的文件将原样复制，可能含身份信息。请在新稿中手动引用。</p>
      {resources.map(path => <label key={path}><input type="checkbox" checked={selected.includes(path)}
        onChange={() => change({resources: toggle(selected, path)})}/>{path}</label>)}
    </details>}
  </div>
}

function FilesView({info, result, cleaned}: {info: TexAnalysis; result?: Manuscript; cleaned: boolean}) {
  const retained = new Set(result?.tex?.files.map(f => f.path))
  const prefix = info.entry.slice(0, info.entry.lastIndexOf('/') + 1)
  const rank = (d: TexDependency) => ['missing', 'external', 'dynamic', 'local', 'system'].indexOf(d.status)
  return <div className="template-files" tabIndex={0}>
    <strong>工程文件 · {1 + info.body.tex!.files.length}</strong>
    <div><span>{info.entry}</span><b>{!result ? '待选择' : cleaned ? `重建为 ${result.tex!.entry}` : '入口'}</b></div>
    {info.body.tex!.files.map(({path}) => {
      const target = cleaned ? path.startsWith(prefix) ? path.slice(prefix.length) : '' : path
      const rebuilt = cleaned && info.styles.some(f => f.path === target)
      return <div key={path}><span>{path}</span><b>{!result ? '待选择' : rebuilt ? '重建样式' : retained.has(target) ? '保留' : '移除'}</b></div>
    })}
    {!!info.skipped && <p>另跳过 {info.skipped} 个缓存、隐藏或不支持的文件。</p>}
    <strong>原稿依赖 · {info.dependencies.length}</strong>
    {info.dependencies.slice().sort((a, b) => rank(a) - rank(b)).map((dep, i) => <div key={i}>
      <span>{kinds[dep.kind]}　{dep.from} → {dep.path ?? dep.name}</span>
      <b data-status={dep.status}>{statuses[dep.status]}</b>
    </div>)}
    {info.truncated && <p>依赖较多，分析未完成。</p>}
  </div>
}

function SourceView({body, title}: {body: Manuscript; title: string}) {
  const [path, setPath] = useState(body.tex!.entry)
  const list = [{path: body.tex!.entry, text: body.source}, ...body.tex!.files]
  const current = list.find(f => f.path === path) ?? list[0]
  return <>
    <select aria-label={`${title}文件`} value={current.path} onChange={e => setPath(e.target.value)}>
      {list.map(file => <option key={file.path}>{file.path}</option>)}
    </select>
    {current.text !== undefined ? <textarea key={current.path} aria-label={`${title}源码`} spellCheck={false} value={current.text} readOnly/>
      : <p className="template-empty">二进制资源，仅显示文件名。请确认文件内容和元数据。</p>}
  </>
}

function Review({info, mode, entrySelect, create, close}: Omit<Props, 'initial'> & {info: TexAnalysis; entrySelect: React.ReactNode}) {
  const opening = mode === 'open'
  const [options, setOptions] = useState<TemplateOptions>({mode: opening ? 'open' : 'layout'})
  const [view, setView] = useState(opening || info.blocked ? '原稿' : '新稿')
  const [name, setName] = useState('')
  const change = (patch: TemplateOptions) => setOptions({...options, ...patch})
  const cleaned = options.mode === 'layout' || options.mode === 'structure'
  const result = useMemo(() => cleaned && info.blocked ? undefined : generateTemplate(info, options), [info, options, cleaned])
  const originalName = info.entry.split('/').at(-1)!.replace(/\.tex$/i, '')
  const defaultName = opening ? originalName : cleaned ? '未命名文稿' : `${originalName} 副本`
  const external = info.dependencies.filter(d => d.status === 'external' || d.status === 'dynamic').length
  const removed = result ? info.body.tex!.files.length - result.body.tex!.files.length : 0
  const action = opening ? '打开工程' : cleaned ? '创建新稿' : '创建完整副本'
  return <div className="template-review">
    <div className="template-tools">{entrySelect}<span title={info.documentClass}>{info.documentClass || '未知文档类'}</span>
      <label>编译引擎<select aria-label="编译引擎" value={options.engine ?? info.engine} onChange={e => change({engine: e.target.value as TexEngine})}>
        <option value="xelatex">XeLaTeX</option><option value="pdflatex">pdfLaTeX</option><option value="lualatex">LuaLaTeX</option>
      </select></label>
    </div>
    <div className="template-columns">
      <aside>
        {!opening && <div className="template-choices">{choices.map(([id, label, hint]) =>
          <button key={id} aria-label={label} aria-pressed={options.mode === id} disabled={id !== 'copy' && !!info.blocked}
            onClick={() => { change({mode: id}); setView('新稿') }}>
            <strong>{label}</strong><small>{hint}</small>
          </button>)}</div>}
        {opening && <div className="template-stats"><strong>工程概览</strong>
          <p>{info.body.tex!.files.length + 1} 个文件 · {info.dependencies.length} 处依赖</p>
          <p>{info.beamer ? 'Beamer 文稿' : 'LaTeX 文稿'} · {info.structure.length} 个结构项</p>
          <p>将保留工程相对路径，入口以外的文件也会随工程保存。</p>
        </div>}
        {!opening && info.blocked && <p role="alert">{info.blocked} 仅可创建完整副本。</p>}
        {options.mode === 'structure' && <StructureOptions info={info} options={options} change={change}/>}
        <div className="template-risk">
          <strong><ShieldAlert size={15}/>{cleaned ? '核对可能残留的信息' : '原稿内容会完整保留'}</strong>
          <p>{cleaned ? '移除旧正文、注释与署名。请检查样式名、页眉、校徽和隐藏元数据。' : '含旧正文、身份信息、未引用文件和其他入口。仅编译可信来源的工程。'}</p>
          {!!info.risks.length && <p>原稿含 {info.risks.slice(0, 10).join('、')}{info.risks.length > 10 && ' 等指令'}</p>}
          {cleaned && !!info.omitted.length && <details><summary>未沿用的设置 · {info.omitted.length}</summary><p>{info.omitted.join('、')}</p></details>}
          {cleaned && !!options.resources?.length && options.mode === 'structure' && <p>勾选的附件将原样复制。</p>}
        </div>
      </aside>
      <section className="template-preview">
        <div className="template-views">{(opening ? ['原稿', '文件与依赖'] : ['新稿', '原稿', '文件与依赖']).map(label =>
          <button key={label} aria-pressed={view === label} onClick={() => setView(label)} disabled={label === '新稿' && !result}>{label}</button>)}
          {result && <small>{1 + result.body.tex!.files.length} 个文件{cleaned && ` · 移除 ${removed} 个`}</small>}
        </div>
        {view === '文件与依赖' ? <FilesView info={info} result={result?.body} cleaned={cleaned}/>
          : <SourceView key={view} body={view === '新稿' && result ? result.body : info.body} title={view}/>}
        <button className="template-check" data-warn={!!(info.missing.length || external || info.truncated)} onClick={() => setView('文件与依赖')}>
          <Files size={15}/>原稿缺失 {info.missing.length} 处 · 外部或动态引用 {external} 处{info.skipped > 0 && ` · 跳过 ${info.skipped} 个文件`}<ChevronRight size={14}/>
        </button>
      </section>
    </div>
    <div className="dialog-actions">
      <label>工程名称<input value={name} maxLength={140} placeholder={defaultName} onChange={e => setName(e.target.value)}/></label>
      <span>静态预览，未编译</span>
      <button className="secondary" onClick={close}>取消</button>
      <button className="primary" disabled={!result} onClick={() => result && create(result.body, name.trim() || defaultName, result.warnings)}>{action}</button>
    </div>
  </div>
}
