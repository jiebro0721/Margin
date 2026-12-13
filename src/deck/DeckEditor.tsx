import { useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react'
import {
  ChevronDown, ChevronUp, CopyPlus, LockKeyhole, LockKeyholeOpen, MessageSquarePlus, NotebookPen,
  PanelRight, Play, Plus, Trash2,
} from 'lucide-react'
import type { Deck, Slide, SlideElement } from '../core/model.ts'
import { DeckCanvas, useSize } from './DeckCanvas.tsx'
import { copySlide, move, moveSlide, reorder, replaceItems, type Point } from './geometry.ts'
import { Inspector, objectKinds, Tool } from './Inspector.tsx'
import { Slides, Slideshow } from './Slides.tsx'
import { canEditText, TextInput } from './SlideView.tsx'

export { SlideView } from './SlideView.tsx'

interface DeckEditorProps {
  deck: Deck; onChange: (next: Deck, label: string) => void
  slideId: string; onSlide: (slideId: string) => void
  selected: string[]; onSelect: (ids: string[]) => void
  zoom: number; onZoom: (value: number) => void; showSidebar: boolean
  onComment: () => void; onStatus: (message: string) => void
}

function createObject(deck: Deck, slide: Slide, type: SlideElement['type'], point?: Point): SlideElement {
  const unit = Math.min(deck.width / 1280, deck.height / 720)
  const width = (type === 'text' ? 400 : type === 'ellipse' ? 180 : 280) * unit
  const height = (type === 'text' ? 80 : type === 'line' ? 0 : 180) * unit
  const x = Math.max(0, Math.min(deck.width - width, (point?.x ?? deck.width / 2) - width / 2))
  const y = Math.max(0, Math.min(deck.height - height, (point?.y ?? deck.height / 2) - height / 2))
  const box = { id: crypto.randomUUID(), type, width, height, x, y }
  if (type === 'line') return { ...box, stroke: '#136e5b', strokeWidth: 4 * unit }
  if (type === 'image') return box
  const bg = slide.background
  const channels = /^#[\da-f]{6}$/i.test(bg) ? [1, 3, 5].map(i => parseInt(bg.slice(i, i + 2), 16)) : [255, 255, 255]
  const color = channels[0] * .299 + channels[1] * .587 + channels[2] * .114 < 140 ? '#ffffff' : '#202b33'
  const style = { ...box, fontFamily: 'Microsoft YaHei', align: 'center' as const }
  return type === 'text'
    ? { ...style, color, fontSize: 38 * unit, text: '双击编辑文字' }
    : { ...style, fill: type === 'rect' ? '#a7d9cd' : '#77b1d4', fontSize: 28 * unit, color: '#152d33' }
}

async function imageData(file: File) {
  if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) throw Error('请使用 PNG、JPEG 或 WebP 图片。')
  if (file.size > 16 * 1024 * 1024) throw Error('单张图片不能超过 16 MiB。')
  const src = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(Error('无法读取图片。'))
    reader.readAsDataURL(file)
  })
  const image = new Image()
  image.src = src
  try { await image.decode() } catch { throw Error('图片无法解码，请使用有效的 PNG、JPEG 或 WebP 图片。') }
  return { src, width: image.naturalWidth, height: image.naturalHeight }
}

const inputFocused = (target: EventTarget) => (target as Element).closest('input, textarea, select, [contenteditable=true]')
const objectMime = 'application/x-margin-objects'

export function DeckEditor({ deck, onChange, slideId, onSlide, selected, onSelect, zoom, onZoom,
  showSidebar, onComment, onStatus }: DeckEditorProps) {
  const [root, size] = useSize<HTMLDivElement>()
  const [inspector, setInspector] = useState<boolean>()
  const [expanded, setExpanded] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [editing, setEditing] = useState<string>()
  const [overflow, setOverflow] = useState(0)
  const fileInput = useRef<HTMLInputElement>(null)
  const replacement = useRef<string | undefined>(undefined)
  const clipboard = useRef<{ token: string; items: SlideElement[] } | null>(null)
  const index = Math.max(0, deck.slides.findIndex(s => s.id === slideId))
  const slide = deck.slides[index]
  const ids = new Set(selected)
  const selection = slide.elements.filter(el => ids.has(el.id))
  const unlocked = selection.filter(el => !el.locked)
  const single = selection.length === 1 ? selection[0] : undefined
  const allLocked = selection.length > 0 && !unlocked.length
  const open = inspector ?? size.width >= (showSidebar ? 870 : 670)
  const source = useRef({ deck, slide })
  useLayoutEffect(() => { source.current = { deck, slide } }, [deck, slide])
  useLayoutEffect(() => { setEditing(undefined) }, [slide.id])

  const focus = () => root.current?.querySelector<HTMLElement>('.mdk-viewport')?.focus({ preventScroll: true })
  function select(ids: string[]) {
    setEditing(undefined)
    onSelect(ids)
  }
  function commit(next: Slide, label: string) {
    if (next.elements.length > 10000) return onStatus('一页最多放置 10,000 个对象。')
    onChange({ ...deck, slides: deck.slides.with(index, next) }, label)
  }
  function go(n: number) {
    if (!deck.slides[n]) return
    select([]); onSlide(deck.slides[n].id)
  }
  function add(duplicate = false) {
    if (deck.slides.length >= 3000) return onStatus('一个演示文稿最多包含 3,000 页。')
    const created = duplicate ? copySlide(slide) : { id: crypto.randomUUID(), background: '#ffffff', elements: [] }
    onChange({ ...deck, slides: deck.slides.toSpliced(index + 1, 0, created) }, duplicate ? '复制幻灯片' : '新建幻灯片')
    select([]); onSlide(created.id)
  }
  function remove() {
    if (deck.slides.length === 1) return
    const slides = deck.slides.toSpliced(index, 1)
    onChange({ ...deck, slides }, '删除幻灯片')
    select([]); onSlide(slides[Math.min(index, slides.length - 1)].id)
  }
  function sort(from: number, to: number) {
    const slides = moveSlide(deck.slides, from, to)
    if (slides === deck.slides) return
    onChange({ ...deck, slides }, '调整幻灯片顺序')
    go(from)
  }

  function append(items: SlideElement[], label: string, edit = false) {
    commit({ ...slide, elements: [...slide.elements, ...items] }, label)
    select(items.map(el => el.id))
    if (edit) setEditing(items[0].id)
    else focus()
  }
  function insert(type: SlideElement['type'], point?: Point) {
    if (type === 'image') return chooseImage()
    const el = createObject(deck, slide, type, point)
    if (!point) {
      const step = Math.min(deck.width, deck.height) / 30
      while (el.y + el.height + step < deck.height && el.x + el.width + step < deck.width &&
        slide.elements.some(obj => obj.x === el.x && obj.y === el.y)) { el.x += step; el.y += step }
    }
    append([el], `插入${objectKinds[type][0]}`, type === 'text')
  }
  function chooseImage(id?: string) {
    replacement.current = id
    fileInput.current?.click()
  }
  async function embed(file: File, id?: string) {
    try {
      const { src, width, height } = await imageData(file)
      if (!root.current || source.current.deck !== deck || source.current.slide !== slide) {
        if (root.current) onStatus('文稿或页面已改变，图片未插入。请重新选择。')
        return
      }
      if (id) {
        const original = slide.elements.find(el => el.id === id && !el.locked && el.type === 'image')
        if (original) commit(replaceItems(slide, [{ ...original, src }]), '替换图片')
      } else {
        const ratio = Math.min(1, deck.width * .72 / width, deck.height * .72 / height)
        append([{ ...createObject(deck, slide, 'image'), src, width: width * ratio, height: height * ratio,
          x: (deck.width - width * ratio) / 2, y: (deck.height - height * ratio) / 2 }], '插入图片')
      }
    } catch (error) { onStatus(error instanceof Error ? error.message : '无法插入图片。') }
  }
  function duplicate(items: SlideElement[]) {
    if (!items.length) return
    const gap = Math.min(deck.width, deck.height) / 30
    append(items.map(el => ({ ...el, id: crypto.randomUUID(), x: el.x + gap, y: el.y + gap, locked: false })), '复制对象')
  }
  function erase() {
    if (!unlocked.length) return
    commit({ ...slide, elements: slide.elements.filter(el => el.locked || !ids.has(el.id)) }, '删除对象')
    select(selection.filter(el => el.locked).map(el => el.id))
    focus()
  }
  function toggleLock() {
    commit(replaceItems(slide, selection.map(el => ({ ...el, locked: !allLocked }))), allLocked ? '解锁对象' : '锁定对象')
  }
  function copy(e: ClipboardEvent, cut = false) {
    if (inputFocused(e.target) || !selection.length) return
    const items = cut ? unlocked : selection
    if (!items.length) return
    e.preventDefault()
    const token = crypto.randomUUID()
    clipboard.current = { token, items }
    e.clipboardData.setData(objectMime, token)
    e.clipboardData.setData('text/plain', items.map(el => el.text || objectKinds[el.type][0]).join('\n'))
    if (cut) erase()
  }
  function paste(e: ClipboardEvent) {
    if (inputFocused(e.target)) return
    const text = e.clipboardData.getData('text/plain')
    const file = e.clipboardData.files[0]
    if (clipboard.current?.token === e.clipboardData.getData(objectMime)) duplicate(clipboard.current.items)
    else if (file) void embed(file)
    else if (text) append([{ ...createObject(deck, slide, 'text'), text }], '粘贴文字')
    else return
    e.preventDefault()
  }
  function key(e: KeyboardEvent) {
    if (inputFocused(e.target) || e.nativeEvent.isComposing || e.defaultPrevented || e.altKey || playing) return
    const cmd = e.ctrlKey || e.metaKey
    const k = e.key.toLowerCase()
    if (cmd && k === 'm') add()
    else if (cmd && k === 'a') select(slide.elements.map(el => el.id))
    else if (cmd && k === 'd') duplicate(selection)
    else if (cmd && (k === 'b' || k === 'i') && single && !single.locked && canEditText(single)) {
      const prop = k === 'b' ? 'bold' : 'italic'
      commit(replaceItems(slide, [{ ...single, [prop]: !single[prop] }]), '修改文字样式')
    } else if (cmd && ['BracketLeft', 'BracketRight'].includes(e.code) && unlocked.length) {
      const order = e.code === 'BracketLeft' ? e.shiftKey ? 'back' : 'down' : e.shiftKey ? 'front' : 'up'
      commit({ ...slide, elements: reorder(slide.elements, selected, order) }, '调整对象层级')
    } else if (cmd) return
    else if (k === 'escape') select([])
    else if (k === 'f5' && e.shiftKey) setPlaying(true)
    else if (k === 'delete' || k === 'backspace') erase()
    else if (k === 'pageup' || k === 'pagedown') go(index + (k === 'pageup' ? -1 : 1))
    else if ((k === 'f2' || (k === 'enter' && !(e.target as Element).closest('button'))) && single && canEditText(single) && !single.locked) {
      setEditing(single.id)
    } else if (k.startsWith('arrow')) {
      const step = e.shiftKey ? 10 : 1
      const x = k === 'arrowleft' ? -step : k === 'arrowright' ? step : 0
      const y = k === 'arrowup' ? -step : k === 'arrowdown' ? step : 0
      if (unlocked.length) commit(replaceItems(slide, move(unlocked, { x, y })), '微调对象位置')
      else if (!selection.length) go(index + Math.sign(x + y))
    } else return
    e.preventDefault(); e.stopPropagation()
  }

  return <div className="mdk" ref={root} onKeyDown={key} onCopy={e => copy(e)} onCut={e => copy(e, true)} onPaste={paste}>
    {showSidebar && <Slides deck={deck} index={index} go={go} add={add} remove={remove} sort={sort} />}
    <div className="mdk-main">
      <div className="mdk-toolbar" role="toolbar" aria-label="演示编辑工具">
        {!showSidebar && <><Tool icon={Plus} label="新建幻灯片" hint="Ctrl+M" onClick={() => add()} /><i /></>}
        {(['text', 'rect', 'ellipse', 'line', 'image'] as const).map(type => <Tool key={type} icon={objectKinds[type][1]}
          label={`插入${objectKinds[type][0]}`} text={objectKinds[type][0]} onClick={() => insert(type)} />)}
        <i />
        <Tool icon={CopyPlus} label="复制对象" hint="Ctrl+D" disabled={!selection.length} onClick={() => duplicate(selection)} />
        <Tool icon={allLocked ? LockKeyholeOpen : LockKeyhole} label={allLocked ? '解锁对象' : '锁定对象'}
          disabled={!selection.length} onClick={toggleLock} />
        <Tool icon={Trash2} label="删除对象" hint="Delete" disabled={!unlocked.length} onClick={erase} />
        <div className="mdk-spacer" />
        <Tool icon={MessageSquarePlus} label="添加批注" text="批注" onClick={onComment} />
        <Tool icon={Play} label="开始放映" text="放映" className="mdk-play" hint="Shift+F5" onClick={() => setPlaying(true)} />
        <i />
        <Tool icon={PanelRight} label={open ? '收起属性与图层' : '展开属性与图层'} pressed={open} onClick={() => setInspector(!open)} />
        <input ref={fileInput} hidden type="file" accept="image/png,image/jpeg,image/webp" aria-label="选择图片文件"
          onChange={e => {
            const file = e.currentTarget.files?.[0]
            if (file) void embed(file, replacement.current)
            e.currentTarget.value = ''
          }} />
      </div>
      <div className="mdk-body">
        <div className="mdk-workspace">
          <DeckCanvas deck={deck} slide={slide} selected={selected} zoom={zoom} onZoom={onZoom} editing={editing}
            onEdit={setEditing} onSelect={select} onCommit={commit} onInsertText={point => insert('text', point)} onOverflow={setOverflow} />
          <div className={`mdk-notes${expanded ? ' mdk-expanded' : ''}`}>
            <button type="button" aria-expanded={expanded} title={expanded ? '收起备注' : '展开备注'} onClick={() => setExpanded(!expanded)}>
              <NotebookPen size={15} />备注{expanded ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
            </button>
            <TextInput key={slide.id} value={slide.notes ?? ''} aria-label="演讲者备注" placeholder="添加演讲者备注…"
              rows={expanded ? 4 : 1} onInputText={notes => commit({ ...slide, notes }, '编辑演讲者备注')} />
          </div>
        </div>
        {open && <Inspector deck={deck} slide={slide} selected={selection} onSelect={select} overflow={overflow}
          onCommit={commit} onEdit={setEditing} onReplace={chooseImage} />}
      </div>
    </div>
    {playing && <Slideshow deck={deck} index={index} close={() => setPlaying(false)} />}
  </div>
}
