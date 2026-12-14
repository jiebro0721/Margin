import { readOffice, xml } from '../io/ooxml.ts'

// Look up local names, as Word, Word Online and other producers can choose different prefixes.
export const children = (node: Element | undefined, name: string) =>
  Array.from(node?.children ?? []).filter(el => el.localName === name)
export function child(node: Element | undefined, name: string) {
  for (let el = node?.firstElementChild; el; el = el.nextElementSibling) if (el.localName === name) return el
}
export const attr = (el: Element | undefined, name = 'val') => el?.getAttributeNS(el.namespaceURI, name) ?? el?.getAttribute(name) ?? ''
export const enabled = (el: Element | undefined) => !!el && !/^(?:0|off|none|false)$/i.test(attr(el))

export function wordDocument(data: Uint8Array) {
  const parts = readOffice(data)
  if (!parts['word/document.xml']) throw new Error('未找到 Word 正文，请选择有效的 DOCX 文件。')
  const doc = xml(parts['word/document.xml'])
  const body = child(doc.documentElement, 'body')
  if (!body || doc.documentElement.localName !== 'document') throw new Error('Word 正文结构无效。')
  return { parts, doc, body }
}
