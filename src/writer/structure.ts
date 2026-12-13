import type { TexBlock } from '../core/model.ts'
import { beamerFrames, isBeamer, parseTex, plainTex } from '../core/tex.ts'
import { emptyRun } from './offsets.ts'

export interface Line extends TexBlock {index: number; number: string}
export interface Sheet {lines: Line[]; start: number; steps: number}
export interface Heading {index: number; text: string; number: string; depth: number; steps?: number}

export function structure(source: string) {
  const frames = isBeamer(source) ? beamerFrames(source) : []
  const sections = [0, 0, 0]
  let figures = 0, equations = 0
  const outline: Heading[] = []
  const lines = parseTex(source).map((block, index): Line => {
    // The structural parser trims separators for export. In the editor, include
    // horizontal spaces that are still being typed before a newline or brace.
    if (block.kind !== 'raw' && block.kind !== 'equation' && block.text !== emptyRun) {
      let to = block.to
      while (source[to] === ' ' || source[to] === '\t') to++
      if (to !== block.to) block = {...block, to, end: Math.max(block.end, to), text: source.slice(block.from, to)}
    }
    let number = ''
    const depth = ['section', 'subsection', 'subsubsection'].indexOf(block.kind)
    if (depth !== -1) {
      if (!/^\\\w+\*/.test(source.slice(block.start, block.from))) {
        sections[depth]++
        sections.fill(0, depth + 1)
        number = sections.slice(0, depth + 1).join('.')
      }
      if (!frames.length) outline.push({index, text: plainTex(block.text), number, depth})
    }
    if (block.kind === 'abstract' && !frames.length) outline.push({index, text: '摘要', number: '', depth: 0})
    if (block.kind === 'caption') number = `图 ${++figures}`
    if (block.kind === 'equation' && source.startsWith('\\begin{equation}', block.start)) number = `(${++equations})`
    return {...block, index, number}
  })
  const slides: Sheet[] = []
  if (frames.length) {
    let next = 0
    for (const frame of frames) {
      while (next < lines.length && lines[next].start < frame.start) next++
      const first = next
      while (next < lines.length && lines[next].start < frame.end) next++
      const sliced = lines.slice(first, next)
      if (sliced.length) outline.push({index: first, text: frame.title || '无标题帧', number: String(slides.length + 1), depth: 0, steps: frame.steps})
      slides.push({lines: sliced, start: frame.start, steps: frame.steps})
    }
  }
  return {lines, outline, slides}
}

export function paginate(lines: Line[], heights: number[], source: string) {
  const pages: Sheet[] = [{lines: [], start: 0, steps: 1}]
  let used = 0, last = 0
  for (const line of lines) {
    const height = heights[line.index] ?? (line.kind === 'raw' ? 260 : 36 + 25 * Math.floor(line.text.length / 40))
    const gap = source.slice(last, line.start)
    last = line.end
    const also = line.kind.endsWith('section') ? 72 : lines[line.index + 1]?.kind === 'caption' ? 44 : 0
    if (used && (used + height + also > 985 || /\\(?:newpage|clearpage)\b/.test(gap))) {
      pages.push({lines: [], start: line.start, steps: 1})
      used = 0
    }
    pages.at(-1)!.lines.push(line)
    used += height
  }
  return pages
}
