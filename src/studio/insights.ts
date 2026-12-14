import { sampleProject } from '../core/examples.ts'
import type { Deck, Slide, SlideElement } from '../core/model.ts'
import { located, newProject, textAnchor, type Project } from '../core/project.ts'
import { parseTex, plainTex } from '../core/tex.ts'
import { bounds } from '../deck/geometry.ts'
import { emptyData, type WorkData } from './store.ts'

export function manuscriptOutline(source: string, excerpts = true) {
  const sections = [{start: 0, title: '开篇', excerpt: ''}]
  for (const block of parseTex(source)) {
    if (block.kind === 'section' || block.kind === 'frame') {
      sections.push({start: block.start, title: `${sections.length} · ${plainTex(block.text) || '未命名'}`, excerpt: ''})
    } else if (excerpts && (block.kind === 'abstract' || block.kind === 'paragraph' || block.kind === 'item')) {
      const section = sections.at(-1)!
      if (section.excerpt.length < 280) section.excerpt += plainTex(block.text).slice(0, 280 - section.excerpt.length) + ' '
    }
  }
  return sections
}

export function threadLocations(project: Project) {
  const {content} = project
  // A thread-only recipe receives location labels and the actual quote, never surrounding prose.
  const chapters = content.kind === 'manuscript' && project.comments.length ? manuscriptOutline(content.source, false) : []
  return project.comments.map(({id, anchor, text, resolved}) => {
    let group = '待定位', quote = ''
    if (located(content, anchor)) {
      if (anchor.type === 'text') {
        group = anchor.path ?? chapters.findLast(section => section.start <= anchor.from)?.title ?? group
        quote = anchor.quote
      } else if (content.kind === 'deck') {
        group = `第 ${1 + content.slides.findIndex(slide => slide.id === anchor.slideId)} 页`
        quote = anchor.ids.length ? `关联 ${anchor.ids.length} 个对象` : '整页批注'
      }
    }
    return {id, text, resolved, group, quote}
  })
}

export function progress(threads: ReturnType<typeof threadLocations>, data: WorkData) {
  const state = new Map(data.threads.map(row => [row.id, row]))
  const groups = new Map<string, {title: string; total: number; pending: number}>()
  const rows = threads.map(row => {
    const local = state.get(row.id), done = local?.done ?? row.resolved
    const group = groups.get(row.group) ?? {title: row.group, total: 0, pending: 0}
    group.total++
    if (!done) group.pending++
    groups.set(row.group, group)
    return {...row, done, owner: local?.owner ?? ''}
  })
  return {groups: [...groups.values()], rows, pending: rows.filter(row => !row.done).length}
}

export function budget(deck: Deck, data: WorkData, minutes: number) {
  const seconds = new Map(data.timings.map(item => [item.id, item.seconds]))
  let total = 0, missing = 0
  for (const slide of deck.slides) {
    const value = seconds.get(slide.id)
    if (value === undefined) missing++
    else total += value
  }
  return {seconds, total, missing, over: Math.max(0, total - minutes * 60)}
}

export const slideTitle = (slide: Slide) => slide.elements.find(el => el.text?.trim())?.text?.trim().slice(0, 64) || '无标题'

// Estimate line wrapping locally. Fonts, fallback and PowerPoint's layout may differ.
function mightOverflow(el: SlideElement) {
  if (!el.text?.trim()) return false
  const size = el.fontSize ?? 24
  let lines = 0
  for (const line of el.text.split(/\r?\n/)) {
    let em = 0
    for (const char of line) em += char.charCodeAt(0) < 128 ? .55 : 1
    lines += Math.max(1, Math.ceil(em * size / Math.max(1, el.width)))
  }
  return size * 1.2 * lines > el.height
}

export function checkSlides(deck: Deck) {
  return deck.slides.map((slide, index) => {
    const out = slide.elements.filter(el => {
      const box = bounds(el)
      return box.x < -.01 || box.y < -.01 || box.x + box.width > deck.width + .01 || box.y + box.height > deck.height + .01
    }).length
    return {index, id: slide.id, title: slideTitle(slide), out, overflow: slide.elements.filter(mightOverflow), notes: !!slide.notes?.trim()}
  })
}

function demoDeck() {
  const titles = ['步行街的两种温度', '正午观察', '下一步研究']
  const excerpts = ['城市气候观察小组', '路面材料、树冠与遮阴时间如何影响热环境？', '扩大样本，比较不同季节。']
  const slides: Slide[] = titles.map((title, index) => ({id: `demo-${index}`, background: '#eff6f1',
    notes: index ? '指向对应的观测点。' : '', elements: [
      {id: 'accent', type: 'ellipse', x: 710, y: 64, width: 160, height: 160, fill: '#e1ae60'},
      {id: 'label', type: 'text', x: 55, y: 180, width: 610, height: 95, color: '#145c4a', fontSize: 55, bold: true, text: title},
      {id: 'body', type: 'text', x: 55, y: 290, width: index === 1 ? 240 : 660, height: 48, color: '#526b61', fontSize: 28, text: excerpts[index]},
    ]}))
  const project = newProject('街道上的微气候', {kind: 'deck', width: 960, height: 540, slides})
  project.comments.push({id: 'demo-comment', created: 0, anchor: {type: 'slide', slideId: slides[1].id, ids: ['body']},
    text: '第二页的说明文字可能被裁掉。', resolved: false, replies: []})
  return project
}

export function sample(deck: boolean) {
  const project = deck ? demoDeck() : sampleProject()
  const data = emptyData()
  if (project.content.kind === 'deck') {
    data.timings = project.content.slides.map((slide, index) => ({id: slide.id, seconds: [90, 360, 180][index]}))
  } else {
    const {source} = project.content, pos = source.indexOf('单日、单组观测')
    project.comments.push({id: 'demo-limit', created: 0, anchor: textAnchor(source, pos, pos + 7),
      text: '已补充单日观测的外推限制。', resolved: true, replies: []})
  }
  data.records.push({kind: 'checklist', id: 'task', text: '复核图表标题与单位', source: '', owner: '李明', done: false},
    {kind: 'evidence', id: 'source', text: '核对观测范围', source: '样稿 · 观测点设置', owner: '方晓', done: false})
  return {project, data}
}
