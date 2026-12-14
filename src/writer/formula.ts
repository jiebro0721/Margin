import katex from 'katex'
import { safeMathEnv, tokenize } from '../core/tex-text.ts'

/** Keep the editor's acceptance check and the paper/print renderer in sync. */
export function renderFormula(tex: string, inline = false, macros?: Record<string,string>) {
  try {
    return katex.renderToString(tex, {displayMode: !inline, macros:macros&&{...macros}, trust: false, maxExpand: 250, maxSize: 18, strict: 'ignore', output: 'htmlAndMathml'})
  } catch {return undefined}
}

export function checkFormula(tex: string, macros?: Record<string,string>) {
  if (!tex.trim()) return '请先输入公式。'
  if (tex.length > 4096) return '公式较长，请在文稿源码中编辑。'
  if (/\\placeholder\b|\\sqrt(?:\[[^\]]*\])?\s*\{\s*\}|[\^_]\s*\{\s*\}/.test(tex)) return '还有空位未填写。'
  let depth = 0
  const tokens = tokenize(tex)
  for (const [i, {value, env, close}] of tokens.entries()) {
    if (safeMathEnv(env) && (value === '\\end' || (value === '\\begin' && close !== undefined))) continue
    if (/^\\[dt]?frac$/.test(value)) {
      let arg = i + 1
      for (let j = 0; j < 2; j++) {
        while (/^\s/.test(tokens[arg]?.value ?? '')) arg++
        if (tokens[arg]?.value !== '{') break
        const end = tokens[arg].close
        if (end === undefined) break
        if (!tex.slice(tokens[arg].end, tokens[end].start).trim()) return '还有空位未填写。'
        arg = end + 1
      }
    }
    if (value === '{' && ++depth > 48) return '公式嵌套较深，请在文稿源码中编辑。'
    if (value === '}') depth--
    if (['$', '$$', '\\(', '\\)', '\\[', '\\]'].includes(value)) return '这里只填公式内容，不需要外层定界符。'
    if (value.startsWith('%') || /^\\(?:begin|end|label|tag|notag|nonumber|verb|literal|(?:re)?newcommand|providecommand|[egx]?def|let|url|href|includegraphics|html\w*)$/.test(value)) {
      return '这段公式包含特殊命令，请在文稿源码中编辑。'
    }
  }
  return renderFormula(tex,false,macros) ? '' : '暂时无法排版，请检查括号和公式内容。'
}

/** Payload and delimiters have different ranges, including for escaped dollars and CRLF. */
export function inlineFormulas(text: string) {
  const ranges: {start: number; from: number; to: number; end: number}[] = []
  if (!text.includes('$') && !text.includes('\\(')) return ranges
  const tokens = tokenize(text)
  for (let i = 0; i < tokens.length; i++) {
    const {value, start, end, close} = tokens[i]
    if ((value === '$' || value === '\\(') && close !== undefined) {
      ranges.push({start, from: end, to: tokens[close].start, end: tokens[close].end})
      i = close
    }
  }
  return ranges
}
