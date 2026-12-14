// MathLive inserts the selection at #0, the preceding operand or selection at #@,
// and an empty, navigable placeholder at #?. Clicks and keybindings share these definitions.
export type Template = readonly [name: string, preview: string, insertion: string]
export const structures: readonly Template[] = [
  ['分数', '\\frac{\\square}{\\square}', '\\frac{#@}{#?}'],
  ['根号', '\\sqrt{\\square}', '\\sqrt{#0}'],
  ['上标', 'x^{\\square}', '#@^{#?}'],
  ['下标', 'x_{\\square}', '#@_{#?}'],
  ['括号', '(\\square)', '\\left(#0\\right)'],
  ['绝对值', '|\\square|', '\\left|#0\\right|'],
  ['求和', '\\sum_{\\square}^{\\square}', '\\sum_{#?}^{#?}#0'],
  ['积分', '\\int_{\\square}^{\\square}', '\\int_{#?}^{#?}#0\\,\\mathrm{d}{#?}'],
]
export const functions: readonly Template[] = [
  ['正弦', '\\sin x', '\\sin\\left(#0\\right)'], ['余弦', '\\cos x', '\\cos\\left(#0\\right)'],
  ['正切', '\\tan x', '\\tan\\left(#0\\right)'], ['对数', '\\log_a x', '\\log_{#?}\\left(#0\\right)'],
  ['自然对数', '\\ln x', '\\ln\\left(#0\\right)'], ['极限', '\\lim_{x\\to a}', '\\lim_{#?\\to #?}#0'],
  ['导数', '\\frac{dy}{dx}', '\\frac{d#0}{d#?}'], ['偏导数', '\\frac{\\partial y}{\\partial x}', '\\frac{\\partial #0}{\\partial #?}'],
]
export const examples = [
  ['勾股定理', 'a^2+b^2=c^2'], ['圆的面积', 'S=\\pi r^2'], ['直线斜率', 'k=\\frac{y_2-y_1}{x_2-x_1}'],
  ['求根公式', 'x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}'], ['算术平均数', '\\bar{x}=\\frac{1}{n}\\sum_{i=1}^{n}x_i'],
  ['平方和展开', '(a+b)^2=a^2+2ab+b^2'],
] as const
export const commonSymbols = [
  ['±', 'pm'], ['×', 'times'], ['÷', 'div'], ['·', 'cdot'], ['≠', 'ne'], ['≈', 'approx'], ['≤', 'le'], ['≥', 'ge'],
  ['→', 'to'], ['∞', 'infty'], ['π', 'pi'], ['α', 'alpha'], ['β', 'beta'], ['θ', 'theta'], ['λ', 'lambda'], ['Δ', 'Delta'],
] as const
export const greek = [
  ['α','alpha'], ['β','beta'], ['γ','gamma'], ['δ','delta'], ['ε','varepsilon'], ['ζ','zeta'], ['η','eta'], ['θ','theta'],
  ['ι','iota'], ['κ','kappa'], ['λ','lambda'], ['μ','mu'], ['ν','nu'], ['ξ','xi'], ['π','pi'], ['ρ','rho'],
  ['σ','sigma'], ['τ','tau'], ['υ','upsilon'], ['φ','varphi'], ['χ','chi'], ['ψ','psi'], ['ω','omega'], ['Γ','Gamma'],
  ['Δ','Delta'], ['Θ','Theta'], ['Λ','Lambda'], ['Π','Pi'], ['Σ','Sigma'], ['Φ','Phi'], ['Ψ','Psi'], ['Ω','Omega'],
] as const
export const operators = [
  ['∓','mp'], ['∘','circ'], ['⊕','oplus'], ['⊗','otimes'], ['∂','partial'], ['∇','nabla'], ['∏','prod'], ['∫','int'],
  ['∈','in'], ['∉','notin'], ['⊂','subset'], ['⊆','subseteq'], ['⊃','supset'], ['⊇','supseteq'], ['∩','cap'], ['∪','cup'],
  ['∅','emptyset'], ['∀','forall'], ['∃','exists'], ['¬','neg'], ['∧','land'], ['∨','lor'], ['⇒','Rightarrow'], ['⇔','Leftrightarrow'],
  ['∝','propto'], ['≡','equiv'], ['∼','sim'], ['⊥','perp'], ['∥','parallel'], ['∠','angle'], ['←','leftarrow'], ['↔','leftrightarrow'],
] as const

export const quickSymbols: Record<string, string> = {
  '@a': '\\alpha', '@b': '\\beta', '@g': '\\gamma', '@d': '\\delta', '@t': '\\theta', '@l': '\\lambda',
  '@m': '\\mu', '@p': '\\pi', '@s': '\\sigma', '@f': '\\varphi', '@w': '\\omega',
}
export const defaultKeys = structures.map((_, i) => `Ctrl+${i + 1}`)
const storageKey = 'margin.formula.keys.v1'
const validKey = (key: string) => /^(Ctrl|Alt)\+[A-Z0-9]$/.test(key) && !/^Ctrl\+[ACVXYZ]$/.test(key)

export function loadFormulaKeys() {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (Array.isArray(saved) && saved.length === structures.length && new Set(saved).size === saved.length &&
        saved.every(k => typeof k === 'string' && validKey(k))) return saved as string[]
  } catch { /* Local storage can be unavailable in a private browsing context. */ }
  return defaultKeys
}

export function saveFormulaKeys(keys: string[]) {
  try {localStorage.setItem(storageKey, JSON.stringify(keys)); return true} catch {return false}
}

export function formulaChord(e: Pick<KeyboardEvent, 'code'|'altKey'|'ctrlKey'|'shiftKey'|'metaKey'|'isComposing'>) {
  if (e.isComposing || e.shiftKey || e.metaKey || e.altKey === e.ctrlKey) return
  const match = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(e.code)
  if (!match) return
  const key = `${e.altKey ? 'Alt' : 'Ctrl'}+${match[1] ?? match[2]}`
  return validKey(key) ? key : undefined
}
