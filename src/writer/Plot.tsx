import { useMemo } from 'react'

// A small, deliberately non-executing view of numeric PGFPlots line series.
// Unsupported environments keep their source panel instead of a made-up plot.
function readSeries(tex: string) {
  if (tex.length > 100_000 || !tex.includes('\\begin{axis}') || /\b(?:ybar|xbar|polaraxis|scatter|stacked|ycomb)\b/.test(tex)) return
  const series = []
  for (const m of tex.matchAll(/\\addplot\+?\s*(?:\[([^\]]*)\])?\s*coordinates\s*\{([^{}]+)\}\s*;\s*(?:\\addlegendentry\{([^{}]*)\})?/g)) {
    const points = [...m[2].matchAll(/\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)/g)].map(v => [+v[1], +v[2]])
    if (points.length < 2 || points.length > 200 || !points.flat().every(Number.isFinite)) return
    series.push({points, label: m[3] ?? `序列 ${series.length + 1}`, color: ['#158372', '#d77c47', '#5478be', '#8c699e'][series.length]})
  }
  if (!series.length || series.length > 4 || series.length !== tex.split('\\addplot').length - 1) return
  const points = series.flatMap(s => s.points)
  const xs = points.map(p => p[0]), ys = points.map(p => p[1])
  const minX = Math.min(...xs), maxX = Math.max(...xs)
  const minY = Number(tex.match(/\bymin\s*=\s*(-?[\d.]+)/)?.[1] ?? Math.floor(Math.min(...ys)))
  const maxY = Number(tex.match(/\bymax\s*=\s*(-?[\d.]+)/)?.[1] ?? Math.ceil(Math.max(...ys)))
  if (!(maxY > minY && maxX > minX) || Math.min(...ys) < minY || Math.max(...ys) > maxY) return
  const ticks = tex.match(/\bxtick\s*=\s*\{([\d,.\s-]+)\}/)?.[1].split(',').map(Number)
  const xTicks = ticks?.length && ticks.length < 14 && ticks.every(n => n >= minX && n <= maxX) ? ticks :
    Array.from({length: 6}, (_, i) => minX + (maxX - minX) * i / 5)
  return {series, minX, maxX, minY, maxY, xTicks,
    yLabel: tex.match(/\bylabel\s*=\s*\{([^{}]*)\}/)?.[1], xLabel: tex.match(/\bxlabel\s*=\s*\{([^{}]*)\}/)?.[1]}
}

export function Plot({tex, onOpen}: {tex: string; onOpen: () => void}) {
  const data = useMemo(() => readSeries(tex), [tex])
  if (!data) return <button className="raw-source" onClick={onOpen}>TikZ 图形 · 在源码中查看</button>
  const {minX, maxX, minY, maxY, series, xTicks, xLabel, yLabel} = data
  const x = (n: number) => 34 + (n - minX) / (maxX - minX) * 570
  const y = (n: number) => 202 - (n - minY) / (maxY - minY) * 157
  const time = xLabel === '时刻'
  return <button className="plot" onClick={onOpen} title="在源码中编辑图表数据">
    <div className="plot-info"><span>{yLabel}</span>{series.map((s, i) => <span key={i}><i style={{color: s.color}} />{s.label}</span>)}</div>
    <svg viewBox="0 30 624 207" role="img" aria-label={`${yLabel || ''}折线图：${series.map(s => s.label).join('、')}`}>
      {Array.from({length: 5}, (_, i) => minY + i * (maxY - minY) / 4).map(n => <g key={n}>
        <path d={`M34 ${y(n)} H604`} stroke="#dce3e4" strokeDasharray={n === minY ? undefined : '3 3'} />
        <text x="21" y={y(n) + 4} textAnchor="end">{+n.toFixed(2)}</text>
      </g>)}
      {xTicks.map((n, i) => <text key={i} x={x(n)} y="225" textAnchor="middle">{time ? `${String(n).padStart(2, '0')}:00` : +n.toFixed(2)}</text>)}
      {series.map(s => <g key={s.color} stroke={s.color} fill="white" strokeWidth="2.3">
        <polyline points={s.points.map(([a,b]) => `${x(a)},${y(b)}`).join(' ')} fill="none" strokeLinejoin="round" />
        {s.points.map(([a, b], i) => <circle key={i} cx={x(a)} cy={y(b)} r="3.1"><title>{`${s.label} · ${a}：${b}`}</title></circle>)}
      </g>)}
    </svg>
    {!time && xLabel}
  </button>
}
