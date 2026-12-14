import assert from 'node:assert/strict'
import test from 'node:test'
import { validateLatex } from 'mathlive/ssr'
import { checkFormula, renderFormula } from '../src/writer/formula.ts'
import { formulaCatalog, matrixEnvironments, matrixLatex, maxMatrixSize, searchTools, type MatrixEnvironment } from '../src/writer/formula-catalog.ts'
import { axMathKeys, defaultKeys, examples, expandFormulaKeys, formulaChord, functions, loadFormulaKeys, saveFormulaKeys, structures } from '../src/writer/formula-tools.ts'

test('catalog keeps the original eight shortcuts and renders every preview and filled MathLive tool', () => {
  assert.deepEqual([structures.length, functions.length, examples.length, defaultKeys.length], [8, 8, 6, 8])
  assert.deepEqual(formulaCatalog.slice(0, 8).map(t => [t.name, t.preview, t.latex]), structures)
  assert.equal(new Set(formulaCatalog.map(t => t.id)).size, formulaCatalog.length)
  for (const tool of formulaCatalog) {
    assert.match(tool.command, /^[A-Za-z]+$/)
    assert.equal(searchTools('/' + tool.command)[0], tool, tool.command)
    assert.ok(renderFormula(tool.preview, true), tool.id)
    const filled = tool.latex.replace(/#[?@0]/g, 'x')
    assert.equal(checkFormula(filled), '', tool.id)
    assert.deepEqual(validateLatex(filled), [], tool.id)
  }
})

test('completion prioritizes LaTeX prefixes, respects case and accepts Chinese and glyphs', () => {
  for (const [query, first] of Object.entries({
    '/fr':'frac', '/frac':'frac', '分式':'frac', '根号':'sqrt', '平方根':'sqrt', '\\alpha':'alpha', 'α':'alpha', '求和':'sum',
    'pi':'pi', 'Pi':'Pi', '/pm':'pm', '/pmat':'pmatrix', 'Bmatrix':'Bmatrix', '行列式':'vmatrix', '正弦':'sin', '  \\geq  ':'ge',
  })) assert.equal(searchTools(query)[0]?.command, first, query)
  assert.ok(searchTools('希腊字母').length >= 32)
  assert.deepEqual(searchTools('不存在的命令'), [])
})

test('custom matrices bound their size and use one selection with navigable cells', () => {
  for (const env of Object.keys(matrixEnvironments) as MatrixEnvironment[]) {
    for (const [rows, columns] of [[1, 1], [2, 3], [maxMatrixSize, maxMatrixSize]]) {
      const latex = matrixLatex(env, rows, columns)
      assert.equal(latex.split('#0').length - 1, 1)
      assert.equal(latex.split('#?').length - 1, rows * columns - 1)
      assert.equal(latex.split('\\\\').length, rows)
      assert.equal(latex.split('&').length - 1, rows * (columns - 1))
      const filled = latex.replace(/#[0?]/g, '1')
      assert.equal(checkFormula(filled), '')
      assert.deepEqual(validateLatex(filled), [])
    }
  }
  for (const n of [-1, 0, 1.5, NaN, Infinity, maxMatrixSize + 1]) assert.throws(() => matrixLatex('matrix', n, 2), RangeError)
  assert.throws(() => matrixLatex('document' as MatrixEnvironment, 2, 2), RangeError)
})

test('letter chords accept optional Shift while preserving editing and navigation gestures', () => {
  const key = {ctrlKey:true, altKey:false, shiftKey:true, metaKey:false, isComposing:false, code:'KeyS'}
  assert.equal(formulaChord(key), 'Ctrl+Shift+S')
  assert.equal(formulaChord({...key, ctrlKey:false, altKey:true}), 'Alt+Shift+S')
  for (const shiftKey of [true, false]) {
    for (const code of ['KeyG','KeyC','KeyX','KeyV','KeyZ','KeyY','KeyA','Tab','Enter']) {
      assert.equal(formulaChord({...key, code, shiftKey}), undefined, code)
    }
    assert.equal(formulaChord({...key, code:'ArrowRight', ctrlKey:false, altKey:true, shiftKey}), undefined)
  }
  assert.equal(new Set(axMathKeys).size, defaultKeys.length)
})

test('shortcut storage migrates v1, restores bindings by tool ID and rejects corrupt data', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const storage = new Map<string,string>()
  Object.defineProperty(globalThis, 'localStorage', {configurable:true, value:{
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  }})
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  assert.deepEqual(loadFormulaKeys(), expandFormulaKeys())
  storage.set('margin.formula.keys.v1', JSON.stringify(['Alt+F','Ctrl+G',...defaultKeys.slice(2)]))
  const migrated = loadFormulaKeys()
  assert.equal(migrated.length, formulaCatalog.length)
  assert.deepEqual(migrated.slice(0, 2), ['Alt+F',''])
  const index = formulaCatalog.findIndex(t => t.command === 'alpha')
  const custom = migrated.with(index, 'Alt+Shift+A')
  assert.ok(saveFormulaKeys(custom))
  assert.equal(JSON.parse(storage.get('margin.formula.keys.v2')!).alpha, 'Alt+Shift+A')
  assert.deepEqual(loadFormulaKeys(), custom)
  assert.equal(saveFormulaKeys(custom.with(index, 'Alt+F')), false)
  assert.equal(saveFormulaKeys(custom.with(index, 'Ctrl+G')), false)
  assert.deepEqual(loadFormulaKeys(), custom)
  assert.ok(saveFormulaKeys(axMathKeys))
  assert.deepEqual(loadFormulaKeys(), expandFormulaKeys(axMathKeys))
  assert.ok(saveFormulaKeys(defaultKeys))
  assert.deepEqual(loadFormulaKeys(), expandFormulaKeys())
  for (const invalid of ['{', '{"alpha":"Ctrl+1"}', '{"frac":null}', '{"frac":"Ctrl+Z"}']) {
    storage.set('margin.formula.keys.v2', invalid)
    assert.deepEqual(loadFormulaKeys(), expandFormulaKeys())
  }
})
