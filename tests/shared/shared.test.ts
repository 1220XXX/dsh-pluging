import assert from 'node:assert/strict'
import test from 'node:test'
import { DocGitError, isDocGitError, normalizeParagraphText } from '../../src/shared/index.js'

test('DocGitError preserves code, message, and details', () => {
  const err = new DocGitError('UNRESOLVED_CONFLICT', '仍有 2 条冲突未裁决', {
    remaining: 2,
  })

  assert.equal(isDocGitError(err), true)
  assert.equal(isDocGitError(new Error('plain')), false)
  assert.equal(err.name, 'DocGitError')
  assert.equal(err.code, 'UNRESOLVED_CONFLICT')
  assert.equal(err.message, '仍有 2 条冲突未裁决')
  assert.deepEqual(err.details, { remaining: 2 })
})

test('normalizeParagraphText normalizes CRLF and CR to LF while preserving blank paragraphs', () => {
  assert.equal(normalizeParagraphText('第一段\r\n第二段'), '第一段\n第二段')
  assert.equal(normalizeParagraphText('第一段\r\n\r\n第三段'), '第一段\n\n第三段')
  assert.equal(normalizeParagraphText('a\rb\r\nc\nd'), 'a\nb\nc\nd')
  assert.equal(normalizeParagraphText(''), '')
})
