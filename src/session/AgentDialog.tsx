import {useEffect, useMemo, useRef, useState} from 'react'
import {Blocks, Cable, ChevronLeft, CircleCheck, Download, Link2, Send, ShieldCheck, Unplug} from 'lucide-react'
import type {Project} from '../core/project.ts'
import type {ViewState} from '../core/workspace.ts'
import type {BridgeSkill, SessionEvent, SessionResult} from '../desktop.d.ts'
import {writeFile} from '../io/files.ts'
import {ReviewDiff} from '../review/ReviewDiff.tsx'
import type {Scope} from '../review/review.ts'
import {skills,skillIds, type Skill} from '../studio/recipe.ts'
import {Dialog} from '../ui.tsx'
import {choicesFor,issueScope,replyFor,revisionOf,taskFor} from './scope.ts'
import './session.css'

interface Props {
  project:Project;view:ViewState;visible:boolean;skill?:string;close:()=>void;studio:(recipe:unknown)=>void
  commit:(next:Project,label:string)=>Promise<void>
}
interface Task {
  scope:Scope;base:Project;session:string;instruction:string;skill:string;proposal?:unknown;recipe?:unknown
  messages:string[];loaded?:Extract<SessionEvent,{type:'skill'}>['skill'];result?:string
}
const errorText=(e:unknown)=>e instanceof Error?e.message:'无法完成该请求。'
const time=(n:number)=>new Date(n).toLocaleTimeString('zh-CN',{hour12:false})
const offline='请在桌面版中配对本机 DSH。'
const taskNote='配对不会发送文稿。提交后，授权文字与指令可能由该会话的模型服务处理。此授权只约束 Margin 工具，不改变 DSH 的其他文件权限。'

export function AgentDialog({project,view,visible,skill,close,studio,commit}:Props) {
  const [code,input]=useState(''),[session,connected]=useState(''),[catalog,updateSkills]=useState<BridgeSkill[]>([])
  const [pending,wait]=useState(false), [problem,warn]=useState(''), [status,inform]=useState('')
  const [task,track]=useState<Task>(), [chosen,pick]=useState<string[]>([]), [name,choose]=useState(skill??'')
  const [instruction,write]=useState(''),[category,filter]=useState(''), [confirm,check]=useState(false)
  const [minutes,duration]=useState(15),[allowTex,tex]=useState(false),[direct,automatic]=useState(false)
  const [protectNumbers,numbers]=useState(true),[protectReferences,refs]=useState(true)
  const [valid,validated]=useState(false),[expired,expire]=useState(false)
  const hub=window.margin, taskId=task?.scope.taskId
  const choices=useMemo(()=>visible&&!task?choicesFor(project,view):[],[visible,project,view,!!task])
  const filtered=category?choices.filter(t=>t.category===category):choices
  const selected=choices.filter(t=>chosen.includes(t.id)), current=catalog.find(s=>s.name===name)
  const active=useRef<string|undefined>(undefined), mounted=useRef(true)
  const revision=useRef(revisionOf(project)), storage=useRef(Promise.resolve(true))
  const sent=useRef(false)
  function reset() {check(false);automatic(false);numbers(true);refs(true);tex(false);duration(15)}
  function sync(result:SessionResult) {
    if (!mounted.current) return
    connected(result.connected?result.sessionId??'':'')
    if (result.skills) updateSkills(result.skills)
    if (!result.connected) {validated(false);updateSkills([]);check(false);automatic(false)
      if (active.current) {active.current=undefined;sent.current=false;track(undefined);pick([]);warn('会话已断开，本次授权已撤销。')}
    }
    if (!result.ok) warn(result.error??'原会话不可用。')
  }
  useEffect(()=>{
    mounted.current=true
    return ()=>{mounted.current=false; if (active.current) void hub?.bridge({action:'cancel',taskId:active.current}).catch(()=>{})}
  },[])
  useEffect(()=>{
    if (task || !visible) return
    pick(choices.filter(t=>t.selected).map(t=>t.id));filter('');reset()
    if (skill) choose(skill)
  },[choices,skill])
  useEffect(()=>{
    if (!visible || !hub) return
    let done=false
    async function refresh() {
      const state=await hub!.bridge({action:'status'})
      if (done) return
      sync(state)
      if (state.connected) {
        const result=await hub!.bridge({action:'skills'})
        if (!done) {sync(result);validated(!!result.connected && result.ok)}
      }
    }
    refresh().catch(e=>{if(!done)warn(errorText(e))})
    return ()=>{done=true;validated(false)}
  },[visible])
  useEffect(()=>{
    expire(false)
    if (!task) return
    const timer=window.setTimeout(()=>expire(true),Math.max(0,task.scope.expires-Date.now()))
    return ()=>clearTimeout(timer)
  },[taskId])
  useEffect(()=>{
    if (!visible || !hub || !valid || !taskId || !session || expired || session!==task?.session) return
    let stopped=false,timer=0
    async function poll() {
      try {
        const next=await hub!.bridge({action:'poll'})
        // A response may arrive just after the panel is hidden. Keep that reply
        // for the original task, but never mount a reviewer in a hidden window.
        if (active.current!==taskId || !mounted.current) return
        sync(next)
        if (!next.connected || next.sessionId!==session || !next.ok) {validated(false);return}
        for (const item of next.events??[]) {
          if (item.taskId!==taskId) continue
          track(old=>{
            if (!old || old.scope.taskId!==taskId || old.session!==session) return old
            const message=(text:string)=>({...old,messages:[...old.messages.slice(-8),text.slice(0,1600)]})
            if (item.type==='status') return message(item.message)
            if (item.type==='workbench') return {...old,recipe:item.workbench}
            if (item.type==='skill' && old.skill && item.skill.name===old.skill) {
              if (item.skill.state==='loaded') return {...old,loaded:item.skill}
              if (item.skill.state==='result') return {...old,result:item.skill.raw}
            }
            if (item.type==='proposal') {
              if (!old.scope.targets.length) return message('本任务未授权文稿范围，无法接收修改。')
              if (old.proposal!==undefined) return message('本次授权仅允许一份提案，后续提案未应用。')
              return {...old,proposal:item.proposal}
            }
            return old
          })
        }
        if (!stopped && Date.now()<task!.scope.expires) timer=window.setTimeout(poll,1100)
      } catch(e) {if (!stopped) {warn(errorText(e));validated(false)}}
    }
    void poll()
    return ()=>{stopped=true;clearTimeout(timer)}
  },[taskId,session,visible,valid,expired])

  async function action(fn:()=>Promise<void>) {
    if (pending || !hub) return
    warn('');inform('');wait(true)
    try {await fn()} catch(e) {warn(errorText(e))} finally {wait(false)}
  }
  async function pair() {
    const result=await hub!.bridge({action:'pair',code:code.trim()});sync(result);input('')
    if (result.ok) validated(true)
  }
  async function revoke(disconnect=false) {
    const id=active.current
    active.current=undefined; sent.current=false;track(undefined);reset();write('');choose('');warn('');inform('')
    if (hub && id && session) await hub.bridge({action:'cancel',taskId:id}).catch(()=>{})
    if (hub && disconnect) sync(await hub.bridge({action:'disconnect'}))
  }
  async function send() {
    if (sent.current || !confirm || !session || !valid) return
    if (name && current?.state!=='ready') throw Error('此原版技能尚未通过会话核验。')
    const scope=issueScope(project,selected,{allowTex,direct,protectNumbers,protectReferences},minutes)
    const next=taskFor(scope,instruction,name)
    sent.current=true;active.current=scope.taskId;revision.current=scope.baseRevision
    let result:SessionResult
    try {result=await hub!.bridge({action:'send',task:next})}
    catch {
      sent.current=false;active.current=undefined;reset()
      throw Error(`未收到发送结果，请先核对原会话中的任务 ${scope.taskId}。`)
    }
    sync(result)
    if (!result.ok || result.sessionId!==session) {
      sent.current=false;active.current=undefined;reset()
      if (result.code==='UNKNOWN') warn(`交付情况不明。请先核对原会话中的任务 ${scope.taskId}。`)
      return
    }
    track({scope,base:project,session,instruction:next.instruction,skill:name,messages:[]})
  }
  async function receipt(data:Record<string,unknown>) {
    if (!hub || !task || task.session!==session || active.current!==taskId) return
    const response=replyFor(task.scope,data,revision.current)
    if (!response || !await storage.current || taskId!==active.current) return
    try {
      const result=await hub.bridge({action:'receipt',receipt:response})
      if (active.current!==taskId) return
      if (result.ok) inform('已向原会话回报审阅状态。')
      else warn('回执未送达，已应用的文稿改动仍在本机。')
    } catch(e) {warn(errorText(e))}
  }
  function apply(next:Project,label:string) {
    if (!task || active.current!==task.scope.taskId || session!==task.session || !valid) throw Error('本次授权已撤销。')
    revision.current=revisionOf(next)
    storage.current=commit(next,label).then(()=>true,()=>{warn('改动已在编辑器中应用，本机草稿写入失败。请另存工程，未回报提交成功。');return false})
  }
  function toggle(ids:string[],add:boolean) {
    pick(old=>add?[...new Set([...old,...ids])]:old.filter(id=>!ids.includes(id)))
  }
  if (!visible) return null
  const permitted=!!hub && !!session && valid && (!name||current?.state==='ready') && !!instruction.trim() && (!!selected.length || (!name && !direct))
  return <Dialog title="DSH 会话与改稿" wide close={()=>{if(!pending)close()}} tools={<div className="agent-session">
    <span title={session}>{session?<CircleCheck size={15}/>:<Cable size={15}/>}{session?`已连接 · ${session.slice(-12)}`:'未配对'}</span>
    {!!session && <button className="subtle-link" disabled={pending} onClick={()=>action(()=>revoke(true))}><Unplug size={14}/>断开并撤权</button>}
  </div>}>
    <div className="agent-dialog">
      {!session && <form className="agent-pair" onSubmit={e=>{e.preventDefault();void action(pair)}}>
        <div><b>连接正在使用的会话</b><p>{hub?'在已启用 Margin 插件的 DSH 会话中输入 /margin-pair，填入两分钟内有效的一次性码。':offline}</p></div>
        <input aria-label="DSH 配对码" autoComplete="off" spellCheck={false} maxLength={24} value={code} onChange={e=>input(e.target.value)} placeholder="XXXX-XXXX-XXXX-XXXX"/>
        <button className="secondary" disabled={!hub||!code.trim()||pending}><Link2 size={14}/>配对</button>
      </form>}
      {problem && <p role="alert" className="agent-warn">{problem}</p>}
      {task ? <>
        <div className="agent-job"><div><b>{task.skill?skills[task.skill as Skill]:'会话任务'} · {task.scope.targets.length} 项授权 · {task.scope.direct?'授权直改':'先审阅'} · {time(task.scope.expires)} 到期</b><p>{task.instruction}</p></div>
          <button className="secondary" onClick={()=>action(()=>revoke())} disabled={pending}>结束任务并撤权</button></div>
        <details className="agent-info"><summary>任务详情与回执 {status}</summary><p>{task.scope.taskId}</p>{task.messages.map((s,i)=><p key={i}>{s}</p>)}
          <p>隐藏面板会暂停审阅。切换文档或关闭应用会撤销本次授权。已交给模型的内容无法收回。</p></details>
        {task.skill && <div className="agent-note">
          {task.loaded?<><b>已核验原版技能加载 · {task.loaded.name}</b><p>{task.loaded.source} · {task.loaded.version} · SHA-256 {task.loaded.digest}</p></>:<p>尚未收到原会话成功加载原版技能的证据。</p>}
          {task.result && <details open><summary>原会话返回的结果</summary><pre>{task.result}</pre>
            <button className="secondary" onClick={()=>action(async()=>{await writeFile('会话结果.txt',new TextEncoder().encode(task.result))})}><Download size={14}/>导出原始结果</button></details>}
        </div>}
        {task.recipe!==undefined && <button className="secondary" onClick={()=>{const recipe=task.recipe;void revoke();studio(recipe)}}><Blocks size={14}/>结束任务并检查工作台配方</button>}
        {expired && <p role="alert" className="agent-warn">授权已到期，不能再写入。请结束任务后重新选择范围。</p>}
        {(!valid||session!==task.session)?<p className="agent-warn">正在核验会话或绑定已断开，当前禁止写入。</p>:task.proposal!==undefined?
          <ReviewDiff key={task.scope.taskId} base={task.base} project={project} scope={task.scope} proposal={task.proposal} commit={apply} receipt={receipt}/>:
          !expired && <div className="agent-wait"><Cable size={24}/>{task.messages.at(-1)??'任务已送入原会话，等待回报。'}<p>仅当前文档和已选对象在授权范围内。可隐藏此窗口继续编辑，返回时重新核对版本。</p></div>}
      </>:confirm?<div className="agent-confirm">
        <h3>{direct?'确认允许一次直接修改':'确认交给原会话的内容'}</h3>
        <p>会话 {session} · {name||'普通任务'} · {minutes} 分钟 · {selected.length} 项 · {allowTex?'允许 TeX 替换':'仅字面文字'}</p>
        <p>{protectNumbers?'保护数字':'可改数字'}　{protectReferences?'保护引用和标签':'可改引用和标签'}　{direct?'通过全部校验后将自动应用到工作副本。':'收到提案后由你审阅决定。'}</p>
        <div className="agent-payload"><strong>任务指令</strong><pre>{instruction}</pre>{selected.map(t=><div key={t.id}><b>{t.label}</b><pre>{t.text}</pre></div>)}</div>
        <p>{taskNote}</p>
        <div className="dialog-actions"><button className="secondary" disabled={pending} onClick={()=>check(false)}><ChevronLeft size={15}/>返回核对</button>
          <button className={direct?'danger':'primary'} disabled={pending||!permitted} onClick={()=>action(send)}><Send size={14}/>{direct?'授权本次直改并发送':'发送到原会话'}</button></div>
      </div>:<>
        <div className="agent-columns"><section>
          <div className="agent-line"><b>可读取的内容</b><span>已选 {selected.length} 项 · {selected.reduce((n,t)=>n+t.text.length,0)} 字符</span></div>
          <div className="agent-line"><select aria-label="按章节或页筛选" value={category} onChange={e=>filter(e.target.value)}><option value="">全部范围</option>{[...new Set(choices.map(t=>t.category))].map(c=><option key={c}>{c}</option>)}</select>
            <button className="subtle-link" onClick={()=>toggle(filtered.map(t=>t.id),true)}>全选当前列表</button><button className="subtle-link" onClick={()=>pick([])}>清空</button></div>
          <div className="agent-targets">{filtered.map(t=><label key={t.id}><input type="checkbox" checked={chosen.includes(t.id)} onChange={e=>toggle([t.id],e.target.checked)}/><span><b>{t.label}</b>{t.text.slice(0,220)}{t.text.length>220?'…':''}</span></label>)}
            {!choices.length && <p>未找到可编辑的正文或对象。可发送不含稿件的工作台创建指令。</p>}</div>
          <p>{project.content.kind==='deck'?'锁定对象和图片不进入范围。':'仅列出入口正文与当前选区，子文件和原件不会随任务发送。'}</p>
        </section><section>
          <label>任务类型<select aria-label="原版技能" value={name} onChange={e=>{choose(e.target.value);automatic(false)}}>
            <option value="">普通会话任务</option>{skillIds.map(id=><option key={id} value={id}>{skills[id]} · {id}</option>)}
          </select></label>
          {name && <details className="agent-info" open={current?.state!=='ready'}><summary>Supervisor-Skills · {current?.state==='ready'?'已核验，可请求加载':'尚未就绪'}</summary><p>{current?.reason??(current?.state==='ready'?`${current.source} · ${current.version} · SHA-256 ${current.digest}`:'请配对并核对原会话中安装的完整技能。')}</p></details>}
          <label>任务指令<textarea aria-label="任务指令" rows={4} value={instruction} maxLength={8192} placeholder="说明希望检查的问题、需要保留的表述或工作台需求…" onChange={e=>write(e.target.value)}/></label>
          <div className="agent-line"><b>修改权限</b><select aria-label="授权时长" value={minutes} onChange={e=>duration(Number(e.target.value))}>{[5,15,30].map(m=><option value={m} key={m}>{m} 分钟</option>)}</select></div>
          <label><input type="checkbox" checked={protectNumbers} onChange={e=>numbers(e.target.checked)}/>保护数字</label>
          <label><input type="checkbox" checked={protectReferences} onChange={e=>refs(e.target.checked)}/>保护引用与标签</label>
          {project.content.kind==='manuscript' && <label><input type="checkbox" checked={allowTex} onChange={e=>tex(e.target.checked)}/>允许修改 TeX 命令及结构</label>}
          <label><input type="checkbox" checked={direct} disabled={!!name} onChange={e=>automatic(e.target.checked)}/>本次授权直接应用一份通过校验的提案</label>
          <p>{direct?'改动只写入本机工作副本，可在版本历史撤销。':'默认先展示差异，再由你选择接受、拒绝或编辑。'}</p>
        </section></div>
        <div className="agent-bottom"><p>{taskNote}</p><button className="primary" disabled={!permitted||pending} onClick={()=>check(true)}><ShieldCheck size={15}/>核对发送内容</button></div>
      </>}
    </div>
  </Dialog>
}
