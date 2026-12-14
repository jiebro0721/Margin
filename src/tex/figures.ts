import type {Manuscript, TexFile} from '../core/model.ts'
import {fromBase64, texLimits} from '../core/storage.ts'
import {afterOptions, skipSpace, tokenize} from '../core/tex-text.ts'
import type {Line} from '../writer/structure.ts'
import {figureContext, group, scalar, substitute} from './figures-macros.ts'

export interface ProjectFigure {
  file: TexFile
  format: 'png' | 'jpeg' | 'pdf'
  width?: string
  caption?: string
  label?: string
}

type Context = ReturnType<typeof figureContext>
const graphic = /^\\(?:includegraphics|includepdf|pgfimage)$/

// Only a bounded signature is read during projection. Full decoding and the
// raster pixel limit are handled when the image approaches the viewport.
function formatOf(file: TexFile) {
  const data = file.base64
  if (!data || data.length % 4 || data.length > Math.ceil(texLimits.binary / 3) * 4) return
  try {
    const header = String.fromCharCode(...fromBase64(data.slice(0, 32)))
    if (/\.png$/i.test(file.path) && header.startsWith('\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR')) return 'png'
    if (/\.jpe?g$/i.test(file.path) && header.startsWith('\xff\xd8\xff')) return 'jpeg'
    if (/\.pdf$/i.test(file.path) && header.startsWith('%PDF-')) return 'pdf'
  } catch { /* Malformed attachments stay in source form. */ }
}

function imageWidth(options: string, ctx: Context) {
  const width = /(?:^|[\[,])\s*width\s*=\s*\{?\s*([^,\]}]+)/.exec(options)?.[1].trim()
  if (!width) return
  const value = scalar(width, ctx)
  const relative = /^(\d*\.?\d+)?\s*\\(?:linewidth|textwidth|columnwidth|hsize)$/.exec(value)
  if (relative && Number(relative[1] ?? 1) > 0) return `${Math.min(100, Number(relative[1] ?? 1) * 100)}%`
  const fixed = /^(\d*\.?\d+)\s*(pt|cm|mm|in|em|ex|bp)$/.exec(value)
  if (fixed && +fixed[1] > 0 && +fixed[1] <= 4096) return fixed[1] + (fixed[2] === 'bp' ? 'pt' : fixed[2])
}

// Recognize exactly one image and its optional caption. If other content
// shares the block (text, an unknown environment, a second image), keep it all.
function picture(text: string, from: string, ctx: Context): ProjectFigure | undefined {
  const tokens = tokenize(text)
  let name = '', width: string | undefined, caption: string | undefined, label: string | undefined
  for (let i = skipSpace(tokens, 0); i < tokens.length; i = skipSpace(tokens, i + 1)) {
    const {value, env, end, close} = tokens[i]
    if (value === '\\begin' && close !== undefined && /^(?:figure\*?|center)$/.test(env ?? '')) {
      i = afterOptions(tokens, i + 1) - 1
      continue
    }
    if (value === '\\end' && /^(?:figure\*?|center)$/.test(env ?? '')) continue
    if (/^\\(?:centering|noindent|par)$/.test(value)) continue
    const arg = group(tokens, text, afterOptions(tokens, i + 1))
    if (!arg) return
    if (graphic.test(value) && !name) {
      name = arg.text
      width = imageWidth(text.slice(end, tokens[arg.start].start), ctx)
    } else if (value === '\\caption' && caption === undefined) caption = scalar(arg.text, ctx)
    else if (value === '\\label') label=arg.text
    else return
    i = arg.end
  }
  const file = name && ctx.image(from, name)
  if (!file) return
  const format = formatOf(file)
  if (format) return {file, format, width, caption,...(label&&{label})}
}

const previews = new WeakMap<Context, Map<string, ProjectFigure>>()

/** Add display metadata to the same virtual source ranges used for editing. */
export function projectFigures(body: Manuscript, source: string, lines: Line[],
    locate: (start: number, end?: number) => {path: string; from: number; to: number} | undefined): Line[] {
  if (!body.tex?.files.length || !lines.some(line => line.kind === 'raw')) return lines
  const ctx = figureContext(body)
  const cache = previews.get(ctx) ?? new Map<string, ProjectFigure>()
  previews.set(ctx, cache)
  return lines.map(line => {
    if (line.kind !== 'raw' || line.end - line.start > 16384) return line
    const text = source.slice(line.start, line.end).trim()
    const first = /^\\[a-zA-Z@]+/.exec(text)?.[0]
    if (!first) return line
    const direct = graphic.test(first)
    if (!direct && !/\\(?:includegraphics|includepdf|pgfimage)\b/.test(ctx.macros.get(first)?.body ?? '')) return line
    const from = (locate(line.start, line.end) ?? locate(line.start))?.path ?? body.tex!.entry
    const key = from + '\0' + text
    const figure = cache.get(key) ?? picture(direct ? text : substitute(text, ctx) ?? '', from, ctx)
    if (!figure) return line
    if (cache.size < 512) cache.set(key, figure)
    return {...line, kind: 'image', figure}
  })
}
