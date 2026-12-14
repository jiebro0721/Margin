import { escapeTex } from '../core/tex-text.ts'
import { child, children, enabled } from './xml.ts'

export type Mutation = () => void
export interface TextRegion {from: number; to: number; paragraph: Element}
interface Piece {text: string; mask: number}
const styles = [ ['b', 'textbf'], ['i', 'textit'], ['u', 'underline'] ] as const
const symbols = new Map(Array.from('\\~^{}#$%&_', c => [escapeTex(c), c]))

export function runStyles(props?: Element) {
  return styles.filter(([key]) => enabled(child(props, key))).map(([, name]) => `\\${name}{`)
}

// Accept only literal Word text escaped by the importer and the three format commands
// produced by the editor. In particular, never decode arbitrary input with plainTex.
export function literal(value: string) {
  if (/[\x00-\x1f\ud800-\udfff\ufffe\uffff]/u.test(value)) return
  const decoded = value.replace(/\\(?:text(?:backslash|asciitilde|asciicircum)\{\}|[{}#$%&_])/g, s => symbols.get(s)!)
  if (escapeTex(decoded) === value) return decoded
}

function pieces(value: string) {
  const result: Piece[] = []
  const stack = [0]
  let start = 0
  const flush = (end: number) => {
    if (end === start) return true
    const text = literal(value.slice(start, end))
    if (text === undefined) return false
    result.push({text, mask: stack.at(-1)!})
    return true
  }
  for (const token of value.matchAll(/\\(textbf|textit|underline)\{|\\text(?:backslash|asciitilde|asciicircum)\{\}|\\.|}/g)) {
    if (!token[1] && token[0] !== '}') continue
    if (!flush(token.index) || result.length > 2048) return
    if (token[1]) {
      const bit = 1 << styles.findIndex(([, name]) => name === token[1])
      if (stack.at(-1)! & bit) return
      stack.push(stack.at(-1)! | bit)
    } else {
      if (stack.length < 2 || token.index === start && value[start - 1] === '{') return
      stack.pop()
    }
    start = token.index + token[0].length
  }
  if (stack.length === 1 && flush(value.length)) return result
}

export function setText(node: Element, value: string) {
  node.textContent = value
  node.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
}

function create(el: Element, name: string) {
  return el.ownerDocument.createElementNS(el.namespaceURI, el.prefix ? `${el.prefix}:${name}` : name)
}

const propertyOrder = 'rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u'.split(' ')

function setFormat(run: Element, mask: number) {
  let props = child(run, 'rPr')
  for (const [i, [name]] of styles.entries()) {
    const on = !!(mask & (1 << i))
    let prop = child(props, name)
    if (enabled(prop) === on) continue
    if (!props) {props = create(run, 'rPr'); run.prepend(props)}
    if (!prop) {
      prop = create(run, name)
      const order = propertyOrder.indexOf(name)
      const after = [...props.children].find(el => {
        const key = propertyOrder.indexOf(el.localName)
        return key < 0 || key > order
      })
      props.insertBefore(prop, after ?? null)
    }
    // Explicit off defeats bold/italic/underline inherited from the paragraph or character style.
    const key = run.namespaceURI ? `${run.prefix || 'w'}:val` : 'val'
    prop.setAttributeNS(run.namespaceURI, key, name === 'u' ? on ? 'single' : 'none' : on ? '1' : '0')
  }
}

// Find the new boundaries between adjacent runs without style delimiters. Use only
// unchanged, unique context at each boundary. Decline ambiguous changes across fonts.
function boundaries(values: string[], next: string) {
  const prev = values.join('')
  const result = [0]
  let at = 0
  if (prev !== next && values.length > 1 && values.length * Math.max(prev.length, next.length) > 500000) return
  for (let i = 0; i + 1 < values.length; i++) {
    at += values[i].length
    if (prev === next) {result.push(at); continue}
    let best = -1
    for (const side of [-1, 1]) {
      for (let n = Math.min(16, side < 0 ? at : prev.length - at); n > 0; n--) {
        const start = side < 0 ? at - n : at
        const anchor = prev.slice(start, start + n)
        const match = next.indexOf(anchor)
        if (match < 0 || next.lastIndexOf(anchor) !== match || prev.indexOf(anchor) !== start || prev.lastIndexOf(anchor) !== start) continue
        const pos = match + at - start
        if (best >= 0 && pos !== best) return
        best = pos
        break
      }
    }
    if (best <= result.at(-1)! || best >= next.length) return
    result.push(best)
  }
  result.push(next.length)
  return result
}

/** Prepare changes to ordinary text runs, retaining their original properties. A format
 * boundary inside a run requires splitting just that run. Other siblings stay in place. */
export function patchRuns(region: TextRegion, value: string, mutations: Mutation[]) {
  const edited = pieces(value)
  if (!edited?.length) return false
  const p = region.paragraph
  const runs = children(p, 'r')
  if (!runs.length && !p.textContent?.trim()) {
    const run = create(p, 'r')
    run.append(create(run, 't'))
    runs.push(run)
    mutations.push(() => p.append(run))
  }
  const prior = runs.map(run => children(run, 't').map(t => t.textContent).join(''))
  const next = edited.map(r => r.text).join('')
  const same = prior.join('') === next
  // An equal number of runs alone is not evidence of correspondence: Word can split
  // ordinary text anywhere. Only take positional matches when each boundary was explicit.
  const delimited = runs.map(run => runStyles(child(run, 'rPr')).length > 0)
  const positional = runs.length === edited.length && !same && delimited.every((marked, i) => !i || marked || delimited[i - 1])
  const offsets = boundaries(positional ? edited.map(r => r.text) : prior, next)
  if (!offsets) return false
  let j = 0, at = 0
  for (const [i, run] of runs.entries()) {
    const replacement: Piece[] = []
    const end = offsets[i + 1]
    let start = offsets[i]
    while (start < end && j < edited.length) {
      const {text, mask} = edited[j]
      const until = Math.min(end, at + text.length)
      const part = text.slice(start - at, until - at)
      if (!part || /[\ud800-\udfff]/u.test(part)) return false
      replacement.push({text: part, mask})
      start = until
      if (until === at + text.length) {at = until; j++}
    }
    if (!replacement.length) continue
    const nodes = children(run, 't')
    if (replacement.length === 1) {
      const {text, mask} = replacement[0]
      if (text !== prior[i]) {
        const spans = boundaries(nodes.map(n => n.textContent ?? ''), text)
        if (!spans) return false
        for (const [k, node] of nodes.entries()) {
          const value = text.slice(spans[k], spans[k + 1])
          if (value !== node.textContent) mutations.push(() => setText(node, value))
        }
      }
      mutations.push(() => setFormat(run, mask))
      continue
    }
    if (nodes.length !== 1) return false
    mutations.push(() => {
      for (const piece of replacement) {
        const copy = run.cloneNode(true) as Element
        setFormat(copy, piece.mask)
        setText(child(copy, 't')!, piece.text)
        run.before(copy)
      }
      run.remove()
    })
  }
  return true
}
