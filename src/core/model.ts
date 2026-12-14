export type TexEngine = 'xelatex' | 'pdflatex' | 'lualatex'
export interface TexFile {path: string; text?: string; base64?: string}
/** The entry file has one source of truth, Manuscript.source. */
export interface TexTree {entry: string; engine: TexEngine; files: TexFile[]}
export interface ProofRegion {
  page: number; x: number; y: number; w: number; h: number; method: string; confidence?: number
  text: string; tex: string; locked: boolean; from: number; to: number
}

export interface Manuscript {
  kind: 'manuscript'
  source: string
  tex?: TexTree
  regions?: ProofRegion[]
}

/** Slide positions and font sizes are measured in canvas pixels. */
export interface SlideElement {
  id: string
  type: 'text' | 'rect' | 'ellipse' | 'image' | 'line'
  x: number
  y: number
  width: number
  height: number
  rotation?: number
  fill?: string
  stroke?: string
  strokeWidth?: number
  text?: string
  fontSize?: number
  fontFamily?: string
  color?: string
  align?: 'left' | 'center' | 'right'
  bold?: boolean
  italic?: boolean
  locked?: boolean
  /** Self-contained PNG/JPEG/WebP data URL, never a remote URL. */
  src?: string
}

export interface Slide {
  id: string
  background: string
  elements: SlideElement[]
  notes?: string
}

export interface Deck {
  kind: 'deck'
  width: number
  height: number
  slides: Slide[]
}

export type DocumentBody = Manuscript | Deck

export interface ImportResult<T extends DocumentBody = DocumentBody> {
  content: T
  warnings: string[]
}

/** All ranges are [from, to) offsets into the unmodified JS string (UTF-16). */
export interface TexBlock {
  kind: 'title' | 'author' | 'date' | 'section' | 'subsection' | 'subsubsection' | 'paragraph' | 'equation' | 'item' | 'abstract' | 'frame' | 'caption' | 'raw'
  /** Full extent, including any enclosing command. */
  start: number
  end: number
  /** Editable payload; text is always source.slice(from, to). */
  from: number
  to: number
  text: string
}
