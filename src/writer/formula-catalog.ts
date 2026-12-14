export const formulaCategories = ['常用结构', '函数与微积分', '括号与修饰', '希腊字母', '运算与关系', '矩阵', '常用公式'] as const
export type FormulaCategory = typeof formulaCategories[number]
export type FormulaTool = {
  id: string
  name: string
  command: string
  preview: string
  latex: string
  category: FormulaCategory
  glyph?: string
}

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

type Entry = readonly [command: string, ...Template]
const moreFunctions: Entry[] = [
  ['prod', '连乘', '\\prod_{i=1}^n', '\\prod_{#?}^{#?}#0'],
  ['iint', '二重积分', '\\iint_D', '\\iint_{#?}#0\\,\\mathrm{d}{#?}'],
  ['iiint', '三重积分', '\\iiint_V', '\\iiint_{#?}#0\\,\\mathrm{d}{#?}'],
  ['oint', '闭合积分', '\\oint_C', '\\oint_{#?}#0\\,\\mathrm{d}{#?}'],
  ['arcsin', '反正弦', '\\arcsin x', '\\arcsin\\left(#0\\right)'],
  ['arccos', '反余弦', '\\arccos x', '\\arccos\\left(#0\\right)'],
  ['arctan', '反正切', '\\arctan x', '\\arctan\\left(#0\\right)'],
  ['exp', '指数函数', 'e^x', 'e^{#0}'],
  ['cot', '余切', '\\cot x', '\\cot\\left(#0\\right)'], ['sec', '正割', '\\sec x', '\\sec\\left(#0\\right)'],
  ['csc', '余割', '\\csc x', '\\csc\\left(#0\\right)'], ['sinh', '双曲正弦', '\\sinh x', '\\sinh\\left(#0\\right)'],
  ['cosh', '双曲余弦', '\\cosh x', '\\cosh\\left(#0\\right)'], ['tanh', '双曲正切', '\\tanh x', '\\tanh\\left(#0\\right)'],
  ['max', '最大值', '\\max f', '\\max_{#?}#0'], ['min', '最小值', '\\min f', '\\min_{#?}#0'],
]
const modifiers: Entry[] = [
  ['bracket', '方括号', '[\\square]', '\\left[#0\\right]'], ['brace', '花括号', '\\{\\square\\}', '\\left\\{#0\\right\\}'],
  ['langle', '尖括号', '\\langle x\\rangle', '\\left\\langle #0\\right\\rangle'], ['norm', '范数', '\\|x\\|', '\\left\\|#0\\right\\|'],
  ['lfloor', '向下取整', '\\lfloor x\\rfloor', '\\left\\lfloor #0\\right\\rfloor'],
  ['lceil', '向上取整', '\\lceil x\\rceil', '\\left\\lceil #0\\right\\rceil'],
  ['binom', '二项式', '\\binom{n}{k}', '\\binom{#0}{#?}'], ['root', '多次根号', '\\sqrt[n]{x}', '\\sqrt[#?]{#0}'],
  ['vec', '向量', '\\vec{x}', '\\vec{#0}'], ['hat', '帽号', '\\hat{x}', '\\hat{#0}'],
  ['bar', '上短线', '\\bar{x}', '\\bar{#0}'], ['tilde', '波浪号', '\\tilde{x}', '\\tilde{#0}'],
  ['dot', '单点', '\\dot{x}', '\\dot{#0}'], ['ddot', '双点', '\\ddot{x}', '\\ddot{#0}'],
  ['overline', '上划线', '\\overline{AB}', '\\overline{#0}'], ['underline', '下划线', '\\underline{AB}', '\\underline{#0}'],
  ['overbrace', '上花括号', '\\overbrace{a+b}', '\\overbrace{#0}^{#?}'], ['underbrace', '下花括号', '\\underbrace{a+b}', '\\underbrace{#0}_{#?}'],
  ['overrightarrow', '长向量', '\\overrightarrow{AB}', '\\overrightarrow{#0}'], ['scripts', '上下标', 'x_i^n', '#@_{#?}^{#?}'],
  ['mathrm', '正体', '\\mathrm{Ab}', '\\mathrm{#0}'], ['mathbf', '粗体', '\\mathbf{Ab}', '\\mathbf{#0}'],
  ['mathbb', '黑板粗体', '\\mathbb{R}', '\\mathbb{#0}'], ['mathcal', '花体', '\\mathcal{L}', '\\mathcal{#0}'],
]

type SymbolEntry = readonly [glyph: string, command: string, name: string]
const basic: SymbolEntry[] = [
  ['±','pm','正负号'], ['×','times','乘号'], ['÷','div','除号'], ['·','cdot','点乘'], ['≠','ne','不等于'],
  ['≈','approx','约等于'], ['≤','le','小于等于'], ['≥','ge','大于等于'], ['→','to','右箭头'], ['∞','infty','无穷大'],
]
const letters: SymbolEntry[] = [
  ['α','alpha','阿尔法'], ['β','beta','贝塔'], ['γ','gamma','伽马'], ['δ','delta','德尔塔'], ['ε','varepsilon','埃普西隆'],
  ['ζ','zeta','泽塔'], ['η','eta','伊塔'], ['θ','theta','西塔'], ['ι','iota','约塔'], ['κ','kappa','卡帕'],
  ['λ','lambda','兰姆达'], ['μ','mu','缪'], ['ν','nu','纽'], ['ξ','xi','克西'], ['π','pi','圆周率'], ['ρ','rho','柔'],
  ['σ','sigma','西格玛'], ['τ','tau','陶'], ['υ','upsilon','宇普西隆'], ['φ','varphi','斐'], ['χ','chi','卡方'],
  ['ψ','psi','普西'], ['ω','omega','欧米伽'], ['Γ','Gamma','大写伽马'], ['Δ','Delta','大写德尔塔'], ['Θ','Theta','大写西塔'],
  ['Λ','Lambda','大写兰姆达'], ['Π','Pi','大写派'], ['Σ','Sigma','大写西格玛'], ['Φ','Phi','大写斐'],
  ['Ψ','Psi','大写普西'], ['Ω','Omega','大写欧米伽'],
]
const moreLetters: SymbolEntry[] = [
  ['Ξ','Xi','大写克西'], ['Υ','Upsilon','大写宇普西隆'], ['ϵ','epsilon','变体埃普西隆'], ['ϑ','vartheta','变体西塔'],
  ['ϖ','varpi','变体派'], ['ϱ','varrho','变体柔'], ['ς','varsigma','变体西格玛'], ['ϕ','phi','变体斐'],
]
const relations: SymbolEntry[] = [
  ['∓','mp','负正号'], ['∘','circ','复合'], ['⊕','oplus','直和'], ['⊗','otimes','张量积'], ['∂','partial','偏微分'],
  ['∇','nabla','梯度'], ['∏','prod','连乘号'], ['∫','int','积分号'], ['∈','in','属于'], ['∉','notin','不属于'],
  ['⊂','subset','子集'], ['⊆','subseteq','包含于或等于'], ['⊃','supset','包含'], ['⊇','supseteq','包含或等于'],
  ['∩','cap','交集'], ['∪','cup','并集'], ['∅','emptyset','空集'], ['∀','forall','任意'], ['∃','exists','存在'],
  ['¬','neg','逻辑非'], ['∧','land','逻辑与'], ['∨','lor','逻辑或'], ['⇒','Rightarrow','推出'], ['⇔','Leftrightarrow','等价'],
  ['∝','propto','正比'], ['≡','equiv','恒等于'], ['∼','sim','相似'], ['⊥','perp','垂直'], ['∥','parallel','平行'],
  ['∠','angle','角'], ['←','leftarrow','左箭头'], ['↔','leftrightarrow','双向箭头'],
]
const moreRelations: SymbolEntry[] = [
  ['↑','uparrow','上箭头'], ['↓','downarrow','下箭头'], ['↦','mapsto','映射'], ['⇐','Leftarrow','反向推出'],
  ['⟶','longrightarrow','长右箭头'], ['⟵','longleftarrow','长左箭头'], ['≪','ll','远小于'], ['≫','gg','远大于'],
  ['≃','simeq','渐近相等'], ['≅','cong','全等'], ['∣','mid','整除'], ['∤','nmid','不能整除'], ['∖','setminus','差集'],
  ['∄','nexists','不存在'], ['∴','therefore','所以'], ['∵','because','因为'], ['△','triangle','三角形'], ['°','degree','角度'],
  ['⋯','cdots','居中省略号'], ['…','ldots','省略号'], ['⋮','vdots','竖省略号'], ['⋱','ddots','对角省略号'],
]
const symbolPair = ([glyph, command]: SymbolEntry) => [glyph, command] as const
export const greek = letters.map(symbolPair)
export const operators = relations.map(symbolPair)
export const commonSymbols = [...basic.map(symbolPair), ...['pi','alpha','beta','theta','lambda','Delta'].map(c => greek.find(([, command]) => command === c)!)]

export const matrixEnvironments = {
  pmatrix: '圆括号矩阵', bmatrix: '方括号矩阵', vmatrix: '行列式', matrix: '无括号矩阵', Bmatrix: '花括号矩阵', Vmatrix: '双竖线矩阵',
} as const
export type MatrixEnvironment = keyof typeof matrixEnvironments
export const maxMatrixSize = 6

export function matrixLatex(env: MatrixEnvironment, rows: number, columns: number) {
  if (!Object.hasOwn(matrixEnvironments, env) || ![rows, columns].every(n => Number.isInteger(n) && n >= 1 && n <= maxMatrixSize)) {
    throw new RangeError('矩阵类型或尺寸无效')
  }
  const row = Array(columns).fill('#?').join(' & ')
  const cells = Array(rows).fill(row).join(' \\\\ ').replace('#?', '#0')
  return `\\begin{${env}}${cells}\\end{${env}}`
}

const matrices: Entry[] = (Object.keys(matrixEnvironments) as MatrixEnvironment[]).map(env => {
  const latex = matrixLatex(env, 2, 2)
  return [env, matrixEnvironments[env], latex.replace(/#[0?]/g, '\\square'), latex]
})
matrices.push(
  ['cases', '分段函数', '\\begin{cases}a&x>0\\\\b&x\\le 0\\end{cases}', '\\begin{cases}#0 & #? \\\\ #? & #?\\end{cases}'],
  ['aligned', '多行对齐', '\\begin{aligned}x&=a\\\\y&=b\\end{aligned}', '\\begin{aligned}#0 &= #? \\\\ #? &= #?\\end{aligned}'],
)

function template(category: FormulaCategory, command: string, [name, preview, latex]: Template): FormulaTool {
  return {id: command, name, command, preview, latex, category}
}

function symbol(category: FormulaCategory, [glyph, tex, name]: SymbolEntry): FormulaTool {
  // Keep the standalone operator separate from its template with limits.
  const command = tex === 'int' || tex === 'prod' ? `${tex}op` : tex
  return {id: command, name, command, preview: `\\${tex}`, latex: `\\${tex}`, category, glyph}
}

const structureCommands = ['frac','sqrt','sup','sub','paren','abs','sum','int']
const functionCommands = ['sin','cos','tan','log','ln','lim','derivative','pdv']
const exampleCommands = ['pythagoras','area','slope','quadratic','mean','square']
export const formulaCatalog: FormulaTool[] = [
  ...structures.map((t, i) => template('常用结构', structureCommands[i], t)),
  ...functions.map((t, i) => template('函数与微积分', functionCommands[i], t)),
  ...moreFunctions.map(([command, ...t]) => template('函数与微积分', command, t)),
  ...modifiers.map(([command, ...t]) => template('括号与修饰', command, t)),
  ...[...letters, ...moreLetters].map(s => symbol('希腊字母', s)),
  ...[...basic, ...relations, ...moreRelations].map(s => symbol('运算与关系', s)),
  ...matrices.map(([command, ...t]) => template('矩阵', command, t)),
  ...examples.map(([name, latex], i) => template('常用公式', exampleCommands[i], [name, latex, latex])),
]

const aliases: Record<string, string> = {
  frac: '分式 除法 fraction dfrac tfrac', sqrt: '平方根 square root', root: '开方 n次根式', sup: '乘方 幂 指数 power ^',
  sub: '下角标 _', paren: '小括号 圆括号 left', abs: '模长 绝对值', sum: '累加 求和符号', int: '定积分 integral',
  ne: 'neq', le: 'leq', ge: 'geq', to: 'rightarrow 趋于', infty: 'infinity 无限', pi: '派', lambda: '拉姆达',
  pmatrix: '小括号矩阵', vmatrix: '行列式矩阵 determinant', cases: '分段 方程组', aligned: '方程组 对齐',
}

/** Command completion is case-sensitive first so /Pi, /pi and /Bmatrix remain distinct. */
export function searchTools(query: string): FormulaTool[] {
  const text = query.trim().replace(/^[/\\]/, '').trim()
  if (!text) return formulaCatalog
  const lower = text.toLowerCase()
  const matches: FormulaTool[][] = [[], [], [], [], [], []]
  for (const tool of formulaCatalog) {
    const {command, name, glyph} = tool
    if (command === text || glyph === text || name === text) matches[0].push(tool)
    else if (command.toLowerCase() === lower) matches[1].push(tool)
    else if (command.startsWith(text) || name.startsWith(text)) matches[2].push(tool)
    else if (command.toLowerCase().startsWith(lower)) matches[3].push(tool)
    else if (name.includes(text) || aliases[command]?.includes(lower)) matches[4].push(tool)
    else if (command.toLowerCase().includes(lower) || tool.category.includes(text)) matches[5].push(tool)
  }
  return matches.flat()
}
