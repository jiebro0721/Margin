import type { Deck, ImportResult, Slide, SlideElement, TexBlock } from './model.ts'
import { plainTex, tokenize } from './tex-text.ts'

export interface Frame { title: string; start: number; end: number; steps: number }
interface Page { title: string; blocks: TexBlock[]; cover?: boolean }
interface Run { text: string; kind: TexBlock['kind']; note?: string }

const paper = '#F8F9F4'
const ink = '#103E37'
const jade = '#107364'
const mint = '#B7E9D0'
const gold = '#ECAD64'

function pagesFor(blocks: TexBlock[], frames: Frame[], warnings: Set<string>): Page[] {
  const title = plainTex(blocks.find(b => b.kind === 'title')?.text ?? '')
  const byline = blocks.filter(b => b.kind === 'author' || b.kind === 'date')
  if (frames.length) {
    if (frames.some(frame => frame.steps > 1)) {
      warnings.add('同一帧的分步内容已合并，不含动画；互斥内容可能同时显示。')
    }
    let i = 0
    const pages = frames.map(frame => {
      const body: TexBlock[] = []
      while (i < blocks.length && blocks[i].start < frame.end) {
        const block = blocks[i++]
        if (block.start >= frame.start) {
          if (block.kind !== 'frame' && !/^\\(?:titlepage|maketitle)$/.test(block.text)) body.push(block)
        } else if (!['title', 'author', 'date', 'section', 'subsection', 'subsubsection'].includes(block.kind)) {
          warnings.add('只转换了可识别的逻辑帧，请核对帧外内容和自动生成页。')
        }
      }
      const cover = !body.length && frame.title === title
      return { title: frame.title, blocks: cover ? byline : body, cover }
    })
    if (i < blocks.length) warnings.add('只转换了可识别的逻辑帧，请核对帧外内容和自动生成页。')
    return pages
  }

  const pages: Page[] = []
  if (title || byline.length) pages.push({ title: title || '未命名文稿', blocks: byline, cover: true })
  let page: Page | undefined
  for (const b of blocks) {
    if (['title', 'author', 'date'].includes(b.kind)) continue
    const heading = b.kind === 'section' || b.kind === 'frame'
    if (!page || heading) {
      page = { title: heading ? plainTex(b.text) : b.kind === 'abstract' ? '摘要' : '正文', blocks: [] }
      pages.push(page)
    }
    if (!heading) page.blocks.push(b)
  }
  if (!pages.length) {
    warnings.add('未找到可转换的正文，已建立空白标题页。')
    pages.push({ title: '未命名演示', blocks: [], cover: true })
  }
  return pages
}

function runFor({ text, kind }: TexBlock, warnings: Set<string>): Run {
  if (kind === 'raw') {
    const env = /^\\begin\s*\{([^}]+)\}/.exec(text)?.[1]
    if (env || /^\\includegraphics/.test(text)) {
      // Preserve the source for review, not the private TeX comments surrounding it.
      const note = tokenize(text).filter(t => !t.value.startsWith('%')).map(t => text.slice(t.start, t.end)).join('')
      const label = env === 'tikzpicture' ? 'TikZ 图形' : env?.startsWith('tabular') ? '表格' : env || '图片'
      warnings.add('复杂环境和图片未渲染，已将相应源码放入演讲者备注，请在分享前核对。')
      return { kind, text: `${label}  ·  源码见备注`, note }
    }
    warnings.add('自定义命令未展开，无法对应的内容以源码文字保留。')
  }
  if (kind === 'equation' || /(?<!\\)\$|\\\(/.test(text)) warnings.add('数学公式转为可编辑文本，不保留公式排版。')
  return { kind, text: kind === 'equation' ? text : plainTex(text) }
}

/** Estimate lines in canvas pixels without a DOM. Split at code-point boundaries; never truncate. */
function* fit(text: string, width: number, font: number, rows: number) {
  let used = 0
  let line = 1
  let start = 0
  let at = 0
  for (const char of text) {
    const advance = font * (/^[\x20-\x7e]$/.test(char) ? 0.68 : 1.08)
    if (char === '\n' || used + advance > width) {
      if (line === rows) {
        yield { text: text.slice(start, at), height: Math.ceil(line * font * 1.5) }
        start = at
        line = char === '\n' ? 1 : 0
      }
      used = 0
      line++
    }
    if (char !== '\n') used += advance
    at += char.length
  }
  if (at > start) yield { text: text.slice(start), height: Math.ceil(line * font * 1.5) }
}

function shape(slide: Slide, type: SlideElement['type'], x: number, y: number, width: number, height: number,
  options: Partial<SlideElement>) {
  slide.elements.push({ id: crypto.randomUUID(), type, x, y, width, height, ...options })
}

function copy(slide: Slide, text: string, x: number, y: number, width: number, height: number,
  fontSize: number, color: string, bold = false) {
  shape(slide, 'text', x, y, width, height, { text, color, fontSize, fontFamily: 'Microsoft YaHei', bold })
}

/** Build fresh native objects only. There is deliberately no link back to the source project. */
export function buildDeck(blocks: TexBlock[], frames: Frame[]): ImportResult<Deck> {
  const slides: Slide[] = []
  const warnings = new Set(['已按文稿结构重新排版为独立演示，不沿用原主题或同步修改。'])
  const pages = pagesFor(blocks, frames, warnings)
  for (const page of pages) {
    const runs = page.blocks.map(b => runFor(b, warnings)).filter(r => r.text)
    const cover = !!page.cover
    const titleWidth = cover ? 776 : 1090
    let size = cover ? 68 : 50
    let heading = page.title
    while (size > 34 && fit(heading, titleWidth, size, 2).next().value?.text !== heading) size -= 4
    if (heading && fit(heading, titleWidth, size, 2).next().value?.text !== heading) {
      runs.unshift({ kind: 'subsection', text: heading })
      heading = '正文'
      warnings.add('超长标题已移到正文区域以避免截断。')
    }
    let y = 0
    function begin(continued: boolean) {
      if (slides.length >= 3000) throw new Error('演示超过 3000 页，请分段转换。')
      const dark = cover || slides.length === 0
      const slide: Slide = { id: crypto.randomUUID(), background: dark ? ink : paper, elements: [] }
      slides.push(slide)
      const color = dark ? paper : ink
      const accent = dark ? mint : jade
      const titleY = cover ? 170 : 62
      shape(slide, 'rect', 90, titleY - 22, 55, 6, { fill: dark ? gold : jade })
      copy(slide, heading, 88, titleY, titleWidth, size * 3, size, color, true)
      if (cover) {
        shape(slide, 'ellipse', 913, 190, 264, 264, { fill: jade })
        shape(slide, 'ellipse', 966, 190, 211, 211, { fill: ink })
        shape(slide, 'ellipse', 1023, 247, 97, 97, { fill: gold })
      }
      shape(slide, 'rect', 90, 661, 1010, 1, { fill: dark ? '#447066' : '#C7D8CC' })
      copy(slide, String(slides.length).padStart(2, '0'), 1120, 645, 95, 32, 19, accent, true)
      y = cover ? 405 : 232
      if (continued) warnings.add('较长内容已拆为续页，请核对分页和文字换行。')
      return slide
    }

    let slide = begin(false)
    for (const run of runs) {
      const sub = run.kind === 'subsection' || run.kind === 'subsubsection'
      const small = run.kind === 'caption' || run.kind === 'date' || !!run.note
      const font = small ? 23 : sub ? 32 : 29
      const x = run.kind === 'item' ? 130 : 90
      const width = (cover ? 865 : 1180) - x
      for (const chunk of fit(run.text, width, font, cover ? 4 : 8)) {
        if (y + chunk.height > 633) slide = begin(true)
        const accent = slide.background === ink ? mint : jade
        const color = sub || small || cover ? accent : slide.background === ink ? paper : ink
        if (run.kind === 'item') shape(slide, 'ellipse', 92, y + 15, 12, 12, { fill: accent })
        copy(slide, chunk.text, x, y, width, chunk.height, font, color, sub)
        if (run.note) slide.notes = [slide.notes, run.note].filter(Boolean).join('\n\n')
        y += chunk.height + (sub ? 10 : 24)
      }
    }
  }
  return { content: { kind: 'deck', width: 1280, height: 720, slides }, warnings: [...warnings] }
}
