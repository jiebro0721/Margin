import assert from 'node:assert/strict'
import test from 'node:test'
import { beamerFrames, deriveDeck, escapeTex, isBeamer, parseTex, plainTex } from '../src/core/tex.ts'

function ranges(source: string) {
  const blocks = parseTex(source)
  let stop = 0
  for (const block of blocks) {
    const { start, end, from, to, text } = block
    assert.ok(stop <= start && start <= from && from <= to && to <= end && end <= source.length,
      `invalid ${block.kind} after ${stop}: ${[start, from, to, end]}`)
    assert.equal(source.slice(from, to), text)
    stop = end
  }
  return blocks
}

test('metadata, CRLF, comments, UTF-16 and nested formatting retain exact patch ranges', () => {
  const source = String.raw`% \title{注释标题}
\documentclass[UTF8]{ctexart}
\newcommand{\meta}{\section{假标题}}
\title[短]{研究 🌱 \textbf{与\emph{实践}}}
\author{甲\and 乙}
\date{}
\begin{document}
\maketitle
\begin{abstract} 摘要文字。 \end{abstract}
\section*{数据} \label{s:data}
浓度 15\% 与 $x_{i}$
在同一段。% 旁注 \section{不要读取}

另一段。\par 最后一段。
\end{document} \section{忽略}`.replaceAll('\n', '\r\n')
  const blocks = ranges(source)
  assert.deepEqual(blocks.map(b => b.kind), [
    'title', 'author', 'date', 'abstract', 'section', 'paragraph', 'paragraph', 'paragraph',
  ])
  assert.equal(blocks[0].text, String.raw`研究 🌱 \textbf{与\emph{实践}}`)
  assert.equal(blocks[5].text, '浓度 15\\% 与 $x_{i}$\r\n在同一段。')
  const { from, to } = blocks[4]
  assert.equal(source.slice(0, from) + '新标题' + source.slice(to), source.replace('{数据}', '{新标题}'))
  assert.equal(blocks[2].text, '')
})

test('figure and table are protected as whole source objects, not executable or fragmented', () => {
  const tikz = String.raw`\begin{tikzpicture}
\begin{axis}[ymin=24]
% \end{tikzpicture}
\addplot coordinates {(6,25.1) (7,25.8)};
\end{axis}
\end{tikzpicture}`
  const table = String.raw`\begin{tabular}{ll} 甲 & 乙 \\ a & b \end{tabular}`
  const source = String.raw`\begin{figure}[htbp]
\centering
${tikz}
\caption[短题]{数值为 25\%}\label{fig:one}
\end{figure}
${table}
\captionof{table}[短题]{第二表}`
  assert.deepEqual(ranges(source).map(b => [b.kind, b.text]), [
    ['raw', tikz], ['caption', '数值为 25\\%'], ['raw', table], ['caption', '第二表'],
  ])
  const result = deriveDeck(source)
  assert.match(result.content.slides[0].notes ?? '', /addplot coordinates/)
  assert.doesNotMatch(result.content.slides[0].notes ?? '', /%/)
  assert.match(result.warnings.join(''), /备注/)
})

test('list labels, overlays and display delimiters stay outside editable payloads', () => {
  const source = String.raw`\begin{enumerate}\item<2->[提示] 甲 \item 乙\end{enumerate}
\begin{equation}\label{eq:a}
  E=mc^2
\end{equation}
\[ a + b \] $$x=1$$`
  const blocks = ranges(source)
  assert.deepEqual(blocks.map(b => [b.kind, b.text]), [
    ['item', '甲'], ['item', '乙'], ['equation', 'E=mc^2'], ['equation', 'a + b'], ['equation', 'x=1'],
  ])
  assert.equal(source.slice(blocks[0].start, blocks[0].end), '\\item<2->[提示] 甲')
})

test('editing a labeled formula or caption leaves the label and comment untouched', () => {
  const source = String.raw`\begin{equation} x = y \label{eq:xy} %留在原位
\end{equation}\caption{图例\label{fig:x}}`
  const [eq, caption] = ranges(source)
  assert.deepEqual([eq.text, caption.text], ['x = y', '图例'])
  assert.equal(source.slice(0, eq.from) + 'x < y' + source.slice(eq.to), source.replace('x = y', 'x < y'))
})

test('plain text decodes special characters, wrappers and line breaks, not user macros', () => {
  const text = '中文 🌳 #_%&$ {x} ~ ^ \\end{a}'
  assert.equal(plainTex(escapeTex(text)), text)
  assert.equal(plainTex(String.raw`\textbf{粗\textit{斜}} \href{https://example.org}{链接} ` +
    '一\r\n行' + String.raw`\\[1em]$x_{i}$ 和 \(a+b\)\newline \score`), '粗斜 链接 一 行\nx_{i} 和 a+b\n\\score')
  assert.equal(plainTex('未%隐藏\n完'), '未完')
})

const beamer = String.raw`\documentclass[aspectratio=169]{beamer}
\setbeamertemplate{navigation symbols}{}
\newcommand{\score}{83.0\%}
\begin{document}
\begin{frame}{Results}
  Baseline: 81.2\%\par
  \uncover<2->{Current: \score}
\end{frame}
\begin{frame}[fragile]
  \frametitle{Summary}
  Current: \score
\end{frame}
\end{document}`

test('Beamer: two logical frames, three steps and no expanded or locally editable shared score', () => {
  assert.equal(isBeamer(beamer), true)
  assert.equal(isBeamer(beamer.replace('{beamer}', '{ctexbeamer}')), true)
  assert.equal(isBeamer('% \\documentclass{beamer}\n\\documentclass{article}'), false)
  const frames = beamerFrames(beamer)
  assert.deepEqual(frames.map(f => [f.title, f.steps]), [['Results', 2], ['Summary', 1]])
  for (const frame of frames) assert.match(beamer.slice(frame.start, frame.end), /^\\begin\{frame\}[^]*\\end\{frame\}$/)
  const blocks = ranges(beamer)
  assert.deepEqual(blocks.map(b => b.kind), ['frame', 'paragraph', 'raw', 'frame', 'raw'])
  assert.ok(blocks.every(b => !b.text.includes('83.0')))
  const { content, warnings } = deriveDeck(beamer)
  assert.deepEqual([content.width, content.height, content.slides.length], [1280, 720, 2])
  assert.match(warnings.join(''), /分步/)
  assert.match(warnings.join(''), /未展开/)
  const second = deriveDeck(beamer).content
  assert.notEqual(second.slides[0].id, content.slides[0].id)
  content.slides[0].elements.find(e => e.text === 'Results')!.text = '更新'
  assert.ok(second.slides[0].elements.some(e => e.text === 'Results'))
  assert.equal(beamerFrames(beamer)[0].title, 'Results')
})

test('step estimates ignore comments and literal environments, and accept automatic item overlays', () => {
  const source = String.raw`\begin{frame}{第一帧} 甲\pause 乙\pause 丙
% \pause \only<8>{X} \end{frame}
\begin{verbatim}\pause \only<9>{x} \end{frame}\end{verbatim}
\end{frame}
\begin{frame}{第二帧}\begin{itemize}[<+->]\item 甲\item 乙\end{itemize}\end{frame}
\frame{\frametitle{第三帧}\only<1,3-5>{正文}}`
  assert.deepEqual(beamerFrames(source).map(f => [f.title, f.steps]), [['第一帧', 3], ['第二帧', 2], ['第三帧', 5]])
  assert.equal(ranges(source).filter(b => b.kind === 'frame').length, 3)
})

test('generated title pages remain navigable but never claim an editable copy of the shared title', () => {
  const source = String.raw`\documentclass{ctexbeamer}\title{城市}\author{小组}\date{\today}
\begin{document}\frame{\titlepage}\begin{frame}{小结}正文\end{frame}\end{document}`
  assert.deepEqual(ranges(source).map(b => b.kind), ['title', 'author', 'date', 'raw', 'frame', 'paragraph'])
  assert.deepEqual(beamerFrames(source).map(f => f.title), ['城市', '小结'])
  const deck = deriveDeck(source).content
  assert.equal(deck.slides.length, 2)
  assert.ok(deck.slides[0].elements.some(e => e.text === '小组'))
})

test('article derives native editable objects with no lost long text or out-of-bounds boxes', () => {
  const body = '连续观测🌿'.repeat(260)
  const { content: deck } = deriveDeck(`\\title{城市温度}\\author{研究组}\\begin{document}\\section{结果}${body}\\end{document}`)
  assert.ok(deck.slides.length > 2)
  const elements = deck.slides.flatMap(s => s.elements)
  assert.equal(new Set(elements.map(e => e.id)).size, elements.length)
  assert.equal(elements.filter(e => e.text?.includes('观测')).map(e => e.text).join(''), body)
  for (const el of elements) {
    assert.ok(el.x >= 0 && el.y >= 0 && el.x + el.width <= deck.width && el.y + el.height <= deck.height)
    if (el.type === 'text') assert.match(el.color ?? '', /^#[0-9a-f]{6}$/i)
  }
})

test('incomplete, literal and deeply nested input keeps safe, ordered ranges', () => {
  assert.deepEqual(ranges(''), [])
  for (const source of [
    '\\section{未完成', '文本 \\verb|% \\section{伪}|', '\\title{注% 备注\n释}', '\\begin{tabular}{cc}a&b',
    '\\section{' + '{'.repeat(10000) + '文字', '\\section{' + '{'.repeat(10000) + '文字' + '}'.repeat(10001),
    '\\begin{frame}[fragile]', '\\captionof', '\\begin{equation}x=1\\end{align}', '\\item<', '\\[', '$$',
  ]) ranges(source)
  assert.equal(ranges('\\title{注% 备注\n释}')[0].kind, 'raw')
  assert.equal(ranges('\\begin{comment}\\title{隐藏}\\end{comment}').length, 0)
})

test('partial input with mismatched delimiters always produces sorted disjoint offsets', () => {
  const parts = ['\\begin{document}', '\\title', '\\begin{figure}', '\\end{frame}', '\\item', '\\label', '\\verb|',
    '\\end{document}', '\\frame', '\\captionof', '\\begin{equation}', '\\end{equation}', '\\section', '\\end{figure}',
    '\\begin{frame}', '\\[', '\\]', '$', '$$', '中文', '🌳', ' ', '\r\n', '%', '{', '}', '[', ']', '<2->', '\\%']
  let seed = 7
  for (let n = 0; n < 500; n++) {
    let source = ''
    for (let k = 0; k < 30; k++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      source += parts[seed % parts.length]
    }
    ranges(source)
  }
})
