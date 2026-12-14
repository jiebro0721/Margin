import { memo, useEffect, useState, type KeyboardEvent } from 'react'
import { BookOpen, Brackets, EqualNot, Grid2X2, History, Keyboard, MousePointerClick, Omega, RotateCcw, Search, Sigma, SquareRadical, Star } from 'lucide-react'
import { MathDisplay } from './Editable.tsx'
import { formulaCatalog, formulaCategories, matrixEnvironments, matrixLatex, maxMatrixSize, searchTools,
  type FormulaCategory, type FormulaTool, type MatrixEnvironment } from './formula-catalog.ts'
import { axMathKeys, commonSymbols, defaultKeys, expandFormulaKeys, formulaChord, quickSymbols, saveFormulaKeys } from './formula-tools.ts'
import './formula-palette.css'

type Category = FormulaCategory | '收藏' | '最近'
const icons = {常用结构: SquareRadical, 函数与微积分: Sigma, 括号与修饰: Brackets, 希腊字母: Omega, 运算与关系: EqualNot, 矩阵: Grid2X2, 常用公式: BookOpen}
const hints = [
  ['分数', '1/2'], ['上标 / 下标', 'x^2  x_1'], ['根号', 'sqrt'], ['希腊字母', 'Ctrl+G'],
  ['前后空位', 'Shift+Tab / Tab'], ['移出一层', '空格'], ['应用', 'Ctrl+Enter'], ['取消', 'Esc'],
]
const toolIndex = new Map(formulaCatalog.map((tool, i) => [tool.id, i]))
const common = commonSymbols.map(([, id]) => formulaCatalog[toolIndex.get(id)!])
const quick = new Map(Object.entries(quickSymbols).map(([key, latex]) => [latex, key]))
const Preview = memo(MathDisplay)

interface Props {
  ready: boolean
  put: (latex: string) => void
  keys: string[]
  setKeys: (keys: string[]) => void
  help: boolean
  toggleHelp: () => void
}

function useSavedTools(key: string) {
  const [tools, setTools] = useState<FormulaTool[]>(() => {
    try {
      const ids: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
      if (Array.isArray(ids)) return [...new Set(ids)].filter(id => toolIndex.has(id)).map(id => formulaCatalog[toolIndex.get(id)!])
    } catch { /* Ignore malformed or inaccessible storage. */ }
    return []
  })
  function save(next: FormulaTool[]) {
    setTools(next)
    try {localStorage.setItem(key, JSON.stringify(next.map(t => t.id)))} catch { /* Keep this session usable. */ }
  }
  return [tools, save] as const
}

function ToolSearch({query, search, submit, help = false}: {
  query: string; search: (value: string) => void; submit?: () => void; help?: boolean
}) {
  return <label className="formula-search"><Search size={14}/>
    <input type="search" value={query} aria-label={help ? '搜索快捷键' : '搜索公式工具'} spellCheck={false}
      placeholder={help ? '查找工具键位' : '搜名称、符号或命令'} onChange={e => search(e.target.value)}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape' && query) {e.preventDefault(); e.stopPropagation(); search('')}
        if (e.key === 'Enter' && query.trim()) {e.preventDefault(); submit?.()}
      }}/>
  </label>
}

function ShortcutPanel({keys, setKeys, target}: Pick<Props, 'keys'|'setKeys'> & {target?: FormulaTool}) {
  const [recording, record] = useState(target)
  const [message, notify] = useState('')
  const [query, search] = useState('')
  const bindings = query.trim() ? searchTools(query) : formulaCatalog.filter((tool, i) => i < defaultKeys.length || keys[i] || tool === target)

  function save(next: string[]) {
    setKeys(next)
    record(undefined)
    notify(saveFormulaKeys(next) ? '已保存到本机。' : '本机存储不可用，改动仅在本次编辑有效。')
  }
  function preset() {
    const conflict = keys.findIndex((key, i) => i >= axMathKeys.length && axMathKeys.includes(key))
    if (conflict >= 0) return notify(`${keys[conflict]} 已用于「${formulaCatalog[conflict].name}」，请先清除该键位。`)
    save([...axMathKeys, ...keys.slice(axMathKeys.length)])
  }
  function capture(e: KeyboardEvent<HTMLButtonElement>, tool: FormulaTool) {
    if (recording !== tool || (e.key === 'Tab' && !e.ctrlKey && !e.altKey)) return
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape') {record(undefined); notify(''); return}
    if (e.repeat || e.nativeEvent.isComposing || /^(?:Control|Shift|Alt|Meta)$/.test(e.key)) return
    const index = toolIndex.get(tool.id)!
    const clear = !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'Delete' || e.key === 'Backspace')
    const key = clear ? '' : formulaChord(e.nativeEvent)
    if (key === undefined) return notify('请按 Ctrl 或 Alt 加字母或数字，避开 Ctrl+G、全选、剪贴板和撤销重做键。')
    const used = keys.indexOf(key)
    if (key && used >= 0 && used !== index) return notify(`${key} 已用于「${formulaCatalog[used].name}」，请换一个组合。`)
    save(expandFormulaKeys(keys).with(index, key))
  }
  return <div className="formula-help">
    <div className="formula-bindings" key={query}>
      {bindings.map(tool => {
        const active = recording === tool
        return <button key={tool.id} aria-label={`修改${tool.name}快捷键`} aria-pressed={active} autoFocus={active && tool === target}
          onClick={() => {record(active ? undefined : tool); notify('')}} onKeyDown={e => capture(e, tool)}
          onBlur={() => {if (active) {record(undefined); notify('')}}}>
          <span>{tool.glyph} {tool.name}</span><kbd>{active ? '按组合键' : keys[toolIndex.get(tool.id)!] || '未设置'}</kbd>
        </button>
      })}
      {!bindings.length && <span className="formula-empty">没有匹配的工具</span>}
    </div>
    <div className="formula-remap">
      <ToolSearch query={query} search={value => {search(value); notify('')}} help/>
      <span role="status">{message || (recording ? 'Ctrl 或 Alt 加字母，可加 Shift。Delete 清除，Esc 放弃。' : '点击键位或右键点工具修改，仅在可视化公式框内生效。')}</span>
      <button onClick={preset} title="替换常用结构的八个键位，保留其他自定义键位">AxMath 常用键位</button>
      <button title="清除所有自定义键位，恢复 Ctrl+1 至 Ctrl+8" onClick={() => save(expandFormulaKeys())}><RotateCcw size={12}/>恢复默认</button>
    </div>
    <div className="formula-hints">{hints.map(([name, value]) => <span key={name}>{name}<kbd>{value}</kbd></span>)}</div>
  </div>
}

const dimensions = Array.from({length: maxMatrixSize}, (_, i) => i + 1)
function MatrixBuilder({put, ready}: Pick<Props, 'put'|'ready'>) {
  const [env, choose] = useState<MatrixEnvironment>('pmatrix')
  const [rows, setRows] = useState(3)
  const [columns, setColumns] = useState(3)
  return <div className="formula-matrix-builder" role="group" aria-label="自定义矩阵">
    <span>自定义矩阵</span>
    <select aria-label="矩阵类型" value={env} onChange={e => choose(e.target.value as MatrixEnvironment)}>
      {Object.entries(matrixEnvironments).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select>
    <select aria-label="矩阵行数" value={rows} onChange={e => setRows(Number(e.target.value))}>
      {dimensions.map(n => <option key={n} value={n}>{n} 行</option>)}
    </select> ×
    <select aria-label="矩阵列数" value={columns} onChange={e => setColumns(Number(e.target.value))}>
      {dimensions.map(n => <option key={n} value={n}>{n} 列</option>)}
    </select>
    <button disabled={!ready} onClick={() => put(matrixLatex(env, rows, columns))}><Grid2X2 size={14}/>插入矩阵</button>
  </div>
}

export const FormulaPalette = memo(function FormulaPalette({ready, put, keys, setKeys, help, toggleHelp}: Props) {
  const [category, select] = useState<Category>('常用结构')
  const [query, search] = useState('')
  const [target, setTarget] = useState<FormulaTool>()
  const [hover, inspect] = useState<FormulaTool>()
  const [favorites, saveFavorites] = useSavedTools('margin.formula.favorites.v1')
  const [recent, saveRecent] = useSavedTools('margin.formula.recent.v1')
  useEffect(() => {if (!help) setTarget(undefined)}, [help])

  const section = query.trim() ? '搜索结果' : category
  const list = section === '搜索结果' ? searchTools(query) : section === '收藏' ? favorites : section === '最近' ? recent :
    formulaCatalog.filter(tool => tool.category === section)
  const symbols = section === '希腊字母' || section === '运算与关系'
  const layout = symbols ? 'formula-symbols expanded' : section === '常用公式' ? 'formula-examples' : 'formula-templates'
  function go(next: Category) {
    select(next)
    search('')
    inspect(undefined)
    if (help) toggleHelp()
  }
  function insert(tool: FormulaTool) {
    put(tool.latex)
    saveRecent([tool, ...recent.filter(other => other !== tool)].slice(0, 16))
  }
  function item(tool: FormulaTool, compact: boolean) {
    const {id, name, command, glyph, preview, latex} = tool
    const key = keys[toolIndex.get(id)!]
    const shortcut = key || quick.get(latex)
    const favorite = favorites.includes(tool)
    const label = `${favorite ? '取消收藏' : '收藏'}${name}`
    return <div className="formula-item" key={id} data-example={tool.category === '常用公式' || undefined}
      onMouseEnter={() => inspect(tool)} onFocus={() => inspect(tool)}
      onContextMenu={e => {e.preventDefault(); setTarget(tool); toggleHelp()}}>
      <button className="formula-insert" disabled={!ready} onClick={() => insert(tool)} aria-label={glyph ?? name}
        title={`${name}  /${command}${shortcut ? `  ${shortcut}` : ''}`} aria-keyshortcuts={key?.replace('Ctrl','Control') || undefined}>
        {compact ? glyph : <>
          <span className="formula-thumbnail" aria-hidden="true">{glyph || <Preview tex={preview} inline/>}</span>
          <span className="formula-caption">{name}</span>
          {section === '常用结构' && <kbd>{key || '未设置'}</kbd>}
        </>}
      </button>
      <button className="formula-star" title={label} aria-label={label} aria-pressed={favorite}
        onClick={() => saveFavorites(favorite ? favorites.filter(t => t !== tool) : [tool, ...favorites])}>
        <Star size={12} fill={favorite ? 'currentColor' : 'none'}/>
      </button>
    </div>
  }
  return <div className="formula-palette">
    <div className="formula-tabs" role="group" aria-label="公式工具" onMouseDown={e => e.preventDefault()}>
      <div className="formula-categories">
        {formulaCategories.map(name => {
          const Icon = icons[name]
          return <button key={name} aria-pressed={!help && section === name} onClick={() => go(name)}><Icon size={15}/>{name}</button>
        })}
      </div>
      <button className="formula-keymap" aria-label="公式快捷键" aria-keyshortcuts="F1" aria-pressed={help} onClick={toggleHelp}><Keyboard size={16}/>快捷键 <kbd>F1</kbd></button>
    </div>
    {help ? <ShortcutPanel keys={keys} setKeys={setKeys} target={target}/> : <>
      <div className="formula-tray" key={section + query} data-section={section} onMouseLeave={() => inspect(undefined)}
        onMouseDown={e => {if ((e.target as Element).closest('button')) e.preventDefault()}}>
        {list.length ? <div className={layout} role="group" aria-label={symbols ? '常用符号' : section}>
          {list.map(tool => item(tool, symbols))}
        </div> : <div className="formula-empty">{section === '收藏' ? '点击工具右上角的星标，收藏常用工具。' :
          section === '最近' ? '从面板插入的工具会出现在这里。' : '没有找到匹配的工具，试试「分数」或 sqrt。'}</div>}
        {section === '常用结构' && <div className="formula-symbols" role="group" aria-label="常用符号">{common.map(t => item(t, true))}</div>}
        {section === '矩阵' && <MatrixBuilder put={put} ready={ready}/>}
      </div>
      <div className="formula-palette-footer">
        <ToolSearch query={query} search={search} submit={() => {if (list[0] && ready) insert(list[0])}}/>
        <button aria-pressed={section === '收藏'} onMouseDown={e => e.preventDefault()} onClick={() => go('收藏')}><Star size={14}/>收藏</button>
        <button aria-pressed={section === '最近'} onMouseDown={e => e.preventDefault()} onClick={() => go('最近')}><History size={14}/>最近</button>
        <span className="formula-legend">{hover ? <>{hover.name} <code>/{hover.command}</code> <kbd>{keys[toolIndex.get(hover.id)!] || quick.get(hover.latex)}</kbd></> :
          section === '搜索结果' ? `${list.length} 项结果 · 回车插入第一项` : '点击插入，点星标收藏'}</span>
        <span className="formula-context-tip"><MousePointerClick size={14}/>右键设快捷键</span>
      </div>
    </>}
  </div>
})
