import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { Resvg } from '@resvg/resvg-js'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { escapeTex } from '../src/core/tex-text.ts'
import { decodeProject, encodeProject, newProject, updateContent } from '../src/core/project.ts'
import { clearTableRules, readWords, rotateBox, selectLayer, whole, type Layer } from '../src/proof/areas.ts'
import { cellText, coverage, merge, parseTsv, resize, restoreGrid, setCell, split, tableCandidate, tableTex, toTsv } from '../src/proof/grid.ts'
import { confirmRegion, insertTarget, located, pageMarker, pageTarget, scanPlaceholder, sourceOffset, storedTarget } from '../src/proof/write.ts'
import { Revision } from '../src/proof/Revision.tsx'
import type { DesktopBridge } from '../src/desktop.d.ts'

const {ocr}: {ocr:DesktopBridge['ocr']} = createRequire(import.meta.url)('../desktop/ocr.cjs')
const empty:Layer = {text:'',items:[]}
const sourceOf = (...pages:string[]) => `\\documentclass{ctexart}\n\\begin{document}\n${pages.map((page,i) =>
  `${pageMarker(i+1)}\n${page || scanPlaceholder}`).join('\n\n\\newpage\n\n')}\n\\end{document}\n`
const top = {x:0.1,y:0.1,w:0.8,h:0.2}, bottom = {...top,y:0.6}
const input = (text:string, page=1, box=top) => ({page,...box,text,tex:escapeTex(text),method:'手录'})

test('local OCR rejects arbitrary parameters, oversized PNGs and non-image bytes', async () => {
  await assert.rejects(ocr({action:'languages',...{path:'custom'}}),/请求无效/)
  await assert.rejects(ocr({action:'recognize',image:new Uint8Array(64)}),/PNG/)
  const image = Buffer.alloc(64)
  image.write('89504e470d0a1a0a0000000d49484452',0,'hex')
  image.writeUInt32BE(4096,16); image.writeUInt32BE(4096,20)
  await assert.rejects(ocr({action:'recognize',image}),/尺寸/)
  image.writeUInt32BE(100,16)
  await assert.rejects(ocr({action:'recognize',image,language:'../../not-a-model'}),/语言包/)
})

test('a real in-memory scan produces words with bounded boxes when Tesseract is installed', async t => {
  const {languages} = await ocr({action:'languages'})
  assert.ok(!languages.includes('osd'))
  if (!languages.includes('eng')) return t.skip('No local English OCR model')
  const image = new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="780" height="154"><rect width="100%" height="100%" fill="white"/><text y="93" x="30" font-family="Arial, sans-serif" font-size="58">MARGIN TEXT 1234</text></svg>').render().asPng()
  const result = await ocr({action:'recognize',image,language:'eng'})
  assert.match(result.text!,/MARGIN TEXT 1234/)
  const {words,confidence} = readWords(result.tsv!,780,154)
  assert.equal(words.length,3)
  assert.ok(confidence !== undefined && confidence >= 0 && confidence <= 1)
  assert.ok(words.every(word => word.x >= 0 && word.y >= 0 && word.x+word.w <= 1 && word.y+word.h <= 1))
})

test('OCR groups words by coordinates and preserves gaps, missing scores and punctuation', () => {
  const row = (x:number,y:number,text:string,score = -1) => `5\t1\t1\t1\t1\t1\t${x}\t${y}\t30\t10\t${score}\t${text}`
  const tsv = [row(10,10,'New'),row(45,10,'York'),row(110,10,'GDP'),row(210,10,'EUR'),
    row(10,35,'May'),row(215,34,'-2.4'),row(359,38,'bad'),row(0,-5,'invalid')].join('\r\n')
  const {words,confidence} = readWords(tsv,300,100)
  assert.equal(confidence,undefined)
  assert.equal(tableCandidate(words),'New York\tGDP\tEUR\nMay\t\t-2.4')
  assert.equal(readWords(row(10,10,'zero',0),300,100).confidence,0)
  assert.equal(readWords(row(10,10,'bad',101),300,100).confidence,undefined)
  for (const turn of [0,1,2,3]) {
    const box = rotateBox(rotateBox(top,turn),-turn)
    assert.ok(Math.abs(box.x-top.x)<1e-10 && Math.abs(box.y-top.y)<1e-10 && box.w === top.w && box.h === top.h)
  }
})

test('ruled scan keeps grid boundaries and blank cells while removing solid strokes from the OCR crop', () => {
  const width = 200, height = 140
  const pixels = new Uint8ClampedArray(width*height*4).fill(255)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if ([3,70,130,195].includes(x) || [5,60,130].includes(y) || (x === 11 && y === 20)) {
      pixels.fill(0,(y*width+x)*4,(y*width+x)*4+3)
    }
  }
  const rules = clearTableRules(pixels,width,height)
  assert.equal(rules.rows.length,3);assert.equal(rules.cols.length,4)
  assert.equal(pixels[(20*width+11)*4],0)
  assert.equal(pixels[(20*width+70)*4],255)
  const words = [{x:0.1,y:0.2,w:0.1,h:0.1,text:'A'},{x:0.8,y:0.7,w:0.1,h:0.1,text:'C'}]
  assert.equal(tableCandidate(words,rules),'A\t\t\n\t\tC')
})

test('table spans survive escaped TeX, project restoration, row edits and splits', () => {
  const grid = parseTsv('A&B\t10%\tY\nC_D\t#1\tZ\nE\tF\tG')
  const wide = merge(grid,coverage(grid)[0][0],'col')
  const merged = merge(wide,coverage(wide)[0][0],'row')
  const tex = tableTex(merged)
  assert.ok(tex.includes('\\multicolumn{2}{|l|}{\\multirow{2}{*}{A\\&B 10\\% C\\_D \\#1}}'))
  assert.match(tex,/\\cline\{3-3\}/)
  assert.deepEqual(restoreGrid(toTsv(merged),tex),merged)
  assert.deepEqual(split(merged,coverage(merged)[0][0]),grid)
  const changed = setCell(merged,coverage(merged)[0][0],'单元格')
  assert.equal(cellText(changed,coverage(changed)[0][0]),'单元格')
  assert.equal(changed.cells[1][1],'')
  const more = resize(changed,'col',1,1)
  assert.equal(more.spans[0].cols,3)
  const less = resize(more,'row',0,-1)
  assert.equal(less.cells[0][0],'单元格')
  assert.equal(less.spans[0].rows,1)
  assert.deepEqual(restoreGrid(toTsv(less),tableTex(less)),less)
  assert.throws(() => resize(parseTsv('only'),'col',0,-1),/至少保留/)
  assert.throws(() => parseTsv('a\t'.repeat(40)),/限/)
  assert.throws(() => restoreGrid(toTsv(grid),tex+'changed'),/核实/)
})

test('image-only pages use exact placeholders, retain other pages and shift earlier/later offsets', () => {
  const source = sourceOf('','')
  const first = confirmRegion(source,[],input('Page 2 & details',2),pageTarget(source,2,empty,whole,[])!)
  assert.equal(first.next.split(scanPlaceholder).length,2)
  const next = confirmRegion(first.next,first.regions,input('第一页 😀'),pageTarget(first.next,1,empty,top,first.regions)!)
  assert.ok(next.regions.every(region => located(next.next,region)))
  const after = confirmRegion(next.next,next.regions,input('第二块',1,bottom),pageTarget(next.next,1,empty,bottom,next.regions)!)
  assert.ok(after.next.includes('第一页 😀\n\n第二块\n\n\\newpage'))
  assert.ok(after.regions.every(region => region.locked && located(after.next,region)))
  assert.throws(() => confirmRegion(after.next,after.regions,input('重复'),insertTarget(after.next.indexOf('\\end{document}'))),/重复/)
  assert.throws(() => confirmRegion(source,[],input('unsafe'),insertTarget(1)),/验证/)
  assert.equal(pageTarget(source.replace(pageMarker(1),'% changed'),1,empty,whole,[]),undefined)
  assert.equal(pageTarget(source.replace(scanPlaceholder,'已有手改'),1,empty,whole,[]),undefined)
})

test('explicit insertions retain CRLF source offsets and refuse command/comment interiors', () => {
  const lf = sourceOf('已有手改'), source = lf.replaceAll('\n','\r\n')
  const at = sourceOffset(source,lf.indexOf('已有手改'))
  assert.equal(at,source.indexOf('已有手改'))
  const saved = confirmRegion(source,[],input('追加文字'),insertTarget(at))
  assert.equal(saved.next.slice(saved.regions[0].from,saved.regions[0].to),'追加文字')
  assert.ok(saved.next.includes('已有手改'))
  assert.throws(() => confirmRegion(source,[],input('额外文字'),insertTarget(source.indexOf('原件'))),/命令或注释/)
})

test('partial text-layer selection is replaceable only when complete, contiguous and unedited', () => {
  const layer:Layer = {text:'  A&B\n C_D\n',items:[
    {...top,text:'A&B',from:2,to:5},{...bottom,text:'C_D',from:7,to:10},
  ]}
  const source = sourceOf(escapeTex(layer.text.trim()))
  const target = pageTarget(source,1,layer,bottom,[])!
  assert.equal(target.before,'C\\_D')
  assert.equal(source.slice(target.from,target.to),target.before)
  assert.equal(selectLayer(layer,{...bottom,w:0.5}).offset,undefined)
  const changed = confirmRegion(source,[],input('C%',1,bottom),target)
  assert.ok(changed.next.includes('A\\&B\n C\\%'))
  assert.equal(pageTarget(changed.next,1,layer,top,changed.regions)?.before,'A\\&B')
  assert.equal(pageTarget(source.replace('A','Z'),1,layer,bottom,[]),undefined)
  assert.throws(() => confirmRegion(source.replace('C','X'),[],input('手改'),target),/无法验证/)
})

test('unlocked re-recognition refuses hand edits even after project round trip', () => {
  const source = sourceOf('')
  const confirmed = confirmRegion(source,[],input('ABC'),pageTarget(source,1,empty,top,[])!)
  const region = confirmed.regions[0], target = storedTarget(confirmed.next,region)!
  assert.throws(() => confirmRegion(confirmed.next,[region],input('BCD'),target,0),/先解锁/)
  const revised = confirmRegion(confirmed.next,[region],input('BCD'),target,0,true)
  assert.equal(revised.regions.length,1)
  assert.ok(revised.regions[0].locked)
  const project = newProject('scan',{kind:'manuscript',source:confirmed.next,regions:confirmed.regions})
  const edited = updateContent(project,{kind:'manuscript',source:confirmed.next.replace('ABC','A hand amendment C')})
  const {content} = decodeProject(encodeProject(edited))
  assert.ok(content.kind === 'manuscript' && content.regions?.length)
  assert.equal(storedTarget(content.source,content.regions[0]),undefined)
  assert.throws(() => confirmRegion(content.source,content.regions!,input('BCD'),target,0,true),/无法验证|已修改/)
})

test('multirow import is inserted once, preserved through old and new region offsets', () => {
  const source = sourceOf('','')
  const grid = parseTsv('A\tB\nC\tD')
  const tex = tableTex(merge(grid,coverage(grid)[0][0],'row'))
  const first = confirmRegion(source,[],input('old',2),pageTarget(source,2,empty,top,[])!)
  const second = confirmRegion(first.next,first.regions,{...input(toTsv(grid)),tex},pageTarget(first.next,1,empty,top,first.regions)!)
  assert.match(second.next,/\\usepackage\{multirow\}\n\\begin\{document\}/)
  assert.ok(second.regions.every(region => located(second.next,region)))
  const updated = confirmRegion(second.next,second.regions,{...input(toTsv(grid)),tex},storedTarget(second.next,second.regions[1])!,1,true)
  assert.equal(updated.next,second.next)
  assert.ok(updated.regions.every(region => located(updated.next,region)))
})

test('proof editor exposes manual input on a scan and preserves conflicting sources in the UI', () => {
  const source = sourceOf('')
  const props = {page:1,box:top,turns:0,layer:empty,canvas:{current:null},source,regions:[],mark:()=>{},touch:()=>{},commit:()=>{}}
  const html = renderToStaticMarkup(createElement(Revision,props))
  assert.match(html,/校订文字/)
  assert.match(html,/替换扫描页占位/)
  const first = confirmRegion(source,[],input('ABC'),pageTarget(source,1,empty,top,[])!)
  const stale = renderToStaticMarkup(createElement(Revision,{...props,editing:0,source:first.next.replace('ABC','XYZ'),regions:first.regions}))
  assert.match(stale,/保留手改/)
  assert.match(stale,/XYZ/)
  assert.match(stale,/ABC/)
})
