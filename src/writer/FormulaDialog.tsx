import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowLeft, ArrowRight, Check, CodeXml, PenLine, Redo2, Undo2 } from 'lucide-react'
import type { MathfieldElement } from 'mathlive'
import { Dialog, IconButton } from '../ui.tsx'
import { MathDisplay } from './Editable.tsx'
import { checkFormula } from './formula.ts'
import { FormulaPalette } from './FormulaPalette.tsx'
import { formulaChord, loadFormulaKeys, quickSymbols, structures } from './formula-tools.ts'
import './formula.css'

interface Props {
  initial: string
  insert?: 'inline' | 'paragraph'
  apply: (tex: string, display: boolean) => void
  close: () => void
}

export function FormulaDialog({initial, insert, apply, close}: Props) {
  const [draft, setDraft] = useState(initial)
  const error = useMemo(() => checkFormula(draft), [draft])
  const [source, setSource] = useState(!!initial && !!error)
  const [display, setDisplay] = useState(false)
  const [warning, setWarning] = useState('')
  const [keys, setKeys] = useState(loadFormulaKeys)
  const [help, showHelp] = useState(false)
  const [history, setHistory] = useState({undo: false, redo: false})
  const host = useRef<HTMLDivElement>(null)
  const [input, setInput] = useState<{field: MathfieldElement; read: () => string}>()
  const field = input?.field
  const slots = draft.match(/\\placeholder\b/g)?.length ?? 0
  const canVisualize = !draft || !error || (!!slots && !checkFormula(draft.replace(/\\placeholder\{\}/g, 'x')))

  useEffect(() => {
    const node = host.current
    if (source || !node) return
    let disposed = false
    async function mount(parent: HTMLDivElement) {
      const { MathfieldElement } = await import('mathlive')
      if (disposed) return
      // Reuse the bundled KaTeX fonts. No CDN, audio downloads or floating keyboard.
      MathfieldElement.fontsDirectory = null
      MathfieldElement.soundsDirectory = null
      MathfieldElement.locale = 'zh-CN'
      const mf = new MathfieldElement()
      mf.setAttribute('aria-label', '可视化公式输入')
      mf.mathVirtualKeyboardPolicy = 'manual'
      parent.append(mf)
      mf.menuItems = []
      // Remapping a structure should also retire MathLive's default action for its old key.
      mf.keybindings = mf.keybindings.filter(({key}) => !/^ctrl\+\[Digit[1-8]\]$/i.test(key))
      mf.inlineShortcuts = {...mf.inlineShortcuts, ...quickSymbols}
      mf.setValue(draft, {silenceNotifications: true, selectionMode: slots ? 'placeholder' : 'after'})
      if (mf.errors.length) {
        setWarning('可视化输入不支持这段语法，已保留原始源码。')
        setSource(true)
        return
      }
      // Keep the original spacing and spelling if untouched or undone back to the start.
      const baseline = mf.value
      const read = () => {
        const value = mf.value
        return value === baseline ? draft : value
      }
      mf.addEventListener('input', () => {if (!disposed) setDraft(read())})
      const refresh = () => {if (!disposed) setHistory({undo: mf.canUndo(), redo: mf.canRedo()})}
      mf.addEventListener('undo-state-change', refresh)
      refresh()
      setInput({field: mf, read})
    }
    mount(node).catch(() => {
      if (!disposed) {
        setWarning('可视化输入未能加载，仍可使用源码编辑。')
        setSource(true)
      }
    })
    return () => {disposed = true; node.replaceChildren(); setInput(undefined)}
    // The field owns its caret, selection and undo stack until the mode changes.
  }, [source])
  useLayoutEffect(() => {if (!source) field?.focus()}, [field, source])

  const put = useCallback((latex: string) => {
    field?.insert(latex, {format: 'latex', selectionMode: 'placeholder', focus: true, scrollIntoView: true})
  }, [field])
  const toggleHelp = useCallback(() => {showHelp(h => !h); field?.focus()}, [field])
  function command(action: 'moveToNextPlaceholder' | 'moveToPreviousPlaceholder' | 'undo' | 'redo' | 'deleteAll') {
    field?.focus()
    field?.executeCommand(action)
  }
  const valid = !error && (source || !!field)
  // MathLive posts input events asynchronously. A fast Ctrl+Enter or mode change
  // can arrive before the final input event, so read and validate the live field.
  const currentDraft = () => !source && input ? input.read() : draft
  function submit() {
    if (!source && !input) return
    const value = currentDraft()
    if (value !== draft) setDraft(value)
    if (!checkFormula(value)) apply(value, display)
  }
  function keyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing || e.key === 'Process' || (e.target as Element).closest('.formula-bindings [aria-pressed=true]')) return
    const consume = () => {e.preventDefault(); e.stopPropagation()}
    if (e.key === 'Escape') {consume(); if (help && !source) toggleHelp(); else close(); return}
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {consume(); submit(); return}
    if (source || !field) return
    if (e.key === 'F1') {consume(); if (!e.repeat) toggleHelp(); return}
    if (e.target !== field || field.mode !== 'math') return
    const chord = formulaChord(e.nativeEvent)
    const index = chord ? keys.indexOf(chord) : -1
    if (index !== -1) {
      consume()
      if (!e.repeat) put(structures[index][2])
    } else if (chord && /^Ctrl\+[1-8]$/.test(chord)) {
      consume()
    } else if (!e.ctrlKey && !e.altKey && !e.metaKey && (e.key === 'Tab' && field.value.includes('\\placeholder{}') ||
        e.key === ' ' && field.getValue(field.selection) === '\\placeholder{}')) {
      consume()
      command(e.shiftKey ? 'moveToPreviousPlaceholder' : 'moveToNextPlaceholder')
    }
  }
  const modes = <div className="formula-switch" role="group" aria-label="输入方式">
    <button aria-pressed={!source} disabled={source && !canVisualize} onClick={() => {setWarning(''); setSource(false); field?.focus()}}><PenLine size={14}/>可视化</button>
    <button aria-pressed={source} onClick={() => {setDraft(currentDraft()); showHelp(false); setSource(true)}}><CodeXml size={15}/>LaTeX 源码</button>
  </div>
  const status = warning || (slots ? `还有 ${slots} 个空位，点击方框或按 Tab 填写。` : draft && error)
  return <Dialog title={insert ? '插入公式' : '编辑公式'} tools={modes} close={close} wide>
    <div className="formula-editor" onKeyDownCapture={keyDown}>
      {source ? <>
        <textarea autoFocus data-autofocus aria-label="公式源码" className="formula-input" rows={3} placeholder="例如：E = mc^2" value={draft} spellCheck={false}
          onChange={e => {setWarning(''); setDraft(e.target.value)}}/>
        <div className="formula-preview" aria-label="排版预览">{!error ? <MathDisplay tex={draft}/> : '排版预览'}</div>
        <span role="status" className={status ? 'formula-warning' : ''}>{status || '只需填写公式内容，不用加 $。'}</span>
      </> : <>
        <div className="formula-surface" onClick={() => field?.focus()}>
          <div className="formula-field" ref={host}/>
          {!draft && <span>{field ? '试试输入 1/2、x^2、pi，或点击下方模板' : '正在载入公式编辑器…'}</span>}
        </div>
        <div className="formula-controls" onMouseDown={e => e.preventDefault()}>
          <IconButton icon={Undo2} label="撤销公式输入" title="撤销公式输入 (Ctrl+Z)" size={16} disabled={!history.undo} onClick={() => command('undo')}/>
          <IconButton icon={Redo2} label="重做公式输入" title="重做公式输入 (Ctrl+Y)" size={16} disabled={!history.redo} onClick={() => command('redo')}/>
          <button disabled={!draft} onClick={() => command('deleteAll')}>清空</button>
          <span role="status" className={slots ? 'formula-progress' : status ? 'formula-warning' : ''}>
            {status || (draft ? '选中一段再点模板，按空格移出当前结构。' : '先点分数，填好分子后按 Tab 填分母。')}
          </span>
          <button aria-label="上一空" title="上一空 (Shift+Tab)" disabled={!slots} onClick={() => command('moveToPreviousPlaceholder')}><ArrowLeft size={14}/>上一空</button>
          <button aria-label="下一空" title="下一空 (Tab)" disabled={!slots} onClick={() => command('moveToNextPlaceholder')}>下一空<ArrowRight size={14}/></button>
        </div>
        <FormulaPalette ready={!!field} put={put} keys={keys} setKeys={setKeys} help={help} toggleHelp={toggleHelp}/>
      </>}
      <div className="dialog-actions">
        {insert === 'paragraph' && <div className="formula-placement" role="group" aria-label="公式位置">
          <button aria-pressed={!display} onClick={() => {setDisplay(false); field?.focus()}}>行内</button>
          <button aria-pressed={display} onClick={() => {setDisplay(true); field?.focus()}}>独立成行</button>
        </div>}
        <button className="secondary" title="Esc" onClick={close}>取消</button>
        <button className="primary" aria-label="应用" aria-keyshortcuts="Control+Enter" disabled={!valid} onClick={submit}><Check size={15}/>应用<kbd>Ctrl+Enter</kbd></button>
      </div>
    </div>
  </Dialog>
}
