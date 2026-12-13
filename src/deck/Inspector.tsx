import { useState, type MouseEvent } from 'react'
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical,
  AlignHorizontalSpaceBetween, AlignStartHorizontal, AlignStartVertical, AlignVerticalSpaceBetween,
  Ban, Bold, ChevronDown, ChevronsDown, ChevronsUp, ChevronUp, Circle, Image, ImagePlus, Italic,
  Layers, LockKeyhole, LockKeyholeOpen, Minus, RectangleHorizontal, RotateCw, SlidersHorizontal,
  TextAlignCenter, TextAlignEnd, TextAlignStart, TriangleAlert, Type, type LucideIcon,
} from 'lucide-react'
import type { Deck, Slide, SlideElement } from '../core/model.ts'
import { align, reorder, replaceItems, type Alignment, type Order } from './geometry.ts'
import { canEditText } from './SlideView.tsx'

export const objectKinds: Record<SlideElement['type'], [string, LucideIcon]> = {
  text: ['文本框', Type], rect: ['矩形', RectangleHorizontal], ellipse: ['椭圆', Circle],
  line: ['直线', Minus], image: ['图片', Image],
}

interface ToolProps {
  icon: LucideIcon; label: string; onClick: () => void; text?: string; hint?: string
  pressed?: boolean; disabled?: boolean; className?: string
}

export function Tool({ icon: Icon, label, text, onClick, pressed, disabled, hint, className = '' }: ToolProps) {
  return <button type="button" className={`mdk-tool ${className}`} title={hint ? `${label} · ${hint}` : label}
    aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
    <Icon aria-hidden size={16} />{text && <span>{text}</span>}
  </button>
}

function NumberField({ label, prefix, value, min = -100000, max = 100000, apply }: {
  label: string; prefix?: string; value: number; min?: number; max?: number; apply: (n: number) => void
}) {
  const [draft, setDraft] = useState<string>()
  return <label className="mdk-field" title={label}>{prefix && <span>{prefix}</span>}
    <input aria-label={label} type="number" step="any" min={min} max={max}
      value={draft ?? +value.toFixed(2)} onFocus={e => e.currentTarget.select()}
      onChange={e => setDraft(e.currentTarget.value)}
      onKeyDown={e => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') { e.stopPropagation(); setDraft(undefined); e.currentTarget.value = String(value); e.currentTarget.blur() }
      }}
      onBlur={e => {
        const next = e.currentTarget.valueAsNumber
        if (draft != null && Number.isFinite(next) && next !== value) apply(Math.min(max, Math.max(min, next)))
        setDraft(undefined)
      }} />
  </label>
}

function Paint({ label, value, set, clear }: { label: string; value?: string; set: (v: string) => void; clear?: () => void }) {
  const [draft, setDraft] = useState<string>()
  const hex = value && value !== 'transparent' ? value.slice(1) : ''
  const rgb = hex.length === 3 ? [...hex].map(c => c + c).join('') : hex.slice(0, 6)
  return <div className="mdk-paint">
    <span>{label}</span>
    <div className="mdk-field">
      <label className="mdk-swatch" title={`选择${label}`} style={{ backgroundColor: value }}>
        <input type="color" aria-label={label} value={rgb ? `#${rgb}` : '#136e5b'} onChange={e => set(e.currentTarget.value)} />
      </label>
      <input className="mdk-hex" aria-label={`${label}色值`} placeholder="无" value={draft ?? hex.toUpperCase()}
        maxLength={7} onFocus={e => e.currentTarget.select()} onChange={e => setDraft(e.currentTarget.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') { e.stopPropagation(); setDraft(undefined); e.currentTarget.value = ''; e.currentTarget.blur() }
        }}
        onBlur={e => {
          const hex = e.currentTarget.value.trim().replace(/^#/, '')
          if (draft != null && /^[0-9a-f]{6}$/i.test(hex)) set(`#${hex}`)
          setDraft(undefined)
        }} />
    </div>
    {clear && <Tool label={`清除${label}`} icon={Ban} onClick={clear} disabled={!value} />}
  </div>
}

const alignments: [Alignment, string, LucideIcon][] = [
  ['left', '左侧对齐', AlignStartVertical], ['center', '水平居中', AlignCenterVertical],
  ['right', '右侧对齐', AlignEndVertical], ['horizontal', '水平等距', AlignHorizontalSpaceBetween],
  ['top', '顶端对齐', AlignStartHorizontal], ['middle', '垂直居中', AlignCenterHorizontal],
  ['bottom', '底端对齐', AlignEndHorizontal], ['vertical', '垂直等距', AlignVerticalSpaceBetween],
]
const ordering: [Order, string, LucideIcon][] = [
  ['front', '置于顶层', ChevronsUp], ['up', '上移一层', ChevronUp],
  ['down', '下移一层', ChevronDown], ['back', '置于底层', ChevronsDown],
]
const fonts = ['Microsoft YaHei', 'SimSun', 'SimHei', 'KaiTi', 'Arial', 'Georgia', 'Times New Roman', 'Consolas']
const fontNames: Record<string, string> = { 'Microsoft YaHei': '微软雅黑', SimSun: '宋体', SimHei: '黑体', KaiTi: '楷体' }

function ObjectFields({ el, patch, replaceImage, overflow }: {
  el: SlideElement; patch: (values: Partial<SlideElement>, label: string) => void; replaceImage: () => void; overflow: number
}) {
  const editable = canEditText(el)
  const font = el.fontFamily || 'Arial'
  const line = el.type === 'line'
  return <>
    <section>
      <h4>位置与大小</h4>
      <div className="mdk-fields">
        <NumberField label="水平位置" prefix="X" value={el.x} apply={x => patch({ x }, '移动对象')} />
        <NumberField label="垂直位置" prefix="Y" value={el.y} apply={y => patch({ y }, '移动对象')} />
        <NumberField label="宽度" prefix="宽" min={line ? 0 : 1} value={el.width} apply={width => patch({ width }, '调整对象大小')} />
        <NumberField label="高度" prefix="高" min={line ? 0 : 1} value={el.height} apply={height => patch({ height }, '调整对象大小')} />
        <NumberField label="旋转角度" prefix="°" value={el.rotation ?? 0} apply={n => patch({ rotation: n % 360 }, '旋转对象')} />
        <Tool icon={RotateCw} label="顺时针旋转 90°" text="90°" onClick={() => patch({ rotation: ((el.rotation ?? 0) + 90) % 360 }, '旋转对象')} />
      </div>
    </section>
    {editable && <section>
      <h4>文字</h4>
      {overflow > 0 && <button className="mdk-overflow" type="button" onClick={() => patch({ height: overflow }, '适应文字高度')}>
        <TriangleAlert size={14} />文字溢出 · 增高文本框
      </button>}
      <div className="mdk-font">
        <select aria-label="字体" value={font} onChange={e => patch({ fontFamily: e.currentTarget.value }, '修改字体')}>
          {[...new Set([font, ...fonts])].map(f => <option key={f} value={f}>{Object.hasOwn(fontNames, f) ? fontNames[f] : f}</option>)}
        </select>
        <NumberField label="字号" min={1} max={2000} value={el.fontSize ?? 24} apply={fontSize => patch({ fontSize }, '修改字号')} />
      </div>
      <div className="mdk-formats">
        <Tool label="加粗" icon={Bold} pressed={!!el.bold} onClick={() => patch({ bold: !el.bold }, '切换加粗')} />
        <Tool label="斜体" icon={Italic} pressed={!!el.italic} onClick={() => patch({ italic: !el.italic }, '切换斜体')} />
        <i />
        {(['left', 'center', 'right'] as const).map((key, i) => <Tool key={key} label={['左对齐', '居中对齐', '右对齐'][i]}
          icon={[TextAlignStart, TextAlignCenter, TextAlignEnd][i]} pressed={(el.align ?? 'left') === key}
          onClick={() => patch({ align: key }, '文字对齐')} />)}
      </div>
      <Paint label="文字颜色" value={el.color ?? '#000000'} set={color => patch({ color }, '修改文字颜色')} />
    </section>}
    {el.type === 'image' && <section><Tool icon={ImagePlus} label="替换图片" text="替换图片" onClick={replaceImage} /></section>}
    {el.type !== 'image' && <section>
      <h4>外观</h4>
      {editable && <Paint label="填充" value={el.fill} set={fill => patch({ fill }, '修改填充')} clear={() => patch({ fill: undefined }, '清除填充')} />}
      <Paint label="描边" value={el.stroke ?? (line ? '#222222' : undefined)} set={stroke => patch({ stroke, strokeWidth: el.strokeWidth || 2 }, '修改描边')}
        clear={line ? undefined : () => patch({ stroke: undefined, strokeWidth: undefined }, '清除描边')} />
      {(line || el.stroke) && <NumberField label="描边宽度" prefix="线宽" value={el.strokeWidth ?? 1} min={.1} max={500}
        apply={strokeWidth => patch({ strokeWidth }, '修改线宽')} />}
    </section>}
  </>
}

interface InspectorProps {
  deck: Deck; slide: Slide; selected: SlideElement[]; overflow: number
  onSelect: (ids: string[]) => void; onCommit: (s: Slide, label: string) => void
  onEdit: (id: string) => void; onReplace: (id: string) => void
}

export function Inspector({ deck, slide, selected, overflow, onSelect, onCommit, onEdit, onReplace }: InspectorProps) {
  const single = selected.length === 1 ? selected[0] : undefined
  const ids = selected.map(el => el.id)
  const picked = new Set(ids)
  const free = selected.filter(el => !el.locked)
  const movable = (el: SlideElement) => !el.locked && picked.has(el.id)
  const canRaise = free.length > 0 && slide.elements.findIndex(movable) < slide.elements.length - free.length
  const canLower = free.length > 0 && slide.elements.findLastIndex(movable) >= free.length
  const title = single ? objectKinds[single.type][0] : selected.length ? `已选 ${selected.length} 个对象` : '幻灯片'
  function patch(el: SlideElement, changes: Partial<SlideElement>, label: string) {
    onCommit(replaceItems(slide, [{ ...el, ...changes }]), label)
  }
  function choose(id: string, e: MouseEvent) {
    onSelect(e.shiftKey || e.metaKey || e.ctrlKey ? ids.includes(id) ? ids.filter(v => v !== id) : [...ids, id] : [id])
  }
  return <aside className="mdk-inspector" aria-label="属性与图层">
    <div className="mdk-heading"><SlidersHorizontal size={15} />属性<span className="mdk-context">{title}</span></div>
    <div className="mdk-properties" key={single?.id ?? slide.id}>
      {!selected.length && <section>
        <h4>页面</h4>
        <div className="mdk-dimensions"><span>尺寸</span>{Math.round(deck.width)} × {Math.round(deck.height)} px</div>
        <Paint label="背景" value={slide.background} set={background => onCommit({ ...slide, background }, '修改幻灯片背景')} />
        <div className="mdk-palette">
          {['#ffffff', '#f2f5f7', '#f7f3e9', '#e5f3ee', '#dae7f4', '#136e5b', '#20334a', '#202b33'].map(background =>
            <button type="button" key={background} title={`背景 ${background}`} aria-label={`背景 ${background}`}
              aria-pressed={background === slide.background.toLowerCase()} style={{ backgroundColor: background }}
              onClick={() => onCommit({ ...slide, background }, '修改幻灯片背景')} />)}
        </div>
      </section>}
      {single && !single.locked && <ObjectFields el={single} overflow={overflow} replaceImage={() => onReplace(single.id)}
        patch={(changes, label) => patch(single, changes, label)} />}
      {selected.length > 1 && <section>
        <h4>对齐与分布</h4>
        <div className="mdk-alignments">{alignments.map(([action, label, icon]) => <Tool key={action} icon={icon}
          label={label} disabled={free.length < (['horizontal', 'vertical'].includes(action) ? 3 : 2)}
          onClick={() => onCommit(replaceItems(slide, align(free, action)), label)} />)}</div>
      </section>}
      {selected.length > free.length && <section className="mdk-lock-note">
        <p>{single ? '此对象已锁定。' : '已锁定的对象不参与修改。'}</p>
        <Tool icon={LockKeyholeOpen} label="解锁所选对象" text="解锁所选对象"
          onClick={() => onCommit(replaceItems(slide, selected.map(el => ({ ...el, locked: false }))), '解锁对象')} />
      </section>}
    </div>
    <div className="mdk-layers">
      <div className="mdk-heading"><Layers size={15} />图层<small>{slide.elements.length}</small>
        <div className="mdk-order">{ordering.map(([order, label, icon]) => <Tool key={order} label={label} icon={icon}
          disabled={order === 'up' || order === 'front' ? !canRaise : !canLower}
          onClick={() => onCommit({ ...slide, elements: reorder(slide.elements, ids, order) }, label)} />)}</div>
      </div>
      <div className="mdk-layer-list">
        {slide.elements.length === 0 && <p>本页暂无对象</p>}
        {slide.elements.toReversed().map((el, i) => {
          const [name, Icon] = objectKinds[el.type]
          const text = el.text?.trim() || `${name} ${slide.elements.length - i}`
          const locked = !!el.locked
          return <div className={`mdk-layer${picked.has(el.id) ? ' mdk-active' : ''}`} key={el.id}>
            <button type="button" title={text} aria-label={`图层：${text}`} aria-pressed={picked.has(el.id)}
              onClick={e => choose(el.id, e)} onDoubleClick={() => { if (canEditText(el) && !locked) onEdit(el.id) }}>
              <Icon size={14} /><span>{text}</span>
            </button>
            <Tool icon={locked ? LockKeyhole : LockKeyholeOpen} label={`${locked ? '解锁' : '锁定'}：${text}`}
              onClick={() => patch(el, { locked: !locked }, locked ? '解锁对象' : '锁定对象')} />
          </div>
        })}
      </div>
    </div>
  </aside>
}
