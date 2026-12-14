import assert from 'node:assert/strict'
import { test } from 'node:test'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { JSDOM } from 'jsdom'
import PptxGenJS from 'pptxgenjs'
import type { Deck } from '../src/core/model.ts'
import { decodeProject, encodeProject, newProject, toBase64 } from '../src/core/project.ts'
import { exportPptx, exportPptxCopy, importPptx, readPptxSource } from '../src/io/pptx.ts'

Object.defineProperty(globalThis, 'DOMParser', { value: new JSDOM().window.DOMParser, configurable: true })

const ns = 'xmlns:p="urn:presentation" xmlns:a="urn:drawing" xmlns:r="urn:links" xmlns:u="urn:vendor"'
const rel = (id: string, type: string, path: string) => `<Relationship Id="${id}" Type="urn:rel/${type}" Target="${path}"/>`
const rels = (...entries: string[]) => `<Relationships>${entries.join('')}</Relationships>`
const pos = (x: number, y: number, w: number, h: number) =>
  `<a:off x="${x * 9525}" y="${y * 9525}"/><a:ext cx="${w * 9525}" cy="${h * 9525}"/>`
const text = (s: string) => `<p:txBody><a:p><a:r><a:t>${s}</a:t></a:r></a:p></p:txBody>`
const shape = (s: string) => `<p:sp><p:spPr><a:xfrm>${pos(5, 12, 50, 20)}</a:xfrm></p:spPr>${text(s)}</p:sp>`
const slide = (shapes: string, extra = '') => `<p:sld ${ns}><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld>${extra}</p:sld>`
const timing = '<p:transition advTm="2400"><p:fade/></p:transition><p:timing><p:tnLst><p:anim><p:cBhvr><p:tgtEl><p:spTgt spid="17"/></p:tgtEl></p:cBhvr></p:anim></p:tnLst></p:timing>'
const vendor = '<u:private u:id="keep"><u:payload>opaque &amp; valid</u:payload></u:private>'
const ph = '<p:nvSpPr><p:nvPr><p:ph type="title" idx="4"/></p:nvPr></p:nvSpPr>'
const grouped = `<p:grpSp><p:grpSpPr><a:xfrm rot="5400000" flipH="1">${pos(100, 200, 200, 100)}
  <a:chOff x="95250" y="47625"/><a:chExt cx="952500" cy="476250"/></a:xfrm></p:grpSpPr>
  <p:grpSp><p:grpSpPr><a:xfrm rot="-1800000">${pos(10, 5, 50, 25)}
    <a:chOff x="0" y="0"/><a:chExt cx="952500" cy="476250"/></a:xfrm></p:grpSpPr>
    <p:sp><p:nvSpPr><p:cNvPr id="17" name="Headline"/></p:nvSpPr><p:spPr><a:xfrm>${pos(5, 12, 50, 20)}</a:xfrm></p:spPr>
    <p:txBody><a:p><a:r><a:rPr b="1"/><a:t>Title </a:t></a:r><a:r><a:rPr i="1"><a:hlinkClick r:id="link"/></a:rPr><a:t>link</a:t></a:r></a:p></p:txBody></p:sp>
  </p:grpSp></p:grpSp>`

function pack(first: string, extras: Record<string, string> = {}) {
  const parts = {
    'ppt/presentation.xml': `<p:presentation ${ns}><p:sldIdLst><p:sldId id="768" r:id="first"/><p:sldId id="783" r:id="second"/></p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': rels(rel('first', 'slide', '/ppt/slides/slide42.xml'), rel('second', 'slide', 'slides/slide1.xml')),
    'ppt/slides/slide42.xml': first,
    'ppt/slides/slide1.xml': slide(shape('second')),
    'ppt/slides/_rels/slide42.xml.rels': rels(rel('l', 'slideLayout', '../slideLayouts/title.xml'), rel('link', 'slide', 'slide1.xml')),
    'ppt/slideLayouts/title.xml': `<p:sldLayout ${ns}><p:cSld><p:spTree><p:sp>${ph}<p:spPr><a:xfrm>${pos(3, 8, 500, 40)}</a:xfrm>
      <a:solidFill><a:srgbClr val="DEFABC"/></a:solidFill></p:spPr></p:sp></p:spTree></p:cSld></p:sldLayout>`,
    'ppt/slideLayouts/_rels/title.xml.rels': rels(rel('m', 'slideMaster', '../slideMasters/master.xml')),
    'ppt/slideMasters/master.xml': `<p:sldMaster ${ns}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="accent1"/></p:bgRef></p:bg></p:cSld></p:sldMaster>`,
    'ppt/slideMasters/_rels/master.xml.rels': rels(rel('theme', 'theme', '../theme/colors.xml')),
    'ppt/theme/colors.xml': `<a:theme ${ns}><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="202020"/></a:accent1></a:clrScheme>
      <a:fmtScheme><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"><a:lumMod val="50000"/></a:schemeClr></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`,
    'customXml/vendor.xml': '<vendor>preserve me</vendor>', ...extras,
  }
  return zipSync(Object.fromEntries(Object.entries(parts).map(([k, s]) => [k, strToU8(s)])))
}

function changedParts(before: Uint8Array, after: Uint8Array) {
  const a = unzipSync(before), b = unzipSync(after)
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(p => !a[p] || !b[p] || Buffer.compare(a[p], b[p]) !== 0).sort()
}

test('PowerPoint source associations survive project JSON and an untouched deck returns the exact package', async () => {
  const original = pack(slide(grouped + vendor, timing))
  const project = newProject('pptx', (await importPptx(original)).content)
  project.original = { name: 'source.pptx', base64: toBase64(original) }
  const saved = decodeProject(encodeProject(project)).content as Deck
  const copy = await exportPptxCopy(saved, original)
  assert.deepEqual(copy.warnings, [])
  assert.deepEqual(copy.data, original)
  saved.slides[0].elements[0].locked = true
  assert.deepEqual((await exportPptxCopy(saved, original)).data, original)
  const other = await exportPptxCopy(saved, pack(slide(shape('unrelated'))))
  assert.match(other.warnings.join(''), /指纹/)
  assert.match(other.warnings.join(''), /重建/)
  assert.ok(!unzipSync(other.data)['customXml/vendor.xml'])
})

test('local edits invert nested rotated and mirrored groups and retain native styles, actions, timing and unknown XML', async () => {
  const original = pack(slide(grouped + vendor, timing))
  const { content } = await importPptx(original)
  const el = content.slides[0].elements[0]
  Object.assign(el, { x: 42, y: 29, width: 111, height: 45, rotation: -70, text: 'Edited <&> link', fill: '#112233', stroke: '#556677', strokeWidth: 3 })
  const { data, warnings } = await exportPptxCopy(content, original)
  assert.deepEqual(warnings, [])
  assert.deepEqual(changedParts(original, data), ['ppt/slides/slide42.xml'])
  const xml = strFromU8(unzipSync(data)['ppt/slides/slide42.xml'])
  assert.ok(xml.includes(vendor) && xml.includes(timing))
  assert.ok(xml.includes('<a:rPr i="1"><a:hlinkClick r:id="link"/></a:rPr><a:t>link</a:t>'))
  assert.equal(xml.match(/<p:grpSp>/g)?.length, 2)
  assert.ok(xml.includes('<a:xfrm rot="5400000" flipH="1">'))
  const result = (await importPptx(data)).content.slides[0].elements[0]
  assert.equal(result.text, el.text)
  assert.equal(result.fill, el.fill)
  assert.equal(result.stroke, el.stroke)
  assert.equal(result.strokeWidth, el.strokeWidth)
  for (const key of ['x', 'y', 'width', 'height', 'rotation'] as const) assert.ok(Math.abs(result[key]! - el[key]!) < .001, key)
})

test('a text-only edit preserves source spelling around it, including comments, namespaces and unknown markup', async () => {
  const raw = `<?xml version='1.0' encoding='UTF-8'?>\r\n<!--opening--><?custom keep?>` +
    slide(shape('untouched') + `<u:data u:mark='&amp; >'><!-- <fake/> --><![CDATA[</p:sp>]]><u:empty></u:empty></u:data>`, timing) +
    '<!--closing-->'
  const original = pack(raw)
  const { content } = await importPptx(original)
  content.slides[0].elements[0].text = 'now edited'
  const { data, warnings } = await exportPptxCopy(content, original)
  assert.deepEqual(warnings, [])
  assert.equal(strFromU8(unzipSync(data)['ppt/slides/slide42.xml']), raw.replace('untouched', 'now edited'))
})

test('old project IDs permit only an unchanged copy and invalid or ambiguous sources cannot receive edits', async () => {
  const original = pack(slide(shape('one')))
  const legacy = (await readPptxSource(original, true)).content
  assert.deepEqual((await exportPptxCopy(legacy, original)).data, original)
  legacy.slides[0].elements[0].text = 'changed'
  assert.match((await exportPptxCopy(legacy, original)).warnings.join(''), /旧工程/)
  const duplicate = pack(slide(shape('one')), { 'ppt/slides/_rels/slide42.xml.rels': rels(
    rel('same', 'slide', 'slide1.xml'), rel('same', 'slide', 'slide42.xml')) })
  const { content } = await importPptx(duplicate)
  content.slides[0].elements[0].text = 'edited'
  assert.match((await exportPptxCopy(content, duplicate)).warnings.join(''), /重复的关系/)
  assert.match((await exportPptxCopy(content, new Uint8Array())).warnings.join(''), /重建/)
})

test('placeholder overrides and table edits preserve the layout, theme, master and native table', async () => {
  const table = `<p:graphicFrame><p:xfrm>${pos(100, 200, 200, 100)}</p:xfrm><a:graphic><a:graphicData><a:tbl>
    <a:tblGrid><a:gridCol w="3"/></a:tblGrid><a:tr h="4"><a:tc><a:txBody><a:p><a:r><a:t>cell</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
    </a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
  const original = pack(slide(`<p:sp>${ph}<p:spPr/>${text('title')}</p:sp>${table}`))
  const { content } = await importPptx(original)
  const page = content.slides[0], [title, cell] = page.elements
  assert.equal(page.background, '#101010')
  assert.equal(title.fill, '#DEFABC')
  assert.equal(title.x, 3)
  Object.assign(title, { x: 20, y: 11, text: '标题\n标题二', fontFamily: '字体" & <测试>', bold: true, align: 'center', fontSize: 32, color: '#122334' })
  Object.assign(cell, { text: 'new value', fill: '#AABBCC', italic: true })
  page.background = '#998877'
  const { data, warnings } = await exportPptxCopy(content, original)
  assert.deepEqual(warnings, [])
  assert.deepEqual(changedParts(original, data), ['ppt/slides/slide42.xml'])
  assert.ok(strFromU8(unzipSync(data)['ppt/slides/slide42.xml']).includes('<a:tbl>'))
  const restored = (await importPptx(data)).content.slides[0]
  assert.equal(restored.background, page.background)
  for (const key of ['x', 'y', 'text', 'fontFamily', 'bold', 'align', 'fontSize', 'color'] as const) assert.equal(restored.elements[0][key], title[key], key)
  assert.equal(restored.elements[1].text, cell.text)
  assert.equal(restored.elements[1].fill, cell.fill)
  assert.equal(restored.elements[1].italic, true)
})

test('native chart cache renders without opening its workbook, while text and notes edits leave all chart data intact', async () => {
  const pptx = new PptxGenJS(), page = pptx.addSlide()
  page.addChart(pptx.ChartType.bar, [{ name: '增长', labels: ['上月', '当月'], values: [-4, 25] }],
    { x: 1, y: 1, w: 6, h: 4, title: '变化', showTitle: true })
  page.addText('说明', { x: 3, y: 5, w: 3, h: 1 })
  page.addNotes('notes')
  const original = await pptx.write({ outputType: 'uint8array' }) as Uint8Array
  const { content, pages } = await readPptxSource(original)
  const chart = pages[0].charts[0].data!
  assert.equal(chart.title, '变化')
  assert.deepEqual(chart.series[0].values, [-4, 25])
  assert.deepEqual(chart.series[0].categories, ['上月', '当月'])
  assert.ok(content.slides[0].elements.some(el => el.locked && el.text === '上月'))
  assert.deepEqual((await exportPptxCopy(content, original)).data, original)
  content.slides[0].elements.find(el => el.text === '说明')!.text = '新说明'
  content.slides[0].notes = '新备注\n<&>'
  const copy = await exportPptxCopy(content, original)
  assert.deepEqual(copy.warnings, [])
  assert.deepEqual(changedParts(original, copy.data), ['ppt/notesSlides/notesSlide1.xml', 'ppt/slides/slide1.xml'])
  const result = await readPptxSource(copy.data)
  assert.deepEqual(result.pages[0].charts[0].data, chart)
  assert.equal(result.content.slides[0].notes, content.slides[0].notes)
  assert.ok(result.content.slides[0].elements.some(el => el.text === '新说明'))
})

test('reordering slides keeps relationship IDs, and appending a shape preserves the native tree', async () => {
  const original = pack(slide(grouped + vendor, timing))
  const { content } = await importPptx(original)
  content.slides.reverse()
  content.slides[1].elements.push({ id: 'extra', type: 'rect', x: 2, y: 4, width: 44, height: 23, text: 'new', fill: '#BB655A' })
  const copy = await exportPptxCopy(content, original)
  assert.deepEqual(copy.warnings, [])
  assert.deepEqual(changedParts(original, copy.data), ['ppt/presentation.xml', 'ppt/slides/slide42.xml'])
  const pages = (await importPptx(copy.data)).content.slides
  assert.equal(pages[0].elements[0].text, 'second')
  assert.equal(pages[1].elements.at(-1)?.text, 'new')
  assert.ok(strFromU8(unzipSync(copy.data)['ppt/slides/slide42.xml']).includes(timing))
})

test('image replacement allocates a fresh relationship and leaves original media intact', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const replacement = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  const original = await exportPptx({ kind: 'deck', width: 1280, height: 720, slides: [{ id: 's', background: '#FFFFFF',
    elements: [{ id: 'im', type: 'image', x: 10, y: 10, width: 50, height: 50, src: png }] }] })
  const { content } = await importPptx(original)
  content.slides[0].elements[0].src = replacement
  const copy = await exportPptxCopy(content, original)
  assert.deepEqual(copy.warnings, [])
  assert.deepEqual(changedParts(original, copy.data), ['[Content_Types].xml', 'ppt/media/margin1.png', 'ppt/slides/_rels/slide1.xml.rels', 'ppt/slides/slide1.xml'])
  assert.equal((await importPptx(copy.data)).content.slides[0].elements[0].src, replacement)
  content.slides[0].elements[0].src = 'https://example.invalid/unsafe.png'
  await assert.rejects(exportPptxCopy(content, original), /内嵌/)
})

test('active contents stay inert and a structural fallback reports losses and rebuilds from the edited deck', async () => {
  const original = pack(slide(grouped + shape('retain'), timing), {
    'ppt/vbaProject.bin': 'opaque',
    'ppt/slides/_rels/slide42.xml.rels': rels('<Relationship Id="link" Type="urn:rel/hyperlink" Target="https://example.invalid" TargetMode="External"/>'),
  })
  const { content } = await importPptx(original)
  const page = content.slides[0]
  const untouched = await exportPptxCopy(content, original)
  assert.deepEqual(untouched.data, original)
  assert.match(untouched.warnings.join(''), /宏/)
  assert.match(untouched.warnings.join(''), /外部链接/)
  page.elements[1].text = 'modified'
  const patched = await exportPptxCopy(content, original)
  assert.deepEqual(changedParts(original, patched.data), ['ppt/slides/slide42.xml'])
  page.elements.shift()
  const fallback = await exportPptxCopy(content, original)
  for (const label of ['第 1 页', '删除', '图表', '母版', '动画', '组合', '重建']) assert.ok(fallback.warnings.join('').includes(label))
  assert.ok(!unzipSync(fallback.data)['ppt/vbaProject.bin'])
  assert.equal((await importPptx(fallback.data)).content.slides[0].elements[0].text, 'modified')
  assert.deepEqual((await exportPptxCopy(content)).warnings, [])
})
