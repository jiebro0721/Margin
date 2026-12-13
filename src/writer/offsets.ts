import { plainTex } from '../core/tex-text.ts'

// CodeMirror uses a single code unit per newline, including for CRLF documents.
// Keep untouched line endings byte-for-byte, even in a mixed-ending source.
export function sourceOffset(source: string, offset: number) {
  let at = 0, end = offset
  while ((at = source.indexOf('\r\n', at)) !== -1 && at < end) {end++; at += 2}
  return end
}
export const normalized = (source: string) => source.replace(/\r\n?/g, '\n')
export const editorOffset = (source: string, offset: number) => normalized(source.slice(0, offset)).length
export const lineBreak = (source: string) => source.match(/\r\n?|\n/)?.[0] ?? '\n'

export const emptyRun = '\\mbox{}'
// A visible editable run is not the plain-text summary: whitespace counts for
// the caret, a highlighted selection, and the next character typed in the DOM.
export function runText(source: string) {
  return source === emptyRun ? '' : normalized(source.replace(/\\(?:text(?:backslash|asciitilde|asciicircum)\{\}|[{}#$%&_])/g, plainTex))
}
