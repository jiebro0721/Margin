import assert from 'node:assert/strict'
import test from 'node:test'
import type {Manuscript} from '../src/core/model.ts'
import {projectSource} from '../src/tex/projection.ts'
import {structure} from '../src/writer/structure.ts'

function project(source: string, parts: Record<string, string>, entry = 'main.tex') {
  const body: Manuscript = {kind: 'manuscript', source, tex: {entry, engine: 'xelatex',
    files: Object.entries(parts).map(([path, text]) => ({path, text}))}}
  const before = structuredClone(body), p = projectSource(body)
  assert.deepEqual(body, before)
  assert.equal(p.paths[0], entry)
  let last = 0
  for (const {start, end, path, from, to} of p.spans) {
    const text = path === entry ? source : parts[path]
    assert.ok(last <= start && start < end && end <= p.source.length)
    assert.ok(from >= 0 && to <= text.length && end - start === to - from)
    assert.equal(p.source.slice(start, end), text.slice(from, to))
    assert.deepEqual(p.locate(start, end), {path, from, to})
    assert.deepEqual(p.position(path, from, to, start), {from: start, to: end})
    last = end
  }
  return p
}

test('plain texts, CRLF, surrogate pairs and an empty entry have exact UTF-16 coordinates', () => {
  const source = '甲🌳\r\n乙'
  const p = projectSource({kind: 'manuscript', source})
  assert.equal(p.source, source)
  assert.deepEqual(p.paths, ['main.tex'])
  assert.deepEqual(p.spans, [{path: 'main.tex', start: 0, end: 6, from: 0, to: 6}])
  assert.deepEqual(p.locate(1, 3), {path: 'main.tex', from: 1, to: 3})
  assert.deepEqual(p.position('main.tex', 6), {from: 6, to: 6})
  for (const [a, b] of [[-1, 1], [0, 7], [3, 2], [0.5, 1], [0, NaN]]) {
    assert.equal(p.locate(a, b), undefined)
    assert.equal(p.position('main.tex', a, b), undefined)
  }
  assert.equal(p.position('unknown.tex', 0), undefined)
  const empty = project('', {})
  assert.deepEqual(empty.locate(0), {path: 'main.tex', from: 0, to: 0})
  assert.deepEqual(empty.position('main.tex', 0), {from: 0, to: 0})
})

test('walk selected files in order, respecting entry, local, import and input search directories', () => {
  const source = String.raw`\makeatletter\def\input@path{{../kit/}}\makeatother
\documentclass{book}\input{settings}\title{入口}
\begin{document}
\input{chapters/first}
\subfile{standalone}
\import{../assets}{index}
\end{document}\input{not-live}`
  const p = project(source, {
    'kit/settings.tex': String.raw`\newcommand{\insertfile}[2]{\input{parts/#2.tex}}\input{aliases}`,
    'kit/aliases.tex': String.raw`\def\includeitem#1{\@@input #1 }`,
    'doc/chapters/first.tex': String.raw`\chapter{甲}\include{common}\input sibling.tex \insertfile{0}{two}`,
    'doc/chapters/common.tex': '错误的同名文件', 'doc/common.tex': '乙', 'doc/chapters/sibling.tex': '丙',
    'kit/parts/two.tex': String.raw`\section{丁}\includeitem{tail.tex}`,
    'kit/tail.tex': String.raw`戊\endinput 不再展开`,
    'doc/standalone.tex': String.raw`\documentclass[main]{subfiles}\title{忽略}\begin{document}己\end{document}尾部`,
    'assets/index.tex': String.raw`\input{common}\subimport{appendix/}{last}`,
    'assets/common.tex': '庚', 'assets/appendix/last.tex': '辛', 'doc/not-live.tex': '错误',
  }, 'doc/start.tex')
  assert.deepEqual(p.issues, [])
  assert.deepEqual(p.paths, ['doc/start.tex', 'kit/settings.tex', 'kit/aliases.tex', 'doc/chapters/first.tex',
    'doc/common.tex', 'doc/chapters/sibling.tex', 'kit/parts/two.tex', 'kit/tail.tex', 'doc/standalone.tex',
    'assets/index.tex', 'assets/common.tex', 'assets/appendix/last.tex'])
  assert.deepEqual(structure(p.source).lines.map(l => l.text), ['入口', '甲', '乙', '丙', '丁', '戊', '己', '庚', '辛'])
  assert.doesNotMatch(p.source, /错误|尾部|忽略|不再展开|newcommand/)
})

test('repeated includes remain independently addressable, with no edits across files or synthetic separators', () => {
  const part = '🌸 一段。\r\n第二行。'
  const p = project(String.raw`前\input{part}\input{part}后`, {'part.tex': part})
  assert.deepEqual(p.paths, ['main.tex', 'part.tex'])
  const first = p.source.indexOf(part), second = p.source.lastIndexOf(part)
  assert.ok(first > 0 && second > first)
  assert.deepEqual(p.position('part.tex', 0, 2), {from: first, to: first + 2})
  assert.deepEqual(p.position('part.tex', 0, 2, second + 1), {from: second, to: second + 2})
  assert.deepEqual(p.locate(second + 2), {path: 'part.tex', from: 2, to: 2})
  assert.equal(p.locate(first, second + 1), undefined)
  assert.equal(p.locate(0, first + 1), undefined)
  assert.equal(p.locate(first - 1, first), undefined)
  assert.equal(p.position('main.tex', 0, 4), undefined)
})

test('known switches select nested arguments and branches while keeping the actual edit and caret points', () => {
  const setup = String.raw`\newif\iflocal
\newif\ifdraft
\DeclareRobustCommand{\choose}[2]{%
  \iflocal #2\else #1\fi}
\def\drafttext#1#2{\ifdraft#1\else#2\fi}`
  const article = String.raw`\chapter{\choose{First}{🌄 序言}}
\iflocal\ifdraft\input{bad}\else\input{intro}\fi\else\input{other}\fi
\section{\choose{Second}{\drafttext{草稿}{定稿}}}
\section{\choose{Third}{}}
\localfalse\section{\choose{Fourth}{隐藏}}`.replaceAll('\n', '\r\n')
  const parts = {'defs.tex': setup, 'article.tex': article, 'intro.tex': '本地 $x^2$。', 'other.tex': 'Other.'}
  const main = String.raw`\documentclass{book}\input{defs}\begin{document}\localtrue\input{article}\end{document}`
  const p = project(main, parts)
  assert.deepEqual(p.issues, [])
  assert.deepEqual(p.paths, ['main.tex', 'defs.tex', 'article.tex', 'intro.tex'])
  assert.match(p.source, /\\chapter\{🌄 序言\}/)
  assert.doesNotMatch(p.source, /First|Second|草稿|隐藏|Other/)
  assert.deepEqual(structure(p.source).lines.map(l => l.text), ['🌄 序言', '本地 $x^2$。', '定稿', '', 'Fourth'])
  for (const text of ['🌄 序言', '定稿', 'Fourth']) {
    const from = article.indexOf(text), start = p.source.indexOf(text), to = from + text.length
    assert.deepEqual(p.locate(start, start + text.length), {path: 'article.tex', from, to})
    assert.deepEqual(p.locate(start + text.length), {path: 'article.tex', from: to, to})
    assert.equal(p.locate(start - 1, start + text.length), undefined)
    assert.equal(p.locate(start, start + text.length + 1), undefined)
  }
  const empty = p.source.indexOf('{}') + 1, at = article.indexOf('{}') + 1
  assert.deepEqual(p.locate(empty), {path: 'article.tex', from: at, to: at})
  assert.deepEqual(p.position('article.tex', at), {from: empty, to: empty})
  assert.equal(p.position('article.tex', article.indexOf('\\choose')), undefined)
  assert.equal(p.position('article.tex', article.indexOf('First')), undefined)
  const other = project(main.replace('localtrue', 'localfalse'), parts)
  assert.deepEqual(structure(other.source).lines.map(l => l.text), ['First', 'Other.', 'Second', 'Third', 'Fourth'])
  assert.ok(!other.paths.includes('intro.tex'))
})

test('cover fields, figure commands, prose, captions and imported table cells stay separate', () => {
  const parts = {
    'style.tex': String.raw`\newif\ifshort\newcommand*\labeltext[2]{\ifshort#1\else#2\fi}
\newcommand{\front}[3]{\title{#1}\subtitle{#2}\author{#3}\maketitle}
\newcommand{\picturebox}[2]{\begin{figure}\includegraphics{#1.pdf}\caption{#2}\end{figure}}
\newcommand{\readrows}[1]{\@@input #1 }`,
    'page.tex': String.raw`\front{\labeltext{题目}{Title}}%
  {\labeltext{副标题}{Sub}}{作者\\[2pt]{\small 单位}}
\chapter{\labeltext{测量}{Measures}}
\labeltext{左侧 $x$。}{Left.}
\picturebox{river}{\rivercaption}
\Needspace{4\baselineskip}
\labeltext{右侧 $y$。}{Right.}
\begin{table}\centering\small
\caption{\labeltext{表题}{Data}}
\begin{tabular}{ll}\toprule
\readrows{values.tex}\bottomrule\end{tabular}
\end{table}`,
    'values.tex': String.raw`\labeltext{名称}{Name} & $x_1$ \\ 甲 & 9 \\`,
  }
  const p = project(String.raw`\documentclass{book}\input{style}\begin{document}\shorttrue\input{page}\end{document}`, parts)
  assert.deepEqual(p.issues, [])
  const {lines} = structure(p.source)
  assert.deepEqual(lines.map(l => l.kind), ['title', 'paragraph', 'author', 'paragraph', 'section', 'paragraph', 'raw', 'paragraph', 'caption', 'table'])
  assert.deepEqual(lines.slice(0, -1).map(l => l.text), ['题目', '副标题', '作者', '单位', '测量', '左侧 $x$。',
    String.raw`\picturebox{river}{\rivercaption}`, '右侧 $y$。', '表题'])
  for (const l of lines.slice(0, -1)) assert.equal(p.locate(l.from, l.to)?.path, 'page.tex')
  const cells = lines.at(-1)!.table!.rows.flatMap(r => r.cells)
  assert.deepEqual(cells.map(c => c.text), ['名称', '$x_1$', '甲', '9'])
  for (const c of cells) {
    assert.equal(p.locate(c.from, c.to)?.path, 'values.tex')
    assert.ok(!c.readonly)
  }
})

test('comments, verbatim text, disabled branches, definitions and dynamic references cannot trigger reads', () => {
  const p = project(String.raw`% \input{decoy}
\verb*|\input{decoy}|\begin{verbatim}\input{decoy}\end{verbatim}
\begin{comment}\input{decoy}\end{comment}
\newcommand{\unused}[1]{\input{decoy}}
\iffalse\input{decoy}\else\input{live}\fi
\input{missing}\input{\computed/path}\input{../../private}\input{C:/private}
\input{round}`, {
    'decoy.tex': '隐藏', 'live.tex': '有效', 'round.tex': String.raw`\input{main}结束`, 'private.tex': '隐藏',
  })
  assert.deepEqual(p.paths, ['main.tex', 'live.tex', 'round.tex'])
  assert.match(p.source, /有效/)
  assert.match(p.source, /结束/)
  assert.doesNotMatch(p.source, /隐藏/)
  for (const expected of [/未找到.*missing/, /动态/, /工程/, /循环/]) assert.match(p.issues.join('\n'), expected)
})

test('deep chains and repeated expansion have finite budgets', () => {
  const deep = project('\\input{0}', Object.fromEntries(Array.from({length: 100}, (_, i) => [`${i}.tex`, `第${i}页\\input{${i + 1}}`])))
  assert.match(deep.issues.join(''), /深/)
  assert.ok(deep.paths.length < 100)
  const many = project('\\input{0}', Object.fromEntries(Array.from({length: 32}, (_, i) =>
    [`${i}.tex`, `\\input{${i + 1}}\\input{${i + 1}}`])))
  assert.match(many.issues.join(''), /上限|过大/)
  assert.ok(many.source.length < 2_100_000)
  const large = project(String.raw`\input{large}\input{small}`, {'large.tex': 'a'.repeat(2_100_000), 'small.tex': '仍然可见'})
  assert.match(large.issues.join(''), /上限|过大/)
  assert.match(large.source, /仍然可见/)
  assert.ok(large.source.length < 100)
})

test('choose title metadata in the entry and protect unrecognized conditionals from eager expansion', () => {
  const source = String.raw`\documentclass{article}
\input{defs}\shorttrue\title{\pick{标题}{Title}}
\begin{document}
\ifdefined\computed\input{one}\else\input{two}\fi
\ifexternal\input{one}\else\input{two}\fi
\ifthenelse{\computed}{\input{one}}{\input{two}}
\mystery{\input{one}}{\input{two}}
\input{body}
\end{document}`
  const p = project(source, {
    'defs.tex': String.raw`\newif\ifshort\newcommand{\pick}[2]{\ifshort#1\else#2\fi}
\newcommand{\mystery}[2]{\ifunknown#1\else#2\fi}`,
    'one.tex': '不应出现', 'two.tex': '不应出现', 'body.tex': '结尾',
  })
  assert.deepEqual(p.paths, ['main.tex', 'defs.tex', 'body.tex'])
  assert.match(p.issues.join(''), /条件/)
  assert.match(p.source, /\\title\{标题\}/)
  assert.doesNotMatch(p.source, /不应出现/)
  const title = structure(p.source).lines[0], from = source.indexOf('标题')
  assert.deepEqual(p.locate(title.from, title.to), {path: 'main.tex', from, to: from + 2})
})
