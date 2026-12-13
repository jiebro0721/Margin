export interface DesktopFile {
  name: string
  /** Opaque, window-local credentials. Only Margin projects may be saved in place. */
  handle?: string
  digest?: string
}

export interface DesktopDocument extends DesktopFile {
  data: Uint8Array
}

export interface DesktopBridge {
  open(): Promise<DesktopDocument | null>
  save(request: DesktopDocument): Promise<DesktopFile | null>
  exportPdf(request: { name: string; width?: number; height?: number }): Promise<boolean>
  setDirty(dirty: boolean): void
}

declare global {
  interface Window {
    readonly margin?: DesktopBridge
  }
}
