import type { TexBlock } from './model.ts'
import { inlineSupported, parseTable, readableText, type TexTable } from './tex-table.ts'
import { afterOptions, skipSpace, tokenize } from './tex-text.ts'

export interface ListItem {
  ordered: boolean; marker: string; depth: number; instance: number; start: number; pattern: string; explicit?: boolean; ordinal: number
}
export interface FlowBlock extends Omit<TexBlock, 'kind'> {
  kind: TexBlock['kind'] | 'table' | 'image'
  table?: TexTable
  image?: number
  item?: ListItem
  marker?: string
  readonly?: boolean
}

/** The source parser keeps each table indivisible. Both paper and DOCX export
 * resolve its internal cells and the list context from the same original ranges. */
export function flowBlocks(source: string, blocks: TexBlock[]): FlowBlock[] {
  const result: FlowBlock[] = []
  const lists: Omit<ListItem, 'marker'>[] = []
  let last = 0, instance = 0, marker: string | undefined
  const images = source.includes('% margin-image:')
  function gap(end: number) {
    const text = source.slice(last, end)
    if (!/\\(?:begin|end)\b|% margin-/.test(text)) return
    const tokens = tokenize(text)
    for (const [i, token] of tokens.entries()) {
      const {value, env, start} = token
      const image = images && /^% margin-image:([1-9]\d{0,6})$/.exec(value)
      if (image && (last + start === 0 || /[\r\n]/.test(source[last + start - 1]))) {
        const from = last + start, to = last + token.end
        result.push({kind: 'image', image: Number(image[1]) - 1, start: from, from, end: to, to, text: value})
      }
      const heading = /^% margin-number:([^\\{}]{1,100})$/.exec(value)
      if (heading) marker = heading[1]
      if (!env || !['enumerate', 'itemize', 'description'].includes(env)) continue
      if (value === '\\end') {lists.pop(); continue}
      const ordered = env === 'enumerate'
      const hint = tokens[i + 1]?.value.match(/^% margin-list:([0-8]):(\d{1,9}):([^\\{}]{1,100})$/)
      const arg = tokens[skipSpace(tokens, i + 1)]
      const options = arg?.value === '[' && arg.close !== undefined ? text.slice(arg.end, tokens[arg.close].start) : ''
      const next = Number(hint?.[2] ?? /\bstart\s*=\s*(\d{1,8})\b/.exec(options)?.[1] ?? 1)
      const pattern = hint?.[3] ?? (ordered ? '%1.' : '•')
      lists.push({ordered, depth: hint ? +hint[1] : lists.length, ordinal: next, start: next, pattern, instance: ++instance})
    }
  }
  for (const block of blocks) {
    gap(block.start)
    last = block.end
    const table = block.kind === 'raw' ? parseTable(block.text, block.from) : undefined
    if (table) result.push({...block, kind: 'table', table})
    else if (block.kind === 'item' || block.kind === 'raw' && /^\\item\b/.test(block.text)) {
      const list = lists.at(-1)
      const prefix = source.slice(block.start, block.kind === 'item' ? block.from : block.end)
      const tokens = tokenize(prefix)
      const option = tokens.find(t => t.value === '[' && t.close !== undefined)
      const label = option ? readableText(prefix.slice(option.end, tokens[option.close!].start)) : undefined
      const context = list ?? {ordered: false, depth: 0, pattern: '•', start: 1, ordinal: 1, instance: 0}
      const item = {...context, explicit: !!option, marker: label ?? context.pattern.replaceAll('%1', String(context.ordinal))}
      if (list && !option) list.ordinal++
      const from = block.kind === 'item' ? block.from : block.start + (tokens[afterOptions(tokens, 1)]?.start ?? prefix.length)
      const text = source.slice(from, block.to)
      result.push({...block, kind: 'item', from, text, item, readonly: block.kind === 'raw' || !inlineSupported(text)})
    } else result.push(marker && block.kind.endsWith('section') ? {...block, marker} : block)
    marker = undefined
  }
  if (images) gap(source.length)
  return result
}
