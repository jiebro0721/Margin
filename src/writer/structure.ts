import { equationIndex, type EquationEntry } from '../core/equations.ts'
import { flowBlocks, type FlowBlock } from '../core/tex-flow.ts'
import { beamerFrames, isBeamer, parseTex, plainTex } from '../core/tex.ts'
import { emptyRun } from './offsets.ts'

export interface Line extends FlowBlock {
  index: number
  number: string
  equation?: EquationEntry
  refs?: Map<string, string>
  figure?: import('../tex/figures.ts').ProjectFigure
  project?: import('./project-structure.ts').ProjectText
}
export interface Sheet {lines: Line[]; start: number; steps: number}
export interface Heading {index: number; text: string; number: string; depth: number; steps?: number}

export function structure(source: string) {
  const frames = isBeamer(source) ? beamerFrames(source) : []
  const sections = [0, 0, 0]
  const blocks = parseTex(source)
  const equations = equationIndex(source, blocks)
  const entries = new Map(equations.entries.map(entry => [entry.start, entry]))
  let figures = 0
  const outline: Heading[] = []
  const lines = flowBlocks(source, blocks).map((block, index): Line => {
    // The structural parser trims separators for export. In the editor, include
    // horizontal spaces that are still being typed before a newline or brace.
    if (!['raw', 'table', 'image', 'equation'].includes(block.kind) && block.text !== emptyRun) {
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
      number = block.marker ?? number
      if (!frames.length) outline.push({index, text: plainTex(block.text), number, depth})
    }
    if (block.kind === 'abstract' && !frames.length) outline.push({index, text: '摘要', number: '', depth: 0})
    if (block.kind === 'caption') number = `图 ${++figures}`
    const equation = block.kind === 'equation' ? entries.get(block.start) : undefined
    return {...block, index, number: equation?.number ?? number, equation, refs: equations.refs}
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
  return {lines, outline, slides, equations}
}

export function paginate(lines: Line[], heights: number[], source: string, rowHeights: number[][] = []) {
  const pages: Sheet[] = [{lines: [], start: 0, steps: 1}]
  let used = 0, last = 0
  function nextPage(start: number) {
    pages.push({lines: [], start, steps: 1})
    used = 0
  }
  for (const line of lines) {
    const gap = source.slice(last, line.start)
    last = line.end
    if (used && /\\(?:newpage|clearpage)\b/.test(gap)) nextPage(line.start)
    if (line.table) {
      const {rows} = line.table
      const sizes = rows.map(row => rowHeights[line.index]?.[row.index] ?? 36)
      // Prefer one complete table. For a tall table, split only at row boundaries
      // where no vertical span continues. Keep original run offsets on all pages.
      const padding = 21
      const total = sizes.reduce((n, h) => n + h, padding)
      if (used && total <= 985 && used + total > 985) nextPage(line.start)
      let begin = 0, size = padding
      function append(end: number) {
        pages.at(-1)!.lines.push({...line, table: {...line.table!, rows: rows.slice(begin, end)}})
        used += size
      }
      for (let i = 0; i < rows.length;) {
        let end = i + 1, height = 0
        for (let j = i; j < end; j++) {
          height += sizes[j]
          for (const cell of rows[j].cells) end = Math.max(end, j + cell.rowSpan)
        }
        if ((used || i > begin) && used + size + height > 985) {
          if (i > begin) append(i)
          nextPage(rows[i].cells[0]?.from ?? line.start)
          begin = i; size = padding
        }
        size += height
        i = end
      }
      append(rows.length)
      continue
    }
    const height = heights[line.index] ?? (line.kind === 'raw' || line.kind === 'image' ? 260 : 36 + 25 * Math.floor(line.text.length / 40))
    const also = line.kind.endsWith('section') ? 72 : lines[line.index + 1]?.kind === 'caption' ? 44 : 0
    if (used && used + height + also > 985) nextPage(line.start)
    pages.at(-1)!.lines.push(line)
    used += height
  }
  return pages
}
