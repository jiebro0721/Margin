import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sourceOffset, editorOffset, normalized, runText, emptyRun } from '../src/writer/offsets.ts'
import { structure } from '../src/writer/structure.ts'
import { escapeTex } from '../src/core/tex.ts'

test('source selection round trips over mixed CRLF, LF and supplementary characters', () => {
  const s = '题\r\n📄\n\r\n正文\r\n尾'
  for (let i = 0; i <= normalized(s).length; i++) assert.equal(editorOffset(s, sourceOffset(s, i)), i)
  assert.equal(s.slice(sourceOffset(s, normalized(s).indexOf('正文')), -3), '正文')
})

test('paper positions preserve repeated spaces and escaped symbols, without swallowing newlines or braces', () => {
  const raw = '两  段 45% & $~{}^_\\\r\n第二行  '
  assert.equal(runText(escapeTex(raw)), normalized(raw))
  assert.equal(runText(emptyRun), '')
  const source = '\\title{标题  }\r\n\r\n' + escapeTex(raw) + '\r\n\r\n下一段'
  const {lines} = structure(source)
  assert.deepEqual(lines.map(line => line.text), ['标题  ', escapeTex(raw), '下一段'])
  for (const line of lines) assert.equal(source.slice(line.from, line.to), line.text)
})
