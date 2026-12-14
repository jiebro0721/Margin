import {fromBase64, type Project} from '../core/project.ts'
import {readWord, type WordImage} from '../io/word-reader.ts'

const images=new WeakMap<NonNullable<Project['original']>,WordImage[]>()

/** Keep decoded images out of the source, edit history, and project save file. */
export function wordImages({original,content}:Project):WordImage[]|undefined {
  if (!original || !/\.docx$/i.test(original.name) || content.kind!=='manuscript' || !content.source.includes('% margin-image:')) return
  if (!images.has(original)) {
    try { images.set(original,readWord(fromBase64(original.base64)).images) }
    catch { images.set(original,[]) } // Paper shows a placeholder for each unreadable image.
  }
  return images.get(original)
}
