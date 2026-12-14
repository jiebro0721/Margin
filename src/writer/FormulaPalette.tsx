import { memo, useState, type KeyboardEvent } from 'react'
import { Keyboard, RotateCcw } from 'lucide-react'
import { MathDisplay } from './Editable.tsx'
import { commonSymbols, defaultKeys, examples, formulaChord, functions, greek, operators, quickSymbols, saveFormulaKeys, structures } from './formula-tools.ts'

const categories = ['常用结构', '函数与微积分', '希腊字母', '运算与关系', '常用公式']
const hints = [
  ['分数', '1/2'], ['上标 / 下标', 'x^2  x_1'], ['根号', 'sqrt'], ['希腊字母', 'pi  @a  @b'],
  ['前后空位', 'Shift+Tab / Tab'], ['移出一层', '空格'], ['应用', 'Ctrl+Enter'], ['取消', 'Esc'],
]

interface Props {
  ready: boolean
  put: (latex: string) => void
  keys: string[]
  setKeys: (keys: string[]) => void
  help: boolean
  toggleHelp: () => void
}

function ShortcutPanel({keys, setKeys}: Pick<Props, 'keys'|'setKeys'>) {
  const [recording, record] = useState<number>()
  const [message, notify] = useState('')
  function save(next: string[]) {
    setKeys(next)
    record(undefined)
    notify(saveFormulaKeys(next) ? '已保存到本机。' : '本机存储不可用，改动仅在本次编辑有效。')
  }
  function capture(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (recording !== index || e.key === 'Tab') return
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape') {record(undefined); notify(''); return}
    if (e.repeat || /^(?:Control|Shift|Alt|Meta)$/.test(e.key)) return
    const key = formulaChord(e.nativeEvent)
    if (!key) return notify('请按 Ctrl 或 Alt 加字母或数字，避开全选、剪贴板和撤销重做键。')
    const used = keys.indexOf(key)
    if (used >= 0 && used !== index) return notify(`${key} 已用于「${structures[used][0]}」，请换一个组合。`)
    save(keys.map((old, i) => index === i ? key : old))
  }
  return <div className="formula-help">
    <div className="formula-bindings">
      {structures.map(([name], i) => <button key={name} aria-label={`修改${name}快捷键`} aria-pressed={recording === i}
        onClick={() => {record(recording === i ? undefined : i); notify('')}} onKeyDown={e => capture(e, i)}
        onBlur={() => {if (recording === i) {record(undefined); notify('')}}}>
        {name}<kbd>{recording === i ? '按组合键' : keys[i]}</kbd>
      </button>)}
    </div>
    <div className="formula-remap"><span role="status">{message || (recording === undefined ? '点击上方按键可修改。快捷键仅在可视化公式框内生效。' : '按 Ctrl 或 Alt 加字母或数字，按 Esc 放弃修改。')}</span>
      <button onClick={() => save(defaultKeys)}><RotateCcw size={12}/>恢复默认</button></div>
    <div className="formula-hints">{hints.map(([name, value]) => <span key={name}>{name}<kbd>{value}</kbd></span>)}</div>
  </div>
}

export const FormulaPalette = memo(function FormulaPalette({ready, put, keys, setKeys, help, toggleHelp}: Props) {
  const [category, select] = useState(0)
  function symbols(list: readonly (readonly [string,string])[]) {
    return list.map(([symbol, name]) => {
      const key = Object.keys(quickSymbols).find(k => quickSymbols[k] === `\\${name}`)
      return <button key={name} title={key ? `${name}  ${key}` : name} disabled={!ready} onClick={() => put(`\\${name}`)}>{symbol}</button>
    })
  }
  return <div className="formula-palette">
    <div className="formula-tabs" role="group" aria-label="公式工具" onMouseDown={e => e.preventDefault()}>
      {categories.map((name, i) => <button key={name} aria-pressed={!help && category === i} onClick={() => {select(i); if (help) toggleHelp()}}>{name}</button>)}
      <button className="formula-keymap" aria-label="公式快捷键" aria-keyshortcuts="F1" aria-pressed={help} onClick={toggleHelp}><Keyboard size={16}/>快捷键 <kbd>F1</kbd></button>
    </div>
    {help ? <ShortcutPanel keys={keys} setKeys={setKeys}/> : <div className="formula-tray" onMouseDown={e => e.preventDefault()}>
      {category < 2 && <div className="formula-templates" role="group" aria-label={categories[category]}>
        {(category === 0 ? structures : functions).map(([name, preview, latex], i) => {
          const key = category === 0 ? keys[i] : undefined
          return <button key={name} aria-label={name} title={key ? `${name} (${key})` : name} aria-keyshortcuts={key?.replace('Ctrl','Control')}
            disabled={!ready} onClick={() => put(latex)}>
            <span aria-hidden="true"><MathDisplay tex={preview} inline/></span>{name}{key && <kbd>{key}</kbd>}
          </button>
        })}
      </div>}
      {category !== 4 && <div className={`formula-symbols${category >= 2 ? ' expanded' : ''}`} role="group" aria-label="常用符号">
        {symbols(category === 2 ? greek : category === 3 ? operators : commonSymbols)}
      </div>}
      {category === 4 && <div className="formula-examples">
        {examples.map(([name, latex]) => <button key={name} aria-label={name} disabled={!ready} onClick={() => put(latex)}>
          <MathDisplay tex={latex} inline/>{name}</button>)}
      </div>}
    </div>}
  </div>
})
