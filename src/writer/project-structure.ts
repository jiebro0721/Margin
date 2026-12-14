import type {Manuscript} from '../core/model.ts'
import type {Projection} from '../tex/projection.ts'
import {projectFigures} from '../tex/figures.ts'
import {figureContext} from '../tex/figures-macros.ts'
import {structure, type Line} from './structure.ts'

export interface ProjectText {
  macros:Record<string,string>
  citations:Map<string,number>
  labels:Map<string,string>
  boundaries:number[]
}

let previousMacros:WeakRef<Record<string,string>>|undefined
function projectText(body:Manuscript,p:Projection):ProjectText {
  const macros:Record<string,string>={}
  // Pass only short math and text substitutions to KaTeX. Never evaluate project code.
  for(const [name,macro] of figureContext(body).macros) {
    if (macro.count || macro.optional || !macro.body || macro.body.length>160 ||
      /[%#&]|\\(?:begin|end|input|include|usepackage|write|read|openout|csname|let|catcode|global|[egx]?def|(?:re)?newcommand|html\w*|href|url)\b/.test(macro.body)) continue
    macros[name]=macro.body
  }
  const citations=new Map<string,number>()
  for (const match of p.source.matchAll(/\\bibitem\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/g)) citations.set(match[1],citations.size+1)
  // Preserve React memoization for all the other equations during a text edit.
  const last=previousMacros?.deref(), keys=Object.keys(macros)
  const stable=last && keys.length===Object.keys(last).length && keys.every(k=>last[k]===macros[k])?last:macros
  previousMacros=new WeakRef(stable)
  return {macros:stable,citations,labels:new Map(),boundaries:[...new Set(p.spans.flatMap(s=>[s.start,s.end]))]}
}

function readable(line:Line,project:ProjectText):Line[] {
  const current={...line,project}
  if (line.kind!=='raw' || line.figure) return [current]
  const {text}=line
  if (/^\\begin\{[\w@*]+\}/.test(text) && /\\bibitem\b/.test(text)) {
    const entries:Line[]=[]
    for (const match of text.matchAll(/\\bibitem\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}\s*([\s\S]+?)(?=\\bibitem\b|\\end\{|$)/g)) {
      const content=match[2].trimEnd(), from=line.from+match.index+match[0].length-match[2].length
      if (content) entries.push({...current,kind:'paragraph',start:line.from+match.index,from,text:content,to:from+content.length,end:from+content.length,number:`[${project.citations.get(match[1])}]`})
    }
    if (entries.length) return entries
  }
  // A citation or scalar alone must not turn an entire editable sentence into a code block.
  if (!/\\(?:begin|end|verb|input|include|[egx]?def|(?:re)?newcommand|setlength|let|if\w*|fi|else)\b|(?<!\\)%/.test(text)&&
    (/^[^\\%{}&#]/.test(text) || /^\\(?:cite\w*|ref|text\w*|href|emph|url|eqref)\b/.test(text) || project.macros[/^\\\w+/.exec(text)?.[0]??''])) {
    return [{...current,kind:'paragraph'}]
  }
  return [current]
}

export function projectStructure(body:Manuscript,p:Projection) {
  const parsed=structure(p.source)
  const project=projectText(body,p)
  const groups=projectFigures(body,p.source,parsed.lines,p.locate).map(line=>readable(line,project))
  const lines=groups.flat()
  lines.forEach((line,index)=>{line.index=index})
  const chapters=lines.some(line=>line.kind==='section'&&p.source.startsWith('\\chapter',line.start))
  const counts=[0,0,0,0]
  const outline=parsed.outline.map(h=>{
    const line=groups[h.index][0], index=line.index
    if (!chapters||!line.kind.endsWith('section')) return {...h,index}
    const depth=p.source.startsWith('\\chapter',line.start)?0:h.depth+1
    if (line.number) {
      counts[depth]++;counts.fill(0,depth+1)
      line.number=counts.slice(0,depth+1).join('.')
    }
    return {...h,index,depth,number:line.number}
  })
  const slides=parsed.slides.map(s=>({...s,lines:s.lines.flatMap(l=>groups[l.index])}))
  let tables=0,figures=0,chapter=0
  for (const [i,line] of lines.entries()) {
    const heading=line.kind.endsWith('section')
    if (heading&&p.source.startsWith('\\chapter{',line.start)) {chapter++;tables=figures=0}
    if (line.figure?.caption) {
      const number=`${chapter?chapter+'.':''}${++figures}`
      if (line.figure.label) project.labels.set(line.figure.label,number)
      line.number=`图 ${number}`
    }
    if (line.kind==='caption') {
      const table=/\\begin\{table\*?\}/.test(p.source.slice(lines[i-1]?.end??0,line.start)) || lines[i+1]?.kind==='table'
      line.number=`${table?'表':'图'} ${chapter?chapter+'.':''}${table?++tables:++figures}`
    }
    if (!heading&&line.kind!=='caption') continue
    const gap=p.source.slice(line.to,lines[i+1]?.start??line.end)
    const label=/^\}*\s*\\label\{([^{}]+)\}/.exec(gap)?.[1]
    if (label&&line.number) project.labels.set(label,line.number.replace(/^[图表] /,''))
  }
  return {...parsed,lines,slides,outline}
}
