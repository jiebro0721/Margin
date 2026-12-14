import { useRef, useState, type KeyboardEvent } from 'react'
import type { MathfieldElement } from 'mathlive'
import { MathDisplay } from './Editable.tsx'
import { formulaCatalog, searchTools } from './formula-catalog.ts'
import { checkFormula } from './formula.ts'

const greek: Record<string,string> = {
  a:'alpha', b:'beta', g:'gamma', d:'delta', e:'varepsilon', z:'zeta', h:'eta', q:'theta', i:'iota', k:'kappa',
  l:'lambda', m:'mu', n:'nu', x:'xi', o:'o', p:'pi', r:'rho', s:'sigma', t:'tau', u:'upsilon', f:'varphi',
  c:'chi', y:'psi', w:'omega', v:'varsigma', j:'vartheta', G:'Gamma', D:'Delta', Q:'Theta', L:'Lambda',
  X:'Xi', P:'Pi', S:'Sigma', U:'Upsilon', F:'Phi', Y:'Psi', W:'Omega',
}
const matrixCommands = {ArrowLeft: 'addColumnBefore', ArrowRight: 'addColumnAfter', ArrowUp: 'addRowBefore', ArrowDown: 'addRowAfter'} as const
type Query = {prefix: string; text: string; cursor: number; fraction: boolean}
const pageSize = 5
const candidates = (q: Query) => q.text ? searchTools(q.text) : formulaCatalog

// Never move the actual caret to a second input. Keep a synchronous copy for
// fast key sequences, including a Ctrl+Enter before the final input event.
export function useFormulaCommands(field: MathfieldElement | undefined, insert: (s: string) => void, keys: string[]) {
  const [query, setQuery] = useState<Query>()
  const pending = useRef<Query | undefined>(undefined)
  function show(q?: Query) {pending.current = q; setQuery(q)}
  function put(latex: string) {show(); insert(latex)}
  function accept(q: Query, index = q.cursor) {
    const choice = candidates(q)[index]
    if (choice) put(choice.latex)
    else if (q.text && !checkFormula(`\\${q.text}`)) put(`\\${q.text}`)
    else return false
    return true
  }
  function handle(e: KeyboardEvent<HTMLDivElement>) {
    if (!field || e.target !== field || field.mode !== 'math') return false
    const q = pending.current
    if (q && e.key === 'Escape') {show(); return true}
    if (e.ctrlKey || e.metaKey || e.altKey) {
      if (e.ctrlKey && !e.altKey && e.code === 'KeyG') {
        show({prefix: 'α', text:'', cursor:0, fraction:false})
        return true
      }
      if (e.altKey && !e.ctrlKey && !e.shiftKey && Object.hasOwn(matrixCommands, e.key)) {
        show()
        field.executeCommand(matrixCommands[e.key as keyof typeof matrixCommands])
        return true
      }
      if (q && e.key === 'Enter') return q.prefix === 'α' || !accept(q)
      if (q && !['Control','Shift','Alt','Meta'].includes(e.key)) show()
      return false
    }
    if (q?.prefix === 'α') {
      if (e.key === 'Shift') return false
      const cmd = greek[e.key]
      show()
      if (cmd) put(cmd === 'o' ? cmd : `\\${cmd}`)
      return !!cmd
    }
    if (e.key === '/' || e.key === '\\') {
      if (q?.prefix === '/' && !q.text && e.key === '/') {put('/'); return true}
      const previous = field.selectionIsCollapsed ? field.getValue(Math.max(0,field.position - 1), field.position) : field.getValue(field.selection)
      const fraction = e.key === '/' && !!previous && !/\\placeholder|[+\-=,({<>]$|\\(?:times|cdot|pm|div|le|ge)$/.test(previous)
      show({prefix: e.key, text: '', cursor:0, fraction})
      return true
    }
    if (!q) return false
    if (e.key === 'Shift') return false
    if (e.key === 'Backspace') {show(q.text ? {...q, text:q.text.slice(0,-1), cursor:0} : undefined); return true}
    // Let MathLive handle the denominator, including its own undo grouping.
    if (q.fraction && !q.text && (/^\d$/.test(e.key) || e.key === ' ' ||
        (/^[a-zA-Z]$/.test(e.key) && !searchTools(e.key).some(tool => tool.command.startsWith(e.key))))) {
      show()
      field.executeCommand(['insert','\\frac{#@}{#?}'])
      return e.key === ' '
    }
    if (/^[A-Za-z]$/.test(e.key)) {show({...q, text:(q.text+e.key).slice(0,48), cursor:0}); return true}
    if (['Enter',' ','Tab'].includes(e.key)) {accept(q); return true}
    if (/^[1-5]$/.test(e.key)) {accept(q, q.cursor - q.cursor % pageSize + Number(e.key) - 1); return true}
    const moves: Record<string,number> = {ArrowDown:1,ArrowRight:1,ArrowUp:-1,ArrowLeft:-1,PageUp:-pageSize,PageDown:pageSize}
    if (Object.hasOwn(moves,e.key)) {
      const count = candidates(q).length
      if (count) show({...q, cursor: (count + q.cursor + moves[e.key] % count) % count})
      return true
    }
    if (q.fraction && q.text.length === 1 && !candidates(q).some(t => t.command === q.text)) {
      put(`\\frac{#@}{${q.text}}`)
      return false
    }
    if (q.text && !accept(q)) return true
    show()
    return false
  }
  function render() {
    if (!query) return null
    if (query.prefix === 'α') return <div className="formula-suggest greek-once" role="status">希腊字母 · 按一个字母键　A → α　B → β　G → γ　Q → θ　Shift + G → Γ　Esc 取消</div>
    const options = candidates(query), start = query.cursor - query.cursor % pageSize
    return <div className="formula-suggest" onMouseDown={e => e.preventDefault()}>
      <div className="suggest-title"><code>{query.prefix}{query.text}</code>
        <span>{query.fraction && !query.text ? '继续输入数字将生成分数' : '↑ ↓ 选择　空格或回车插入　Esc 关闭'}</span>
        {!!options.length && <span>{Math.floor(start / pageSize)+1} / {Math.ceil(options.length / pageSize)}</span>}</div>
      <div role="listbox" aria-label="LaTeX 候选">
        {options.slice(start,start + pageSize).map((tool,i) => <button role="option" key={tool.id} aria-selected={i + start === query.cursor}
          aria-label={`${tool.command} ${tool.name}`} onClick={() => put(tool.latex)}>
          <kbd>{i+1}</kbd><span><MathDisplay tex={tool.preview} inline/></span><code>\{tool.command}</code><span>{tool.name}</span><kbd>{keys[formulaCatalog.indexOf(tool)]}</kbd>
        </button>)}
        {!options.length && <div role="status">{checkFormula(`\\${query.text}`) ? '没有匹配命令，按退格修改或 Esc 取消。' : '按回车插入此 LaTeX 符号。'}</div>}
      </div>
    </div>
  }
  return {handle, popover:render(), put, cancel:() => show(), active:!!query}
}
