import { editEquation, ensureAmsmath, newEquation, type EquationEntry, type EquationSpec } from '../core/equations.ts'
import { bracedArgument, tokenize } from '../core/tex-text.ts'
import { emptyRun, lineBreak } from './offsets.ts'
import { structure, type Line } from './structure.ts'
import { inlineFormulas } from './formula.ts'

export interface FormulaTarget {
  from:number; to:number; value:string; insert?:'inline'|'paragraph'; entry?:EquationEntry
  convert?:{start:number;end:number}
}

export function locateFormula(line: Line, from:number, to:number): FormulaTarget {
  const target: FormulaTarget = {from,to,value:line.text.slice(from-line.from,to-line.from),entry:line.equation}
  if (line.kind === 'paragraph') {
    const math = inlineFormulas(line.text).find(item => line.from + item.from === from && line.from + item.to === to)
    if (!math) return target
    const tokens = tokenize(line.text)
    if (!tokens.some(t => t.value === '{' && t.close !== undefined && t.start < math.start && tokens[t.close].end > math.end)) {
      target.convert = {start:line.from + math.start,end:line.from + math.end}
    }
  }
  return target
}

function withPackages(text:string,caret:number,content:string) {
  const next = /\\(?:tag|eqref|begin\s*\{(?!equation\})|dfrac|tfrac|text\b|operatorname|overset|underset|binom)/.test(content) ? ensureAmsmath(text) : text
  return {next,caret:caret + next.length - text.length}
}

export function formulaChange(source:string, line:Line, target:FormulaTarget, tex:string, display:boolean, spec:EquationSpec) {
  const {from,to,insert,entry,convert} = target
  const nl = lineBreak(source)
  const body = tex === target.value ? tex : tex.replace(/\r\n?|\n/g,nl)
  if (entry) {
    const next = editEquation(source,entry,body,spec)
    if (next === source) return {next,caret:from}
    const caret = entry.label && entry.label !== spec.label.trim() ? structure(next).lines[line.index]?.end ?? from : next.length - (source.length-entry.end)
    return withPackages(next,caret,body)
  }
  if (!display) {
    if (!insert && body === target.value) return {next:source,caret:to}
    const adjacent = source[from-1] === '$' || source[to] === '$'
    const value = !insert ? body : adjacent ? `\\(${body}\\)` : `$${body}$`
    const closing = insert ? 0 : source.startsWith('\\)',to) ? 2 : source[to] === '$' ? 1 : 0
    return withPackages(source.slice(0,from)+value+source.slice(to),from+value.length+closing,body)
  }
  if (insert !== 'paragraph' && !convert) throw Error('请在正文段落里插入独立公式。')
  const a = convert?.start ?? from, b = convert?.end ?? to
  if (spec.label) {
    const tokens = tokenize(source)
    if (tokens.some((token,i) => {
      const arg = token.value === '\\label' && bracedArgument(tokens,i)
      return arg && source.slice(arg.from,arg.to).trim() === spec.label
    })) throw Error(`标签“${spec.label}”已被使用，请换一个名称。`)
  }
  const before = a > line.from ? nl : ''
  const after = b < line.to ? nl : nl.repeat(2)+emptyRun
  const value = before + newEquation(body,spec).replace(/\r\n?|\n/g,nl)
  return withPackages(source.slice(0,a)+value+after+source.slice(b), a+value.length+(b < line.to ? 1 : 2)*nl.length, value)
}

export function addReference(source:string, line:Line, from:number, entry:EquationEntry, suggested:string, wrapped:boolean) {
  const label = entry.label || suggested
  const text = entry.label ? source : editEquation(source,entry,source.slice(entry.from,entry.to),{...entry,label})
  const updated = text === source ? line : structure(text).lines[line.index]
  if (!updated || updated.text !== line.text) throw Error('正文范围已变化，请重新定位光标。')
  const a = updated.from + (line.text === emptyRun ? 0 : from-line.from)
  const b = line.text === emptyRun ? updated.to : a
  const ref = `\\${wrapped ? 'eqref' : 'ref'}{${label}}`
  return withPackages(text.slice(0,a)+ref+text.slice(b),a+ref.length,ref)
}
