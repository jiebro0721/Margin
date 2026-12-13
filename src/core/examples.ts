import { newProject, textAnchor } from './project.ts'
import type { Deck } from './model.ts'

export const blankSource = String.raw`\documentclass[UTF8]{ctexart}
\usepackage{amsmath}
\title{未命名文稿}
\date{}
\begin{document}
\maketitle

\mbox{}

\end{document}
`

export const beamerSource = String.raw`\documentclass[aspectratio=169]{ctexbeamer}
\usetheme{default}
\title{街道上的微气候}
\author{城市观察小组}
\begin{document}
\begin{frame}{同一座城市，两种温度}
  夏日午后，树荫下的人行道与开阔广场有温差吗？
\end{frame}
\begin{frame}{怎样比较两处空间？}
\begin{itemize}
  \item 选择相邻的观测点，同时记录气温。
  \pause
  \item 控制测量高度，比较不同时段的温差。
\end{itemize}
\end{frame}
\end{document}
`

export function blankDeck(): Deck {
  return {kind: 'deck', width: 1280, height: 720, slides: [{id: crypto.randomUUID(), background: '#ffffff', elements: []}]}
}

export const sampleSource = String.raw`\documentclass[UTF8]{ctexart}
\usepackage{amsmath,pgfplots,geometry}
\pgfplotsset{compat=1.18}
\geometry{a4paper,margin=25mm}
\definecolor{leaf}{HTML}{198372}
\definecolor{sun}{HTML}{D77C47}
\title{城市绿地的降温效应研究}
\author{城市气候研究组}
\date{2026 年 6 月}

\begin{document}
\maketitle

\begin{abstract}
本文以夏季典型晴天为例，比较城市绿地与周边硬质铺装区的近地气温。模拟数据显示，两类空间的温差在午后达到峰值，傍晚逐渐收窄。
\end{abstract}

\section{研究背景}

高密度街区中，树冠遮阴和植物蒸腾能够改变行人的热环境。为观察这种差异在一天中如何变化，我们选取相邻的林下步道与开敞广场，按小时记录两处的近地气温。

\begin{figure}[htbp]
\centering
\begin{tikzpicture}
\begin{axis}[width=0.95\linewidth,height=6cm,ymin=24,ymax=40,
  ylabel={气温（°C）},xlabel={时刻},xtick={6,8,10,12,14,16,18,20},grid=major,
  legend style={draw=none,at={(0.98,0.98)},anchor=north east}]
\addplot[leaf,thick,mark=*] coordinates {(6,25.1) (7,25.8) (8,26.5) (9,27.8) (10,29.5) (11,30.6) (12,31.2) (13,32.4) (14,32.9) (15,32.6) (16,31.6) (17,30.8) (18,29.2) (19,28.1) (20,27.4)};
\addlegendentry{林下步道}
\addplot[sun,thick,mark=*] coordinates {(6,25.7) (7,26.7) (8,28.4) (9,30.5) (10,32.8) (11,34.3) (12,35.5) (13,36.9) (14,37.6) (15,37.0) (16,35.4) (17,33.9) (18,31.6) (19,29.7) (20,28.3)};
\addlegendentry{开敞广场}
\end{axis}
\end{tikzpicture}
\caption{两类空间近地气温的日变化（模拟数据）}
\end{figure}

\section{数据与方法}
\subsection{观测点设置}

两处观测点相距约 200 米，测量高度为 1.5 米。林下步道两侧为连续的乔木带，开敞广场以浅色石材铺装为主，周围无遮挡。

\subsection{降温强度计算}

将同一时刻开敞广场的气温减去林下步道的气温，得到相对降温强度。正值表示林下环境更凉爽。

\begin{equation}
\Delta T(t) = T_{\mathrm{open}}(t) - T_{\mathrm{green}}(t)
\end{equation}

\section{结果与讨论}
\subsection{日间温差}

清晨六时，两个观测点的气温相差 0.6 度。随着太阳高度角增加，开敞广场的升温速率更快。十四时，两处气温分别为 37.6 度和 32.9 度，相差 4.7 度。

\subsection{空间设计启示}

在步行密集的街区，连续树荫有机会改善午后的出行体验。实际设计还需同时评估通风、树种、土壤含水量和季节变化。

\section{结论}

这组模拟数据展示了比较城市微气候的一种方法。单日、单组观测不足以推断普遍的降温幅度，后续应在不同天气条件下增加配对观测。

\end{document}
`

export function sampleProject() {
  const p = newProject('城市绿地的降温效应研究', {kind: 'manuscript', source: sampleSource})
  const quote = (s: string) => textAnchor(sampleSource, sampleSource.indexOf(s), sampleSource.indexOf(s) + s.length)
  const before = '午后达到峰值'
  p.comments = [
    {id: 'sample-time', anchor: quote(before), created: 0, text: '图中峰值出现在 14 时，可以把时间写得更具体。', replies: [], resolved: false,
      suggestion: {before, after: '14 时达到峰值', state: 'pending'}},
    {id: 'sample-point', anchor: quote('相邻的林下步道与开敞广场'), created: 0, text: '两处观测点相距多远？建议在方法部分补充距离和测量高度。', replies: [], resolved: false},
  ]
  return p
}
