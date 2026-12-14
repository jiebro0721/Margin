import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {test} from 'node:test'
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {droppedFolder,loadTex,packTex} from '../src/tex/import.ts'
import {analyzeTexProject,mainEntries} from '../src/tex/template.ts'
import type {TexFile} from '../src/core/model.ts'

const {createTexPicker}=createRequire(import.meta.url)('../desktop/tex-files.cjs')
const {transfers}=createRequire(import.meta.url)('../desktop/transfer.cjs')
const entry='\\documentclass{article}\n\\begin{document}\nHello\\end{document}'

test('native folder inventory keeps active text, fonts and subdirectories while omitting sibling backups',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'margin-read-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  for (const name of ['en','zh','archive','_margin_src','build','figures']) await mkdir(join(dir,name))
  for (const name of ['en','zh','archive','_margin_src','build']) await writeFile(join(dir,name,'main.tex'),entry)
  await writeFile(join(dir,'figures','single.tex'),entry.replace('article','standalone'))
  await writeFile(join(dir,'en','settings.cfg'),'custom')
  await writeFile(join(dir,'figures','font.ttf'),new Uint8Array([0,1,2]))
  await writeFile(join(dir,'figures','empty.jpg'),'')
  await writeFile(join(dir,'old.log'),'log')
  const picker=(path:string)=>createTexPicker(async()=>({filePaths:[path],canceled:false}))
  const active=await loadTex(await picker(dir)('folder'))
  assert.deepEqual(active.archives,['archive']);assert.equal(active.skipped,5)
  assert.deepEqual(mainEntries(active.entries),['en/main.tex','zh/main.tex'])
  assert.equal(active.entries.length,3)
  assert.equal(active.files.find(f=>f.path.endsWith('cfg'))?.text,'custom')
  assert.equal(active.files.find(f=>f.path.endsWith('ttf'))?.base64,'AAEC')
  assert.deepEqual((await loadTex(await picker(join(dir,'archive'))('folder'))).entries,['main.tex'])
  const data=await packTex(analyzeTexProject(active,'en/main.tex').body)
  assert.deepEqual((await loadTex({name:'papers.zip',data})).files.map(f=>f.path).sort(),active.files.map(f=>f.path).sort())
  assert.equal(await readFile(join(dir,'archive','main.tex'),'utf8'),entry)
})

test('a dropped directory consumes every reader batch without flattening nested names',async()=>{
  const file=(name:string,source:string)=>({name,isFile:true,file:(done:(f:File)=>void)=>done(new File([source],name))})
  function folder(name:string,...batches:object[][]) {
    return {name,isDirectory:true,createReader:()=>({readEntries:(done:(v:object[])=>void)=>done(batches.shift()??[])})}
  }
  const tree=folder('root',[folder('zh',[file('main.tex',entry)])],[file('skip.exe',''),folder('archive',[file('main.tex',entry)])],[folder('en',[file('main.tex',entry)],[file('style.sty','test')])])
  const project=await loadTex(await droppedFolder(tree as unknown as FileSystemDirectoryEntry))
  assert.deepEqual(project.entries,['en/main.tex','zh/main.tex']);assert.equal(project.skipped,2)
  assert.deepEqual(project.files.map(f=>f.path),['en/main.tex','en/style.sty','zh/main.tex'])
})

test('chunked project transport reassembles documents and compilation snapshots in order and expires on close',()=>{
  const transport=transfers(),other=transfers()
  const data=new Uint8Array(12*1024**2+3);data.set([1,2,3],data.length-3)
  const meta=transport.send({data,name:'sample.margin'})
  assert.equal(meta.name,'sample.margin');assert.equal(meta.data,undefined);assert.equal(meta.stream.kind,'data')
  assert.throws(()=>other.read(meta.stream.id))
  const id=transport.write({kind:'data',size:data.length})
  transport.write({id,part:transport.read(meta.stream.id)})
  assert.throws(()=>transport.receive('save',{stream:id}))
  transport.write({id,part:transport.read(meta.stream.id)})
  assert.throws(()=>transport.read(meta.stream.id));assert.throws(()=>transport.receive('tex',{stream:id}))
  assert.deepEqual(transport.receive('save',{name:meta.name,stream:id}),{name:meta.name,data})
  const files:TexFile[]=[{path:'main.tex',text:entry},{path:'font.ttf',base64:'A'.repeat(12*1024**2)},{path:'body.tex',text:'hello'}]
  const doc=transport.send({files,skipped:2,archives:['backup']})
  assert.equal(doc.skipped,2);assert.equal(doc.stream.kind,'files');assert.equal(doc.stream.size,3)
  const upload=transport.write({kind:'files',size:3})
  transport.write({id:upload,part:transport.read(doc.stream.id)});transport.write({id:upload,part:transport.read(doc.stream.id)})
  assert.deepEqual(transport.receive('tex',{action:'compile',stream:upload}).files,files)
  const remaining=transport.send({data});transport.clear();assert.throws(()=>transport.read(remaining.stream.id))
})
