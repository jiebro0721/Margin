import { strToU8, zipSync } from 'fflate'
import type { Deck, Slide, SlideElement } from '../core/model.ts'
import { fromBase64 } from '../core/project.ts'
import { xml } from './ooxml.ts'
import type { NativeSlide, PptxSource } from './pptx.ts'
import { identity } from './pptx-geometry.ts'
import { checkedImage, child, children, descendants, number, relationshipsPath } from './pptx-parts.ts'
import { insert, patchObject, setBackground, setNotes } from './pptx-patch.ts'
import { serializePart } from './pptx-xml.ts'

const packageRels = 'http://schemas.openxmlformats.org/package/2006/relationships'
const officeRels = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const strictRels = 'http://purl.oclc.org/ooxml/officeDocument/relationships'
const strictPresentation = 'http://purl.oclc.org/ooxml/presentationml/main'

function changed(a: SlideElement, b: SlideElement) {
  // The lock is an editor preference, never a PowerPoint object protection flag.
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof SlideElement)[])
  return [...keys].some(k => k !== 'locked' && a[k] !== b[k])
}

function sourceWarnings(source: PptxSource) {
  const warnings: string[] = []
  if (Object.keys(source.parts.files).some(p => /vbaProject\.bin$|\/activeX\/|\/oleObject\d+\.bin$/i.test(p))) {
    warnings.push('副本会保留原件中的宏、ActiveX 或嵌入对象。Margin 未运行这些内容，请仅在信任来源时打开。')
  }
  if (source.warnings.some(w => w.includes('外部链接'))) {
    warnings.push('副本会保留原件的外部链接或无效引用。Margin 未访问外部资源。')
  }
  return warnings
}

/** Stage changes to the private, freshly parsed package. A failure discards the
 * entire staging area, so a partially mapped presentation can never escape. */
export function preservePptx(deck: Deck, source: PptxSource, original: Uint8Array, legacy: boolean) {
  const { parts, pages, main, content } = source
  const { files } = parts
  const warnings = sourceWarnings(source)
  const dirty = new Map<string, Element>()
  const relsNamespace = parts.root(main)?.namespaceURI === strictPresentation ? strictRels : officeRels
  const ids = new Map(pages.map(page => [page.slide.id, page]))
  if (content.width !== deck.width || content.height !== deck.height) throw Error('演示页面尺寸已改变')
  if (pages.length !== deck.slides.length) throw Error('幻灯片已新增或删除')
  if (new Set(deck.slides.map(s => s.id)).size !== pages.length || deck.slides.some(s => !ids.has(s.id))) {
    throw Error('幻灯片标识与原件指纹不匹配，可能使用了另一份原件或复制了页面')
  }

  function edit(path: string) {
    const root = dirty.get(path) ?? parts.root(path)
    if (!root) throw Error(`缺少原件部件 ${path}`)
    dirty.set(path, root)
    return root
  }

  function create(path: string, root: Element, type: string) {
    dirty.set(path, root)
    contentType(path, type)
  }

  function contentType(path: string, type: string) {
    const types = edit('[Content_Types].xml')
    if (types.localName !== 'Types') throw Error('原件内容类型清单无效')
    const override = types.ownerDocument.createElementNS(types.namespaceURI, 'Override')
    override.setAttribute('PartName', `/${path}`)
    override.setAttribute('ContentType', type)
    types.appendChild(override)
  }

  function newPath(stem: string, suffix: string) {
    let i = 1
    while (Object.hasOwn(files, `${stem}${i}${suffix}`) || dirty.has(`${stem}${i}${suffix}`)) i++
    return `${stem}${i}${suffix}`
  }

  function relate(source: string, target: string, type: string) {
    const path = relationshipsPath(source)
    let root = dirty.get(path) ?? parts.root(path)
    if (!root) root = xml(strToU8(`<Relationships xmlns="${packageRels}"/>`)).documentElement
    if (root.localName !== 'Relationships') throw Error('无效的关系文件')
    const known = new Set(children(root).map(e => e.getAttribute('Id')))
    let i = 1
    while (known.has(`rIdMargin${i}`)) i++
    const id = `rIdMargin${i}`
    const rel = root.ownerDocument.createElementNS(root.namespaceURI, 'Relationship')
    rel.setAttribute('Id', id)
    rel.setAttribute('Type', `${relsNamespace}/${type}`)
    rel.setAttribute('Target', '/' + target.split('/').map(encodeURIComponent).join('/'))
    root.appendChild(rel)
    dirty.set(path, root)
    return id
  }

  function picture(page: NativeSlide, node: Element, src?: string) {
    const blip = child(node, 'blipFill', 'blip')
    if (!blip || child(blip, 'extLst') || descendants(node, 'videoFile').length || descendants(node, 'audioFile').length) {
      throw Error('图片带有媒体或扩展预览，无法安全替换')
    }
    const [header, data] = checkedImage(src).split(',')
    const mime = header.slice(5, header.indexOf(';'))
    const path = newPath('ppt/media/margin', `.${mime.slice(6)}`)
    // Do not overwrite a resource: several pictures, layouts or slides may share it.
    files[path] = fromBase64(data)
    contentType(path, mime)
    const id = relate(page.path, path, 'image')
    const attr = [...blip.attributes].find(a => a.namespaceURI && a.localName === 'embed')
    if (attr) attr.value = id
    else blip.setAttributeNS(relsNamespace, 'r:embed', id)
  }

  function newNotes(page: NativeSlide) {
    const master = parts.related(main, 'notesMaster')
    const ns = page.root.namespaceURI
    if (!master || !Object.hasOwn(files, master) || !ns) throw Error('此页没有备注，原件也没有可复用的备注母版')
    const path = newPath('ppt/notesSlides/margin', '.xml')
    const root = page.root.ownerDocument.implementation.createDocument(ns, 'p:notes').documentElement
    const tree = insert(insert(root, 'cSld', null, true), 'spTree', null, true)
    const nv = insert(tree, 'nvGrpSpPr', null, true), group = insert(nv, 'cNvPr', null, true)
    group.setAttribute('id', '1'); group.setAttribute('name', '')
    insert(nv, 'cNvGrpSpPr', null, true); insert(nv, 'nvPr', null, true); insert(tree, 'grpSpPr', null, true)
    const sp = insert(tree, 'sp', null, true), props = insert(sp, 'nvSpPr', null, true)
    const name = insert(props, 'cNvPr', null, true)
    name.setAttribute('id', '2'); name.setAttribute('name', 'Notes')
    insert(props, 'cNvSpPr', null, true)
    const ph = insert(insert(props, 'nvPr', null, true), 'ph', null, true)
    ph.setAttribute('type', 'body'); ph.setAttribute('idx', '1')
    insert(sp, 'spPr', null, true)
    create(path, root, 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml')
    relate(page.path, path, 'notesSlide')
    relate(path, page.path, 'slide')
    relate(path, master, 'notesMaster')
    return sp
  }

  function append(page: NativeSlide, items: SlideElement[]) {
    const tree = child(edit(page.path), 'cSld', 'spTree')
    if (!tree) throw Error('未找到幻灯片对象树')
    let id = 1
    for (const pr of descendants(page.root, 'cNvPr')) id = Math.max(id, number(pr, 'id'))
    if (!Number.isInteger(id) || id + items.length > 0xffffffff) throw Error('无可用的 PowerPoint 对象编号')
    for (const item of items) {
      const image = item.type === 'image'
      const node = insert(tree, image ? 'pic' : 'sp', child(tree, 'extLst'), true)
      const nv = insert(node, image ? 'nvPicPr' : 'nvSpPr', null, true)
      const info = insert(nv, 'cNvPr', null, true)
      info.setAttribute('id', String(++id)); info.setAttribute('name', `Margin ${id}`)
      const properties = insert(nv, image ? 'cNvPicPr' : 'cNvSpPr', null, true)
      if (item.type === 'text') properties.setAttribute('txBox', '1')
      insert(nv, 'nvPr', null, true)
      if (image) {
        const fill = insert(node, 'blipFill', null, true)
        insert(fill, 'blip'); insert(insert(fill, 'stretch'), 'fillRect')
        picture(page, node, item.src)
      }
      const props = insert(node, 'spPr', null, true)
      const xfrm = insert(props, 'xfrm')
      insert(xfrm, 'off'); insert(xfrm, 'ext')
      const geometry = insert(props, 'prstGeom')
      geometry.setAttribute('prst', item.type === 'ellipse' || item.type === 'line' ? item.type : 'rect')
      insert(geometry, 'avLst')
      if (!image && !item.fill) insert(props, 'noFill')
      if (!image && !item.stroke && item.type !== 'line') insert(insert(props, 'ln'), 'noFill')
      const empty: SlideElement = { id: item.id, type: item.type, x: 0, y: 0, width: -1, height: -1 }
      patchObject({ node, source: page.path, kind: 'shape', parent: identity, xfrm }, empty, item)
      const body = child(node, 'txBody', 'bodyPr')
      if (body) {
        for (const attr of ['lIns', 'rIns', 'tIns', 'bIns']) body.setAttribute(attr, '0')
        body.setAttribute('anchor', 'ctr')
      }
    }
  }

  function patchSlide(page: NativeSlide, slide: Slide) {
    const { slide: before, objects, notesPath } = page
    if (before.background !== slide.background) {
      if (objects.some(origin => origin.kind === 'background')) throw Error('原件已有背景图片，不能同时覆盖为纯色')
      setBackground(edit(page.path), slide.background)
    }
    if ((before.notes ?? '') !== (slide.notes ?? '')) {
      if (notesPath) {
        if (page.noteShapes.length !== 1 || pages.filter(p => p.notesPath === notesPath).length !== 1 ||
          edit(notesPath).localName !== 'notes') throw Error('备注由多个文本框组成或在页面间共享')
        setNotes(page.noteShapes[0], slide.notes ?? '')
      } else setNotes(newNotes(page), slide.notes ?? '')
    }
    const next = new Map(slide.elements.map(el => [el.id, el]))
    if (next.size !== slide.elements.length) throw Error('存在重复对象标识')
    const indexes = new Map(before.elements.map((el, i) => [el.id, i]))
    for (const [i, el] of before.elements.entries()) {
      const target = next.get(el.id), origin = objects[i]
      if (!target) throw Error('原生对象已删除或标识改变，可能存在动画、连接线或批注引用')
      if (!changed(el, target)) continue
      if (origin.source !== page.path) throw Error('已修改共享的母版或版式装饰对象')
      edit(page.path)
      patchObject(origin, el, target)
      if (el.src !== target.src) picture(page, origin.node, target.src)
    }
    const count = before.elements.length
    if (before.elements.some((el, i) => el.id !== slide.elements[i].id)) {
      const tree = child(edit(page.path), 'cSld', 'spTree')
      if (!tree || objects.some(o => o.kind !== 'shape' || o.node.parentElement !== tree)) {
        throw Error('跨组合、母版、图表或表格的层级调整无法安全回填')
      }
      const slots = objects.map(({ node }) => {
        const marker = tree.ownerDocument.createComment('')
        node.replaceWith(marker)
        return marker
      })
      slots.forEach((slot, i) => {
        const target = indexes.get(slide.elements[i].id)
        if (target == null) throw Error('新增对象插入到了原有对象之间')
        slot.replaceWith(objects[target].node)
      })
    }
    if (next.size > count) append(page, slide.elements.slice(count))
  }

  if (pages.some((p, i) => deck.slides[i].id !== p.slide.id)) {
    const list = child(edit(main), 'sldIdLst')!
    for (const slide of deck.slides) list.appendChild(ids.get(slide.id)!.ref)
  }
  for (const [i, slide] of deck.slides.entries()) {
    try { patchSlide(ids.get(slide.id)!, slide) }
    catch (error) { throw Error(`第 ${i + 1} 页，${(error as Error).message}`) }
  }
  if (!dirty.size) return { data: original, warnings }
  if (legacy) throw Error('此旧工程没有原件指纹，无法核实修改对象的来源')
  if (parts.ambiguous.size) throw Error('原件含重复的关系标识，无法核实修改对象的来源')
  if (Object.keys(files).some(path => /^_xmlsignatures\//i.test(path))) warnings.push('修改后原件中的数字签名将失效。')
  for (const [path, root] of dirty) files[path] = serializePart(root, files[path])
  return { data: zipSync(files, { level: 6 }), warnings }
}
