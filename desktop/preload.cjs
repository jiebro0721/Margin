const { contextBridge, ipcRenderer } = require('electron')

async function invoke(channel, request) {
  const result = await ipcRenderer.invoke(channel, request)
  if (result.error) throw new Error(result.error)
  return result.value
}

contextBridge.exposeInMainWorld('margin', {
  open: () => invoke('margin:open'),
  save: ({ name, data, handle, digest }) => invoke('margin:save', { name, data, handle, digest }),
  exportPdf: ({ name, width, height }) => invoke('margin:exportPdf', { name, width, height }),
  setDirty(dirty) {
    if (typeof dirty === 'boolean') ipcRenderer.send('margin:dirty', dirty)
  },
})
