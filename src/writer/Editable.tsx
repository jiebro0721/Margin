import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import 'katex/dist/katex.min.css'
import { escapeTex } from '../core/tex.ts'
import { bracedArgument, tokenize } from '../core/tex-text.ts'
import { displayEquation } from '../core/equations.ts'
import { renderFormula } from './formula.ts'
import { emptyRun, lineBreak, normalized, runText } from './offsets.ts'
import { Plot } from './Plot.tsx'
import type { Line } from './structure.ts'

export interface PaperActions {
  patch: (start: number, end: number, text: string, label: string, caret?: number) => void
  select: (from: number, to: number) => void
  inspect: (line: Line) => void
  equation: (from: number, to: number) => void
  reference: (label: string, line: Line) => void
  enter: (line: Line, from: number, to: number) => void
  move: (line: Line, delta: -1|1, merge: boolean) => void
}

export function MathDisplay({tex, inline = false}: {tex: string; inline?: boolean}) {
  const html = renderFormula(tex, inline)
  return html ? <span dangerouslySetInnerHTML={{__html: html}} /> : <code className="math-error" title="快速预览无法识别这段公式">{tex}</code>
}

function selection(el: HTMLElement) {
  const selected = window.getSelection()
  if (!selected?.rangeCount || !el.contains(selected.anchorNode) || !el.contains(selected.focusNode)) return
  const range = selected.getRangeAt(0), before = range.cloneRange()
  before.selectNodeContents(el)
  before.setEnd(range.startContainer, range.startOffset)
  const start = before.toString().length
  return [start, start + range.toString().length]
}

function TextRun({line, from, text, actions}: {line: Line; from: number; text: string; actions?: PaperActions}) {
  const element = useRef<HTMLSpanElement>(null)
  const composing = useRef(false)
  const visible = runText(text)
  const encode = (s: string) => escapeTex(s).replaceAll('\n', lineBreak(text))
  const editable = !!actions && (encode(visible) === text || text === emptyRun)
  useLayoutEffect(() => {
    const node = element.current
    if (node && !composing.current && node.textContent !== visible) node.textContent = visible
  }, [visible, editable])
  if (!actions) return <>{visible}</>
  if (!editable) return <button className="rich-run" onClick={() => actions.inspect(line)} title="查看对应源码">{visible || text}</button>
  function offsets(el: HTMLElement) {
    const range = selection(el)
    const s = el.textContent ?? ''
    return range?.map(n => from + encode(s.slice(0, n)).length)
  }
  function remember(el: HTMLElement) {
    const range = offsets(el)
    if (range) actions!.select(range[0], range[1])
  }
  function input(el: HTMLElement) {
    if (composing.current) return
    const content = encode(el.textContent ?? '')
    if (content === text) return
    const caret = offsets(el)?.[0] ?? from + content.length
    const keepEmpty = !content && text === line.text && ['paragraph','item'].includes(line.kind)
    actions!.patch(from, from + text.length, keepEmpty ? emptyRun : content, '编辑文字', caret)
  }
  function key(e: KeyboardEvent<HTMLElement>) {
    if (composing.current || e.nativeEvent.isComposing) return
    const range = offsets(e.currentTarget)
    if (!range) return
    const [a, b] = range
    if (e.key === 'Enter') {
      e.preventDefault()
      actions!.enter(line, a, b)
    } else if (!e.shiftKey && a === b && a === line.from && ['Backspace', 'ArrowLeft','ArrowUp'].includes(e.key)) {
      e.preventDefault()
      actions!.move(line, -1, e.key === 'Backspace')
    } else if (!e.shiftKey && a === b && (a === line.to || line.text === emptyRun) && ['Delete','ArrowRight','ArrowDown'].includes(e.key)) {
      e.preventDefault()
      actions!.move(line, 1, e.key === 'Delete')
    }
  }
  return <span ref={element} className="paper-run" data-run={from} data-end={from + text.length} role="textbox"
    aria-label={line.kind === 'title' ? '文稿标题' : line.kind === 'paragraph' ? '正文' : '编辑文稿内容'}
    contentEditable="plaintext-only" spellCheck={false} suppressContentEditableWarning
    onFocus={e => remember(e.currentTarget)} onMouseUp={e => remember(e.currentTarget)}
    onBlur={e => {if (composing.current) {composing.current = false; input(e.currentTarget)}}}
    onInput={e => input(e.currentTarget)} onKeyDown={key} onKeyUp={e => {if (!composing.current) remember(e.currentTarget)}}
    onCompositionStart={() => {composing.current = true}} onCompositionEnd={e => {composing.current = false; input(e.currentTarget)}}
    onPaste={e => {
      e.preventDefault()
      const r = offsets(e.currentTarget)
      if (!r) return
      const pasted = escapeTex(normalized(e.clipboardData.getData('text/plain'))).replace(/\n+/g, line.kind === 'paragraph' ? '\n\n' : ' ')
      if (pasted) actions.patch(r[0], text === emptyRun ? from + text.length : r[1], pasted, '粘贴文字', r[0] + pasted.length)
    }} />
}

function inline(line: Line, actions?: PaperActions) {
  const run = (from: number, to: number) => <TextRun key={from} line={line} actions={actions} from={line.from + from} text={line.text.slice(from, to)} />
  // Keep the same child array when the first keystroke replaces the empty TeX run.
  if (!/[\\$]/.test(line.text)) return [run(0, line.text.length)]
  const tokens = tokenize(line.text)
  function content(first: number, last: number, start: number, end: number, depth: number): ReactNode[] {
    const children: ReactNode[] = []
    let pos = start
    let afterMath = false
    for (let i = first; i < last; i++) {
      const token = tokens[i]
      if (token.value === '\\eqref' || token.value === '\\ref') {
        const arg = bracedArgument(tokens,i,true)
        if (arg && arg.close < last) {
          const label = line.text.slice(arg.from,arg.to).trim(), value = line.refs?.get(label)
          if (value !== undefined || token.value === '\\eqref') {
            const wrapped = token.value === '\\eqref'
            const broken = !value || value === '??'
            const text = broken ? '??' : value
            children.push(run(pos,token.start))
            children.push(<button key={`reference-${arg.from}`} className={`eq-ref${broken ? ' broken' : ''}`}
              title={`${broken ? '检查引用' : '定位到公式'} ${label}`} onClick={() => actions?.reference(label,line)}>
              {wrapped ? `(${text})` : text}</button>)
            afterMath = true
            pos = tokens[arg.close].end; i = arg.close
            continue
          }
        }
      }
      const math = token.value === '$' || token.value === '\\('
      const style = depth < 24 && /^\\(textbf|textit|emph|underline)$/.test(token.value) && tokens[i + 1]?.value === '{'
      if (!math && !style) continue
      const block = math ? token : tokens[i + 1]
      const close = block.close
      if (close === undefined || close >= last) continue
      if (pos < token.start || afterMath || math) children.push(run(pos, token.start))
      const from = block.end, to = tokens[close].start
      if (math) {
        children.push(<button key={`math-${from}`} className="inline-formula" title="编辑行内公式" onClick={() => actions?.equation(line.from + from, line.from + to)}>
          <MathDisplay tex={line.text.slice(from, to)} inline /></button>)
      } else {
        children.push(<span key={`format-${from}`} className={`tex-${token.value.slice(1)}`}>{content(i + 2, close, from, to, depth + 1)}</span>)
      }
      afterMath = math
      pos = tokens[close].end
      i = close
    }
    // Keep the insertion point after a trailing equation, even inside styled text.
    if (pos < end || afterMath || !children.length) children.push(run(pos, end))
    return children
  }
  return content(0, tokens.length, 0, line.text.length, 0)
}

export function Block({line, actions}: {line: Line; actions?: PaperActions}) {
  const {kind, text, number} = line
  if (kind === 'raw') return text.includes('\\begin{tikzpicture}') ? <Plot tex={text} onOpen={() => actions?.inspect(line)} /> :
    <button className="raw-source" title="此内容需要源代码编辑" onClick={() => actions?.inspect(line)}>{text}</button>
  if (kind === 'equation') return <button className="block-formula" title={line.equation?.editable ? '编辑公式与编号' : '在源码中查看公式'} onClick={() => actions?.equation(line.from, line.to)}>
    <span className="block-expression"><MathDisplay tex={displayEquation(text)}/></span><span className="block-number">{number}</span></button>
  return <>{kind === 'abstract' && <b className="summary-label">摘要</b>}
    {kind === 'item' && <span className="item-bullet">•</span>}
    {number && <span className="section-number">{number}</span>}{inline(line, actions)}</>
}
