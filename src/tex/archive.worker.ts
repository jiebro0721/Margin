import {parseTexProject, texArchive} from './template.ts'
import type {Manuscript} from '../core/model.ts'

type Task = {kind:'open';data:Uint8Array} | {kind:'pack';body:Manuscript}
self.onmessage = ({data:task}: MessageEvent<Task>) => {
  try {
    const value = task.kind==='open' ? parseTexProject(task.data) : texArchive(task.body)
    self.postMessage({value}, {transfer:value instanceof Uint8Array?[value.buffer]:[]})
  } catch(error) { self.postMessage({error:(error as Error).message}) }
}
