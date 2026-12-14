import type { DesktopFile } from '../desktop.d.ts'
import type { Project } from './project.ts'
import { fromBase64, mapResources, toBase64, type ResourceKind } from './storage.ts'

export type Mode = 'paper' | 'split' | 'code'
export interface ViewState {
  mode: Mode
  zoom: number
  slideId: string
  selected: string[]
  from: number
  to: number
  texPath?: string
  texFrom?: number
  texTo?: number
  split?: number
}
type Cursor=Pick<ViewState,'from'|'to'|'texPath'|'texFrom'|'texTo'>
interface Revision {project: Project; label: string; at: number; cursor?:Cursor; reverse?:Cursor}
export interface Tab {
  key: string
  project: Project
  saved?: Project
  file?: DesktopFile
  undo: Revision[]
  redo: Revision[]
  view: ViewState
}

export function openTab(project: Project, file?: DesktopFile, clean = false): Tab {
  return {key: crypto.randomUUID(), project, saved: clean ? project : undefined, file, undo: [], redo: [],
    view: {mode: 'paper', zoom: 1, slideId: project.content.kind === 'deck' ? project.content.slides[0].id : '',
      selected: [], from: 0, to: 0}}
}

export function commit(tab: Tab, project: Project, label: string, merge = false, at = Date.now()): Tab {
  if (tab.project === project) return tab
  const last = tab.undo.at(-1)
  const join = merge && !tab.redo.length && last?.label === label && at - last.at < 850 && tab.project !== tab.saved
  const undo = join ? [...tab.undo.slice(0, -1), {...last, at}] : [...tab.undo.slice(-79), {project: tab.project, label, at}]
  return {...tab, project, undo, redo: []}
}

/** File cursors belong to the corresponding content snapshot. Keep the user's current
 * zoom and pane arrangement even when a history step takes them to another chapter. */
export function commitWriting(tab:Tab,project:Project,label:string,selection:Partial<ViewState>,merge=false):Tab {
  const changed=commit(tab,project,label,merge)
  const view={...tab.view,...selection}
  if (changed===tab || !selection.texPath) return {...changed,view}
  const {from,to,texPath,texFrom,texTo}=tab.view
  const last=changed.undo.at(-1)!
  const cursor=last.cursor??{from,to,texPath,texFrom,texTo}
  const reverse={from:view.from,to:view.to,texPath:view.texPath,texFrom:view.texFrom,texTo:view.texTo}
  return {...changed,view,undo:[...changed.undo.slice(0,-1),{...last,cursor,reverse}]}
}

export function travel(tab: Tab, direction: 'undo' | 'redo', count = 1): Tab {
  const other = direction === 'undo' ? 'redo' : 'undo'
  while (count-- > 0) {
    const destination = tab[direction].at(-1)
    if (!destination) break
    tab = {...tab, project: destination.project, view:destination.cursor?{...tab.view,...destination.cursor}:tab.view,
      [direction]: tab[direction].slice(0, -1),
      [other]: [...tab[other], {...destination, project: tab.project, at: 0,cursor:destination.reverse,reverse:destination.cursor}]}
  }
  return tab
}

export interface Workspace {tabs: Tab[]; active: string}
export function single(tab: Tab): Workspace {return {tabs: [tab], active: tab.key}}

// A recovery copy is deliberately not a disk write grant. Opaque handles, undo
// stacks and paths never survive the desktop process that issued them.
interface Recovery {
  active: string
  tabs: {key: string; project: Project; view: ViewState; dirty: boolean; name?: string}[]
  // Absent on the original, self-contained recovery record.
  resources?: string[]
}

const resourceType = (kind: ResourceKind) => kind === 'text' ? 'text' : 'binary'
const resourceIndex = () => ({text: new Map<string, string>(), binary: new Map<string, string>()})
// Only the latest workspace's strings are kept alive. The index supplies
// stable keys, never evidence that a different window left a key on disk.
let previous = resourceIndex()

let db: Promise<IDBDatabase> | undefined
function database() {
  return db ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('margin-recovery', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('session')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}
export async function restoreWorkspace(): Promise<Workspace | undefined> {
  const databaseRef = await database()
  const resources = new Map<string, string | Blob>()
  const stored = await new Promise<Recovery | undefined>((resolve, reject) => {
    // Read all the referenced values in the same snapshot as the manifest.
    const transaction = databaseRef.transaction('session')
    const store = transaction.objectStore('session')
    const request = store.get('last')
    request.onsuccess = () => {
      for (const id of request.result?.resources ?? []) {
        const resource = store.get(id)
        resource.onsuccess = () => resources.set(id, resource.result)
      }
    }
    transaction.onabort = () => reject(transaction.error)
    transaction.oncomplete = () => resolve(request.result)
  })
  if (!stored?.tabs.length) return
  if (stored.resources) {
    const index = resourceIndex(), payloads = new Map<string, string>()
    // Convert one Blob at a time, after the transaction has finished.
    for (const [id, value] of resources) {
      if (typeof value !== 'string' && !(value instanceof Blob)) throw Error('草稿中的资源缺失。')
      const type = typeof value === 'string' ? 'text' : 'binary'
      if (!id.startsWith(`${type}:`)) throw Error('草稿中的资源类型不匹配。')
      const content = typeof value === 'string' ? value : toBase64(new Uint8Array(await value.arrayBuffer()))
      index[type].set(content, id)
      payloads.set(id, content)
    }
    for (const tab of stored.tabs) tab.project = mapResources(tab.project, (id, kind) => {
      const value = payloads.get(id)
      if (value === undefined || !id.startsWith(`${resourceType(kind)}:`)) throw Error('草稿中的资源引用无效。')
      return value
    })
    previous = index
  }
  return {active: stored.active, tabs: stored.tabs.map(({project, view, key, dirty, name}) =>
    ({...openTab(project, name ? {name} : undefined, !dirty), key, view}))}
}
export async function backupWorkspace({tabs, active}: Workspace) {
  const databaseRef = await database()
  const index = resourceIndex(), resources = new Map<string, string>()
  function reference(content: string, kind: ResourceKind) {
    const type = resourceType(kind)
    const id = index[type].get(content) ?? previous[type].get(content) ?? `${type}:${crypto.randomUUID()}`
    index[type].set(content, id)
    resources.set(id, content)
    return id
  }
  const compact = tabs.map(({key, project, view, saved, file}) =>
    ({key, project: mapResources(project, reference), view, dirty: project !== saved, name: file?.name}))
  const value: Recovery = {active, tabs: compact, resources: [...resources.keys()]}
  previous = index
  return new Promise<void>((resolve, reject) => {
    const transaction = databaseRef.transaction('session', 'readwrite')
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
    const store = transaction.objectStore('session')
    const request = store.get('last')
    request.onsuccess = () => {
      try {
        // Only the manifest actually being replaced owns these keys. Another
        // window may have removed some of our cached keys since the last edit.
        const old = new Set<string>(request.result?.resources)
        for (const [id, content] of resources) {
          if (!old.has(id)) store.put(id.startsWith('text:') ? content : new Blob([fromBase64(content)]), id)
        }
        for (const id of old) if (!resources.has(id) && /^(?:binary|text):/.test(id)) store.delete(id)
        store.put(value, 'last')
      } catch (error) {
        transaction.abort()
        reject(error)
      }
    }
  })
}
