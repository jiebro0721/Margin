import { createRoot } from 'react-dom/client'
import './style.css'
import { App } from './App.tsx'
import { restoreWorkspace, openTab, single } from './core/workspace.ts'
import { sampleProject } from './core/examples.ts'

const root = createRoot(document.getElementById('root')!)
async function start() {
  const previous = await restoreWorkspace().catch(() => undefined)
  const initial = previous ?? single(openTab(sampleProject(), undefined, true))
  root.render(<App initial={initial} first={!previous}/>)
}
void start()
