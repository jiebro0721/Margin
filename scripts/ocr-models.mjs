import {createHash} from 'node:crypto'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

const repo='https://github.com/tesseract-ocr/tessdata_fast'
const revision='87416418657359cb625c412a48b6e1d6d41c29bd'
const files={
  'chi_sim.traineddata':'a5fcb6f0db1e1d6d8522f39db4e848f05984669172e584e8d76b6b3141e1f730',
  'eng.traineddata':'7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2',
  LICENSE:'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30',
}
const checksum=bytes=>createHash('sha256').update(bytes).digest('hex')

// Only an explicit development or packaging command fetches missing models.
export async function models(destination) {
  const cache=resolve('.cache/tessdata')
  await mkdir(cache,{recursive:true})
  if (destination) await mkdir(destination,{recursive:true})
  for (const [name,digest] of Object.entries(files)) {
    const path=join(cache,name)
    let bytes=await readFile(path).catch(error=>{if (error.code!=='ENOENT') throw error})
    if (!bytes) {
      const response=await fetch(`https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/${revision}/${name}`,{signal:AbortSignal.timeout(60_000)})
      if (!response.ok) throw Error(`tessdata_fast ${name} HTTP ${response.status}`)
      bytes=Buffer.from(await response.arrayBuffer())
      if (checksum(bytes)!==digest) throw Error(`Unexpected download digest for ${name}`)
      await writeFile(path,bytes,{flag:'wx'})
    }
    if (checksum(bytes)!==digest) throw Error(`Unexpected cached digest for ${name}`)
    if (destination) await writeFile(join(destination,name),bytes)
    console.log(`${digest}  ${name}`)
  }
  if (destination) await writeFile(join(destination,'SOURCE.txt'),`Tesseract OCR tessdata_fast (Apache-2.0)\n${repo}/tree/${revision}\n${JSON.stringify(files,null,2)}\n`)
}
if (import.meta.url===pathToFileURL(process.argv[1]).href) await models()
