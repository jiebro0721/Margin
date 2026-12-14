const {DocumentError} = require('./files.cjs')
const {randomUUID} = require('node:crypto')

// Keep large manuscripts below Chromium's per-message limit. Transfers live only
// in the window that started them. No temporary path crosses into the renderer.
const MiB = 1024 ** 2, piece = 12 * MiB
const length = file => (file.text?.length ?? 0) + (file.base64?.length ?? 0)
const check = condition => {if (!condition) throw new DocumentError('工程传输未完成，请重新选择文件。')}

function transfers() {
  let incoming, outgoing
  function expire(stream) {
    clearTimeout(stream.timer)
    stream.timer = setTimeout(()=>{
      if (incoming === stream) incoming = undefined
      if (outgoing === stream) outgoing = undefined
    },60000)
    stream.timer.unref()
  }
  function send(response) {
    if (!response || !(response.data?.length > piece || response.files?.reduce((n,f)=>n+length(f),0) > piece)) return response
    const {data,files,...meta} = response
    const id = randomUUID()
    outgoing = {id, data, files, at:0}
    expire(outgoing)
    return {...meta, stream:{id, kind:data ? 'data':'files', size:(data ?? files).length}}
  }
  function read(id) {
    const stream = outgoing
    check(stream && stream.id === id)
    const {at,data,files} = stream
    let result
    if (data) {
      result=data.subarray(at,at+piece)
      stream.at+=result.length
    } else {
      let size=0
      while (stream.at < files.length && size < piece) size+=length(files[stream.at++])
      result=files.slice(at,stream.at)
    }
    if (stream.at === (data ?? files).length) {clearTimeout(stream.timer);outgoing=undefined}
    else expire(stream)
    return result
  }
  function write({id,kind,size,part}) {
    if (!id) {
      check(Number.isSafeInteger(size) && size>0 && (kind==='files' ? size<=2048 : kind==='data' && size<=320*MiB))
      if (incoming) clearTimeout(incoming.timer)
      incoming={id:randomUUID(),size,at:0,bytes:0,kind,value:kind==='files'?[]:new Uint8Array(size)}
      expire(incoming)
      return incoming.id
    }
    const stream = incoming
    check(stream && stream.id===id && part?.length && stream.at+part.length<=stream.size)
    if (stream.kind==='data') {
      check(part instanceof Uint8Array && part.length<=piece)
      stream.value.set(part,stream.at)
    } else {
      check(Array.isArray(part))
      for (const file of part) {
        check(file && typeof file.path==='string' && file.path.length<=220 && Object.keys(file).length===2 &&
          (typeof file.text==='string' || typeof file.base64==='string'))
        stream.bytes+=length(file)
        check(stream.bytes<=300*MiB)
        stream.value.push(file)
      }
    }
    stream.at+=part.length
    expire(stream)
  }
  function receive(method,request) {
    if (!request?.stream) return request
    const {stream:id,...rest} = request, stream=incoming
    check(stream && stream.id===id && stream.size===stream.at)
    check(stream.kind==='files'?method==='tex' && rest.action==='compile':method==='save' || method==='saveBuild')
    clearTimeout(stream.timer);incoming=undefined
    return {...rest,[stream.kind]:stream.value}
  }
  return {send,read,write,receive,clear(){clearTimeout(incoming?.timer);clearTimeout(outgoing?.timer);incoming=outgoing=undefined}}
}
module.exports = {transfers}
