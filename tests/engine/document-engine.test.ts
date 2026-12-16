import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { hash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import JSZip from 'jszip'
import { DocumentEngine } from '../../src/engine/document-engine.js'
import type { MergePlan } from '../../src/engine/models/merge-plan.js'
import { MergeJobManager, type MergeJobRecord } from '../../src/plugin/job-manager.js'
import { DocGitError } from '../../src/shared/index.js'

const engine = new DocumentEngine()
const wang = { versionId: 'v1', authorLabel: '小王' }
const li = { versionId: 'v2', authorLabel: '小李' }
const authors = [wang, li, { versionId: 'v3', authorLabel: '小张' }]
const table = '<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>'
const image = '<w:p><w:r><w:drawing/></w:r></w:p>'

function paragraphs(...texts: string[]) {
  return texts.map(text => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')
}

const project = [
  paragraphs('项目计划', '预计六月交付。', '') + table + paragraphs('提交验收报告'),
  paragraphs('项目计划', '负责人是小王。', '预计七月交付。', '') + table,
  paragraphs('项目计划', '负责人是小王。', '预计八月交付。', '') + table + paragraphs('提交验收报告'),
] as const

async function files(t: TestContext, base: string, ...edits: (string | null)[]) {
  const directory = await mkdtemp(join(tmpdir(), 'docgit-compare-'))
  const originals = new Map<string, Buffer>()
  t.after(async () => {
    try {
      for (const [path, bytes] of originals) assert.deepEqual(await readFile(path), bytes, path)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  async function write(name: string, body: string | null) {
    const path = join(directory, name + '.docx')
    const zip = new JSZip()
    const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
    zip.file('word/document.xml', `<w:document xmlns:w="${ns}"><w:body>${body}</w:body></w:document>`)
    // 正文完全相同的文件也可以有不同的页眉，文件指纹应能区分它们。
    zip.file('word/header1.xml', `<w:hdr xmlns:w="${ns}">${paragraphs(name)}</w:hdr>`)
    const bytes = body === null ? Buffer.from('损坏的文件') : await zip.generateAsync({ type: 'nodebuffer' })
    await writeFile(path, bytes)
    originals.set(path, bytes)
    return path
  }

  const baseFilePath = await write('原稿', base)
  const versions = await Promise.all(edits.map(async (body, i) => ({
    ...authors[i], filePath: await write(authors[i].authorLabel, body),
  })))
  return { directory, request: { baseFilePath, versions } }
}

async function compare(t: TestContext, base: string, ...edits: string[]) {
  const { request } = await files(t, base, ...edits)
  return engine.compare(request)
}

async function expectedPlan(path: string, paragraphBodyIndexes: number[]): Promise<MergePlan> {
  return { version: 1, baseFileSha256: hash('sha256', await readFile(path)), paragraphBodyIndexes }
}

test('F05 T01 计划记录全部原段位置，包括没有修改的段落', async t => {
  const result = await compare(t, paragraphs('甲', '乙', '丙'), paragraphs('甲', '修改', '丙'))
  assert.deepEqual(result.mergePlan, await expectedPlan(result.baseFilePath, [0, 1, 2]))
})

test('F05 T02 表格和纯图片段落占用原稿位置，不计入正文段数', async t => {
  const body = paragraphs('标题') + table + image + paragraphs('结论')
  const result = await compare(t, body, body)
  assert.equal(result.summary.totalBaseParagraphs, 2)
  assert.deepEqual(result.mergePlan, await expectedPlan(result.baseFilePath, [0, 3]))
})

test('F05 T03 连续空段各自保留位置', async t => {
  const body = paragraphs('标题', '', '', '尾段')
  const result = await compare(t, body, body)
  assert.deepEqual(result.mergePlan, await expectedPlan(result.baseFilePath, [0, 1, 2, 3]))
})

test('F05 T04 无正文时仍有指纹，新增记在文首', async t => {
  const result = await compare(t, '', paragraphs('开头'))
  assert.deepEqual(result.mergePlan, await expectedPlan(result.baseFilePath, []))
  assert.equal(result.autoMerged[0].operation, 'insert')
  assert.equal(result.autoMerged[0].baseParagraphIndex, -1)
})

test('F05 T05 独立核对整个文件的 SHA-256，正文相同但页眉不同也能区分', async t => {
  const body = paragraphs('正文')
  const { request } = await files(t, body, body, body)
  const first = await engine.compare(request)
  const second = await engine.compare({ baseFilePath: request.versions[0].filePath, versions: request.versions.slice(1) })
  for (const result of [first, second]) {
    assert.deepEqual(result.mergePlan, await expectedPlan(result.baseFilePath, [0]))
  }
  assert.deepEqual(first.summary, second.summary)
  assert.notDeepEqual(first.mergePlan, second.mergePlan)
})

test('F05 T06 所有人都没改，仍返回完整计划和两份空清单', async t => {
  const body = paragraphs('项目计划', '', '正文')
  const result = await compare(t, body, body, body)
  assert.deepEqual(result.summary, { totalBaseParagraphs: 3, unchangedCount: 3, autoMergedCount: 0, conflictCount: 0 })
  assert.deepEqual(result.autoMerged, [])
  assert.deepEqual(result.conflicts, [])
  assert.deepEqual(result.mergePlan, await expectedPlan(result.baseFilePath, [0, 1, 2]))
})

test('F05 T07 只有自动合并，统计与清单一致', async t => {
  const result = await compare(t, paragraphs('六月交付'), paragraphs('七月交付'), paragraphs('六月交付'))
  assert.deepEqual(result.summary, { totalBaseParagraphs: 1, unchangedCount: 0, autoMergedCount: 1, conflictCount: 0 })
  assert.equal(result.autoMerged.length, 1)
  assert.equal(result.conflicts.length, 0)
})

test('F05 T08 一处有三个不同候选，仍然只算一条冲突', async t => {
  const result = await compare(t, paragraphs('六月交付'), paragraphs('七月交付'), paragraphs('八月交付'), paragraphs('九月交付'))
  assert.deepEqual(result.summary, { totalBaseParagraphs: 1, unchangedCount: 0, autoMergedCount: 0, conflictCount: 1 })
  assert.equal(result.conflicts[0].candidates.length, 3)
})

test('F05 T09 同一位置连续新增三段，按一项自动合并统计', async t => {
  const result = await compare(t, paragraphs('标题'), paragraphs('标题', '甲', '乙', '丙'))
  assert.equal(result.summary.autoMergedCount, 1)
  assert.equal(result.autoMerged[0].afterText, '甲\n乙\n丙')
})

const summary = { totalBaseParagraphs: 4, unchangedCount: 2, autoMergedCount: 2, conflictCount: 1 }

test('F05 T10 标题保留且段后新增，分别统计原段、自动合并和冲突', async t => {
  assert.deepEqual((await compare(t, ...project)).summary, summary)
})

test('F05 T11 完整比较结果保存为 JSON 再读取，内容不变', async t => {
  const { directory, request } = await files(t, ...project)
  const result = await engine.compare(request)
  const path = join(directory, 'result.json')
  await writeFile(path, JSON.stringify(result))
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), result)
})

test('F05 T12 新进程从插件任务中恢复八月交付的选择，无需重新比较', async t => {
  const { directory, request } = await files(t, ...project)
  const jobs = new MergeJobManager(directory, {
    compare: input => engine.compare(input),
    async exportMerged() { assert.fail('保存任务时不应导出') },
  })
  const job = await jobs.createJob(request)
  const saved = await jobs.saveDecisions(job.jobId, [{
    conflictId: 'conflict-1', choice: 'take_candidate', selectedCandidateId: 'candidate-1-2', finalText: '预计八月交付。',
  }])
  const script = fileURLToPath(new URL('./fixtures/reopen-job.js', import.meta.url))
  const { stdout } = await promisify(execFile)(process.execPath, [script, directory, job.jobId])
  const restored: MergeJobRecord = JSON.parse(stdout)
  assert.deepEqual(restored, saved)
  assert.deepEqual(restored.compareResult, job.compareResult)
  const { conflicts, mergePlan } = restored.compareResult
  const [conflict] = conflicts
  const decision = restored.decisions[conflict.conflictId]
  const choice = conflict.candidates.find(c => c.candidateId === decision.selectedCandidateId)
  assert.equal(choice?.text, '预计八月交付。')
  assert.equal(choice.text, decision.finalText)
  assert.deepEqual(choice.sources, [li])
  assert.equal(conflict.baseParagraphIndex, 1)
  assert.equal((mergePlan as MergePlan).paragraphBodyIndexes[conflict.baseParagraphIndex], 1)
})

test('F05 T13 中间一份修改稿损坏，拒绝整次比较并指出文件', async t => {
  const body = paragraphs('正文')
  const { request } = await files(t, body, body, null, body)
  await assert.rejects(engine.compare(request), (error: unknown) =>
    error instanceof DocGitError && error.code === 'INVALID_DOCX' && error.details?.filePath === request.versions[1].filePath)
})

test('F05 T14 相同输入重复比较，清单、编号和计划均不变', async t => {
  const { request } = await files(t, ...project)
  const original = structuredClone(request)
  const first = await engine.compare(request)
  assert.deepEqual(await engine.compare(request), first)
  assert.deepEqual(request, original)
})

test('F05 T15 调用一次 compare 完成《项目计划》从读取到生成合并计划的全部步骤', async t => {
  const { directory, request } = await files(t, ...project)
  const result = await engine.compare(request)
  assert.deepEqual(result, {
    baseFilePath: join(directory, '原稿.docx'),
    versions: [{ ...wang, filePath: join(directory, '小王.docx') }, { ...li, filePath: join(directory, '小李.docx') }],
    summary,
    autoMerged: [
      { changeId: 'change-1', operation: 'insert', baseParagraphIndex: 0, beforeText: null, afterText: '负责人是小王。', sources: [wang, li] },
      { changeId: 'change-2', operation: 'delete', baseParagraphIndex: 3, beforeText: '提交验收报告', afterText: null, sources: [wang] },
    ],
    conflicts: [{
      conflictId: 'conflict-1', kind: 'modify_modify', baseParagraphIndex: 1, baseText: '预计六月交付。',
      contextBefore: ['项目计划'], contextAfter: ['提交验收报告'],
      candidates: [
        { candidateId: 'candidate-1-1', operation: 'modify', text: '预计七月交付。', sources: [wang] },
        { candidateId: 'candidate-1-2', operation: 'modify', text: '预计八月交付。', sources: [li] },
      ],
    }],
    mergePlan: await expectedPlan(request.baseFilePath, [0, 1, 2, 4]),
  })
})
