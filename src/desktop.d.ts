import type { TexFile, TexEngine } from './core/model.ts'

export interface BuildResult {
  ok: boolean; buildId: string; pdf?: Uint8Array; log: string; synctex: boolean
  error?: string; file?: string; line?: number
}
export interface PdfPoint {page: number; x: number; y: number}
export interface SourcePoint {file: string; line: number; column?: number}
export interface BridgeSkill {name: string; state: 'unavailable'|'discovered'|'ready'; source?: string; version?: string; digest?: string; reason?: string}
export type SessionEvent = {taskId: string} & (
  {type:'proposal'; proposal:unknown} | {type:'workbench'; workbench:unknown} | {type:'status'; message:string} |
  {type:'skill'; skill:{name:string; state:'loaded'|'result';source:string;version:string;digest:string;raw?:string}})
export interface SessionResult {
  ok:boolean; connected:boolean; sessionId?:string; error?:string; code?:string; skills?:BridgeSkill[]; events?:SessionEvent[]; taskId?:string
}

export interface DesktopFile {
  name: string
  /** Opaque, window-local credentials. Only Margin projects may be saved in place. */
  handle?: string
  digest?: string
}

export interface DesktopDocument extends DesktopFile {
  data: Uint8Array
}
export type TexSelection = TexFile[] | {files:TexFile[];skipped:number;archives:string[]} | DesktopDocument

export interface DesktopBridge {
  open(): Promise<DesktopDocument | null>
  save(request: DesktopDocument): Promise<DesktopFile | null>
  saveBuild(request: {name:string; data:Uint8Array}): Promise<DesktopFile | null>
  pickTex(kind:'file'|'folder'|'zip'): Promise<TexSelection | null>
  wordPrint(data:Uint8Array): Promise<Uint8Array | null>
  renderPdf(request: {width?:number;height?:number}): Promise<Uint8Array>
  tex(request:{action:'compile';entry:string;engine:TexEngine;files:TexFile[]}): Promise<BuildResult>
  tex(request:{action:'cancel'}): Promise<{ok:boolean}>
  tex(request:{action:'forward';buildId:string;file:string;line:number;column:number}): Promise<PdfPoint[]>
  tex(request:{action:'inverse';buildId:string;page:number;x:number;y:number}): Promise<SourcePoint[]>
  ocr(request:{action:'languages'|'recognize';image?:Uint8Array;language?:string;table?:boolean}): Promise<{languages:string[];text?:string;tsv?:string;version?:string}>
  bridge(request: {action:'status'|'pair'|'disconnect'|'poll'|'skills'|'send'|'receipt'|'cancel'; code?:string; task?:unknown; taskId?:string; receipt?:unknown}): Promise<SessionResult>
  exportPdf(request: { name: string; width?: number; height?: number }): Promise<boolean>
  setDirty(dirty: boolean): void
}

declare global {
  interface Window {
    readonly margin?: DesktopBridge
  }
}
