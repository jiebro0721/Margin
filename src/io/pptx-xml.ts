import { strToU8 } from 'fflate'
import { xml } from './ooxml.ts'

type Span = { start: number; end: number }

// Only index markup already accepted by the bounded, DTD-free Office XML
// reader. Comments, processing instructions, CDATA and quoted '>' are opaque.
function spans(text: string, root: Element) {
  const nodes = root.ownerDocument.getElementsByTagName('*')
  const result = new Map<Element, Span>(), stack: Span[] = []
  let i = 0, offset = 0
  for (;;) {
    const start = text.indexOf('<', offset)
    if (start < 0) break
    const delimiter = text.startsWith('<!--', start) ? '-->' : text.startsWith('<![CDATA[', start) ? ']]>'
      : text.startsWith('<?', start) ? '?>' : undefined
    if (delimiter) {
      const end = text.indexOf(delimiter, start + 2)
      if (end < 0) return
      offset = end + delimiter.length
      continue
    }
    let j = start + 1
    for (; j < text.length && text[j] !== '>'; j++) {
      if (text[j] === '"' || text[j] === "'") {
        j = text.indexOf(text[j], j + 1)
        if (j < 0) return
      }
    }
    if (j >= text.length) return
    offset = j + 1
    if (text[start + 1] === '/') {
      const span = stack.pop()
      if (!span) return
      span.end = offset
    } else {
      const node = nodes[i++]
      if (!node || !text.startsWith(node.tagName, start + 1)) return
      const span = { start, end: offset }
      result.set(node, span)
      if (text[j - 1] !== '/') stack.push(span)
    }
  }
  return i === nodes.length && !stack.length ? result : undefined
}

// Avoid rewriting untouched siblings (notably timing, AlternateContent and
// vendor extensions) just because the serializer prefers another quote style,
// entity spelling or empty-tag syntax. Only accept a splice if reparsing it
// produces exactly the intended XML. Large/UTF-16 parts use normal serialization.
export function serializePart(root: Element, original?: Uint8Array) {
  const rendered = root.outerHTML
  const fallback = strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + rendered)
  const verified = xml(fallback).documentElement
  if (!original || original.length > 4 * 1024 * 1024 || original[0] === 0xff || original[0] === 0xfe ||
      root.ownerDocument.getElementsByTagName('*').length > 60000) return fallback
  const source = new TextDecoder('utf-8', { ignoreBOM: true }).decode(original)
  const oldRoot = xml(original).documentElement
  const oldSpans = spans(source, oldRoot), newSpans = spans(rendered, root)
  if (!oldSpans || !newSpans) return fallback
  const fragments: string[] = []
  let offset = 0
  const work: [Element, Element][] = [[oldRoot, root]]
  while (work.length) {
    const [a, b] = work.pop()!
    const same = a.tagName === b.tagName && a.namespaceURI === b.namespaceURI &&
      a.attributes.length === b.attributes.length && [...a.attributes].every(x => b.getAttribute(x.name) === x.value) &&
      a.childNodes.length === b.childNodes.length && [...a.childNodes].every((node, i) => {
        const other = b.childNodes[i]
        return node.nodeType === other.nodeType && (node.nodeType === 1 || node.isEqualNode(other))
      })
    if (same) {
      for (let i = a.children.length - 1; i >= 0; i--) work.push([a.children[i], b.children[i]])
    } else {
      const old = oldSpans.get(a)!, next = newSpans.get(b)!
      fragments.push(source.slice(offset, old.start), rendered.slice(next.start, next.end))
      offset = old.end
    }
  }
  const data = strToU8(fragments.join('') + source.slice(offset))
  try { if (xml(data).documentElement.isEqualNode(verified)) return data } catch { /* use the validated serializer output */ }
  return fallback
}
