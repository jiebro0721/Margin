import { zipSync } from 'fflate'
import type { ImportResult, Manuscript } from '../core/model.ts'
import { patchWord, readWord, type WordImage } from './word-reader.ts'

export interface ImportResultOfBytes { data: Uint8Array; warnings: string[] }

export async function importDocx(data: Uint8Array): Promise<ImportResult<Manuscript>> {
  const { source, warnings } = readWord(data)
  return { content: { kind: 'manuscript', source }, warnings }
}

export async function exportDocx(source: string, original?: Uint8Array): Promise<ImportResultOfBytes> {
  const warnings = new Set<string>()
  let images: WordImage[] | undefined
  if (original) {
    let word = readWord(original)
    images = word.images
    if (!word.active) {
      // Existing projects predate image markers and per-grid layout comments.
      // Match their original projection before deciding to rebuild the package.
      const markers = /% margin-(?:image|table|number|list):/
      if (markers.test(word.source) && !markers.test(source)) word = readWord(original, true)
      if (source === word.source) return { data: new Uint8Array(original), warnings: [] }
      if (await patchWord(word, source)) return { data: zipSync(word.parts, { level: 3 }), warnings: [] }
    }
    warnings.add('无法安全回填全部改动，已按当前正文重建 Word。原有版式、图片、批注、修订、页眉页脚等可能丢失。原件未改动。')
    for (const message of word.warnings) warnings.add(message)
  }
  const { buildWord } = await import('./word-writer.ts')
  const data = await buildWord(source, warnings, images)
  return { data, warnings: [...warnings] }
}
