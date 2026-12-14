const { contextBridge, ipcRenderer } = require('electron')

async function call(channel, request) {
  const result = await ipcRenderer.invoke(channel, request)
  if (result.error) throw new Error(result.error)
  return result.value
}

const piece = 12 * 1024 ** 2
const length = f => f.text?.length ?? f.base64?.length ?? 0
async function invoke(channel, request) {
  if (channel==='margin:tex' && request?.action==='compile' && request.files.reduce((n,f)=>n+length(f),0)>piece) {
    const {files,...rest} = request
    const id = await call('margin:writePart',{kind:'files',size:files.length})
    for(let i=0;i<files.length;) {
      const start=i
      let bytes=0
      while(i<files.length && bytes<piece) bytes+=length(files[i++])
      await call('margin:writePart',{id,part:files.slice(start,i)})
    }
    request={...rest,stream:id}
  } else if ((channel==='margin:save'||channel==='margin:saveBuild') && request?.data?.length>piece) {
    const {data,...rest}=request
    const id=await call('margin:writePart',{kind:'data',size:data.length})
    for(let i=0;i<data.length;i+=piece) await call('margin:writePart',{id,part:data.slice(i,i+piece)})
    request={...rest,stream:id}
  }
  const result=await call(channel,request)
  if (!result?.stream) return result
  const {stream:{id,kind,size},...meta}=result
  const output=kind==='files'?[]:new Uint8Array(size)
  for (let i=0;i<size;) {
    const part=await call('margin:readPart',id)
    if (!part?.length) throw Error('工程传输中断。')
    if (kind==='files') output.push(...part)
    else output.set(part,i)
    i+=part.length
  }
  return {...meta,[kind]:output}
}

contextBridge.exposeInMainWorld('margin', {
  open: () => invoke('margin:open'),
  save: ({ name, data, handle, digest }) => invoke('margin:save', { name, data, handle, digest }),
  exportPdf: ({ name, width, height }) => invoke('margin:exportPdf', { name, width, height }),
  renderPdf: ({width,height}) => invoke('margin:renderPdf',{width,height}),
  saveBuild: ({ name, data }) => invoke('margin:saveBuild', {name, data}),
  pickTex: kind => invoke('margin:pickTex',kind),
  wordPrint: data => invoke('margin:wordPrint',data),
  tex: request => invoke('margin:tex',request),
  ocr: request => invoke('margin:ocr',request),
  bridge: request => invoke('margin:bridge',request),
  setDirty(dirty) {
    if (typeof dirty === 'boolean') ipcRenderer.send('margin:dirty', dirty)
  },
})
