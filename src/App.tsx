import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { BookOpen, Check, CheckCheck, ChevronDown, CircleAlert, CopyPlus, Download, FileCode2, FilePlus2, FileText, Focus, FolderOpen, History, Keyboard, Maximize2, MessageSquareText, Minus, PanelLeft, PencilLine, Plus, Presentation, Redo2, Save, ScanEye, Undo2, X } from 'lucide-react'
import { Writer, type WriterHandle } from './writer/Writer.tsx'
import { DeckEditor } from './deck/DeckEditor.tsx'
import { Inspector, type Panel } from './Inspector.tsx'
import { Export, PrintDocument } from './Export.tsx'
import { Dialog, IconButton, MenuItem } from './ui.tsx'
import { beamerSource, blankDeck, blankSource, sampleProject } from './core/examples.ts'
import { encodeProject, located, manuscriptText, newProject, textAnchor, updateContent, type Anchor, type Project, type Thread } from './core/project.ts'
import { backupWorkspace, commit, commitWriting, openTab, travel, type Tab, type ViewState, type Workspace } from './core/workspace.ts'
import { deriveDeck, isBeamer, parseTex, plainTex } from './core/tex.ts'
import { cleanName, fileTypes, importFile, readLocal, writeFile } from './io/files.ts'
import { Blocks, Files, FolderTree, PanelTop, Play, Workflow } from 'lucide-react'
import { fromBase64 } from './core/project.ts'
import type { CompilationCache } from './tex/Compilation.tsx'
import type { TexProject } from './tex/template.ts'
import type { OutputCopy } from './Output.tsx'

const OutputPreview=lazy(()=>import('./Output.tsx').then(m=>({default:m.OutputPreview})))
const Compilation=lazy(()=>import('./tex/Compilation.tsx').then(m=>({default:m.Compilation})))
const TemplateDialog=lazy(()=>import('./tex/TemplateDialog.tsx').then(m=>({default:m.TemplateDialog})))
const PdfProof=lazy(()=>import('./proof/PdfProof.tsx').then(m=>({default:m.PdfProof})))
const PowerPointDetails=lazy(()=>import('./presentation/PowerPointDetails.tsx').then(m=>({default:m.PowerPointDetails})))
const Studio=lazy(()=>import('./studio/Studio.tsx').then(m=>({default:m.Studio})))
const AgentDialog=lazy(()=>import('./session/AgentDialog.tsx').then(m=>({default:m.AgentDialog})))

const dirty = (tab: Tab) => tab.project !== tab.saved
const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
type Modal = 'new'|'rename'|'export'|'close'|'warnings'|'derive'|'keys'|'compile'|'buildNow'|'openTex'|'pickedTex'|'template'|'reuse'|'proof'|'details'|'studio'|'agent'|'preview'
type Backup = 'working'|'ready'|'error'
const keyHelp = [['新建','Ctrl N'], ['打开','Ctrl O'], ['打开工程文件夹','Ctrl Shift O'], ['保存工程','Ctrl S'], ['另存为','Ctrl Shift S'], ['导出预览','Ctrl P'], ['导出','Ctrl Shift E'], ['查找与替换','Ctrl F'], ['添加批注','Ctrl Alt M'], ['撤销 / 重做','Ctrl Z / Ctrl Y'], ['专注模式','Ctrl Shift F']]

export function App({initial, first}: {initial: Workspace; first: boolean}) {
  const [workspace, setWorkspace] = useState(initial)
  const {tabs, active} = workspace
  const tab = tabs.find(t => t.key === active) ?? tabs[0]
  const {project, view} = tab
  const {content} = project, deck = content.kind === 'deck' ? content : undefined
  const [sidebar, side] = useState(true), [panel, showPanel] = useState<Panel | undefined>(first && window.innerWidth >= 1240 ? 'comments' : undefined)
  const [modal, setModal] = useState<Modal>(), [menu, showMenu] = useState(false)
  const [busy, setBusy] = useState(''), [toast, notify] = useState(''), [backup, setBackup] = useState<Backup>('working')
  const [name, rename] = useState(''), [draft, annotate] = useState<Anchor>(), [selected, setSelected] = useState<string>()
  const [printing, print] = useState(false), [stats, pages] = useState([1,1])
  const [drag, setDrag] = useState(false)
  const [build,remember]=useState<CompilationCache>(), [skill,chooseSkill]=useState<string>(), [candidate,offer]=useState<unknown>()
  const [prepared,stageImport]=useState<TexProject>(),[output,rememberOutput]=useState<OutputCopy>()
  const [initialPath,setInitialPath]=useState<string>()
  const [agentTab,setAgentTab]=useState<string>()
  const original=useMemo(()=>project.original && (modal==='proof'||modal==='details') ? fromBase64(project.original.base64):undefined,[project.original,modal])
  const hasPdf=content.kind==='manuscript' && /\.pdf$/i.test(project.original?.name??'')
  const hasPpt=!!deck && /\.pptx$/i.test(project.original?.name??'')
  const hasWord=content.kind==='manuscript'&&/\.docx$/i.test(project.original?.name??'')
  const multiple=content.kind==='manuscript'&&!!content.tex?.files.length
  const currentBuild=build?.tab===tab.key?build:undefined
  const compiled=currentBuild?.body===content&&currentBuild.result.ok?currentBuild.result.pdf:undefined
  const referencesFiles=content.kind==='manuscript'&&/\\(?:input|include|subfile|includegraphics|import|graphicspath)\b/.test(content.source)
  const standalone=content.kind==='manuscript'&&!content.tex&&/\.(tex|ltx)$/i.test(project.original?.name??'')&&referencesFiles
  const requiresBuild=!hasWord&&(multiple||!!currentBuild||standalone||content.kind==='manuscript'&&!!content.tex&&referencesFiles)
  const copy:OutputCopy|undefined=compiled&&!hasWord?{kind:'tex',tab:tab.key,body:content,pdf:compiled}:output?.tab===tab.key&&output.body===content&&!requiresBuild?output:undefined
  useEffect(()=>{if(modal!=='pickedTex') stageImport(undefined);if(modal!=='compile') setInitialPath(undefined)},[modal])
  const openInput = useRef<HTMLInputElement>(null), menuRef = useRef<HTMLDivElement>(null), writer = useRef<WriterHandle>(null)
  const saving = useRef(false)
  const count = project.comments.filter(t => !t.resolved).length
  const slideIndex = Math.max(0, deck?.slides.findIndex(s => s.id === view.slideId) ?? 0)
  const slide = deck?.slides[slideIndex]
  const canBackup = useRef(0)
  const anyDirty = tabs.some(dirty)
  const tabStrip=useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    const strip=tabStrip.current, selected=strip?.querySelector<HTMLElement>('.doc-tab.current')
    if (!strip||!selected) return
    function revealTab() {
      const bound=strip!.getBoundingClientRect(), rect=selected!.getBoundingClientRect()
      if (rect.left<bound.left) strip!.scrollLeft+=rect.left-bound.left
      else if (rect.right>bound.right) strip!.scrollLeft+=rect.right-bound.right
    }
    function scroll(e:WheelEvent) {
      if(e.deltaX||e.ctrlKey||strip!.scrollWidth<=strip!.clientWidth) return
      e.preventDefault();strip!.scrollLeft+=e.deltaY
    }
    revealTab()
    const observer=new ResizeObserver(revealTab)
    observer.observe(strip);observer.observe(selected)
    strip.addEventListener('wheel',scroll,{passive:false})
    return ()=>{observer.disconnect();strip.removeEventListener('wheel',scroll)}
  },[tab.key,tabs.length,project.title])
  const info = useMemo(() => {
    if (content.kind === 'deck') return {type: '演示文稿', count: content.slides.length}
    if (content.tex?.files.length) return {type:'LaTeX',count:0}
    const text = parseTex(content.source).filter(l => l.kind !== 'raw').map(l => plainTex(l.text)).join(' ')
    return {type: isBeamer(content.source) ? 'Beamer' : 'LaTeX', count: [...text.replace(/\s/g,'')].length}
  }, [content])
  useEffect(() => {document.title = `${dirty(tab) ? '• ' : ''}${project.title} — Margin`}, [project.title, dirty(tab)])
  useEffect(() => {
    if (window.margin) {window.margin.setDirty(anyDirty); return}
    function before(e: BeforeUnloadEvent) {if (anyDirty) e.preventDefault()}
    window.addEventListener('beforeunload', before)
    return () => window.removeEventListener('beforeunload', before)
  }, [anyDirty])
  useEffect(() => {
    const seq = ++canBackup.current
    const id = window.setTimeout(() => {
      backupWorkspace(workspace).then(() => {if (seq === canBackup.current) setBackup('ready')})
        .catch(() => {if (seq === canBackup.current) setBackup('error')})
    }, 350)
    return () => clearTimeout(id)
  }, [workspace])
  useEffect(() => {setBackup('working')}, [project])
  useEffect(() => {if (toast) {const id = setTimeout(() => notify(''), 4200); return () => clearTimeout(id)}}, [toast])
  useEffect(() => {
    function outside(e: PointerEvent) {if (!menuRef.current?.contains(e.target as Node)) showMenu(false)}
    if (menu) document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [menu])

  function updateTab(fn: (t: Tab) => Tab, key = tab.key) {
    setWorkspace(ws => ({...ws, tabs: ws.tabs.map(t => t.key === key ? fn(t) : t)}))
  }
  function update(v: Partial<ViewState>) {
    if (v.mode === 'split' && view.mode !== 'split' && !multiple && window.innerWidth < 1660 && !draft && panel !== 'original') showPanel(undefined)
    updateTab(t => ({...t, view: {...t.view, ...v}}))
  }
  function saveEdit(p: Project, label: string) {updateTab(t => commit(t, p, label))}
  function reviewEdit(p:Project,label:string) {
    const next={...workspace,tabs:tabs.map(t=>t===tab?commit(t,p,label):t)}
    setWorkspace(next)
    return backupWorkspace(next)
  }
  function history(dir: 'undo'|'redo', n = 1) {updateTab(t => travel(t, dir, n))}
  function zoom(value: number) {update({zoom: Math.min(2, Math.max(0.5, Math.round(value * 10) / 10))})}
  function resetPage(next: Tab) {
    annotate(undefined); setSelected(undefined); setModal(undefined); showMenu(false); side(true);setAgentTab(undefined)
    showPanel(next.project.original?.name.toLowerCase().endsWith('.pdf') ? 'original' :
      next.view.mode !== 'split' && next.project.comments.length && window.innerWidth >= 1240 ? 'comments' : undefined)
  }
  function activate(next: Tab) {
    if (next.key === tab.key) return
    resetPage(next); setWorkspace(ws => ({...ws, active: next.key}))
  }
  function add(next: Tab) {
    resetPage(next)
    setWorkspace(ws => ({tabs: [...ws.tabs, next], active: next.key}))
    if (next.project.warnings.length) setModal('warnings')
  }
  function closeTab() {
    if (build?.tab===tab.key) remember(undefined)
    if (output?.tab===tab.key) rememberOutput(undefined)
    const remaining = tabs.filter(t => t.key !== tab.key)
    if (!remaining.length) remaining.push(openTab(newProject('未命名文稿', {kind: 'manuscript', source: blankSource}), undefined, true))
    const next = remaining[Math.min(remaining.length - 1, tabs.indexOf(tab))]
    resetPage(next); setWorkspace({tabs: remaining, active: next.key})
  }
  function focus() {const expand = !sidebar && !panel; side(expand); showPanel(undefined)}
  function toggle(name: Panel) {showPanel(panel === name ? undefined : name); annotate(undefined)}
  function launch(m: Modal) {showMenu(false); setModal(m); if (m === 'rename') rename(project.title)}
  function preview() {
    if (requiresBuild&&!compiled) launch('buildNow')
    else if (window.margin||hasWord||compiled) launch('preview')
    else launch('export')
  }
  function showFile(path?:string,auto=false) {setInitialPath(path);launch(auto?'buildNow':'compile')}
  function session(name?:string) {setAgentTab(tab.key);chooseSkill(name);launch('agent')}
  function studio(recipe?:unknown) {offer(recipe);launch('studio')}
  function inspectOriginal() {if (hasPdf) launch('proof');else if (hasPpt) launch('details')}
  function addComment() {
    let a: Anchor
    if (content.kind === 'manuscript') {
      const r = writer.current?.target()
      if (!r || r.from === r.to) return notify('请先选择文本或点击一个段落。')
      const text=manuscriptText(content,r.path)
      if (text===undefined) return notify('找不到所选文字对应的文件。')
      a = textAnchor(text, r.from, r.to, r.path===content.tex?.entry?undefined:r.path)
    } else a = {type: 'slide', slideId: slide!.id, ids: view.selected.filter(id => slide?.elements.some(el => el.id === id))}
    showPanel('comments'); setSelected(undefined); annotate(a)
  }
  function jump(t: Thread) {
    if (!located(content,t.anchor)) return notify('原内容已变化，无法唯一定位。')
    setSelected(t.id)
    if (t.anchor.type === 'text') writer.current?.go(t.anchor.from, t.anchor.to,t.anchor.path)
    else update({slideId: t.anchor.slideId, selected:t.anchor.ids})
  }
  async function folder(entry?:FileSystemDirectoryEntry) {
    showMenu(false)
    if (busy) return
    if (!entry&&!window.margin) return notify('请把工程文件夹或 ZIP 拖入窗口。')
    try {
      setBusy('正在扫描工程目录、读取子文件和样式…')
      const {loadTex,droppedFolder}=await import('./tex/import.ts')
      const input=entry?await droppedFolder(entry):await window.margin!.pickTex('folder')
      if (!input) return
      setBusy('正在识别文档入口…');await nextFrame()
      stageImport(await loadTex(input));launch('pickedTex')
    } catch(e) {notify(`打开工程失败，${(e as Error).message}`)}
    finally {setBusy('')}
  }
  async function open(file?: File) {
    showMenu(false)
    if (busy) return
    if (!file && !window.margin) {openInput.current?.click(); return}
    try {
      setBusy('正在打开…')
      const read = file ? await readLocal(file) : await window.margin!.open()
      if (!read) return
      if (/\.zip$/i.test(read.name)) {
        setBusy('正在读取 ZIP 并识别文档入口…')
        stageImport(await (await import('./tex/import.ts')).loadTex(read));launch('pickedTex');return
      }
      const next = await importFile(read)
      add(next)
    } catch (err) {notify(`打开失败：${(err as Error).message}`)}
    finally {setBusy('')}
  }
  async function save(copy = false) {
    showMenu(false)
    if (saving.current) return false
    saving.current = true
    try {
      setBusy('正在保存…')
      const file = await writeFile(`${cleanName(project.title)}.margin`, encodeProject(project), copy ? undefined : tab.file)
      if (!file) return false
      updateTab(t => ({...t, file, saved: project}))
      notify(window.margin ? `已保存 ${file.name}` : `已请求下载 ${file.name}`)
      return true
    } catch (err) {notify(`保存失败：${(err as Error).message}`); return false}
    finally {setBusy(''); saving.current = false}
  }
  async function printDocument<T>(render:(size:{width?:number;height?:number})=>Promise<T>) {
    flushSync(() => print(true))
    try {
      await document.fonts.ready
      await Promise.all([...document.querySelectorAll<HTMLImageElement>('.print-host img')].map(img => img.decode()))
      await nextFrame(); await nextFrame()
      const size = deck ? {width: deck.width, height: deck.height} : info.type === 'Beamer' ? {width: 960, height: 540} : {}
      return await render(size)
    } finally {print(false)}
  }
  const pdf=()=>printDocument(async size=>{
    if (!window.margin) {window.print();return true}
    return window.margin.exportPdf({name:`${cleanName(project.title)}.pdf`,...size})
  })
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // The formula root shortcut can consume Ctrl+R before this fallback.
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyR') {e.preventDefault(); return}
      if (e.isComposing || e.defaultPrevented || document.querySelector('dialog[open]') || busy) return
      if (e.key === 'Escape' && menu) {showMenu(false); return}
      const textBox = (e.target as Element)?.closest?.('input,textarea,select')
      if (e.altKey && !(e.ctrlKey || e.metaKey || e.shiftKey) && e.code === 'Equal' && !textBox && !deck && writer.current) {
        e.preventDefault()
        writer.current.openFormula()
        return
      }
      if (!(e.ctrlKey || e.metaKey)) return
      const key = e.key.toLowerCase()
      if (textBox && !['s','o','n'].includes(key)) return
      if (e.altKey && key !== 'm') return
      if (key === 'enter' && e.shiftKey && !deck) launch('compile')
      else if (key === 's') void save(e.shiftKey)
      else if (key === 'n') launch('new')
      else if (key === 'o') void (e.shiftKey?folder():open())
      else if (key === 'p') preview()
      else if (key === 'e' && e.shiftKey) launch('export')
      else if (key === 'f' && e.shiftKey) focus()
      else if (key === 'f' && !deck) writer.current?.find()
      else if (key === 'm' && e.altKey) addComment()
      else if (key === 'z' || key === 'y') history(key === 'z' && !e.shiftKey ? 'undo' : 'redo')
      else if (['b','i','u'].includes(key) && !deck) writer.current?.format(key === 'b' ? 'textbf' : key === 'i' ? 'textit' : 'underline')
      else if (key === '=' || key === '+' || key === '-' || key === '0') zoom(key === '0' ? 1 : view.zoom + (key === '-' ? -.1 : .1))
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  const closeModal = () => setModal(undefined)
  const saveLabel = backup === 'error' ? '本机备份失败' : backup === 'working' ? '备份中' : dirty(tab) || !tab.file ? '本机草稿' : tab.file.handle ? '已保存' : '已备份'
  return <>
    <div className={`app-shell${panel ? ' has-panel' : ''}`} onDragOver={e => {e.preventDefault(); if (e.dataTransfer.types.includes('Files')) setDrag(true)}}
      onDragLeave={e => {if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false)}}
      onDrop={e => {e.preventDefault();setDrag(false);if(modal)return
        const entry=e.dataTransfer.items[0]?.webkitGetAsEntry?.(),file=e.dataTransfer.files[0]
        if(entry?.isDirectory) void folder(entry as FileSystemDirectoryEntry)
        else if(file) void open(file)}}>
      <header className="topbar">
        <div className="menu-anchor" ref={menuRef}>
          <button className="brand" aria-expanded={menu} aria-label="文件菜单" onClick={() => showMenu(!menu)}><img src="./margin.svg" alt=""/>Margin<ChevronDown size={13}/></button>
          {menu && <div className="file-menu" onClick={() => showMenu(false)}>
            <MenuItem icon={FilePlus2} shortcut="Ctrl N" onClick={() => launch('new')}>新建</MenuItem>
            <MenuItem icon={FolderOpen} shortcut="Ctrl O" onClick={() => void open()}>打开或导入…</MenuItem>
            <MenuItem icon={FolderTree} shortcut="Ctrl ⇧ O" onClick={()=>void folder()}>打开工程文件夹…</MenuItem>
            <MenuItem icon={FolderTree} onClick={()=>launch('openTex')}>打开 LaTeX 工程</MenuItem>
            {!deck && <MenuItem icon={Files} onClick={()=>launch('reuse')}>用当前文稿新建</MenuItem>}<hr/>
            <MenuItem icon={Save} shortcut="Ctrl S" onClick={() => void save()}>保存工程</MenuItem>
            <MenuItem icon={CopyPlus} shortcut="Ctrl ⇧ S" onClick={() => void save(true)}>另存为…</MenuItem>
            <MenuItem icon={PencilLine} onClick={() => launch('rename')}>重命名工程</MenuItem>
            {project.original && <MenuItem icon={ScanEye} onClick={() => toggle('original')}>对照原件</MenuItem>}
            {hasPdf && <MenuItem icon={ScanEye} onClick={inspectOriginal}>OCR 与表格校对</MenuItem>}
            {hasPpt && <MenuItem icon={PanelTop} onClick={inspectOriginal}>查看母版、图表与动画</MenuItem>}
            {!deck && <MenuItem icon={Play} shortcut="Ctrl ⇧ ↵" onClick={()=>launch('compile')}>工程与编译</MenuItem>}
            {!deck && <MenuItem icon={Presentation} onClick={() => launch('derive')}>另建演示副本</MenuItem>}
            <MenuItem icon={Download} shortcut="Ctrl ⇧ E" onClick={() => launch('export')}>导出副本…</MenuItem><hr/>
            <MenuItem icon={ScanEye} shortcut="Ctrl P" onClick={preview}>导出预览</MenuItem>
            <MenuItem icon={Workflow} onClick={()=>session()}>DSH 会话与改稿</MenuItem>
            <MenuItem icon={Blocks} onClick={()=>studio()}>工作台与创造模式</MenuItem><hr/>
            <MenuItem icon={Focus} shortcut="Ctrl ⇧ F" onClick={focus}>切换专注模式</MenuItem>
            <MenuItem icon={Keyboard} onClick={() => launch('keys')}>键盘快捷键</MenuItem>
            <MenuItem icon={X} onClick={() => dirty(tab) ? launch('close') : closeTab()}>关闭当前标签</MenuItem>
          </div>}
        </div>
        <div className="top-files">
          <IconButton icon={FolderOpen} label="打开或导入 (Ctrl+O)" size={18} onClick={() => void open()}/>
          <button className="open-project" title="打开工程文件夹 (Ctrl+Shift+O)" aria-label="打开工程文件夹" onClick={()=>void folder()}><FolderTree size={17}/><span>工程</span></button>
          <IconButton icon={Plus} label="新建 (Ctrl+N)" size={19} onClick={() => launch('new')}/>
        </div>
        <div ref={tabStrip} className="tab-list" role="tablist" aria-label="打开的文档">
          {tabs.map(t => <div key={t.key} className={`doc-tab${t === tab ? ' current' : ''}`}>
            <button role="tab" aria-selected={t === tab} title={`${t.project.title} · 双击重命名`} onClick={() => activate(t)} onDoubleClick={() => launch('rename')}>
              {t.project.content.kind === 'manuscript' ? <FileText size={16}/> : <Presentation size={16}/>}
              <span>{t.project.title}</span>{dirty(t) && <i/>}
            </button>
            {t === tab && <IconButton icon={X} size={14} label="关闭当前标签" onClick={() => dirty(tab) ? launch('close') : closeTab()}/>}
          </div>)}
        </div>
        <div className={`saved-state ${backup}`} title="本机草稿用于恢复。Ctrl+S 将工程保存为独立文件。">{backup === 'error' ? <CircleAlert/> : <CheckCheck/>}{saveLabel}</div>
        <div className="header-actions">
          <IconButton icon={Undo2} label="撤销 (Ctrl+Z)" disabled={!tab.undo.length} onClick={() => history('undo')}/>
          <IconButton icon={Redo2} label="重做 (Ctrl+Y)" disabled={!tab.redo.length} onClick={() => history('redo')}/>
          <div className="bar-divider"/>
          <IconButton icon={Save} label="保存工程 (Ctrl+S)" onClick={() => void save()}/>
          <IconButton icon={History} label="版本历史" aria-pressed={panel === 'history'} onClick={() => toggle('history')}/>
          <IconButton icon={Blocks} label="工作台与创造模式" onClick={()=>studio()}/>
          <IconButton icon={Workflow} label="DSH 会话与改稿" onClick={()=>session()}/>
          <button className="comments-toggle" aria-pressed={panel === 'comments'} onClick={() => toggle('comments')}><MessageSquareText size={16}/>批注{!!count && <span>{count}</span>}</button>
          <button className="primary export" onClick={() => launch('export')}><Download size={16}/>导出</button>
        </div>
      </header>
      <main className="work-area">
        <section className="editor-area" key={tab.key}>
          {content.kind === 'manuscript' ? <Writer ref={writer} body={content} project={project} view={view} update={update}
            build={currentBuild} hidePdf={modal==='compile'||modal==='buildNow'||modal==='preview'}
            preview={hasWord?preview:undefined} compile={showFile}
            edit={(next,label,selection,typing) => updateTab(t => t.project.content===content?commitWriting(t,updateContent(t.project,next),label,selection,typing):t)}
            sidebar={sidebar} toggleSidebar={() => side(!sidebar)} onComment={addComment} status={notify} selectedThread={selected}
            onPage={(p,n) => pages(old => old[0] === p && old[1] === n ? old : [p,n])} onZoom={zoom} original={() => toggle('original')}
            onThread={id => {showPanel('comments'); setSelected(id)}}/> :
            <DeckEditor deck={content} slideId={slide!.id} selected={view.selected} zoom={view.zoom} onZoom={zoom} showSidebar={sidebar} onStatus={notify}
              onChange={(next,label) => updateTab(t => commit(t, updateContent(t.project,next),label, label.startsWith('编辑')))}
              onSelect={ids => update({selected:ids})} onSlide={slideId => update({slideId})} onComment={addComment}/>}
        </section>
        {panel && <Inspector key={`inspector-${tab.key}`} panel={panel} tab={tab} close={() => {showPanel(undefined); annotate(undefined)}} draft={draft} cancel={() => annotate(undefined)}
          selected={selected} save={saveEdit} add={addComment} jump={jump} travel={count => history('undo',count)} status={notify} inspectOriginal={inspectOriginal}/>}
      </main>
      <footer className="statusbar">
        {deck && <IconButton icon={PanelLeft} label="切换幻灯片列表" onClick={() => side(!sidebar)}/>}
        <span className="local-state"><i/>{hasWord?'Word':info.type}</span><div className="bar-divider"/>
        {deck ? <span>幻灯片 {slideIndex + 1} / {deck.slides.length}</span> : multiple&&content.kind==='manuscript'?<span className="active-entry" title={content.tex!.entry}>入口 · {content.tex!.entry}</span>:<>
          <span>{view.mode === 'code' ? `第 ${content.kind === 'manuscript' ? content.source.slice(0,view.from).split('\n').length : 1} 行` : `${stats[0]} / ${stats[1]} ${info.type === 'Beamer' ? '帧' : '页'}`}</span>
          <span>{info.count.toLocaleString()} 字</span></>}
        {!!project.warnings.length && <button className="warn-link" onClick={() => launch('warnings')}><CircleAlert size={13}/>{project.warnings.length} 条转换提示</button>}
        <div className="grow"/>
        {hasPdf && <button className="status-action" onClick={inspectOriginal}><ScanEye size={14}/>OCR 校对</button>}
        {hasPpt && <button className="status-action" onClick={inspectOriginal}><PanelTop size={14}/>原件结构</button>}
        {standalone&&<button className="warn-link" onClick={()=>void folder()}>仅载入主文件 · 补选工程目录</button>}
        {hasWord?<><span className="preview-label">编辑视图 · 分页以 Word 为准</span><button className="status-action" onClick={preview}><ScanEye size={14}/>预览导出副本</button></>:content.kind==='manuscript' && <><button className="status-action preview-label" onClick={preview} title="导出预览 (Ctrl+P)"><ScanEye size={14}/>{compiled?'查看编译稿':requiresBuild?'正式预览':'打印预览'}</button>
          <button className="status-action" title="文件列表、正式 PDF 与 SyncTeX (Ctrl+Shift+Enter)" onClick={()=>launch('compile')}><Play size={12}/>工程与编译{content.tex && ` · ${content.tex.files.length+1}`}</button></>}
        <IconButton icon={Focus} size={15} label="专注模式 (Ctrl+Shift+F)" onClick={focus}/>
        <div className="bar-divider"/>
        <div className="zoom"><IconButton icon={Minus} size={14} label="缩小" disabled={view.zoom <= .5} onClick={() => zoom(view.zoom-.1)}/>
          <button title="复位缩放" onClick={() => zoom(1)}>{Math.round(view.zoom*100)}%</button><IconButton icon={Plus} size={14} label="放大" disabled={view.zoom >= 2} onClick={() => zoom(view.zoom+.1)}/>
          <IconButton icon={Maximize2} label="适应窗口" size={14} onClick={() => zoom(1)}/></div>
      </footer>
      <input hidden ref={openInput} type="file" accept={fileTypes} onChange={e => {const file = e.target.files?.[0]; e.target.value = ''; if (file) void open(file)}}/>
      {(toast || busy) && <div className="toast" role="status">{busy || toast}{!busy && <IconButton icon={X} size={14} label="关闭通知" onClick={() => notify('')}/>}</div>}
      {drag && <div className="drop-area"><FolderOpen size={32}/>松开以打开工作副本</div>}
    </div>
    {modal === 'new' && <Dialog title="新建" close={closeModal}>
      <div className="new-options">
        <button onClick={() => add(openTab(newProject('未命名文稿', {kind:'manuscript',source:blankSource})))}><FileText/><strong>空白文稿</strong><span>LaTeX</span></button>
        <button onClick={() => add(openTab(newProject('未命名演示', blankDeck())))}><Presentation/><strong>空白演示</strong><span>16:9 画布</span></button>
        <button onClick={() => add(openTab(newProject('街道上的微气候',{kind:'manuscript',source:beamerSource})))}><FileCode2/><strong>Beamer 文稿</strong><span>两帧 · 三步</span></button>
        <button onClick={() => add(openTab(sampleProject(),undefined,true))}><BookOpen/><strong>研究报告示例</strong><span>图表、公式与批注</span></button>
        <button onClick={()=>launch('template')}><Files/><strong>基于现有 LaTeX 文档</strong><span>版式、结构或完整副本</span></button>
        <button onClick={()=>launch('openTex')}><FolderTree/><strong>打开 LaTeX 工程</strong><span>文件夹、ZIP 或主文件</span></button>
      </div><button className="open-link" onClick={() => {closeModal(); void open()}}><FolderOpen size={18}/>打开或导入现有文档</button>
    </Dialog>}
    {modal === 'rename' && <Dialog title="重命名工程" close={closeModal}><form onSubmit={e => {e.preventDefault(); saveEdit({...project,title:cleanName(name)}, '重命名'); closeModal()}}>
      <input data-autofocus maxLength={140} aria-label="工程名称" value={name} onChange={e => rename(e.target.value)} onFocus={e => e.target.select()}/>
      <p className="explanation">不会更改正文标题或移动磁盘上的文件。</p><div className="dialog-actions"><button className="primary" disabled={!name.trim()}>确定</button></div>
    </form></Dialog>}
    {modal === 'derive' && content.kind === 'manuscript' && <Dialog title="另建演示副本" close={closeModal}>
      <p className="explanation">按章节或逻辑帧生成独立的可编辑演示。分步内容会合并，复杂图形、公式和动画可能需要手工调整。后续两份文档互不改写。</p>
      <div className="dialog-actions"><button className="secondary" onClick={closeModal}>取消</button><button className="primary" onClick={() => {
        const result = deriveDeck(content.source)
        add(openTab({...newProject(`${project.title} · 演示`, result.content), warnings: result.warnings}))
      }}><Presentation size={16}/>创建演示副本</button></div>
    </Dialog>}
    {modal === 'export' && <Export project={project} onClose={closeModal} onPrint={pdf} message={notify} copy={copy} requiresBuild={requiresBuild} preview={preview} compile={()=>launch(requiresBuild?'buildNow':'compile')}/>}
    <Suspense fallback={<div className="toast" role="status">正在打开工具…</div>}>
      {modal==='preview'&&<OutputPreview project={project} tab={tab.key} copy={copy} quick={()=>printDocument(size=>window.margin!.renderPdf(size))} remember={rememberOutput} close={closeModal} message={notify}/>}
      {(modal==='openTex'||modal==='pickedTex'||modal==='template'||modal==='reuse') && <TemplateDialog mode={modal==='openTex'||modal==='pickedTex'?'open':'template'} prepared={modal==='pickedTex'?prepared:undefined} initial={modal==='reuse'&&content.kind==='manuscript'?content:undefined}
        close={closeModal} create={(body,title,warnings,compile)=>{add(openTab({...newProject(cleanName(title),body),warnings}));if(compile)launch('buildNow')}}/>}
      {(modal==='compile'||modal==='buildNow') && content.kind==='manuscript' && <Compilation autoCompile={modal==='buildNow'} initialPath={initialPath??view.texPath} body={content} title={project.title} tab={tab.key} initialOffset={multiple?(!initialPath||initialPath===view.texPath?view.texFrom??0:0):view.from} cache={currentBuild} remember={remember}
        editPaper={(file,line)=>{closeModal();requestAnimationFrame(()=>writer.current?.openLine(file,line))}}
        edit={(body,label)=>updateTab(t=>commit(t,updateContent(t.project,body),label,label.startsWith('编辑 ')))} close={closeModal} save={save}
        undo={tab.undo.length?()=>history('undo'):undefined} redo={tab.redo.length?()=>history('redo'):undefined} template={()=>launch('reuse')}/>}
      {modal==='proof' && content.kind==='manuscript' && hasPdf && original && <PdfProof data={original} source={content.source} regions={content.regions} close={closeModal} apply={(source,regions)=>{
        saveEdit(updateContent(project,{...content,source,regions}),'确认 PDF 校对结果');closeModal();notify('已将校对结果写入工作副本，可在版本历史中撤销。')
      }}/>}
      {modal==='details' && original && hasPpt && <PowerPointDetails original={original} slideId={slide?.id} close={closeModal}/>}
      {modal==='studio' && <Studio project={project} close={closeModal} review={session} candidate={candidate}/>}
      {agentTab===tab.key && <AgentDialog key={tab.key} visible={modal==='agent'} project={project} view={view} skill={skill} close={closeModal} studio={studio} commit={reviewEdit}/>}
    </Suspense>
    {modal === 'close' && <Dialog title="要保存这份工程吗？" close={closeModal}>
      <p className="explanation">关闭后会移除「{project.title}」的本机草稿。未保存的修改将丢失。</p>
      <div className="dialog-actions"><button className="danger" onClick={closeTab}>不保存</button><button className="secondary" onClick={closeModal}>取消</button><button className="primary" onClick={async () => {if (await save()) closeTab()}}>保存并关闭</button></div>
    </Dialog>}
    {modal === 'warnings' && <Dialog title="检查导入结果" close={closeModal}>
      <p className="explanation">已建立独立工作副本。请核对以下内容，原件未改动。</p>
      <div className="warning-list">{project.warnings.map((w,i) => <p key={i}>{w}</p>)}</div>
      <div className="dialog-actions">{project.original && <button className="secondary" onClick={() => {showPanel('original');closeModal()}}>对照原件</button>}<button className="primary" onClick={closeModal}><Check size={15}/>继续编辑</button></div>
    </Dialog>}
    {modal === 'keys' && <Dialog title="键盘快捷键" close={closeModal}>{keyHelp.map(([label, key]) => <div className="key-row" key={key}>{label}<kbd>{key}</kbd></div>)}</Dialog>}
    {printing && <PrintDocument project={project}/>}
  </>
}
