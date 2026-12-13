import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { Deck, Slide, SlideElement } from '../src/core/model.ts'
import {
  align, bounds, center, copySlide, enclosing, intersecting, marquee, move, moveSlide,
  reorder, replaceItems, resize, scaleSelection, snap, turn,
} from '../src/deck/geometry.ts'

function rect(id: string, x: number, other: Partial<SlideElement> = {}): SlideElement {
  return { id, type: 'rect', x, y: 10, width: 20, height: 10, ...other }
}
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, `${a} should be near ${b}`)
const deck: Deck = { kind: 'deck', width: 400, height: 300, slides: [] }

test('marquee works in either direction and includes horizontal lines and rotated objects', () => {
  const line = rect('line', 30, { type: 'line', height: 0 })
  const rotated = rect('turned', 0, { rotation: 90 })
  const items = [line, rotated, rect('outside', 100)]
  const box = marquee({ x: 40, y: 11 }, { x: 6, y: 5 })
  assert.deepEqual(box, { x: 6, y: 5, width: 34, height: 6 })
  assert.deepEqual(intersecting(items, box), ['line', 'turned'])
  near(bounds(rotated).width, 10)
  near(bounds(rotated).height, 20)
  near(enclosing([line, rotated]).x, 5)
})

test('rotated resize preserves the opposite handle in page coordinates', () => {
  const el = rect('r', 0, { rotation: 90 })
  const result = resize(el, 'e', { x: 0, y: 8 }, false)
  near(result.width, 28)
  near(result.height, 10)
  near(center(result).x, 10)
  near(center(result).y - result.width / 2, 5)
  const photo = resize(rect('i', 0, { type: 'image' }), 'nw', { x: -10, y: 0 }, true)
  near(photo.width / photo.height, 2)
  near(photo.x + photo.width, 20)
  near(photo.y + photo.height, 20)
  const line = resize(rect('l', 0, { type: 'line', height: 0 }), 'se', { x: 5, y: 0 }, false)
  assert.deepEqual([line.width, line.height], [25, 0])
  const upwards = resize(line, 'se', { x: -25, y: -20 }, false)
  assert.deepEqual([upwards.rotation, upwards.width, upwards.height], [-90, 20, 0])
  near(bounds(upwards).y, -10)
  near(bounds(upwards).x, 0)
})

test('rotation wraps at zero and shift snaps to 15° increments', () => {
  const r = rect('r', 0, { rotation: 352 })
  assert.equal(turn(r, { x: 30, y: 15 }, { x: 10, y: 35 }, false).rotation, 82)
  assert.equal(turn(r, { x: 30, y: 15 }, { x: 10, y: 35 }, true).rotation, 75)
})

test('whole selection scales relative positions, font size and stroke, not just outer bounds', () => {
  const items = [rect('a', 0, { fontSize: 16 }), rect('b', 80, { strokeWidth: 3 })]
  const result = scaleSelection(items, 'se', { x: 100, y: 10 })
  assert.deepEqual([result[0].x, result[0].y, result[1].x], [0, 10, 160])
  assert.deepEqual([result[0].fontSize, result[1].strokeWidth], [32, 6])
  assert.equal(items[1].x, 80)
})

test('snapping uses nearest visual edges and ignores offsets outside tolerance', () => {
  const item = rect('x', 50)
  const other = rect('y', 150)
  const { offset, guides } = snap([item], { x: 82, y: 17 }, deck, [other], 3)
  assert.deepEqual(offset, { x: 80, y: 17 })
  assert.deepEqual(guides, { x: 150 })
  const middle = snap([item], { x: 139, y: 135 }, deck, [], 3)
  assert.deepEqual(middle.guides, { x: 200, y: 150 })
})

test('alignment and equal-gap distribution leave locks and stacking order intact', () => {
  const locked = rect('locked', -60, { locked: true })
  const items = [rect('right', 110), locked, rect('left', 10), rect('mid', 45, { width: 40 })]
  assert.deepEqual(align(items, 'horizontal').map(el => el.x), [110, -60, 10, 50])
  assert.deepEqual(align(items, 'left').map(el => el.x), [10, -60, 10, 10])
  assert.equal(move(items, { x: 8, y: 1 })[1], locked)
  assert.equal(resize(locked, 'se', { x: 8, y: 1 }, false), locked)
  assert.equal(turn(locked, { x: 0, y: 0 }, { x: 4, y: 5 }, false), locked)
  assert.deepEqual(items.map(el => el.x), [110, -60, 10, 45])
})

test('adjacent selected layers move as a block, preserving relative order', () => {
  const items = ['a', 'b', 'c', 'd', 'e'].map((id, x) => rect(id, x))
  const ids = ['b', 'c']
  const keys = (objects: SlideElement[]) => objects.map(item => item.id).join('')
  assert.equal(keys(reorder(items, ids, 'up')), 'adbce')
  assert.equal(keys(reorder(items, ids, 'down')), 'bcade')
  assert.equal(keys(reorder(items, ids, 'front')), 'adebc')
  assert.equal(keys(reorder(items, ['c', 'e'], 'back')), 'ceabd')
  assert.equal(keys(items), 'abcde')
})

test('copies renew all anchor IDs; sorting and replacing preserve original slides and notes', () => {
  const slide: Slide = { id: 's1', background: '#ffffff', notes: '演讲稿', elements: [rect('a', 0), rect('b', 5)] }
  const copy = copySlide(slide)
  assert.notEqual(copy.id, slide.id)
  assert.equal(copy.notes, slide.notes)
  assert.equal(new Set([...slide.elements, ...copy.elements].map(el => el.id)).size, 4)
  const slides = [slide, copy]
  assert.deepEqual(moveSlide(slides, 0, 1), [copy, slide])
  assert.equal(moveSlide(slides, -1, 0), slides)
  assert.equal(slides[0], slide)
  const result = replaceItems(slide, [rect('a', 90)])
  assert.equal(result.elements[0].x, 90)
  assert.equal(result.elements[1], slide.elements[1])
  assert.equal(slide.elements[0].x, 0)
})
