import { test } from 'node:test'
import assert from 'node:assert/strict'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { JSDOM } from 'jsdom'
import type { Deck } from '../src/core/model.ts'
import { encodeProject, newProject } from '../src/core/project.ts'
import { exportPptx, importPptx } from '../src/io/pptx.ts'

const dom = new JSDOM()
Object.defineProperty(globalThis, 'DOMParser', { value: dom.window.DOMParser, configurable: true })
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

test('native PPTX round trip retains editable text, shapes, image, notes, order and dimensions', async () => {
  const deck: Deck = { kind: 'deck', width: 1280, height: 720, slides: [
    { id: 's', background: '#14283C', notes: '备注 <1> & 2\n第二行', elements: [
      { id: 'a', type: 'text', text: '标题 & <测试>\n副标题', x: 12, y: 44, width: 500, height: 82,
        color: '#FEDCBA', fontSize: 32, fontFamily: 'A & B "示例"', bold: true, italic: true, align: 'right', rotation: -20 },
      { id: 'b', type: 'rect', x: 20, y: 20, width: 400, height: 150, fill: '#FFEEDD', stroke: '#010203', strokeWidth: 2 },
      { id: 'c', type: 'ellipse', x: 200, y: 300, width: 90, height: 80, text: '圆', fill: '#119978', align: 'center' },
      { id: 'd', type: 'line', x: 0, y: 20, width: 70, height: 0, stroke: '#AB00FF', strokeWidth: 4 },
      { id: 'e', type: 'image', x: 10, y: 50, width: 40, height: 40, src: png, rotation: 45 },
    ] },
    { id: 't', background: '#FFFFFF', elements: [] },
  ] }
  const bytes = await exportPptx(deck)
  const files = unzipSync(bytes)
  const xml = new TextDecoder().decode(files['ppt/slides/slide1.xml'])
  assert.equal(xml.match(/<p:sp>/g)?.length, 4)
  assert.equal(xml.match(/<p:pic>/g)?.length, 1)
  const { content, warnings } = await importPptx(bytes)
  assert.deepEqual(warnings, [])
  assert.deepEqual([content.width, content.height, content.slides.length], [1280, 720, 2])
  const page = content.slides[0]
  assert.equal(page.notes, deck.slides[0].notes)
  assert.equal(page.background, '#14283C')
  assert.deepEqual(page.elements.map(e => e.type), ['text', 'rect', 'ellipse', 'line', 'image'])
  for (const [i, expected] of deck.slides[0].elements.entries()) {
    for (const [key, value] of Object.entries(expected)) {
      if (key !== 'id') assert.equal(page.elements[i][key as keyof typeof expected], value, `object ${i}: ${key}`)
    }
  }
  assert.equal(page.elements[0].fill, undefined)
  assert.equal(page.elements[0].stroke, undefined)
  assert.equal(content.slides[1].elements.length, 0)
  assert.ok(encodeProject(newProject('roundtrip', content)).byteLength > 0)
  page.elements[0].text = '修改后的文字'
  assert.equal((await importPptx(await exportPptx(content))).content.slides[0].elements[0].text, '修改后的文字')
})

const ns = 'xmlns:p="urn:presentation" xmlns:a="urn:drawing" xmlns:links="urn:relationships"'
const slide = (shapes: string, extra = '') => `<p:sld ${ns}><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld>${extra}</p:sld>`
const rel = (id: string, type: string, target: string, mode = '') =>
  `<Relationship Id="${id}" Type="urn:relations/${type}" Target="${target}" ${mode}/>`
const rels = (...entries: string[]) => `<Relationships>${entries.join('')}</Relationships>`
const pos = (x: number, y: number, w: number, h: number) =>
  `<a:off x="${x * 9525}" y="${y * 9525}"/><a:ext cx="${w * 9525}" cy="${h * 9525}"/>`
const text = (s: string) => `<p:txBody><a:p><a:r><a:t>${s}</a:t></a:r></a:p></p:txBody>`
const shape = (s: string) => `<p:sp><p:spPr><a:xfrm>${pos(0, 0, 80, 20)}</a:xfrm></p:spPr>${text(s)}</p:sp>`
function pack(first: string, extras: Record<string, string> = {}) {
  const files = {
    'ppt/presentation.xml': `<p:presentation ${ns}><p:sldIdLst><p:sldId id="777" links:id="first"/>
      <p:sldId id="778" links:id="second"/></p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': rels(rel('first', 'slide', '/ppt/slides/slide7.xml'), rel('second', 'slide', 'slides/slide1.xml')),
    'ppt/slides/slide7.xml': first, 'ppt/slides/slide1.xml': slide(shape('second')), ...extras,
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([path, xml]) => [path, strToU8(xml)])))
}

test('relationship order, group child offsets, nested scaling/rotation and flipped connectors', async () => {
  const group = `<p:grpSp><p:grpSpPr><a:xfrm rot="5400000">${pos(100, 200, 200, 100)}
    <a:chOff x="95250" y="47625"/><a:chExt cx="952500" cy="476250"/></a:xfrm></p:grpSpPr>
    <p:grpSp><p:grpSpPr><a:xfrm>${pos(10, 5, 50, 25)}<a:chOff x="0" y="0"/><a:chExt cx="952500" cy="476250"/></a:xfrm></p:grpSpPr>
      ${shape('nested')}</p:grpSp></p:grpSp>
    <p:cxnSp><p:spPr><a:xfrm flipV="1">${pos(0, 0, 30, 30)}</a:xfrm><a:prstGeom prst="line"/></p:spPr></p:cxnSp>`
  const { content: { slides }, warnings } = await importPptx(pack(slide(group)))
  assert.equal(slides[1].elements[0].text, 'second')
  assert.equal(slides[0].elements.length, 2)
  const [el, line] = slides[0].elements
  assert.equal(el.text, 'nested')
  assert.deepEqual([el.x, el.y, el.width, el.height, el.rotation], [200, 180, 80, 20, 90])
  assert.equal(line.rotation, -90)
  assert.match(warnings.join(''), /组合/)
})

test('PowerPoint placeholder inherits layout geometry, theme, background and master title style', async () => {
  const ph = '<p:nvSpPr><p:nvPr><p:ph type="title" idx="1"/></p:nvPr></p:nvSpPr>'
  const { content } = await importPptx(pack(slide(`<p:sp>${ph}<p:spPr/>${text('继承标题')}</p:sp>`), {
    'ppt/slides/_rels/slide7.xml.rels': rels(rel('layout', 'slideLayout', '../slideLayouts/layout.xml')),
    'ppt/slideLayouts/layout.xml': `<p:sldLayout ${ns}><p:cSld><p:spTree><p:sp>${ph}<p:spPr><a:xfrm>${pos(23, 21, 800, 96)}</a:xfrm></p:spPr>${text('请在此处输入')}</p:sp></p:spTree></p:cSld></p:sldLayout>`,
    'ppt/slideLayouts/_rels/layout.xml.rels': rels(rel('master', 'slideMaster', '../slideMasters/master.xml')),
    'ppt/slideMasters/master.xml': `<p:sldMaster ${ns}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg></p:cSld>
      <p:clrMap bg1="accent1"/><p:txStyles><p:titleStyle><a:lvl1pPr algn="ctr"><a:defRPr b="1" sz="3600"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle></p:txStyles></p:sldMaster>`,
    'ppt/slideMasters/_rels/master.xml.rels': rels(rel('theme', 'theme', '../theme/blue.xml')),
    'ppt/theme/blue.xml': `<a:theme ${ns}><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="0022ab"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`,
  }))
  const s = content.slides[0]
  assert.equal(s.background, '#0022AB')
  assert.equal(s.elements.length, 1)
  const el = s.elements[0]
  assert.deepEqual([el.text, el.x, el.y, el.width, el.height, el.fontSize, el.bold, el.align, el.color],
    ['继承标题', 23, 21, 800, 96, 48, true, 'center', '#FFFFFF'])
})

test('table cells, transparent text-bearing rectangles and mixed runs stay editable', async () => {
  const tbl = `<p:graphicFrame><p:xfrm>${pos(40, 50, 300, 80)}</p:xfrm><a:graphic><a:graphicData><a:tbl>
    <a:tblGrid><a:gridCol w="1"/><a:gridCol w="2"/></a:tblGrid><a:tr h="50">
      <a:tc>${text('第一列')}</a:tc><a:tc>${text('第二列')}<a:tcPr><a:solidFill><a:srgbClr val="fedcba"/></a:solidFill></a:tcPr></a:tc>
    </a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
  const rectangle = `<p:sp><p:spPr><a:xfrm>${pos(0, 0, 100, 32)}</a:xfrm><a:prstGeom prst="rect"/></p:spPr>
    <p:txBody><a:p><a:r><a:rPr b="1"/><a:t>粗体</a:t></a:r><a:br/><a:r><a:t>正文</a:t></a:r></a:p></p:txBody></p:sp>`
  const { content, warnings } = await importPptx(pack(slide(tbl + rectangle)))
  assert.match(warnings.join(''), /表格/)
  assert.match(warnings.join(''), /多种样式/)
  const [left, right, rect] = content.slides[0].elements
  assert.deepEqual([left.x, left.width, right.x, right.width, right.fill], [40, 100, 140, 200, '#FEDCBA'])
  assert.deepEqual([rect.type, rect.bold, rect.text], ['rect', true, '粗体\n正文'])
  const again = (await importPptx(await exportPptx(content))).content.slides[0].elements
  assert.deepEqual(again.map(el => [el.type, el.text]), [['rect', '第一列'], ['rect', '第二列'], ['rect', '粗体\n正文']])
})

test('external and missing pictures, macros, unsupported frames and timing warn without execution or copying', async () => {
  const picture = (id: string) => `<p:pic><p:blipFill><a:blip links:embed="${id}"/></p:blipFill><p:spPr><a:xfrm>${pos(0, 0, 80, 20)}</a:xfrm></p:spPr></p:pic>`
  const bytes = pack(slide(`${picture('remote')}${picture('missing')}${picture('svg')}<p:graphicFrame/>${shape('保留文字')}`, '<p:timing/>'), {
    'ppt/slides/_rels/slide7.xml.rels': rels(rel('remote', 'image', 'https://example.invalid/remote.png', 'TargetMode="External"'),
      rel('missing', 'image', '../media/gone.png'), rel('svg', 'image', '../media/disguised.png')),
    'ppt/vbaProject.bin': 'not a macro', 'ppt/media/disguised.png': '<svg onload="alert(1)"/>',
  })
  const { content, warnings } = await importPptx(bytes)
  assert.equal(content.slides[0].elements.length, 1)
  assert.equal(content.slides[0].elements[0].text, '保留文字')
  for (const issue of ['外部链接', '图片', '图表', '宏', '动画']) assert.ok(warnings.some(s => s.includes(issue)), issue)
  const output = unzipSync(await exportPptx(content))
  assert.ok(!Object.hasOwn(output, 'ppt/vbaProject.bin'))
  assert.doesNotMatch(new TextDecoder().decode(output['ppt/slides/_rels/slide1.xml.rels']), /example\.invalid/)
  for (const src of ['https://example.invalid/remote.png', 'data:image/png;base64,PHN2Zy8+']) {
    content.slides[0].elements[0] = { ...content.slides[0].elements[0], type: 'image', src }
    await assert.rejects(exportPptx(content), /内嵌/)
  }
})

test('rejects XML DTDs, missing slide targets and over-deep groups', async () => {
  await assert.rejects(importPptx(pack('<!DOCTYPE sld>' + slide(''))), /DTD/)
  await assert.rejects(importPptx(pack(slide(''), { 'ppt/_rels/presentation.xml.rels': rels(rel('first', 'slide', '../../../bad.xml')) })), /引用无效/)
  await assert.rejects(importPptx(pack(slide(''), { 'ppt/_rels/presentation.xml.rels': rels(rel('first', 'slide', 'slides/slide7.xml'), rel('second', 'slide', 'slides/slide7.xml')) })), /重复/)
  await assert.rejects(importPptx(pack(slide('<p:grpSp>'.repeat(34) + '</p:grpSp>'.repeat(34)))), /嵌套过深/)
})
