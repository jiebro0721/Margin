import type { SlideElement } from '../core/model.ts'
import type { box } from './pptx-geometry.ts'
import { child, children, descendants, number, type XmlNode } from './pptx-parts.ts'

const kinds = new Map([
  ['barChart', '柱形图'], ['bar3DChart', '三维柱形图'], ['lineChart', '折线图'], ['line3DChart', '三维折线图'],
  ['areaChart', '面积图'], ['area3DChart', '三维面积图'], ['pieChart', '饼图'], ['pie3DChart', '三维饼图'],
  ['doughnutChart', '圆环图'], ['scatterChart', '散点图'], ['radarChart', '雷达图'], ['bubbleChart', '气泡图'],
])
const palette = ['#286B95', '#E17E3B', '#278878', '#915F9F', '#C54456', '#879636']
const maxPoints = 256, maxSeries = 16

export interface ChartSeries {
  name: string
  color: string
  categories: string[]
  values: (number | undefined)[]
}

export interface ChartData {
  kind: string
  title: string
  series: ChartSeries[]
  limited: boolean
}

// Read the values actually cached in DrawingML. Never follow c:externalData, open
// workbooks, evaluate c:f, or allocate arrays from untrusted c:ptCount values.
export function chartData(root: XmlNode): ChartData | undefined {
  const chart = child(root, 'chart'), plot = child(chart, 'plotArea')
  if (!plot) return
  let limited = false
  function points(container: XmlNode) {
    const levels = child(container, 'multiLvlStrRef', 'multiLvlStrCache')
    const cache = child(container, 'numRef', 'numCache') ?? child(container, 'strRef', 'strCache') ??
      child(container, 'numLit') ?? child(container, 'strLit') ?? child(levels, 'lvl')
    const data: string[] = []
    if (!cache) return data
    if (number(child(levels ?? cache, 'ptCount'), 'val') > maxPoints) limited = true
    for (const pt of children(cache, 'pt')) {
      const idx = number(pt, 'idx', -1)
      if (!Number.isInteger(idx) || idx < 0 || idx >= maxPoints) { limited = true; continue }
      data[idx] = (child(pt, 'v')?.textContent ?? '').slice(0, 128)
    }
    return data
  }
  const tx = child(chart, 'title', 'tx')
  const title = (descendants(child(tx, 'rich'), 't').map(t => t.textContent).join('') || points(tx)[0] || '').slice(0, 256)
  const series: ChartSeries[] = [], labels = new Set<string>()
  for (const group of children(plot)) {
    const kind = kinds.get(group.localName)
    if (!kind) continue
    labels.add(child(group, 'barDir')?.getAttribute('val') === 'bar' ? '条形图' : kind)
    for (const row of children(group, 'ser')) {
      if (series.length >= maxSeries) { limited = true; break }
      const name = child(row, 'tx', 'v')?.textContent || points(child(row, 'tx'))[0] || `系列 ${series.length + 1}`
      const color = child(row, 'spPr', 'solidFill', 'srgbClr')?.getAttribute('val') ?? ''
      const categories = points(child(row, 'cat') ?? child(row, 'xVal'))
      const values = points(child(row, 'val') ?? child(row, 'yVal')).map(value => {
        const n = Number(value)
        return value.trim() && Number.isFinite(n) && Math.abs(n) < 1e100 ? n : undefined
      })
      series.push({ name: name.slice(0, 128), categories, values,
        color: /^[\da-f]{6}$/i.test(color) ? `#${color}` : palette[series.length % palette.length] })
    }
  }
  return { title, kind: [...labels].join(' / ') || '图表', series, limited }
}

type Bounds = NonNullable<ReturnType<typeof box>>

// Keep the slide renderer and project format free of arbitrary SVG or HTML.
// A small locked vector preview also works when printing and in the slideshow.
export function chartPreview(chart: ChartData, bounds: Bounds): SlideElement[] {
  const { width: w, height: h, rotation } = bounds
  const items: SlideElement[] = []
  const angle = rotation * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle)
  function add(type: SlideElement['type'], x: number, y: number, width: number, height: number, style: Partial<SlideElement>) {
    const dx = x + width / 2 - w / 2, dy = y + height / 2 - h / 2
    const left = bounds.x + (w - width) / 2 + dx * cos - dy * sin
    const top = bounds.y + (h - height) / 2 + dx * sin + dy * cos
    items.push({ id: '', type, x: left, y: top, width, height, locked: true, rotation, ...style })
  }
  const unit = Math.min(w / 420, h / 260)
  const series = chart.series.slice(0, 4)
  const count = Math.min(12, Math.max(0, ...series.map(s => s.values.length)))
  const values = series.flatMap(s => s.values.slice(0, count)).filter((v): v is number => v != null)
  const low = Math.min(0, ...values), high = Math.max(0, ...values)
  const left = .12 * w, right = .97 * w, top = h * .18, bottom = h * .78
  const dx = (right - left) / (count || 1)
  const y = (v: number) => top + (high - v) / (high - low || 1) * (bottom - top)
  const text = (label: string, size: number, color = '#304156'): Partial<SlideElement> =>
    ({ text: label, align: 'center', fontSize: size * unit, color })
  add('rect', 0, 0, w, h, { fill: '#FFFFFF' })
  add('text', 0, 0, w, .16 * h, { ...text((chart.title || chart.kind).slice(0, 30), 16), bold: true })
  if (!values.length) {
    add('text', 0, h * .4, w, .2 * h, text('原图表无可用缓存数据', 13))
    return items
  }
  for (const tick of new Set([low, high, 0])) {
    add('line', left, y(tick), right - left, 0, { stroke: tick ? '#E2E7ED' : '#8C9BA8', strokeWidth: unit })
    add('text', 0, y(tick) - 9 * unit, left, 18 * unit, text(String(+tick.toPrecision(4)), 10))
  }
  for (let i = 0; i < count; i++) {
    const label = series[0].categories[i] || String(i + 1)
    add('text', left + dx * i, bottom, dx, .1 * h, text(label.slice(0, Math.max(2, Math.floor(dx / (12 * unit)))), 11))
  }
  series.forEach((s, k) => {
    const width = dx * .74 / series.length
    add('text', w * k / series.length, .89 * h, w / series.length, .1 * h, text(`■ ${s.name.slice(0, 12)}`, 11, s.color))
    s.values.slice(0, count).forEach((v, i) => {
      if (v == null) return
      const x = left + dx * (i + .5)
      if (chart.kind === '折线图' || chart.kind === '面积图') {
        const last = s.values[i - 1]
        if (last != null) {
          const dy = y(v) - y(last), length = Math.hypot(dx, dy)
          add('line', x - (length + dx) / 2, y(v) - dy / 2, length, 0,
            { stroke: s.color, strokeWidth: 2 * unit, rotation: rotation + Math.atan2(dy, dx) * 180 / Math.PI })
        }
        add('ellipse', x - 3 * unit, y(v) - 3 * unit, 6 * unit, 6 * unit, { fill: s.color })
      } else if (v !== 0) {
        add('rect', left + (i + .13) * dx + k * width, Math.min(y(v), y(0)), width * .93, Math.abs(y(v) - y(0)), { fill: s.color })
      }
    })
  })
  return items.every(el => [el.x, el.y, el.width, el.height].every(n => Math.abs(n) <= 1e6)) ? items : []
}
