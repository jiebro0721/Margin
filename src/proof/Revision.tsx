import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Check, LockKeyhole, ScanText, UnlockKeyhole } from 'lucide-react'
import type { ProofRegion } from '../core/model.ts'
import { escapeTex } from '../core/tex-text.ts'
import { checkFormula } from '../writer/formula.ts'
import { cropPage, readWords, rotateBox, selectLayer, type Box, type Layer, type Word } from './areas.ts'
import { parseTsv, restoreGrid, tableCandidate, tableTex, toTsv, type Grid } from './grid.ts'
import { GridEditor } from './GridEditor.tsx'
import { confirmRegion, insertTarget, located, pageTarget, sourceOffset, storedTarget } from './write.ts'

interface Props {
  page:number; box:Box; editing?:number; turns:number; layer:Layer; canvas:RefObject<HTMLCanvasElement | null>
  source:string; regions:ProofRegion[]; mark:(box?:Box) => void; touch:() => void
  commit:(next:string, regions:ProofRegion[]) => void
}
const modes = {text:'正文',table:'表格',formula:'公式'}
type Mode = keyof typeof modes
interface Extraction {text:string; method:string; confidence?:number}
interface Candidate extends Extraction {words:Word[]; turns:number; table:string}
interface Draft extends Extraction {grid?:Grid; changed?:boolean; adopted?:Candidate}
const languageNames:Record<string,string> = {
  'chi_sim+eng':'简中 + 英语', chi_sim:'简体中文', eng:'英语', chi_tra:'繁体中文', jpn:'日语', kor:'韩语',
  deu:'德语',fra:'法语',spa:'西班牙语',rus:'俄语',
}
const score = (confidence?:number) => confidence === undefined ? '未评估' : `${Math.round(confidence*100)}%`

function format(draft: Draft, mode: Mode, restore?: string): {grid?:Grid; tex:string; error?:string} {
  const {text} = draft
  try {
    if (mode === 'table') {
      const grid = draft.grid ?? (restore ? restoreGrid(text,restore) : parseTsv(text || '\t\n\t'))
      return {grid,tex:tableTex(grid)}
    }
    if (mode === 'formula') return {tex:`\\[\n${text}\n\\]`,error:text.trim() ? checkFormula(text) : ''}
    return {tex:escapeTex(text)}
  } catch (e) { return {tex:'',error:(e as Error).message} }
}

/** Highlight a bounded changed span even on long OCR results. */
function Difference({before,after}: {before:string;after:string}) {
  if (before === after) return <p className="proof-note">与当前内容一致</p>
  let a = 0, b = 0
  while (a < before.length && before[a] === after[a]) a++
  while (b < Math.min(before.length,after.length)-a && before.at(-1-b) === after.at(-1-b)) b++
  const crop = (text:string) => text.length > 240 ? text.slice(0,120)+' … '+text.slice(-120) : text
  return <div className="proof-diff" aria-label="候选差异">
    <span>当前</span><del>{crop(before.slice(a,before.length-b)) || '（空）'}</del>
    <span>候选</span><ins>{crop(after.slice(a,after.length-b)) || '（空）'}</ins>
  </div>
}

export function Revision({page,box,turns,layer,canvas,source,regions,editing,mark,touch,commit}: Props) {
  const stored = editing === undefined ? undefined : regions[editing]
  const stale = !!stored && !located(source,stored)
  const partial = !!stored && (box.w !== stored.w || box.h !== stored.h)
  const selected = useMemo(() => selectLayer(layer,box),[layer,box])
  const initialMode = stored?.tex.startsWith('\\begin{tabular}') ? 'table' : stored?.tex.startsWith('\\[') ? 'formula' : 'text'
  const [mode,setMode] = useState<Mode>(initialMode)
  const [draft,setDraft] = useState<Draft>(() => stored ? {text:stored.text,method:stored.method,confidence:stored.confidence}
    : {text:selected.text,method:selected.text ? 'PDF 文字层' : '手录'})
  const [candidate,setCandidate] = useState<Candidate>()
  const [languages,setLanguages] = useState<string[]>()
  const [language,setLanguage] = useState('')
  const [unlocked,unlock] = useState(false), [busy,setBusy] = useState(false)
  const [failure,setFailure] = useState(''), [manual,setManual] = useState<number>()
  const [selection,select] = useState([0,0])
  const [gridKey,restart] = useState(0)
  const alive = useRef(false)
  const locked = stale || (!!stored?.locked && !unlocked)
  const {tex,grid,error} = useMemo(() => format(draft,mode,
    !draft.changed && mode === initialMode ? stored?.tex : undefined),[draft,mode,stored,initialMode])
  const auto = useMemo(() => stored ? storedTarget(source,stored) : pageTarget(source,page,layer,box,regions),
    [source,stored,page,layer,box,regions])
  const target = manual === undefined ? auto : insertTarget(manual)
  const suggestion = mode === 'table' ? candidate?.table : candidate?.text
  const low = candidate?.words.filter(word => word.confidence !== undefined && word.confidence < 0.75) ?? []
  const [from,to] = selection

  useEffect(() => {
    alive.current = true
    if (window.margin?.ocr) {
      window.margin.ocr({action:'languages'}).then(({languages}) => {
        if (!alive.current) return
        setLanguages(languages);setLanguage(languages[0] ?? '')
      }).catch(() => {if (alive.current) setLanguages([])})
    } else setLanguages([])
    return () => {alive.current = false}
  },[])

  function revise(text:string, grid?:Grid) {
    touch();setFailure('')
    setDraft({...draft,text,grid,changed:true})
  }
  function switchMode(next: Mode) {
    if (next === mode) return
    if (grid?.spans.length && !window.confirm('切换内容类型会展开合并的单元格，继续吗？')) return
    if (!stored && !draft.changed && selected.items.length && draft.method === 'PDF 文字层') {
      const words = selected.items.map(item => ({...rotateBox(item,turns),text:item.text}))
      setDraft({...draft,text:next === 'table' ? tableCandidate(words) || draft.text : selected.text})
    } else if (!draft.changed && draft.adopted) {
      setDraft({...draft,text:next === 'table' ? draft.adopted.table : draft.adopted.text})
    } else if (stored || draft.grid) revise(draft.text)
    setMode(next);setFailure('');select([0,0]);restart(key => key+1)
  }
  async function recognize() {
    if (!canvas.current || !window.margin?.ocr || !language || busy) return
    setBusy(true);setFailure('');mark(undefined)
    try {
      const {image,width,height,rules} = await cropPage(canvas.current,rotateBox(box,turns),mode === 'table')
      if (!alive.current) return
      const result = await window.margin.ocr({action:'recognize',image,language,table:mode === 'table'})
      if (!alive.current) return
      const text = result.text?.trim()
      if (!text) throw Error('没有识别出文字，请调整选区或旋转原页，也可以手录。')
      const {words,confidence} = readWords(result.tsv ?? '',width,height)
      const method = `${partial ? '局部 ' : ''}Tesseract ${result.version ?? ''} · ${language} · ${turns*90}°`
      const table = tableCandidate(words,rules) || text
      const resultDraft = {text,table,words,turns,method,confidence}
      setCandidate(resultDraft)
      // A blank first draft may be populated. Never replace a correction,
      // including text entered while OCR was still running.
      if (!stored && mode !== 'formula') setDraft(current => current.changed || current.text || current.grid ? current
        : {text:mode === 'table' ? table : text,method,confidence,adopted:resultDraft})
    } catch (e) {if (alive.current) setFailure((e as Error).message)}
    finally {if (alive.current) setBusy(false)}
  }
  function adopt() {
    if (locked || !candidate || !suggestion || mode === 'formula') return
    if (partial && (mode !== 'text' || from === to)) return
    if (!partial && (draft.changed || grid?.spans.length) && !window.confirm('用候选替换右侧草稿吗？写入前不会改动源稿。')) return
    const text = partial ? draft.text.slice(0,from)+suggestion+draft.text.slice(to) : suggestion
    setDraft({text,method:candidate.method,confidence:candidate.confidence,changed:true,adopted:candidate})
    touch();restart(key => key+1);select([0,0]);setFailure('')
  }
  function showWord(word:Word, evidence = candidate) {
    if (!evidence) return
    const area = rotateBox(box,evidence.turns)
    mark(rotateBox({x:area.x+area.w*word.x, y:area.y+area.h*word.y, w:area.w*word.w, h:area.h*word.h},turns-evidence.turns))
  }
  function highlightText(at:number) {
    const evidence = draft.adopted
    if (evidence && (draft.text === evidence.text || draft.text === evidence.table)) {
      let offset = 0
      for (const word of evidence.words) {
        const start = draft.text.indexOf(word.text,offset)
        if (start < 0 || start > at) break
        offset = start+word.text.length
        if (at < offset) {showWord(word,evidence);return}
      }
    } else if (draft.text === selected.text && mode === 'text' && selected.items.length) {
      const offset = layer.text.indexOf(draft.text,Math.max(0,selected.items[0].from-1))
      const item = selected.items.find(item => item.from <= at+offset && at+offset < item.to)
      if (item && offset >= 0) {mark(rotateBox(item,turns));return}
    }
    mark(undefined)
  }
  function submit() {
    if (!target || !draft.text.trim() || !tex || error || locked) return
    try {
      const {x,y,w,h} = stored ?? box
      const origin = draft.method.split(' · 类型')[0]
      const rotation = !origin.includes('°') && turns ? ` · ${turns*90}°` : ''
      const method = `${origin.slice(0,470)}${rotation} · 类型 ${modes[mode]}${draft.changed ? ' · 修订' : ''}`
      const value = confirmRegion(source,regions,{page,x,y,w,h,tex,text:draft.text,method,confidence:draft.confidence},
        target,editing,unlocked)
      commit(value.next,value.regions)
    } catch (e) {setFailure((e as Error).message)}
  }

  return <section className="proof-revision" aria-label="区块校对">
    <div className="proof-scroll">
      <div className="proof-row">
        <strong>{partial ? '局部重识别' : box.w === 1 && box.h === 1 ? '整页' : '选区'} · 第 {page} 页</strong>
        <span className="grow"/>
        {stored && <button className="secondary" disabled={stale} onClick={() => unlock(!unlocked)}>
          {locked ? <LockKeyhole size={14}/> : <UnlockKeyhole size={14}/>}{locked ? '解锁修订' : '锁定'}</button>}
        <div className="proof-tabs">{(Object.keys(modes) as Mode[]).map(key => <button key={key} aria-pressed={key === mode}
          disabled={locked || busy} onClick={() => switchMode(key)}>{modes[key]}</button>)}</div>
      </div>
      <div className="proof-row">
        <select aria-label="OCR 语言" value={language} disabled={!languages?.length || busy} onChange={e => setLanguage(e.target.value)}>
          {!languages?.length && <option value="">{languages ? '手动录入' : '检查语言包…'}</option>}
          {languages?.map(lang => <option key={lang} value={lang}>{languageNames[lang] ?? lang}</option>)}
        </select>
        <button className="secondary" disabled={!language || busy} onClick={recognize}>
          <ScanText size={15}/>{busy ? '识别中…' : stored || candidate ? '重新识别' : '本地 OCR'}</button>
        <span className="proof-note">OCR 平均置信度 {score(candidate ? candidate.confidence : draft.confidence)}</span>
      </div>
      {languages && !languages.length && <p className="proof-note">未找到本地 Tesseract 或语言包，可直接手录。原 PDF 保留在工程内。</p>}
      {!!languages?.length && !languages.includes('chi_sim') && <p className="proof-note">未检测到简体中文模型，中文请手录。</p>}
      {layer.failed && <p className="proof-warning">文字层读取失败，请对照原图校正。</p>}
      {stored && <p className="proof-note">{locked ? '已锁定' : '修订中'} · {stored.method}</p>}
      {stale && <><p className="proof-warning">源稿已变化，无法验证原位置。保留手改，重识别仅供对照。</p>
        <details><summary>查看当前位置的源码</summary><pre>{source.slice(stored.from,stored.to) || '（原内容已移除）'}</pre></details></>}
      {candidate && <div className="proof-candidate">
        <div className="proof-row"><b>OCR 候选</b><span className="proof-note">{candidate.method}</span><span className="grow"/>
          {mode !== 'formula' && <button className="secondary" disabled={locked || busy || (partial && (mode !== 'text' || from === to))}
            onClick={adopt}>{partial ? '替换选中文字' : '采用候选'}</button>}
        </div>
        <pre>{suggestion}</pre>
        {low.length > 0 && <div className="proof-row proof-low">低于 75% · {low.length} 处
          {low.slice(0,20).map((word,i) => <button key={i} onFocus={() => showWord(word)} onClick={() => showWord(word)}
            onMouseEnter={() => showWord(word)} onMouseLeave={() => mark(undefined)} onBlur={() => mark(undefined)}>
            {word.text} {score(word.confidence)}</button>)}
        </div>}
        {suggestion && <Difference before={partial && from !== to ? draft.text.slice(from,to) : draft.text} after={suggestion}/>}
      </div>}
      {partial && <p className="proof-note">选区在原记录内。解锁后选中正文中的对应文字，再采用局部候选。表格和公式请按原图逐项改写。</p>}
      <label className="proof-input"><span>{mode === 'table' ? '表格 TSV' : mode === 'formula' ? '公式 LaTeX' : '校订文字'}</span>
        <textarea aria-label={mode === 'table' ? '表格 TSV' : mode === 'formula' ? '公式 LaTeX' : '校订文字'}
          rows={mode === 'table' ? 2 : candidate ? 4 : 8} value={draft.text} maxLength={200000}
          readOnly={locked || !!grid?.spans.length} spellCheck={false}
          placeholder={mode === 'table' ? '粘贴表格，用制表符分列、换行分行' : mode === 'formula' ? '只输入公式内容，不带外层定界符' : '在原页上拖动框选后识别，或直接输入正文…'}
          onPaste={e => {
            if (mode !== 'table' || e.currentTarget.readOnly) return
            const raw = e.clipboardData.getData('text/plain')
            if (!raw.includes('\t') || !/\r?\n$/.test(raw)) return
            e.preventDefault()
            const {selectionStart:a,selectionEnd:b} = e.currentTarget
            revise(draft.text.slice(0,a)+raw.replace(/\r?\n$/,'').replace(/\r\n?/g,'\n')+draft.text.slice(b))
            restart(key => key+1)
          }}
          onChange={e => {revise(e.target.value);restart(key => key+1)}}
          onSelect={e => {
            const {selectionStart:a,selectionEnd:b} = e.currentTarget
            select([a,b])
            highlightText(a)
          }} onBlur={() => mark(undefined)}/>
      </label>
      {grid && <GridEditor key={gridKey} grid={grid} disabled={locked} change={next => revise(toTsv(next),next)}/>}
      {grid && <p className="proof-note">请核对表头、空格、数字与合并关系。表格模式识别时会过滤长直线。{grid.spans.some(cell => cell.rows > 1) && '跨行表格需要 multirow，写入时会检查导言区并补上引用。'}</p>}
      {error && <p className="proof-warning" role="alert">{error}</p>}
      <details className="proof-preview"><summary>预览 LaTeX</summary><pre>{tex}</pre></details>
      {!stored && <details className="proof-preview">
        <summary>指定写入位置</summary>
        <p className="proof-note">点击源稿正文放置光标。仅插入新段落，保留已有文字。请避开命令、注释和公式。</p>
        <textarea readOnly rows={6} aria-label="选择源稿插入位置" value={source} spellCheck={false}
          onClick={e => {setManual(sourceOffset(source,e.currentTarget.selectionStart));setFailure('')}}
          onKeyUp={e => {if (e.key.startsWith('Arrow')) {setManual(sourceOffset(source,e.currentTarget.selectionStart));setFailure('')}}}/>
        {target && <pre>{source.slice(Math.max(0,target.from-50),target.from)}<mark>{target.before ? '〔替换此段〕' : '〔插入此处〕'}</mark>{source.slice(target.to,target.to+50)}</pre>}
        {manual !== undefined && <button className="subtle-link" onClick={() => {setManual(undefined);setFailure('')}}>恢复原页定位</button>}
      </details>}
    </div>
    <div className="proof-confirm">
      {failure && <p role="alert" className="proof-warning">{failure}</p>}
      <div className="proof-row">
        <div className="grow">{target ? <><strong>{target.label}</strong><p className="proof-note">源稿第 {source.slice(0,target.from).split('\n').length} 行 · 位置 {target.from}–{target.to}</p></>
          : <p className="proof-warning">无法验证位置。{stored ? '已保留原稿。' : '请指定插入位置。'}</p>}</div>
        <button className="primary" disabled={!target || !draft.text.trim() || !tex || !!error || locked || busy} onClick={submit}>
          <Check size={16}/>确认并锁定</button>
      </div>
    </div>
  </section>
}
