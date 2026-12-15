import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { WorkspaceDocxScanner } from '../../src/plugin/file-scanner.js'
import { DocGitError } from '../../src/shared/index.js'

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'docgit-scan-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('只扫描当前目录的普通 DOCX 文件，忽略锁文件和任意大小写的 merged 输出', async t => {
  const root = await fixture(t)
  const scanner = new WorkspaceDocxScanner()
  assert.deepEqual(await scanner.scan(root), [])
  await mkdir(join(root, '子目录.docx'))
  for (const name of ['~$原稿.docx', '~$a.DOCX', 'merged.docx', '报告_MerGed_2.DOCX', 'a.doc',
    'b.docx.bak', '合并.report.md', '子目录.docx/内页.docx', '原稿.docx', '报告_张三.DOCX']) {
    await writeFile(join(root, name), '')
  }
  const docs = await scanner.scan(root)
  assert.deepEqual(docs.map(d => basename(d.filePath)), ['原稿.docx', '报告_张三.DOCX'])
  for (const doc of docs) {
    assert.ok(isAbsolute(doc.filePath))
    assert.equal(doc.modifiedAt, (await stat(doc.filePath)).mtime.toISOString())
  }
})

test('根据作者后缀、版本号、原稿标记与共同文件名前缀给出提示', async t => {
  const root = await fixture(t)
  const cases: [string, string, boolean][] = [
    ['报告_张三', '张三', false], ['报告（王五）', '王五', false], ['报告', '报告', true],
    ['report-lisi-v2', 'lisi', false], ['report-original', 'original', true],
    ['计划初稿', '计划初稿', true], ['论文_原稿', '原稿', true], ['base', 'base', true],
    ['李四', '李四', false],
  ]
  for (const [stem] of cases) await writeFile(join(root, stem + '.docx'), '')
  const docs = await new WorkspaceDocxScanner().scan(root)
  for (const [stem, label, likely] of cases) {
    const doc = docs.find(d => basename(d.filePath, '.docx') === stem)
    assert.equal(doc?.authorLabel, label, stem)
    assert.equal(doc?.isLikelyBase, likely, stem)
  }
})

test('目录不存在时返回统一错误', async t => {
  const directory = join(await fixture(t), 'missing')
  await assert.rejects(new WorkspaceDocxScanner().scan(directory), error =>
    error instanceof DocGitError && error.code === 'FILE_NOT_FOUND' && error.details?.filePath === directory)
})
