import type { DesktopFile } from '../desktop.d.ts'
import type { Project } from './project.ts'

export type Mode = 'paper' | 'split' | 'code'
export interface ViewState {
  mode: Mode
  zoom: number
  slideId: string
  selected: string[]
  from: number
  to: number
}
interface Revision {project: Project; label: string; at: number}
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

export function travel(tab: Tab, direction: 'undo' | 'redo', count = 1): Tab {
  const other = direction === 'undo' ? 'redo' : 'undo'
  while (count-- > 0) {
    const destination = tab[direction].at(-1)
    if (!destination) break
    tab = {...tab, project: destination.project, [direction]: tab[direction].slice(0, -1),
      [other]: [...tab[other], {...destination, project: tab.project, at: 0}]}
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
}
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
  const stored = await new Promise<Recovery | undefined>((resolve, reject) => {
    const request = databaseRef.transaction('session').objectStore('session').get('last')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
  if (!stored?.tabs.length) return
  return {active: stored.active, tabs: stored.tabs.map(({project, view, key, dirty, name}) =>
    ({...openTab(project, name ? {name} : undefined, !dirty), key, view}))}
}
export async function backupWorkspace({tabs, active}: Workspace) {
  const databaseRef = await database()
  const value: Recovery = {active, tabs: tabs.map(({key, project, view, saved, file}) =>
    ({key, project, view, dirty: project !== saved, name: file?.name}))}
  return new Promise<void>((resolve, reject) => {
    const transaction = databaseRef.transaction('session', 'readwrite')
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
    transaction.objectStore('session').put(value, 'last')
  })
}
