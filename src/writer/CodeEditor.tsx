import { useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react'
import { EditorState, EditorSelection } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from '@codemirror/view'
import { defaultKeymap, indentWithTab } from '@codemirror/commands'
import { highlightSelectionMatches } from '@codemirror/search'
import { bracketMatching, defaultHighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language'
import { stex } from '@codemirror/legacy-modes/mode/stex'
import { editorOffset, lineBreak, normalized, sourceOffset } from './offsets.ts'

export interface CodeHandle {go: (from: number, to: number, focus?: boolean) => void}
interface Props {
  ref: Ref<CodeHandle>
  source: string
  zoom: number
  onChange: (source: string, from: number, to: number) => void
  onSelect: (from: number, to: number) => void
}

export function CodeEditor({ref, source, zoom, onChange, onSelect}: Props) {
  const container = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const callbacks = useRef({onChange, onSelect})
  const raw = useRef(source)
  const external = useRef(false)
  callbacks.current = {onChange, onSelect}
  useImperativeHandle(ref, () => ({go(from, to, focus = false) {
    const view = editor.current
    if (!view) return
    const range = EditorSelection.range(editorOffset(raw.current, from), editorOffset(raw.current, to))
    external.current = true
    try {view.dispatch({selection: range, effects: EditorView.scrollIntoView(range, {y: 'center'})})}
    finally {external.current = false}
    if (focus) view.focus()
  }}), [])
  useLayoutEffect(() => {
    const view = new EditorView({parent: container.current!, state: EditorState.create({doc: normalized(raw.current), extensions: [
      lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), drawSelection(), bracketMatching(),
      StreamLanguage.define(stex), syntaxHighlighting(defaultHighlightStyle), highlightSelectionMatches(),
      EditorView.lineWrapping, keymap.of([...defaultKeymap, indentWithTab]),
      EditorView.contentAttributes.of({'aria-label': 'LaTeX 源码', spellcheck: 'false'}),
      EditorView.updateListener.of(update => {
        if (external.current || !(update.selectionSet || update.docChanged)) return
        const before = raw.current
        if (update.docChanged) {
          let next = '', last = 0
          const eol = lineBreak(before)
          update.changes.iterChanges((from, to, _a, _b, inserted) => {
            next += before.slice(last, sourceOffset(before, from)) + inserted.sliceString(0, inserted.length, eol)
            last = sourceOffset(before, to)
          })
          raw.current = next + before.slice(last)
        }
        const selection = update.state.selection.main
        const from = sourceOffset(raw.current, selection.from), to = sourceOffset(raw.current, selection.to)
        if (update.docChanged) callbacks.current.onChange(raw.current, from, to)
        else if (update.view.hasFocus) callbacks.current.onSelect(from, to)
      }),
    ]})})
    editor.current = view
    return () => {view.destroy(); editor.current = null}
  }, [])
  useLayoutEffect(() => {
    const view = editor.current
    if (view && source !== raw.current) {
      raw.current = source
      const before = view.state.doc.toString(), next = normalized(source)
      if (before === next) return
      let from = 0, tail = 0
      while (from < before.length && before[from] === next[from]) from++
      while (tail < Math.min(before.length, next.length) - from && before.at(-1-tail) === next.at(-1-tail)) tail++
      external.current = true
      try {view.dispatch({changes: {from, to: before.length - tail, insert: next.slice(from, next.length - tail)}})}
      finally {external.current = false}
    }
  }, [source])
  useLayoutEffect(() => {editor.current?.requestMeasure()}, [zoom])
  return <div ref={container} className="source-editor" style={{fontSize: 14 * zoom}} />
}
