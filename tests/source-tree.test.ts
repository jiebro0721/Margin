import {test} from 'node:test'
import assert from 'node:assert/strict'
import {strFromU8,unzipSync} from 'fflate'
import type {Manuscript} from '../src/core/model.ts'
import {decodeProject,encodeProject,newProject,textAnchor,updateContent} from '../src/core/project.ts'
import {openTab} from '../src/core/workspace.ts'
import {appendFile,editFile,lineAt,positionAt,snapshot} from '../src/tex/files.ts'
import {texArchive} from '../src/tex/template.ts'
import {choicesFor,issueScope,replyFor,revisionOf,taskFor} from '../src/session/scope.ts'

const source = '先读这份稿件。\r\n\r\n测试正文。\r\n'
const doc:Manuscript = {kind:'manuscript',source,regions:[{page:1,method:'text',x:0,y:0,w:.25,h:.25,
  text:'这份稿件',tex:'这份稿件',from:2,to:6,locked:false}]}
const tree = appendFile(doc,{path:'稿件/章节.tex',text:'本地资料'})

test('editing only a child file preserves main-file anchors, proof regions and the archive hierarchy',()=>{
  const p=newProject('章节',tree)
  p.comments.push({id:'a',created:0,text:'意见',anchor:textAnchor(source,2,6),replies:[],resolved:false})
  const after=updateContent(p,editFile(tree,'稿件/章节.tex','已修改'))
  assert.notEqual(after,p);assert.equal(after.comments,p.comments)
  assert.equal(tree.tex!.files[0].text,'本地资料')
  const saved=decodeProject(encodeProject(after)).content
  assert.ok(saved.kind==='manuscript');assert.equal(saved.source,source)
  assert.deepEqual(saved.regions,tree.regions)
  assert.deepEqual(snapshot(saved).files,[{path:'main.tex',text:source},{path:'稿件/章节.tex',text:'已修改'}])
  const zip=unzipSync(texArchive(saved))
  assert.equal(strFromU8(zip['稿件/章节.tex']),'已修改');assert.equal(strFromU8(zip['main.tex']),source)
  assert.deepEqual(lineAt(source,3),[11,16]);assert.deepEqual(positionAt(source,13),{line:3,column:2})
})

test('paper edits move proof anchors or lock overlapping text without losing attachments',()=>{
  const p=newProject('章节',tree)
  const moved=updateContent(p,{kind:'manuscript',source:'新'+source})
  assert.ok(moved.content.kind==='manuscript')
  assert.deepEqual(moved.content.regions,[{...tree.regions![0],from:3,to:7}])
  const edited=updateContent(moved,{kind:'manuscript',source:moved.content.source.replace('稿件','文档')})
  assert.ok(edited.content.kind==='manuscript')
  assert.equal(edited.content.regions![0].locked,true);assert.equal(edited.content.tex,tree.tex)
  assert.deepEqual(decodeProject(encodeProject(edited)),edited)
})

test('invalid source paths and file/directory collisions are refused on edit and project reopen',()=>{
  for(const path of ['MAIN.TEX','../other.tex','稿件/章节.tex/part.tex','C:/稿件.tex','NUL.tex','_margin_build/temp.tex']) {
    const file={path,text:''}
    assert.throws(()=>appendFile(tree,file))
    const p=newProject('测试',{...tree,tex:{...tree.tex!,files:[...tree.tex!.files,file]}})
    assert.throws(()=>decodeProject(new TextEncoder().encode(JSON.stringify(p))))
  }
})

test('session snapshot includes chosen text only and never sends document placement or local approval',()=>{
  const p=newProject('私有文档名',tree)
  const chosen=choicesFor(p,{...openTab(p).view,from:6,to:2}).filter(c=>c.selected)
  const options={direct:true,protectNumbers:true,protectReferences:true,allowTex:false}
  const scope=issueScope(p,chosen,options,5),task=taskFor(scope,'  核对  ')
  assert.equal(task.instruction,'核对');assert.equal(task.targets.length,1)
  assert.deepEqual(task.targets[0],{id:chosen[0].id,label:'当前选区',text:'这份稿件'})
  assert.doesNotMatch(JSON.stringify(task),/本地资料|稿件\/|测试正文|私有文档名|direct|"from"|"to"/)
  assert.equal(scope.baseRevision,revisionOf(p));assert.notEqual(revisionOf({...p}),revisionOf(p))
  assert.equal(replyFor(scope,{taskId:'other',requestId:'1'},1),undefined)
  assert.throws(()=>issueScope(p,[],options,15));assert.throws(()=>issueScope(p,chosen,options,60))
})
