import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react'
import { paginateWord, readWordLayout, type WordBlock, type WordLayout, type WordPage, type WordParagraph, type WordRun } from '../io/word-layout.ts'
import { IconButton } from '../ui.tsx'
import { renderFormula } from '../writer/formula.ts'
import type { WordFont } from './styles.ts'

function fontStyle(font: WordFont): CSSProperties {
  const families = [font.latin, font.eastAsia].filter(Boolean).map(name => `"${name}"`)
  const decoration = [font.underline && 'underline', font.strike && 'line-through'].filter(Boolean).join(' ')
  return {
    fontFamily: [...families, '"Times New Roman"', 'SimSun', 'serif'].join(', '),
    fontSize: font.size * (font.position ? 0.7 : 1), fontWeight: font.bold ? 700 : 400,
    fontStyle: font.italic ? 'italic' : 'normal', color: font.color ?? '#000', backgroundColor: font.fill,
    verticalAlign: font.position, textDecoration: decoration || undefined, letterSpacing: font.tracking,
  }
}

function Run({run}: {run: WordRun}) {
  switch (run.kind) {
    case 'text': return <span style={fontStyle(run.font)}>{run.text}</span>
    case 'note': return <span style={{background: '#faf6ef', color: '#815128', padding: '0 .35em'}}>{run.text}</span>
    case 'image': return <img src={run.src} alt={run.alt} draggable={false} width={run.width} height={run.height}
      style={{maxWidth: '100%', verticalAlign: 'bottom', objectFit: 'contain'}}/>
    case 'math': {
      // Only KaTeX output from the restricted OMML converter enters this sink. No Word markup.
      const html = renderFormula(run.tex, !run.display)
      return html ? <span dangerouslySetInnerHTML={{__html: html}}/> : <code title="公式排版失败，显示 LaTeX">{run.tex}</code>
    }
  }
}

const renderRuns = (runs: WordRun[]) => runs.map((run, i) => <Run run={run} key={i}/>)

function TextLine({p}: {p: WordParagraph}) {
  const tab = (run: WordRun) => run.kind === 'text' && run.text === '\t'
  if (!p.tabs?.length || !p.runs.some(tab)) return renderRuns(p.runs)
  const groups: WordRun[][] = [[]]
  for (const run of p.runs) {
    if (tab(run) && groups.length <= p.tabs.length) groups.push([])
    else groups.at(-1)!.push(run)
  }
  return <span style={{display: 'grid', gridTemplateColumns: '100%'}}>{groups.map((group, i) => {
    const stop = p.tabs![i - 1]
    const offset = stop?.align === 'right' ? -100 : stop?.align === 'center' ? -50 : 0
    return <span key={i} style={{gridArea: '1 / 1', alignSelf: 'center', justifySelf: 'start', position: 'relative',
      left: stop && stop.position - p.left, transform: `translateX(${offset}%)`}}>{renderRuns(group)}</span>
  })}</span>
}

function Blocks({blocks}: {blocks: WordBlock[]}) {
  return blocks.map((b, i) => {
    if (b.kind === 'break') return <br key={i}/>
    if (b.kind === 'paragraph') {
      const prev = blocks[i - 1]
      // Adjacent paragraphs share the larger spacing. Keep padding inside the measured box.
      const before = Math.max(0, b.before - (prev?.kind === 'paragraph' ? prev.after : 0))
      return <div key={i} style={{paddingTop: before, paddingBottom: b.after}}>
        <p style={{...fontStyle(b.font), textDecoration: 'none', backgroundColor: b.fill, whiteSpace: 'pre-wrap', tabSize: 6,
          textAlign: b.align, textIndent: b.firstLine, lineHeight: b.lineHeight, margin: 0, marginLeft: b.left, marginRight: b.right}}>
          {b.marker && <span style={{display: 'inline-block', textIndent: 0, minWidth: Math.max(-b.firstLine, b.font.size * 1.5)}}>{b.marker}</span>}
          {b.runs.length ? <TextLine p={b}/> : <br/>}
        </p>
      </div>
    }
    const total = b.grid.reduce((a, n) => a + n, 0)
    return <table key={i} style={{borderCollapse: 'collapse', tableLayout: 'fixed', maxWidth: '100%', width: b.width ?? (total || '100%'),
      marginLeft: b.align === 'center' || b.align === 'right' ? 'auto' : 0, marginRight: b.align === 'center' ? 'auto' : 0}}>
      {total > 0 && <colgroup>{b.grid.map((width, j) => <col key={j} style={{width: `${100 * width / total}%`}}/>)}</colgroup>}
      <tbody>{b.rows.map((row, j) => <tr key={j} style={{height: row.height || undefined}}>
        {row.before > 0 && <td colSpan={row.before}/>}
        {row.cells.map((cell, k) => <td key={k} colSpan={cell.colSpan} rowSpan={cell.rowSpan} style={{
          border: b.border ?? '1px solid #c7ccd0', backgroundColor: cell.fill, padding: '0 7px', verticalAlign: cell.vertical,
        }}><Blocks blocks={cell.blocks}/></td>)}
      </tr>)}</tbody>
    </table>
  })
}

function Sheet({page, index, scale}: {page: WordPage; index: number; scale: number}) {
  const {width, height, margins: m} = page.section
  return <article className="word-page" aria-label={`预览第 ${index + 1} 页`} style={{
    zoom: scale, margin: '0 auto', width, minHeight: height, boxSizing: 'border-box', background: '#fff', color: '#000',
    boxShadow: '0 1px 6px #1c32371f, 0 0 0 1px #dce1e3', overflowWrap: 'anywhere', display: 'flex', flexDirection: 'column',
    padding: `${Math.min(m.header, m.top)}px ${m.right}px ${Math.min(m.footer, m.bottom)}px ${m.left}px`,
  }}>
    <header style={{minHeight: Math.max(0, m.top - m.header)}}><Blocks blocks={page.header}/></header>
    <div data-word-body="" style={{flex: '1 0 auto'}}><Blocks blocks={page.blocks}/></div>
    <footer style={{minHeight: Math.max(0, m.bottom - m.footer), display: 'flex', flexDirection: 'column', justifyContent: 'end'}}>
      <Blocks blocks={page.footer}/>
    </footer>
  </article>
}

function Preview({layout}: {layout: WordLayout}) {
  const measure = useRef<HTMLDivElement>(null), stage = useRef<HTMLDivElement>(null)
  const [measured, setMeasured] = useState<{layout: WordLayout; pages: WordPage[]}>()
  const [width, setWidth] = useState(360), [zoom, setZoom] = useState(0), [index, select] = useState(0)
  const initial = useMemo(() => paginateWord(layout), [layout])
  const ready = measured?.layout === layout
  const pages = ready ? measured.pages : initial
  const current = ready ? Math.min(index, pages.length - 1) : 0
  const page = pages[current]
  const scale = zoom || Math.min(1, Math.max(0.05, (width - 24) / page.section.width))
  useLayoutEffect(() => {
    const element = stage.current!
    const update = () => setWidth(element.clientWidth)
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const heights = new Map<WordBlock, number>()
    Array.from(measure.current!.children).forEach((group, i) => {
      Array.from(group.children).forEach((el, j) => heights.set(layout.sections[i].blocks[j], el.getBoundingClientRect().height))
    })
    setMeasured({layout, pages: paginateWord(layout, heights)})
    select(0)
  }, [layout])
  useLayoutEffect(() => {
    stage.current!.scrollTop = 0
    stage.current!.scrollLeft = 0
  }, [current, layout])
  return <div className="word-preview" style={{marginTop: 8, minWidth: 0}}>
    <p style={{fontSize: 12, color: 'var(--muted)', lineHeight: 1.65}}>只读近似排版 · 长段落和表格可能延长页面。</p>
    {!!layout.warnings.length && <details style={{fontSize: 12, lineHeight: 1.6, color: '#815128', marginTop: 4}}>
      <summary style={{cursor: 'pointer'}}>预览说明（{layout.warnings.length}）</summary>
      {layout.warnings.map(text => <p key={text}>{text}</p>)}
    </details>}
    <div role="group" aria-label="原件翻页与缩放" style={{display: 'flex', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap',
      gap: 2, margin: '6px auto', fontVariantNumeric: 'tabular-nums', fontSize: 12, userSelect: 'none'}}>
      <IconButton icon={ChevronLeft} label="原件上一页" disabled={!current} onClick={() => select(current - 1)}/>
      <span aria-live="polite">{current + 1} / {pages.length}</span>
      <IconButton icon={ChevronRight} label="原件下一页" disabled={current === pages.length - 1} onClick={() => select(current + 1)}/>
      <IconButton icon={Minus} label="缩小原件" disabled={scale <= 0.1} onClick={() => setZoom(Math.max(0.1, scale - 0.15))}/>
      <button type="button" className="subtle-link" aria-label="适应宽度" title="适应宽度" onClick={() => setZoom(0)}>
        {zoom ? `${Math.round(scale * 100)}%` : '适宽'}
      </button>
      <IconButton icon={Plus} label="放大原件" disabled={scale >= 2} onClick={() => setZoom(Math.min(2, scale + 0.15))}/>
    </div>
    <div ref={stage} tabIndex={0} role="region" aria-label="Word 原件预览" style={{overflow: 'auto', background: 'var(--desk)',
      padding: 10, maxHeight: 'max(240px, calc(100dvh - 310px))', userSelect: 'text', scrollbarGutter: 'stable'}}>
      <Sheet page={page} index={current} scale={scale}/>
    </div>
    {!ready && <div ref={measure} aria-hidden="true" style={{position: 'absolute', width: 0, height: 0, overflow: 'hidden',
      visibility: 'hidden', overflowWrap: 'anywhere'}}>
      {layout.sections.map((s, i) => <div key={i} style={{width: s.width - s.margins.left - s.margins.right}}>
        {!s.blocks.some(b => b.kind === 'break' && b.source === 'rendered') && <Blocks blocks={s.blocks}/>}
      </div>)}
    </div>}
  </div>
}

export function WordPreview({data}: {data: Uint8Array}) {
  const result = useMemo(() => {
    try {return readWordLayout(data)}
    catch (error) {return error instanceof Error ? error.message : '无法读取 Word 原件。'}
  }, [data])
  return typeof result === 'string' ? <p className="notice" role="alert">{result}</p> : <Preview layout={result}/>
}
