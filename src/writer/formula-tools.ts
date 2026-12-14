import { formulaCatalog, structures } from './formula-catalog.ts'
export { commonSymbols, examples, functions, greek, operators, structures, type Template } from './formula-catalog.ts'

export const quickSymbols: Record<string, string> = {
  '@a': '\\alpha', '@b': '\\beta', '@g': '\\gamma', '@d': '\\delta', '@t': '\\theta', '@l': '\\lambda',
  '@m': '\\mu', '@p': '\\pi', '@s': '\\sigma', '@f': '\\varphi', '@w': '\\omega',
}
export const defaultKeys = structures.map((_, i) => `Ctrl+${i + 1}`)
export const axMathKeys = ['Ctrl+F', 'Ctrl+R', 'Ctrl+H', 'Ctrl+L', 'Ctrl+5', 'Ctrl+6', 'Ctrl+Shift+S', 'Ctrl+Shift+I']
const storageKey = 'margin.formula.keys.v2'
const validKey = (key: string) => /^(Ctrl|Alt)\+([A-Z0-9]|Shift\+[A-Z])$/.test(key) && !/^Ctrl\+(Shift\+)?[ACGVXYZ]$/.test(key)

function validKeys(keys: string[]) {
  const assigned = keys.filter(Boolean)
  return keys.every(key => typeof key === 'string' && (!key || validKey(key))) && new Set(assigned).size === assigned.length
}

export function expandFormulaKeys(keys = defaultKeys): string[] {
  return formulaCatalog.map((_, i) => keys[i] ?? '')
}

export function loadFormulaKeys(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      const keys = formulaCatalog.map(({id}, i) => Object.hasOwn(saved, id) ? saved[id] : defaultKeys[i] ?? '')
      if (validKeys(keys)) return keys
    } else if (!saved) {
      const legacy: unknown = JSON.parse(localStorage.getItem('margin.formula.keys.v1') ?? 'null')
      if (Array.isArray(legacy) && legacy.length === defaultKeys.length) {
        // Ctrl+G now belongs to temporary Greek input. Keep all other custom assignments.
        const keys = legacy.map(key => key === 'Ctrl+G' ? '' : key)
        if (validKeys(keys)) return expandFormulaKeys(keys)
      }
    }
  } catch { /* Local storage can be unavailable in a private browsing context. */ }
  return expandFormulaKeys()
}

export function saveFormulaKeys(keys: string[]) {
  if (![defaultKeys.length, formulaCatalog.length].includes(keys.length) || !validKeys(keys)) return false
  // Bind by stable tool ID, independent of the order of future catalog additions.
  const saved = Object.fromEntries(formulaCatalog.map(({id}, i) => [id, keys[i] ?? '']))
  try {localStorage.setItem(storageKey, JSON.stringify(saved)); return true} catch {return false}
}

export function formulaChord(e: Pick<KeyboardEvent, 'code'|'altKey'|'ctrlKey'|'shiftKey'|'metaKey'|'isComposing'>) {
  if (e.isComposing || e.metaKey || e.altKey === e.ctrlKey) return
  const match = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(e.code)
  if (!match) return
  const key = `${e.altKey ? 'Alt' : 'Ctrl'}+${e.shiftKey ? 'Shift+' : ''}${match[1] ?? match[2]}`
  return validKey(key) ? key : undefined
}
