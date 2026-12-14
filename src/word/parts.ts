import { toBase64 } from '../core/project.ts'
import { xml } from '../io/ooxml.ts'
import { children } from './xml.ts'

const relationshipId = (el: Element, key: string) =>
  [...el.attributes].find(a => a.namespaceURI && a.localName === key)?.value

// Resolve a package URI relative to its owning part. Only keys of the in-memory ZIP are usable.
function partPath(owner: string, target: string) {
  try { target = decodeURIComponent(target) } catch { return }
  if (!target || /[:\\?#\x00-\x1f]/.test(target) || target.startsWith('//')) return
  const path = target.startsWith('/') ? [] : owner.split('/').slice(0, -1)
  for (const name of target.split('/')) {
    if (!name || name === '.') continue
    if (name === '..') {
      if (!path.pop()) return
    } else path.push(name)
  }
  return path.join('/')
}

function raster(bytes: Uint8Array) {
  if (bytes.length < 12) return
  const header = String.fromCharCode(...bytes.subarray(0, 12))
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'png'
  if (header.startsWith('\xff\xd8\xff')) return 'jpeg'
  if (header.startsWith('RIFF') && header.endsWith('WEBP')) return 'webp'
  if (/^GIF8[79]a/.test(header)) return 'gif'
}

export function wordParts(parts: Record<string, Uint8Array>, warnings: Set<string>) {
  const images = new Map<string, string>()
  const links = new Map<string, Map<string, string>>()
  let imageBytes = 0
  function related(owner: string, type: 'header' | 'footer' | 'image', node: Element, key = 'id') {
    if (!links.has(owner)) {
      const pos = owner.lastIndexOf('/') + 1
      const data = parts[owner.slice(0, pos) + '_rels/' + owner.slice(pos) + '.rels']
      const table = new Map<string, string>()
      for (const rel of children(data && xml(data).documentElement, 'Relationship')) {
        const id = rel.getAttribute('Id'), kind = rel.getAttribute('Type')?.split('/').pop()
        const mode = rel.getAttribute('TargetMode')?.trim().toLowerCase()
        if (!id || !kind || mode && mode !== 'internal') continue
        const path = partPath(owner, rel.getAttribute('Target') ?? '')
        if (path && Object.hasOwn(parts, path)) table.set(`${kind}:${id}`, path)
      }
      links.set(owner, table)
    }
    const id = relationshipId(node, key)
    return id && links.get(owner)!.get(`${type}:${id}`)
  }
  function image(owner: string, node: Element) {
    const first = (name: string) => node.getElementsByTagNameNS('*', name)[0] as Element | undefined
    const blip = first('blip'), vml = first('imagedata')
    const path = blip ? related(owner, 'image', blip, 'embed') : vml && related(owner, 'image', vml)
    if (!path) return
    if (!images.has(path)) {
      const bytes = parts[path], mime = raster(bytes)
      if (!mime || bytes.length > 16 * 1024 ** 2 || imageBytes + bytes.length > 48 * 1024 ** 2) return
      imageBytes += bytes.length
      images.set(path, `data:image/${mime};base64,${toBase64(bytes)}`)
    }
    const extent = first('extent') ?? first('ext'), properties = first('docPr')
    const dimension = (key: string) => {
      const emu = Number(extent?.getAttribute(key))
      return Number.isFinite(emu) && emu > 0 ? Math.min(4096, emu / 9525) : undefined
    }
    if (first('anchor') || vml || first('srcRect')?.attributes.length) warnings.add('浮动或裁剪图片按段内图片近似显示。')
    const alt = properties?.getAttribute('descr') || properties?.getAttribute('name') || '内嵌图片'
    return {src: images.get(path)!, width: dimension('cx'), height: dimension('cy'), alt: alt.slice(0, 256)}
  }
  return {related, image}
}
