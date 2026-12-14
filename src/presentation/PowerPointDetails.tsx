import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { readPptxSource, type NativeSlide, type PptxSource } from '../io/pptx.ts'
import { child, children, descendants, type XmlNode } from '../io/pptx-parts.ts'
import { Dialog, IconButton } from '../ui.tsx'
import './powerpoint.css'

function nameOf(node: XmlNode) {
  const props = children(node).find(e => e.localName.startsWith('nv'))
  return child(props, 'cNvPr')?.getAttribute('name') || undefined
}

function ChartCache({ page }: { page: NativeSlide }) {
  const [index, select] = useState(0)
  const chart = page.charts[index]
  if (!chart) return null
  const { data, path } = chart
  const series = data?.series ?? []
  const count = Math.max(0, ...series.map(s => Math.max(s.categories.length, s.values.length)))
  const values = series.flatMap(s => s.values).filter((n): n is number => n != null)
  const max = Math.max(0, ...values.map(Math.abs)) || 1
  return <section>
    <div className="ppt-structure-heading"><h3>图表缓存</h3>
      <select aria-label="选择原稿图表" value={index} onChange={e => select(+e.target.value)}>
        {page.charts.map(({ data, node }, i) => <option key={i} value={i}>
          {i + 1} · {data?.title || nameOf(node) || data?.kind || '未命名图表'}
        </option>)}
      </select>
    </div>
    <p className="ppt-path">{data?.kind} {path ?? '未找到包内关系'}</p>
    {count && values.length ? <>
      <div className="ppt-cache" tabIndex={0}>
        <table aria-label="图表缓存数值"><thead><tr><th>类别</th>
          {series.map((s, i) => <th key={i}><span style={{ color: s.color }}>■</span> {s.name}</th>)}
        </tr></thead><tbody>
          {Array.from({ length: count }, (_, i) => <tr key={i}><th scope="row">{series[0].categories[i] || i + 1}</th>
            {series.map((s, k) => {
              const n = s.values[i]
              return <td key={k}>
                {n != null && <i aria-hidden style={{ width: `${Math.abs(n) / max * 100}%`, backgroundColor: s.color }} />}
                {s.categories[i] && s.categories[i] !== series[0].categories[i] && <small>{s.categories[i]} · </small>}{n ?? '—'}
              </td>
            })}
          </tr>)}
        </tbody></table>
      </div>
      <p>条长表示数值的绝对值。{data?.limited && '仅展示前 16 个系列和每个系列前 256 个数据点。'}缓存可能早于工作簿最近一次修改。</p>
    </> : <p>未找到可显示的缓存数值。未打开工作簿或访问外部数据源。</p>}
  </section>
}

const effectNames = new Map([['animEffect', '动画效果'], ['animMotion', '动作路径'], ['animRot', '旋转'],
  ['animScale', '缩放'], ['animClr', '颜色变化'], ['set', '设置属性'], ['anim', '属性动画']])

function Timing({ root }: { root: Element }) {
  const timing = child(root, 'timing'), transition = child(root, 'transition') ?? descendants(root, 'transition')[0]
  const effect = children(transition).find(e => !['sndAc', 'extLst'].includes(e.localName))
  const targets = descendants(timing, 'spTgt')
  const names = new Map(descendants(root, 'cNvPr').map(el => [el.getAttribute('id'), el.getAttribute('name')]))
  const advance = transition?.getAttribute('advTm')
  return <section>
    <h3>动画与切换</h3>
    <p>{transition ? `切换效果 ${effect?.localName || '默认'}${advance ? `，${advance} 毫秒后换页` : ''}` : '未指定切换效果'}
      {timing ? ` · ${targets.length} 条动画对象引用` : ' · 未指定动画时间线'}</p>
    {targets.length > 0 && <ul>{targets.slice(0, 60).map((target, i) => {
      const id = target.getAttribute('spid')
      const behavior = target.parentElement?.parentElement
      const animation = behavior?.parentElement
      const type = animation?.localName ?? ''
      const duration = child(behavior, 'cTn')?.getAttribute('dur')
      return <li key={i}><span>{names.get(id) || '未命名对象'} · #{id}</span>
        <small>{effectNames.get(type) || type} {animation?.getAttribute('filter')} {duration && /^\d+$/.test(duration) && `${duration} ms`}</small>
      </li>
    })}</ul>}
    {targets.length > 60 && <p>仅列出前 60 条引用。</p>}
  </section>
}

function PageDetails({ source, page }: { source: PptxSource; page: NativeSlide }) {
  const { parts } = source
  const paths = [['幻灯片', page.path], ['版式', page.layoutPath], ['母版', page.masterPath], ['主题', page.themePath], ['讲者备注', page.notesPath]]
  const groups = descendants(child(page.root, 'cSld', 'spTree'), 'grpSp')
  return <div className="ppt-structure-body">
    <ChartCache page={page} />
    <section><h3>原件关联</h3><dl>{paths.map(([kind, path]) => {
      const root = parts.root(path)
      const name = child(root, 'cSld')?.getAttribute('name') || root?.getAttribute('name')
      return <div key={kind}><dt>{kind}</dt><dd>{name && <b>{name} · </b>}{path || '未关联'}{path && !root && '（缺失）'}</dd></div>
    })}</dl></section>
    <Timing root={page.root} />
    <section><h3>原生组合 · {groups.length}</h3>
      {groups.length > 0 && <><ul>{groups.slice(0, 60).map((group, i) => {
        const members = children(group).filter(el => !['grpSpPr', 'nvGrpSpPr', 'extLst'].includes(el.localName))
        const parent = group.parentElement
        return <li key={i}><span>{parent?.localName === 'grpSp' && `${nameOf(parent) || '上级组合'} / `}{nameOf(group) || `组合 ${i + 1}`} · {members.length} 项</span>
          <small>{members.slice(0, 8).map(el => nameOf(el) || el.localName).join('、')}{members.length > 8 && '…'}</small></li>
      })}</ul><p>{groups.length > 60 && '仅列出前 60 个组合。'}可在画布上修改子对象文字、位置、大小和旋转角度。</p></>}
    </section>
  </div>
}

/** A read-only view of the package retained by the project. */
export function PowerPointDetails({ original, close, slideId }: { original: Uint8Array; close: () => void; slideId?: string }) {
  const [source, setSource] = useState<PptxSource>()
  const [error, showError] = useState('')
  const [index, select] = useState(0)
  useEffect(() => {
    let active = true
    setSource(undefined); showError('')
    readPptxSource(original).then(source => {
      if (!active) return
      select(Math.max(0, source.pages.findIndex(p => p.slide.id === slideId)))
      setSource(source)
    }).catch(error => { if (active) showError((error as Error).message) })
    return () => { active = false }
  }, [original, slideId])
  return <Dialog title="PowerPoint 原稿结构" wide close={close}>
    <div className="ppt-structure">
      {error ? <p role="alert" className="notice">{error}</p> : source ? <>
        <div className="ppt-structure-heading">
          <IconButton icon={ChevronLeft} label="上一张原稿" disabled={!index} onClick={() => select(index - 1)} />
          <select aria-label="选择原稿页" value={index} onChange={e => select(+e.target.value)}>
            {source.pages.map(({ slide, charts }, i) => <option key={slide.id} value={i}>
              第 {i + 1} / {source.pages.length} 页{charts.length ? ` · ${charts.length} 张图表` : ''}
            </option>)}
          </select>
          <IconButton icon={ChevronRight} label="下一张原稿" disabled={index === source.pages.length - 1} onClick={() => select(index + 1)} />
          <span>按原稿顺序只读查看</span>
        </div>
        <PageDetails key={index} source={source} page={source.pages[index]} />
        <p className="explanation">这里只读取原件中的结构和缓存，不执行宏、动画或外部链接。导出时若需重建，将列出可能丢失的内容。</p>
      </> : <p role="status">正在读取原稿…</p>}
    </div>
  </Dialog>
}
