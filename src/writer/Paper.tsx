import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { ChevronLeft, ChevronRight, MessageSquareText } from 'lucide-react'
import type { Thread } from '../core/project.ts'
import type { WordImage } from '../io/word-reader.ts'
import { IconButton } from '../ui.tsx'
import { Block, type PaperActions } from './Editable.tsx'
import { paginate, type Sheet, type Line } from './structure.ts'
import { tokenize } from '../core/tex-text.ts'
import { emptyRun, lineBreak, runText } from './offsets.ts'

interface Props {
  source: string
  lines: Line[]
  slides: Sheet[]
  zoom: number
  actions?: PaperActions
  root?: RefObject<HTMLDivElement | null>
  onPage?: (page: number, count: number, line: number) => void
  onZoom?: (value: number) => void
  threads?: Thread[]
  onThread?: (id: string) => void
  selectedThread?: string
  images?: WordImage[]
}

function visibleAt(source: string, slide: Sheet, line: Line, step: number) {
  if (step === slide.steps) return true
  const before = source.slice(slide.start, line.start)
  if ((before.match(/\\pause\b/g)?.length ?? 0) >= step) return false
  const overlay = source.slice(line.start, line.from).match(/<(\d+)(?:-(\d*))?>/)
  return !overlay || step >= +overlay[1] && (!overlay[2] || step <= +overlay[2])
}

function grouped(lines: Line[]) {
  const groups: Line[][] = []
  for (const line of lines) {
    const previous = groups.at(-1)
    if (line.item && previous?.[0].item?.instance === line.item.instance) previous.push(line)
    else groups.push([line])
  }
  return groups
}

export function Paper({source, lines, slides, zoom, root, actions, onPage, onZoom, threads = [], onThread, selectedThread, images}: Props) {
  const local = useRef<HTMLDivElement>(null), wrapper = root ?? local
  const [{heights, rows}, measure] = useState<{heights: number[]; rows: number[][]}>({heights: [], rows: []}), [width, resize] = useState(0)
  const [steps, setSteps] = useState<Record<number, number>>({})
  function beginWriting(page: Sheet) {
    const start = tokenize(source).find(t => t.value === '\\begin' && (slides.length ? t.start === page.start && t.env === 'frame' : t.env === 'document'))
    const at = start?.end ?? source.length
    const gap = lineBreak(source).repeat(2)
    const prefix = at ? gap : ''
    actions?.patch(at, at, prefix + emptyRun + (at < source.length ? gap : ''), '开始写作', at + prefix.length)
  }
  const pages = useMemo(() => slides.length ? slides : paginate(lines, heights, source, rows), [source, lines, slides, heights, rows])
  // The writing surface can reflow independently of the immutable compiled page.
  // Keep Chinese text legible when the file tree, source and comments are all open.
  const flowing=!!actions&&!!lines[0]?.project&&!slides.length&&width>0&&width<815
  const base = slides.length ? 960 : flowing ? Math.max(354,Math.min(794,Math.floor((width-30)/.94))) : 794
  const factor = (width && actions ? Math.min(1, Math.max(0.32, (width - (flowing?30:54)) / base)) : 1) * zoom
  const live = useRef({onPage, onZoom, zoom})
  live.current = {onPage, onZoom, zoom}
  useLayoutEffect(() => {
    const host = wrapper.current!
    const check = () => {
      resize(host.clientWidth)
      if (slides.length) return
      const sizes = Array<number>(lines.length)
      const measured: number[][] = []
      for (const line of host.querySelectorAll<HTMLElement>('[data-block]')) {
        const index = Number(line.dataset.block)
        sizes[index] = (sizes[index] ?? 0) + line.offsetHeight
        if (lines[index]?.table) {
          const heights = measured[index] ??= []
          for (const row of line.querySelectorAll<HTMLElement>('[data-table-row]')) heights[Number(row.dataset.tableRow)] = row.offsetHeight
        }
      }
      if (sizes.some((h, i) => h !== heights[i]) || sizes.length !== heights.length || measured.length !== rows.length ||
        measured.some((items, i) => items.length !== rows[i]?.length || items.some((h, j) => h !== rows[i][j]))) measure({heights: sizes, rows: measured})
    }
    check()
    const observer = new ResizeObserver(check)
    observer.observe(host)
    for (const page of host.querySelectorAll('.paper-content')) observer.observe(page)
    return () => observer.disconnect()
  }, [lines, pages, slides, heights, rows, wrapper, images,base])
  useLayoutEffect(() => {
    if (!actions) return
    const host = wrapper.current!
    const read = () => {
      const y = host.getBoundingClientRect().top + 115
      const pages = host.querySelectorAll<HTMLElement>('.paper-sheet')
      let i = 0
      while (i + 1 < pages.length && pages[i].getBoundingClientRect().bottom < y) i++
      const blocks = pages[i]?.querySelectorAll<HTMLElement>('[data-block]') ?? []
      let block = 0
      for (const el of blocks) {
        block = +el.dataset.block!
        if (el.getBoundingClientRect().bottom > y) break
      }
      live.current.onPage?.(i + 1, pages.length, block)
    }
    function wheel(e: WheelEvent) {
      if (!e.ctrlKey) return
      e.preventDefault()
      live.current.onZoom?.(live.current.zoom - Math.sign(e.deltaY) * 0.1)
    }
    read()
    host.addEventListener('scroll', read)
    host.addEventListener('wheel', wheel, {passive: false})
    return () => {host.removeEventListener('scroll', read); host.removeEventListener('wheel', wheel)}
  }, [pages, !!actions, wrapper, factor])

  const annotations = new Map<number, Thread[]>()
  for (const thread of threads) {
    const t = thread.anchor
    if (t.type !== 'text' || t.detached || thread.resolved || source.slice(t.from, t.to) !== t.quote) continue
    const line = lines.find(l => l.from <= t.from && t.from <= l.to)
    if (line) annotations.set(line.index, [...annotations.get(line.index) ?? [], thread])
  }
  useLayoutEffect(() => {
    if (!actions || !('highlights' in CSS)) return
    const ranges = {comment: new Highlight(), selected: new Highlight()}
    const runs = Array.from(wrapper.current!.querySelectorAll<HTMLElement>('[data-run]'))
    for (const items of annotations.values()) for (const item of items) {
      const a = item.anchor
      if (a.type !== 'text') continue
      const el = runs.find(el => +el.dataset.run! <= a.from && +el.dataset.end! >= a.to)
      const node = el?.firstChild
      if (node && el) {
        const start = +el.dataset.run!
        const from = runText(source.slice(start, a.from)).length, to = runText(source.slice(start, a.to)).length
        if (node.nodeType !== Node.TEXT_NODE || to > node.textContent!.length) continue
        const range = new Range()
        range.setStart(node, from); range.setEnd(node, to)
        ranges[item.id === selectedThread ? 'selected' : 'comment'].add(range)
      }
    }
    for (const [key, value] of Object.entries(ranges)) CSS.highlights.set(key, value)
    return () => {CSS.highlights.delete('comment'); CSS.highlights.delete('selected')}
  })
  return <div className={`paper-viewport${flowing?' paper-reflow':''}`} ref={wrapper}>
    <div className="paper-stack" style={{zoom: factor}}>
      {pages.map((page, i) => {
        const step = Math.min(page.steps, steps[i] ?? page.steps)
        const set = (n: number) => setSteps({...steps, [i]: n})
        function renderLine(line: Line) {
          const notes = annotations.get(line.index)
          const Tag = line.item ? 'li' : 'div'
          return <Tag className={`tex-block kind-${line.kind}`} data-block={line.index} key={line.index} role={line.item ? 'listitem' : undefined}
            style={{visibility: !slides.length || visibleAt(source, page, line, step) ? undefined : 'hidden'}}>
            <Block line={line} actions={actions} image={line.image === undefined ? undefined : images?.[line.image]} />
            {notes?.length && <button title="查看这段的批注" className={`side-note${notes.some(t => t.id === selectedThread) ? ' active' : ''}`} onClick={() => onThread?.(notes[0].id)}><MessageSquareText size={16}/></button>}
          </Tag>
        }
        return <article key={i} style={{width: base}} className={`paper-sheet${slides.length ? ' beamer' : ''}`} aria-label={`${slides.length ? '第 ' + (i+1) + ' 帧' : '第 ' + (i+1) + ' 页'}`}>
          <div className="paper-content">
            {grouped(page.lines).map(group => {
              const {item, index} = group[0]
              if (!item) return renderLine(group[0])
              return item.ordered ? <ol className="paper-list" start={item.ordinal} key={index}>{group.map(renderLine)}</ol>
                : <ul className="paper-list" key={index}>{group.map(renderLine)}</ul>
            })}
            {!page.lines.length && actions && <button className="empty-paper" onClick={() => beginWriting(page)}>点击开始写作</button>}
          </div>
          <footer>{i + 1}</footer>
          {page.steps > 1 && actions && <div className="stepper"><IconButton icon={ChevronLeft} label="上一步" disabled={step <= 1} onClick={() => set(step - 1)}/>分步 {step} / {page.steps}<IconButton icon={ChevronRight} label="下一步" disabled={step >= page.steps} onClick={() => set(step + 1)}/></div>}
        </article>
      })}
    </div>
  </div>
}
