import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import { escapeTex } from '../core/tex.ts'
import { emptyRun, lineBreak, normalized, runText } from './offsets.ts'
import { Plot } from './Plot.tsx'
import type { Line } from './structure.ts'

export interface PaperActions {
  patch: (start: number, end: number, text: string, label: string, caret?: number) => void
  select: (from: number, to: number) => void
  inspect: (line: Line) => void
  equation: (from: number, to: number) => void
  enter: (line: Line, from: number, to: number) => void
  move: (line: Line, delta: -1|1, merge: boolean) => void
}

export function MathDisplay({tex, inline = false}: {tex: string; inline?: boolean}) {
  try {
    const html = katex.renderToString(tex, {displayMode: !inline, trust: false, maxExpand: 250, maxSize: 18, strict: 'ignore', output: 'htmlAndMathml'})
    return <span dangerouslySetInnerHTML={{__html: html}} />
  } catch {return <code className="math-error" title="快速预览无法识别这段公式">{tex}</code>}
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
  const children: ReactNode[] = []
  const run = (from: number, to: number) => <TextRun key={from} line={line} actions={actions} from={line.from + from} text={line.text.slice(from, to)} />
  let pos = 0
  const pattern = /(?<!\\)(?:\\(textbf|textit|emph|underline)\{([^{}]*)\}|\$([^$\n]+)\$|\\\((.+?)\\\))/g
  for (const m of line.text.matchAll(pattern)) {
    if (m.index > pos) children.push(run(pos, m.index))
    const next = m.index + m[0].length
    if (m[1]) {
      const inner = run(m.index + m[1].length + 2, next - 1)
      children.push(<span key={`format-${m.index}`} className={`tex-${m[1]}`}>{inner}</span>)
    } else {
      const trim = m[3] ? 1 : 2
      children.push(<button key={`math-${m.index}`} className="inline-formula" onClick={() => actions?.equation(line.from + m.index + trim, line.from + next - trim)}>
        <MathDisplay tex={m[3] ?? m[4]} inline /></button>)
    }
    pos = next
  }
  if (pos < line.text.length || !children.length) children.push(run(pos, line.text.length))
  return children
}

export function Block({line, actions}: {line: Line; actions?: PaperActions}) {
  const {kind, text, number} = line
  if (kind === 'raw') return text.includes('\\begin{tikzpicture}') ? <Plot tex={text} onOpen={() => actions?.inspect(line)} /> :
    <button className="raw-source" title="此内容需要源代码编辑" onClick={() => actions?.inspect(line)}>{text}</button>
  if (kind === 'equation') return <button className="block-formula" title="编辑公式" onClick={() => actions?.equation(line.from, line.to)}>
    <MathDisplay tex={text} /><span>{number}</span></button>
  return <>{kind === 'abstract' && <b className="summary-label">摘要</b>}
    {kind === 'item' && <span className="item-bullet">•</span>}
    {number && <span className="section-number">{number}</span>}{inline(line, actions)}</>
}
