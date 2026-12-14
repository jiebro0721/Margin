import { toBase64 } from '../core/project.ts'
import { readOffice, xml } from './ooxml.ts'

export type XmlNode = Element | null | undefined

// Match by local name: producers need not use the conventional p:, a: and r: prefixes.
export function child(node: XmlNode, ...path: string[]): Element | undefined {
  for (const name of path) {
    node = node?.firstElementChild
    while (node && node.localName !== name) node = node.nextElementSibling
  }
  return node ?? undefined
}

export function children(node: XmlNode, name?: string) {
  return Array.from(node?.children ?? []).filter(el => !name || el.localName === name)
}

export function descendants(node: XmlNode, name: string) {
  return Array.from(node?.getElementsByTagNameNS('*', name) ?? [])
}

export function number(node: XmlNode, key: string, fallback = 0) {
  const raw = node?.getAttribute(key)
  const value = raw ? Number(raw) : NaN
  return Number.isFinite(value) ? value : fallback
}

export function flag(value: string | null | undefined) {
  return value === '1' || value === 'true' || value === 'on'
}

export function relId(node: XmlNode, key = 'id') {
  // A slide reference carries *both* an integer id and a namespaced relationship id.
  return Array.from(node?.attributes ?? []).find(a => a.namespaceURI && a.localName === key)?.value
}

/** Resolve only within the in-memory package. Never pass a target to URL/fetch or the filesystem. */
function resolvePart(source: string, target: string) {
  try { target = decodeURIComponent(target) } catch { return }
  if (!target || /[:\\?#\0]/.test(target) || target.startsWith('//')) return
  const parts = target.startsWith('/') ? [] : source.split('/').slice(0, -1)
  for (const part of target.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.pop()) return
    } else parts.push(part)
  }
  return parts.join('/')
}

function imageType(data: Uint8Array) {
  if (data.length < 12) return
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => data[i] === n)) return 'png'
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return 'jpeg'
  if (String.fromCharCode(...data.subarray(0, 4)) === 'RIFF' &&
      String.fromCharCode(...data.subarray(8, 12)) === 'WEBP') return 'webp'
}

export function checkedImage(src: string | undefined) {
  const mime = src?.match(/^data:image\/(png|jpeg|webp);base64,/)
  if (src && mime) {
    const payload = src.slice(mime[0].length)
    if (payload.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(payload) &&
      imageType(Uint8Array.from(atob(payload.slice(0, 16)), c => c.charCodeAt(0))) === mime[1]) return src
  }
  throw new Error('演示图片必须是内嵌的 PNG、JPEG 或 WebP。')
}

interface Relation { type: string; path: string }

export function relationshipsPath(source: string) {
  const split = source.lastIndexOf('/') + 1
  return `${source.slice(0, split)}_rels/${source.slice(split)}.rels`
}

export function presentationParts(data: Uint8Array, warn: (message: string) => void) {
  const files = readOffice(data)
  const roots = new Map<string, Element>()
  const relationships = new Map<string, Map<string, Relation>>()
  const images = new Map<string, string>()
  const ambiguous = new Set<string>()
  if (Object.keys(files).some(p => !p.endsWith('/') && /(?:vbaProject\.bin|\/embeddings\/|\/activeX\/)/i.test(p))) {
    warn('未导入宏、ActiveX 或嵌入式文件；不会执行这些内容。')
  }

  function root(part?: string) {
    if (!part || !Object.hasOwn(files, part)) return
    if (!roots.has(part)) roots.set(part, xml(files[part]).documentElement)
    return roots.get(part)
  }

  function related(source: string, type: string, id?: string) {
    if (!relationships.has(source)) {
      const rels = root(relationshipsPath(source))
      const refs = new Map<string, Relation>()
      const seen = new Set<string>()
      for (const rel of children(rels, 'Relationship')) {
        const key = rel.getAttribute('Id')
        if (key && seen.has(key)) ambiguous.add(source)
        if (key) seen.add(key)
        const kind = rel.getAttribute('Type')?.split('/').pop()
        const target = resolvePart(source, rel.getAttribute('Target') ?? '')
        if (!target || rel.getAttribute('TargetMode')?.toLowerCase() === 'external') {
          warn('已忽略外部链接或无效的文件引用，未访问外部资源。')
        } else if (key && kind) refs.set(key, { type: kind, path: target })
      }
      relationships.set(source, refs)
    }
    const refs = relationships.get(source)!
    const entry = id === undefined ? Array.from(refs.values()).find(r => r.type === type) : refs.get(id)
    return entry?.type === type ? entry.path : undefined
  }

  function image(source: string, blip: XmlNode) {
    const id = relId(blip, 'embed')
    const path = id && related(source, 'image', id)
    if (!path || !Object.hasOwn(files, path)) return
    if (!images.has(path)) {
      const bytes = files[path]
      const mime = imageType(bytes)
      if (!mime) return
      images.set(path, `data:image/${mime};base64,${toBase64(bytes)}`)
    }
    return images.get(path)
  }
  return { root, related, image, files, ambiguous }
}

export type PresentationParts = ReturnType<typeof presentationParts>
