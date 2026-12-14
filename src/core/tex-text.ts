/** Token boundaries always refer to the original string, including CRLFs and surrogate pairs. */
export interface Token {
  value: string
  start: number
  end: number
  env?: string
  close?: number
}

const literalEnvs = new Set(['verbatim', 'verbatim*', 'Verbatim', 'lstlisting', 'minted', 'comment'])
const mathEnvs = new Set([
  'matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'smallmatrix',
  'array', 'cases', 'aligned', 'alignedat', 'gathered', 'split',
])

/** Subenvironments with no independent labels, counters or document structure. */
export function safeMathEnv(name?: string) {
  return name !== undefined && mathEnvs.has(name)
}

/** Pair delimiters once, without recursive descent even for incomplete, deeply nested input. */
export function tokenize(source: string): Token[] {
  const pattern = /\\(begin|end)\s*\{\s*([\w@.*-]+)\s*\}|\\[A-Za-z@]+|\\[\s\S]?|%[^\r\n]*|\s+|\$\$?|<[-+.:,\d@!|*a-zA-Z() \t]+>|[^\\%${}\[\]\s*<&]+|[\s\S]/g
  const tokens: Token[] = []
  const braces: number[] = []
  const options: number[][] = [[]]
  const environments: number[] = []
  const math = new Map<string, number>()
  const pair = (open: number | undefined) => {
    if (open !== undefined) tokens[open].close = tokens.length
  }
  for (let m; (m = pattern.exec(source));) {
    const start = m.index
    const env = m[2]
    let value = env ? `\\${m[1]}` : m[0]
    if (value === '\\begin' && literalEnvs.has(env)) {
      const stop = `\\end{${env}}`
      const end = source.indexOf(stop, pattern.lastIndex)
      pattern.lastIndex = end < 0 ? source.length : end + stop.length
      value = env === 'comment' ? '%' : '\\literal'
    } else if (value === '\\verb') {
      let at = pattern.lastIndex
      if (source[at] === '*') at++
      const delimiter = source[at]
      if (delimiter && !/\s/.test(delimiter)) {
        at++
        while (at < source.length && !/[\r\n]/.test(source[at]) && source[at] !== delimiter) at++
        pattern.lastIndex = at + Number(source[at] === delimiter)
      }
    } else if (value === '\\begin' && env) {
      environments.push(tokens.length)
    } else if (value === '\\end' && env) {
      if (tokens[environments.at(-1)!]?.env === env) pair(environments.pop())
    } else if (value === '{') {
      braces.push(tokens.length)
      options.push([])
    } else if (value === '}' && braces.length) {
      pair(braces.pop())
      options.pop()
    } else if (value === '[') options.at(-1)!.push(tokens.length)
    else if (value === ']') pair(options.at(-1)!.pop())
    else if (['\\[', '\\(', '$', '$$'].includes(value) && !math.has(value)) {
      math.set(value, tokens.length)
    } else if (['\\]', '\\)', '$', '$$'].includes(value)) {
      const open = value === '\\]' ? '\\[' : value === '\\)' ? '\\(' : value
      pair(math.get(open))
      math.delete(open)
    }
    tokens.push({ value, start, end: pattern.lastIndex, env })
  }
  return tokens
}

export function skipSpace(tokens: Token[], i: number) {
  while (i < tokens.length && /^[\s%]/.test(tokens[i].value)) i++
  return i
}

/** Preserve the argument and command as separate ranges for source edits. */
export function bracedArgument(tokens: Token[], i: number, allowStar = false) {
  let arg = skipSpace(tokens, i + 1)
  const star = allowStar && tokens[arg]?.value === '*'
  if (star) arg = skipSpace(tokens, arg + 1)
  const close = tokens[arg]?.close
  if (tokens[arg]?.value !== '{' || close === undefined) return
  return {arg, close, star, from: tokens[arg].end, to: tokens[close].start}
}

/** Return the next argument after a star, overlays and optional short titles/labels. */
export function afterOptions(tokens: Token[], i: number) {
  i = skipSpace(tokens, i)
  if (tokens[i]?.value === '*') i = skipSpace(tokens, i + 1)
  while (i < tokens.length) {
    const { value, close } = tokens[i]
    if (value === '[' && close !== undefined) i = skipSpace(tokens, close + 1)
    else if (value.startsWith('<') && value.endsWith('>')) i = skipSpace(tokens, i + 1)
    else break
  }
  return i
}

const escapes = new Map(Object.entries({
  '\\': '\\textbackslash{}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}',
  '{': '\\{', '}': '\\}', '#': '\\#', '$': '\\$', '%': '\\%', '&': '\\&', '_': '\\_',
}))

export function escapeTex(value: string) {
  return value.replace(/[\\~^{}#$%&_]/g, char => escapes.get(char)!)
}

const symbols = new Map([...escapes].map(([char, tex]) => [tex.replace('{}', ''), char]))
for (const [command, display] of Object.entries({
  LaTeX: 'LaTeX', TeX: 'TeX', ldots: '…', dots: '…', enspace: ' ', quad: ' ', qquad: ' ',
  and: '、', today: '\\today', ',': ' ', ';': ' ', ' ': ' ', '!': '',
})) symbols.set(`\\${command}`, display)

const wrappers = new Set([
  '\\textbf', '\\textit', '\\texttt', '\\textsf', '\\textrm', '\\textsc', '\\textnormal', '\\textup',
  '\\emph', '\\underline', '\\sout', '\\mbox', '\\url', '\\textcolor', '\\href', '\\alert', '\\structure',
  '\\only', '\\uncover', '\\visible', '\\onslide', '\\text', '\\mathrm', '\\mathbf',
])

export function inlineCommand(value: string) {
  return symbols.has(value) || wrappers.has(value) || ['\\\\', '\\newline', '\\linebreak', '\\ref', '\\eqref'].includes(value)
}

/** Plain-text projection, not macro expansion: unknown names and math expressions stay visible. */
export function plainTex(value: string) {
  const tokens = tokenize(value)
  const closing = new Set<number>()
  const parts: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const v = token.value
    if (closing.has(i)) continue
    if (v.startsWith('%')) {
      if (/^(?:\r\n?|\n)/.test(tokens[i + 1]?.value ?? '')) i++
    } else if (v === '\\\\' || v === '\\newline' || v === '\\linebreak' || v === '\\par') {
      parts.push('\n')
      if (tokens[i + 1]?.value === '[' && tokens[i + 1].close !== undefined) i = tokens[i + 1].close!
    } else if (symbols.has(v)) {
      parts.push(symbols.get(v)!)
      if (tokens[i + 1]?.value === '{' && tokens[i + 1].close === i + 2) i += 2
    } else if (['$', '$$', '\\(', '\\['].includes(v) && token.close !== undefined) {
      closing.add(token.close)
    } else if (wrappers.has(v) || v === '\\label' || v === '\\pause') {
      let arg = afterOptions(tokens, i + 1)
      if (v === '\\pause') {
        i = arg - 1
        continue
      }
      if ((v === '\\href' || v === '\\textcolor') && tokens[arg]?.value === '{' && tokens[arg].close !== undefined) {
        arg = skipSpace(tokens, tokens[arg].close! + 1)
      }
      const end = tokens[arg]?.close
      if (tokens[arg]?.value === '{' && end !== undefined) {
        closing.add(end)
        i = v === '\\label' ? end : arg
      } else parts.push(v)
    } else if (v === '\\verb') {
      parts.push(value.slice(token.start, token.end).replace(/^\\verb\*?(.)(.*)\1$/, '$2'))
    } else if (token.env) parts.push(value.slice(token.start, token.end))
    else parts.push(/^\s/.test(v) ? ' ' : v.replaceAll('~', ' '))
  }
  return parts.join('').replace(/ +/g, ' ').replace(/ *\n */g, '\n').trim()
}
