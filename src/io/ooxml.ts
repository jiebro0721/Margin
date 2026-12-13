import { unzipSync } from 'fflate'

const MiB = 1024 * 1024

/** Read only in memory. fflate's filter runs before allocation of each inflated part. */
export function readOffice(data: Uint8Array): Record<string, Uint8Array> {
  if (data.length > 100 * MiB) throw new Error('Office 文件超过 100 MB，无法安全打开。')
  const sizes = new Map<string, number>()
  let total = 0
  const files = unzipSync(data, {
    filter({ name, size, originalSize, compression, attrs }) {
      const path = name.replace(/\/$/, '')
      if (!path || name.length > 1024 || /[\\:\x00-\x1f]/.test(path) ||
          path.split('/').some(p => !p || p === '.' || p === '..' || p === '__proto__') ||
          sizes.has(name) || (attrs >>> 28) === 10) {
        throw new Error('Office 压缩包含有不安全或重复的路径。')
      }
      total += originalSize
      if (sizes.size >= 5000 || !Number.isSafeInteger(total) || total > 200 * MiB ||
          originalSize > 64 * MiB || originalSize < 0 || size < 0 ||
          (compression === 0 && size !== originalSize) ||
          (originalSize > MiB && originalSize > size * 300)) {
        throw new Error('Office 压缩包的条目数量、解压大小或压缩比超过安全上限。')
      }
      sizes.set(name, originalSize)
      return true
    },
  })
  if (!sizes.size || [...sizes].some(([key, size]) => files[key]?.length !== size)) {
    throw new Error('Office 压缩包为空或文件长度不一致。')
  }
  return files
}

export function xml(data: Uint8Array): Document {
  if (data.length > 16 * MiB) throw new Error('Office XML 部件超过 16 MB，无法安全解析。')
  const encoding = data[0] === 0xff && data[1] === 0xfe ? 'utf-16le'
    : data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : 'utf-8'
  const text = new TextDecoder(encoding, { fatal: true }).decode(data)
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) throw new Error('拒绝包含 DTD 或实体声明的 Office XML。')
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  if (!doc.documentElement || doc.getElementsByTagNameNS('*', 'parsererror').length) {
    throw new Error('Office XML 格式错误，无法读取。')
  }
  return doc
}
