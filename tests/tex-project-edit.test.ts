import test from 'node:test'
import assert from 'node:assert/strict'
import type {Manuscript} from '../src/core/model.ts'
import {manuscriptText} from '../src/core/project.ts'
import {projectionFor,visibleLine,writePaper} from '../src/tex/project-edit.ts'
import {projectStructure} from '../src/writer/project-structure.ts'
import {checkFormula} from '../src/writer/formula.ts'

const path='chapters/part.tex'
function book(text:string, repeat=false):Manuscript {
  const input='\\input{../chapters/part}'
  const source=String.raw`\documentclass{book}
\newif\iflocal\localtrue
\newcommand{\pick}[2]{\iflocal#2\else#1\fi}
\newcommand{\unitvector}{\mathbf{1}}
\newcommand{\hint}[2]{\par\textbf{#1}\enspace #2}
\begin{document}
${input}
${repeat?input:''}
\end{document}`
  return {kind:'manuscript',source,tex:{entry:'zh/main.tex',engine:'xelatex',files:[{path,text},{path:'shared/note.sty',text:'% unused'}]}}
}

test('paper edits patch one active argument, preserving other languages, comments, line breaks and file identity',()=>{
  const child='\\section{\\pick{Title}{原题}}\r\n% note\r\n\\pick{Word}{短语}，$a+b$。'
  const body=book(child),p=projectionFor(body)!
  const line=visibleLine(p,body,path,1)!
  assert.ok(line.paper)
  const start=p.source.indexOf('短语')
  const change=writePaper(body,p,{from:start,to:start+5,value:'新短语，$a'},start+1)
  assert.equal(manuscriptText(change.body,path),child.replace('短语','新短语'))
  assert.equal(manuscriptText(body,path),child)
  assert.equal(change.selection.texPath,path)
  assert.equal(change.selection.texFrom,child.indexOf('短语')+1)
  assert.equal(change.body.source,body.source)
  assert.equal(change.body.tex?.files[1],body.tex?.files[1])
  assert.throws(()=>writePaper(body,p,{from:p.source.indexOf('原题'),to:start+1,value:'覆盖'},start),/跨越/)
})

test('one formula change can add a package in the entry and edit a different source file atomically',()=>{
  const child='Result $a+b$.',body=book(child),p=projectionFor(body)!
  const next=p.source.replace('\\begin{document}','\\usepackage{amsmath}\n\\begin{document}').replace('a+b','\\dfrac{1}{2}')
  const result=writePaper(body,p,{from:0,to:p.source.length,value:next},next.indexOf('dfrac'),true)
  assert.equal(result.body.source,body.source.replace('\\begin{document}','\\usepackage{amsmath}\n\\begin{document}'))
  assert.equal(manuscriptText(result.body,path),'Result $\\dfrac{1}{2}$.')
  assert.equal(projectionFor(result.body)?.source,next)
  assert.equal(result.selection.texPath,path)
  assert.equal(manuscriptText(body,path),child)
})

test('an edit in a repeated include keeps both occurrences consistent and the cursor on the second',()=>{
  const body=book('Alpha',true),p=projectionFor(body)!,from=p.source.lastIndexOf('Alpha')
  const result=writePaper(body,p,{from,to:from+5,value:'Alpha x'},from+7)
  const next=projectionFor(result.body)!
  assert.equal(next.source.split('Alpha x').length,3)
  assert.equal(result.selection.from,next.source.lastIndexOf('Alpha x')+7)
  assert.equal(result.selection.texFrom,7)
})

test('project views render headings, numeric references, local formula macros and inline arguments',()=>{
  const body=book(String.raw`\chapter{One}
\section{\pick{Heading}{标题}}\label{sec:title}

\hint{要点}{仔细检查。}

见第~\ref{sec:title}~节。\cite{source}

\begin{thebibliography}{9}
\bibitem{source} Source.
\end{thebibliography}`)
  const p=projectionFor(body)!, {lines,outline}=projectStructure(body,p)
  assert.deepEqual(outline.slice(0,2).map(h=>[h.text,h.number,h.depth]),[['One','1',0],['标题','1.1',1]])
  const text=lines[0].project!
  assert.equal(text.labels.get('sec:title'),'1.1')
  assert.equal(text.citations.get('source'),1)
  assert.equal(checkFormula('\\unitvector^T x',text.macros),'')
  assert.ok(lines.some(l=>l.kind==='paragraph'&&l.text.includes('仔细检查。')))
  assert.ok(lines.some(l=>l.kind==='paragraph'&&l.text.includes('\\cite')))
  assert.equal(projectionFor({kind:'manuscript',source:'plain'}),undefined)
})
