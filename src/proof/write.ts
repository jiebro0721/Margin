import type { ProofRegion } from '../core/model.ts'
import { escapeTex, tokenize } from '../core/tex-text.ts'
import { selectLayer, type Box, type Layer } from './areas.ts'

export const pageMarker = (page: number) => `% 原件第 ${page} 页`
export const scanPlaceholder = '% 未检测到可提取文字，未执行 OCR。'

export interface Target { from: number; to: number; before: string; label: string }
export type ProofInput = Omit<ProofRegion, 'from' | 'to' | 'locked'>

export function located(source: string, region: ProofRegion) {
  return region.from >= 0 && region.to <= source.length && region.tex.length > 0 &&
    source.slice(region.from,region.to) === region.tex
}

/** Only the importer envelope for this page is eligible for automatic replacement. */
export function pageTarget(source: string, page: number, layer: Layer, box: Box, regions: ProofRegion[]): Target | undefined {
  const marker = `\n${pageMarker(page)}\n`, at = source.indexOf(marker)
  if (at < 0 || source.lastIndexOf(marker) !== at) return
  const from = at + marker.length
  const next = source.indexOf(`\n\n\\newpage\n\n${pageMarker(page+1)}\n`,from)
  const end = next >= 0 ? next : source.lastIndexOf('\n\\end{document}')
  if (end < from) return
  const body = source.slice(from,end), original = escapeTex(layer.text.trim())
  const mapped = regions.filter(region => region.page === page)
  if (mapped.some(region => !located(source,region) || region.from < from || region.to > end)) return
  if (!original) {
    if (body === scanPlaceholder && !mapped.length) return {from, to:end, before:body, label:'替换扫描页占位注释'}
    // Repeated confirmations on a scan may append after known regions only.
    if (mapped.length && mapped.sort((a,b) => a.from-b.from).map(region => region.tex).join('\n\n') === body) {
      return {from:end, to:end, before:'', label:'追加到本页已校对内容后'}
    }
    return
  }
  const selection = selectLayer(layer,box)
  const before = escapeTex(selection.text)
  if (!before || selection.offset === undefined) return
  let offset = selection.offset
  if (body !== original) {
    // A previous correction may have moved the span. Only use a unique quote
    // if *all* other changes on this page are explained by verified regions.
    let restored = body
    for (const region of mapped.sort((a,b) => b.from-a.from)) {
      const prior = selectLayer(layer,region)
      if (prior.offset === undefined || !prior.text) return
      restored = restored.slice(0,region.from-from) + escapeTex(prior.text) + restored.slice(region.to-from)
    }
    if (restored !== original) return
    offset = body.indexOf(before)
    if (offset < 0 || offset !== body.lastIndexOf(before)) return
  }
  if (body.slice(offset,offset+before.length) !== before) return
  return {from:from+offset, to:from+offset+before.length, before, label:'替换匹配的原文字层'}
}

export function storedTarget(source: string, region: ProofRegion): Target | undefined {
  if (!located(source,region)) return
  return {from:region.from, to:region.to, before:region.tex, label:'更新已校对区块'}
}

export function insertTarget(at: number): Target {
  return {from:at, to:at, before:'', label:'在所选光标位置插入'}
}

/** DOM textarea selection offsets count CRLF as one character. */
export function sourceOffset(source:string, at:number) {
  for (let i = source.indexOf('\r\n'); i >= 0 && i < at; i = source.indexOf('\r\n',i+2)) at++
  return at
}

function documentBody(source: string, caret?:number) {
  const tokens = tokenize(source)
  const begin = tokens.find(token => token.value === '\\begin' && token.env === 'document')
  if (!begin || begin.close === undefined) throw Error('无法验证文稿正文范围，请检查 document 环境。')
  if (caret !== undefined && caret >= begin.end && caret <= tokens[begin.close].start &&
      tokens.some(token => token.start < caret && token.end > caret && /^[%\\$]/.test(token.value))) {
    throw Error('光标位于命令或注释内部，请选择正文中的插入点。')
  }
  return { start:begin.end, end:tokens[begin.close].start, preamble:begin.start,
    imports:tokens.filter(token => token.start < begin.start && token.value === '\\usepackage') }
}

/** A confirmed edit never searches for "similar" text in the rest of the manuscript. */
export function confirmRegion(source: string, regions: ProofRegion[], input: ProofInput, target: Target,
  editing?: number, unlocked = false) {
  const {from,to,before} = target
  if (!input.tex.trim() || input.tex.length > 200_000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(input.tex)) {
    throw Error('请检查校订内容，单区块限 20 万字符且不能含控制字符。')
  }
  const body = documentBody(source,from === to ? from : undefined)
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < body.start || to < from || to > body.end ||
      source.slice(from,to) !== before || /[\uD800-\uDBFF]/.test(source[from-1])) {
    throw Error('无法验证写入位置，文稿未改动。')
  }
  if (editing !== undefined) {
    const stored = regions[editing]
    if (!stored || !located(source,stored) || from !== stored.from || to !== stored.to || stored.page !== input.page) {
      throw Error('原稿已修改或位置无法验证，保留手改。')
    }
    if (stored.locked && !unlocked) throw Error('请先解锁该区块。')
  } else if (regions.length >= 10000) throw Error('已达到 10000 个校对区块上限。')
  for (const [index,region] of regions.entries()) {
    if (index === editing) continue
    if (from < region.to && to > region.from) throw Error('目标位置与已确认区块重叠，请从校对记录选取原区块。')
    if (region.page !== input.page) continue
    const shared = Math.max(0, Math.min(input.x+input.w,region.x+region.w) - Math.max(input.x,region.x)) *
      Math.max(0, Math.min(input.y+input.h,region.y+region.h) - Math.max(input.y,region.y))
    if (shared > 0.95*Math.min(input.w*input.h,region.w*region.h)) {
      throw Error('选区已覆盖校对记录，请选择对应区块重识别，避免重复写入。')
    }
  }
  const left = from === to && !source.slice(0,from).endsWith('\n\n') ? '\n\n' : ''
  const right = from === to && !source.slice(to).startsWith('\n') ? '\n\n' : ''
  const edit = left + input.tex + right, delta = edit.length - (to-from)
  let next = source.slice(0,from) + edit + source.slice(to)
  const hasMultirow = body.imports.some(token =>
    /^\\usepackage\s*(?:\[[^\]]*\]\s*)?\{([^}]*)\}/.exec(source.slice(token.start,body.preamble))?.[1]
      .split(',').some(name => name.trim() === 'multirow'))
  const extra = input.tex.includes('\\multirow{') && !hasMultirow ? '\\usepackage{multirow}\n' : ''
  if (extra) next = next.slice(0,body.preamble) + extra + next.slice(body.preamble)
  if (next.length > 2_000_000) throw Error('写入后的文稿超过 200 万字符。')
  const start = from + left.length + extra.length
  const region: ProofRegion = {...input, from:start, to:start+input.tex.length, locked:true}
  const updated = regions.map((item,i) => {
    if (i === editing) return region
    const shift = (item.from >= to ? delta : 0) + (item.from >= body.preamble ? extra.length : 0)
    return shift ? {...item, from:item.from+shift, to:item.to+shift} : item
  })
  if (editing === undefined) updated.push(region)
  return {next, regions:updated}
}
