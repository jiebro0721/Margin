import assert from 'node:assert/strict'
import test from 'node:test'
import { parseTex } from '../src/core/tex.ts'
import { checkFormula, inlineFormulas, renderFormula } from '../src/writer/formula.ts'
import { commonSymbols, defaultKeys, examples, formulaChord, functions, greek, operators, quickSymbols, structures } from '../src/writer/formula-tools.ts'

test('all template thumbnails, filled structures, symbols and example formulas typeset offline', () => {
  for (const [name, preview, latex] of [...structures, ...functions]) {
    assert.ok(renderFormula(preview, true), name)
    assert.equal(checkFormula(latex.replace(/#[?@0]/g, 'x')), '', name)
  }
  for (const [name, latex] of examples) assert.equal(checkFormula(latex), '', name)
  for (const [glyph, command] of [...commonSymbols, ...operators, ...greek]) assert.equal(checkFormula(`\\${command}`), '', glyph)
  for (const latex of Object.values(quickSymbols)) assert.equal(checkFormula(latex), '')
})

test('never apply empty slots, broken expressions, document wrappers or unrenderable macros', () => {
  for (const expr of ['', ' ', '\\placeholder{}', '\\frac{a^{2}}{}', '\\sqrt[3]{}', 'x^{}', 'x_{}', '\\frac{}{b}',
    '\\frac{1', '$x$', '\\[x\\]', '\\label{eq:n}', 'a%comment', '\\unknown{x}', '\\begin{document}x\\end{document}',
    'a'.repeat(4097), '{'.repeat(49) + 'x' + '}'.repeat(49)]) assert.ok(checkFormula(expr), expr)
  for (const expr of ['\\frac12', 'a + b', '\\sqrt{x_i^2}', 'x\\le y', '\\text{价格 \\$3}', '\\left|x\\right|',
    '\\int_0^1x\\,\\mathrm{d}x', '\\frac{\\sqrt{3}}{\\sum_{i=1}^n i}']) assert.equal(checkFormula(expr), '', expr)
})

test('inline ranges retain the original delimiters, escaped dollars, comments, UTF-16 offsets and CRLFs', () => {
  const line = '🌱 \\$10，$x+1$\\(y_{i}\\) 与 \\verb|$x$| % $a$\r\n $z\r\n+ 2$ / $$ab$$'
  const ranges = inlineFormulas(line)
  assert.deepEqual(ranges.map(({start,end}) => line.slice(start,end)), ['$x+1$', '\\(y_{i}\\)', '$z\r\n+ 2$'])
  assert.deepEqual(ranges.map(({from,to}) => line.slice(from,to)), ['x+1', 'y_{i}', 'z\r\n+ 2'])
  assert.deepEqual(inlineFormulas('未配对 $a 和 \\(x'), [])
  const doc = '\\begin{equation}\r\n   \\frac{1}{2}  \\label{eq:rate}\r\n\\end{equation}'
  const [{from,to}] = parseTex(doc)
  assert.equal(doc.slice(0, from) + 'x' + doc.slice(to), doc.replace('\\frac{1}{2}', 'x'))
})

test('formula bindings keep clipboard, undo, IME and AltGr available', () => {
  const key = {ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, isComposing: false, code: 'Digit1'}
  assert.equal(new Set(defaultKeys).size, structures.length)
  for (const [index, chord] of defaultKeys.entries()) assert.equal(formulaChord({...key, code: `Digit${index + 1}`}), chord)
  assert.equal(formulaChord({...key, code:'KeyF', altKey:true, ctrlKey:false}), 'Alt+F')
  for (const code of ['KeyA','KeyC','KeyV','KeyX','KeyY','KeyZ','Tab','Enter','Escape']) assert.equal(formulaChord({...key, code}), undefined)
  for (const change of [{altKey:true},{isComposing:true},{shiftKey:true},{ctrlKey:false},{metaKey:true}]) assert.equal(formulaChord({...key, ...change}), undefined)
})
