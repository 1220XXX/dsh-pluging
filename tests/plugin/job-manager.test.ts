import assert from 'node:assert/strict'
import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { MergeJobManager } from '../../src/plugin/job-manager.js'
import { MockDocumentEngine } from '../../src/plugin/mock-engine.js'
import { MergeReportWriter } from '../../src/plugin/report-writer.js'
import {
  DocGitError, type AiConflictSuggestion, type ArbitrationDecision, type DocGitErrorCode,
  type ExportRequest, type IDocumentEngine,
} from '../../src/shared/index.js'

const request = {
  baseFilePath: '原稿.docx',
  versions: [
    { authorLabel: '张三', filePath: '甲.docx' },
    { authorLabel: '李四', filePath: '乙.docx' },
  ],
}
const simple = { ...request, versions: request.versions.slice(0, 1) }
const budget: ArbitrationDecision = {
  conflictId: 'budget', choice: 'take_candidate', selectedCandidateId: 'budget-5', finalText: '项目预算为5万元。',
}
const deletion: ArbitrationDecision = {
  conflictId: 'meeting', choice: 'delete', selectedCandidateId: 'meeting-delete', finalText: null,
}
const advice: AiConflictSuggestion = {
  conflictId: 'meeting', category: 'wording', analysis: '建议修改例会频率。',
  suggestedText: '双周召开。\r\n\r同步纪要。', recommendation: '供参考。',
}
const warning: AiConflictSuggestion = {
  conflictId: 'budget', category: 'contradictory', analysis: '金额不一致。',
  suggestedText: null, recommendation: '请人工确认。',
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'docgit-jobs-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const name of ['原稿.docx', '甲.docx', '乙.docx']) await writeFile(join(root, name), name)
  const engine = new MockDocumentEngine()
  const manager = new MergeJobManager(root, engine)
  return { root, engine, manager, jobs: join(root, '.docgit', 'jobs') }
}

function fails(code: DocGitErrorCode) {
  return (error: unknown) => error instanceof DocGitError && error.code === code
}

test('比较生成两条兼容修改、预算与删改冲突，原子保存后可重启读取', async t => {
  const { root, manager, jobs } = await fixture(t)
  assert.deepEqual(await manager.listJobs(), [])
  const job = await manager.createJob(request)
  const { compareResult: result, jobId } = job
  assert.equal(job.status, 'compared')
  assert.equal(result.baseFilePath, join(root, '原稿.docx'))
  assert.deepEqual(result.versions.map(v => v.versionId), ['v1', 'v2'])
  assert.deepEqual(result.summary, { totalBaseParagraphs: 5, unchangedCount: 2, autoMergedCount: 2, conflictCount: 2 })
  assert.deepEqual(result.autoMerged[0].sources, [
    { versionId: 'v1', authorLabel: '张三' }, { versionId: 'v2', authorLabel: '李四' },
  ])
  assert.match(result.autoMerged[1].afterText!, /。\n./)
  const [money, meeting] = result.conflicts
  assert.deepEqual(result.conflicts.map(c => c.kind), ['modify_modify', 'modify_delete'])
  assert.match(money.baseText!, /4万/)
  assert.match(money.candidates[0].text!, /5万/)
  assert.match(money.candidates[1].text!, /3万/)
  assert.deepEqual(meeting.candidates.map(c => c.operation), ['delete', 'modify'])
  assert.equal(meeting.candidates[0].text, null)
  const candidates = result.conflicts.flatMap(c => c.candidates)
  assert.equal(new Set(candidates.map(c => c.candidateId)).size, 4)
  assert.ok(candidates.every(c => c.sources.length === 1))
  assert.ok(result.conflicts.every(c => c.contextBefore.length && c.contextAfter.length))

  const path = join(jobs, jobId + '.json')
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), job)
  const before = await stat(path)
  const opened = await manager.openArbitration(jobId)
  assert.equal(opened.status, 'arbitrating')
  assert.notEqual((await stat(path)).ino, before.ino)
  assert.deepEqual(await readdir(jobs), [jobId + '.json'])
  const restarted = new MergeJobManager(root, new MockDocumentEngine())
  assert.deepEqual(await restarted.getJob(jobId), opened)
  assert.deepEqual(await restarted.listJobs(), [opened])
})

test('回看已导出的任务不改写记录，只有修改裁决才重新进入仲裁', async t => {
  const { manager, jobs } = await fixture(t)
  const { jobId } = await manager.createJob(request)
  await manager.saveSuggestions(jobId, [warning])
  assert.equal((await manager.openArbitration(jobId)).status, 'arbitrating')
  await manager.saveDecisions(jobId, [budget, deletion])
  await manager.exportJob(jobId)
  const exported = await manager.getJob(jobId)
  assert.equal(exported.status, 'exported')
  const path = join(jobs, jobId + '.json')
  const before = await stat(path)
  assert.deepEqual(await manager.openArbitration(jobId), exported)
  assert.deepEqual(await manager.getJob(jobId), exported)
  assert.equal((await stat(path)).ino, before.ino)
  assert.equal((await manager.saveDecisions(jobId, [])).status, 'exported')
  assert.equal((await manager.saveDecisions(jobId, [budget])).status, 'exported')
  const changed = await manager.saveDecisions(jobId, [{ ...budget, note: '已核实批复' }])
  assert.equal(changed.status, 'arbitrating')
})

test('列出任务时跳过损坏的 JSON、缺少排序字段的记录和非法文件名', async t => {
  const { manager, jobs } = await fixture(t)
  const job = await manager.createJob(request)
  await writeFile(join(jobs, 'broken.json'), '{')
  await writeFile(join(jobs, 'backup.old.json'), JSON.stringify({ ...job, jobId: 'backup.old' }))
  await writeFile(join(jobs, 'incomplete.json'), JSON.stringify({ ...job, jobId: 'incomplete', updatedAt: null }))
  assert.deepEqual(await manager.listJobs(), [job])
  await assert.rejects(manager.getJob('broken'), fails('INVALID_MERGE_PLAN'))
  await assert.rejects(manager.getJob('backup.old'), fails('FILE_NOT_FOUND'))
})

test('整批建议中任一字段非法均返回 UNRESOLVED_CONFLICT，已有建议和草稿不变', async t => {
  const { manager, jobs } = await fixture(t)
  const { jobId } = await manager.createJob(request)
  await manager.saveSuggestions(jobId, [warning])
  const saved = await manager.saveDecisions(jobId, [budget])
  const path = join(jobs, jobId + '.json')
  const before = await stat(path)
  await assert.rejects(manager.saveSuggestions(jobId, new Array<AiConflictSuggestion>(1)), fails('UNRESOLVED_CONFLICT'))
  await assert.rejects(manager.saveSuggestions(jobId, null as unknown as AiConflictSuggestion[]), fails('UNRESOLVED_CONFLICT'))
  const invalid = [
    { ...advice, category: 'other' }, { ...advice, suggestedText: undefined },
    { ...advice, suggestedText: 42 }, { ...advice, analysis: null },
    { ...advice, recommendation: false }, null,
  ]
  for (const entry of invalid) {
    const batch = [{ ...warning, analysis: '不应写入' }, entry] as unknown as AiConflictSuggestion[]
    await assert.rejects(manager.saveSuggestions(jobId, batch), fails('UNRESOLVED_CONFLICT'))
    assert.deepEqual(await manager.getJob(jobId), saved)
    assert.equal((await stat(path)).ino, before.ino)
  }
  const valid = await manager.saveSuggestions(jobId, [{ ...advice, category: 'complementary', suggestedText: '' }])
  assert.equal(valid.aiSuggestions.meeting.suggestedText, '')
})

test('逐条刷新 AI 建议保留其他建议与已采纳的草稿，导出仍使用采纳时文本', async t => {
  const { manager, root } = await fixture(t)
  const { jobId } = await manager.createJob(request)
  const analyzed = await manager.saveSuggestions(jobId, [advice, warning])
  assert.equal(analyzed.status, 'analyzed')
  assert.equal(analyzed.aiSuggestions.meeting.suggestedText, '双周召开。\n\n同步纪要。')
  const accepted: ArbitrationDecision = {
    conflictId: 'meeting', choice: 'accept_ai', finalText: advice.suggestedText,
  }
  const draft = await manager.saveDecisions(jobId, [accepted])
  assert.equal(draft.status, 'arbitrating')
  assert.equal(draft.decisions.meeting.finalText, '双周召开。\n\n同步纪要。')
  const refresh = { ...advice, suggestedText: '改为每月召开。' }
  const updated = await manager.saveSuggestions(jobId, [refresh])
  assert.equal(updated.status, 'arbitrating')
  assert.deepEqual(updated.aiSuggestions, { meeting: refresh, budget: warning })
  assert.deepEqual(updated.decisions, draft.decisions)
  await manager.saveDecisions(jobId, [budget])
  const restarted = new MergeJobManager(root, new MockDocumentEngine())
  const exported = await restarted.exportJob(jobId)
  const saved = await restarted.getJob(jobId)
  assert.equal(saved.status, 'exported')
  assert.deepEqual(saved.exportResult, exported)
  assert.equal(saved.decisions.meeting.finalText, draft.decisions.meeting.finalText)
  assert.match(await readFile(exported.reportMarkdownPath!, 'utf8'), /双周召开。/)
})

test('并发保存草稿与建议不会丢失更新，失败的一批不部分提交', async t => {
  const { manager } = await fixture(t)
  const { jobId } = await manager.createJob(request)
  await Promise.all([
    manager.saveDecisions(jobId, [budget]),
    manager.saveSuggestions(jobId, [warning]),
    manager.saveDecisions(jobId, [deletion]),
  ])
  const saved = await manager.getJob(jobId)
  assert.deepEqual(saved.decisions, { budget, meeting: deletion })
  assert.deepEqual(saved.aiSuggestions, { budget: warning })
  assert.equal(saved.status, 'arbitrating')
  await assert.rejects(manager.saveDecisions(jobId, [
    { ...budget, choice: 'custom', selectedCandidateId: undefined, finalText: '' },
    { ...deletion, conflictId: 'missing' },
  ]), fails('UNRESOLVED_CONFLICT'))
  await assert.rejects(manager.saveSuggestions(jobId, [advice, { ...warning, conflictId: 'unknown' }]),
    fails('UNRESOLVED_CONFLICT'))
  assert.deepEqual(await manager.getJob(jobId), saved)
})

test('拒绝未决导出、跨冲突选项、候选文本被编辑却未标为 custom 及无效删除或采纳 AI', async t => {
  const { manager, engine } = await fixture(t)
  const call = t.mock.method(engine, 'exportMerged')
  const { jobId } = await manager.createJob(request)
  await assert.rejects(manager.exportJob(jobId), fails('UNRESOLVED_CONFLICT'))
  await manager.saveSuggestions(jobId, [warning])
  const invalid: ArbitrationDecision[] = [
    { ...budget, selectedCandidateId: undefined }, { ...budget, selectedCandidateId: 'meeting-edit' },
    { ...budget, choice: 'custom' },
    { ...budget, finalText: '手动修改' }, { ...deletion, choice: 'take_candidate' },
    { ...deletion, selectedCandidateId: 'meeting-edit' }, { ...deletion, finalText: '' },
    { conflictId: 'meeting', choice: 'keep_base', finalText: '手动修改' },
    { conflictId: 'budget', choice: 'accept_ai', finalText: '擅自折中' },
    { conflictId: 'meeting', choice: 'accept_ai', finalText: '' },
    { conflictId: 'budget', choice: 'custom', finalText: null },
    // 模拟反序列化后的非法选项。
    { ...budget, selectedCandidateId: undefined, choice: 'missing' } as unknown as ArbitrationDecision,
  ]
  for (const decision of invalid) {
    await assert.rejects(manager.saveDecisions(jobId, [decision]), fails('UNRESOLVED_CONFLICT'))
  }
  await manager.saveDecisions(jobId, [budget])
  await assert.rejects(manager.exportJob(jobId), fails('UNRESOLVED_CONFLICT'))
  assert.equal(call.mock.callCount(), 0)
  assert.deepEqual((await manager.getJob(jobId)).decisions, { budget })
})

test('导出按冲突顺序回传完整计划与候选 ID，重新仲裁可改为空段、多段或保留原文', async t => {
  const { manager, engine, root } = await fixture(t)
  const call = t.mock.method(engine, 'exportMerged')
  const { jobId, compareResult } = await manager.createJob(request)
  await manager.saveDecisions(jobId, [deletion, budget])
  const first = await manager.exportJob(jobId)
  assert.deepEqual(call.mock.calls[0].arguments[0], {
    compareResult, decisions: [budget, deletion], outputPath: join(root, 'merged.docx'),
  })
  assert.deepEqual(first.stats, { unchanged: 2, autoMerged: 2, resolvedConflicts: 2, deleted: 1 })
  assert.equal(first.reportMarkdownPath, join(root, 'merged.report.md'))
  assert.equal((await manager.openArbitration(jobId)).status, 'exported')
  const reopened = await manager.saveDecisions(jobId, [
    { conflictId: 'budget', choice: 'keep_base', finalText: compareResult.conflicts[0].baseText },
    { conflictId: 'meeting', choice: 'custom', finalText: '' },
  ])
  assert.equal(reopened.status, 'arbitrating')
  const second = await manager.exportJob(jobId)
  assert.equal(second.stats.deleted, 0)
  assert.equal(second.outputDocxPath, join(root, 'merged_2.docx'))
  assert.equal(call.mock.calls[1].arguments[0].decisions[1].finalText, '')
  const edited = await manager.saveDecisions(jobId, [
    { conflictId: 'meeting', choice: 'custom', finalText: '甲\r\n\r乙\r丙' },
  ])
  assert.equal(edited.status, 'arbitrating')
  assert.equal(edited.decisions.meeting.finalText, '甲\n\n乙\n丙')
  await manager.exportJob(jobId, '新目录/终稿.DOCX')
  assert.equal(call.mock.calls[2].arguments[0].decisions[1].finalText, '甲\n\n乙\n丙')
  assert.equal(await readFile(join(root, '原稿.docx'), 'utf8'), '原稿.docx')
})

test('无冲突快捷导出传空数组，递增编号同时避开已存在的文档和报告', async t => {
  const { root, manager, engine } = await fixture(t)
  const call = t.mock.method(engine, 'exportMerged')
  await writeFile(join(root, '合并.docx'), '已有文档')
  await writeFile(join(root, '合并_2.report.md'), '已有报告')
  const job = await manager.createJob({ ...simple, outputPath: '合并.docx' })
  assert.equal(job.status, 'compared')
  assert.equal(job.compareResult.conflicts.length, 0)
  const [a, b] = await Promise.all([manager.exportJob(job.jobId), manager.exportJob(job.jobId)])
  assert.deepEqual(call.mock.calls[0].arguments[0].decisions, [])
  assert.equal(a.outputDocxPath, join(root, '合并_3.docx'))
  assert.equal(a.reportMarkdownPath, join(root, '合并_3.report.md'))
  assert.equal(b.outputDocxPath, join(root, '合并_4.docx'))
  assert.equal(b.stats.resolvedConflicts, 0)
  assert.equal(await readFile(join(root, '合并.docx'), 'utf8'), '已有文档')
  assert.equal(await readFile(join(root, '合并_2.report.md'), 'utf8'), '已有报告')
  assert.equal((await manager.getJob(job.jobId)).status, 'exported')
})

test('创建及导出均禁止覆盖原稿、修改版、软硬链接，导出前重新检查路径', async t => {
  const { root, manager, engine } = await fixture(t)
  const call = t.mock.method(engine, 'exportMerged')
  const { jobId } = await manager.createJob({ ...request, outputPath: '链接.docx' })
  await manager.saveDecisions(jobId, [budget, deletion])
  await symlink(join(root, '甲.docx'), join(root, '链接.docx'))
  await link(join(root, '原稿.docx'), join(root, '硬链接.docx'))
  for (const outputPath of ['子目录/../原稿.docx', '甲.docx', join(root, '乙.docx'), '链接.docx', '硬链接.docx']) {
    await assert.rejects(manager.createJob({ ...request, outputPath }), fails('OUTPUT_OVERWRITE_SOURCE'))
    await assert.rejects(manager.exportJob(jobId, outputPath), fails('OUTPUT_OVERWRITE_SOURCE'))
  }
  await assert.rejects(manager.exportJob(jobId), fails('OUTPUT_OVERWRITE_SOURCE'))
  assert.equal(call.mock.callCount(), 0)
  for (const name of ['原稿.docx', '甲.docx', '乙.docx']) assert.equal(await readFile(join(root, name), 'utf8'), name)
})

test('文件缺失、目录伪装、锁文件、扩展名、版本数量与任务编号校验', async t => {
  const { root, manager, jobs } = await fixture(t)
  await mkdir(join(root, '目录.docx'))
  await assert.rejects(manager.createJob({ ...request, versions: [] }), fails('INSUFFICIENT_VERSIONS'))
  await assert.rejects(manager.createJob({ ...request, baseFilePath: '无.docx' }), fails('FILE_NOT_FOUND'))
  await assert.rejects(manager.createJob({ ...request, baseFilePath: '目录.docx' }), fails('INVALID_DOCX'))
  await assert.rejects(manager.createJob({ ...request, baseFilePath: '原稿.doc' }), fails('INVALID_DOCX'))
  await assert.rejects(manager.createJob({ ...request, outputPath: '终稿.txt' }), fails('INVALID_DOCX'))
  await assert.rejects(manager.createJob({ ...request, versions: [{ authorLabel: '甲', filePath: '~$甲.docx' }] }),
    fails('FILE_LOCKED'))
  await assert.rejects(manager.createJob({ ...request, versions: request.versions.map(v => ({ ...v, versionId: 'v' })) }),
    fails('INVALID_MERGE_PLAN'))
  const { jobId } = await manager.createJob(simple)
  for (const id of ['../escape', 'x/y', '..\\escape', '', 'missing', jobId + '.json']) {
    await assert.rejects(manager.getJob(id), fails('FILE_NOT_FOUND'))
  }
  await rm(join(root, '甲.docx'))
  await assert.rejects(manager.exportJob(jobId), fails('FILE_NOT_FOUND'))
  await writeFile(join(jobs, jobId + '.json'), '{')
  await assert.rejects(manager.getJob(jobId), fails('INVALID_MERGE_PLAN'))
})

test('独立 Mock 拒绝损坏的计划、重复或缺失的裁决、覆盖原稿与不可写的输出位置', async t => {
  const { root, manager } = await fixture(t)
  const { compareResult } = await manager.createJob(request)
  const engine = new MockDocumentEngine()
  const args: ExportRequest = { compareResult, decisions: [budget, deletion], outputPath: join(root, 'bad.docx') }
  await assert.rejects(engine.exportMerged({ ...args, compareResult: { ...compareResult, mergePlan: {} } }),
    fails('INVALID_MERGE_PLAN'))
  for (const decisions of [[budget, budget], [budget, deletion, budget]]) {
    await assert.rejects(engine.exportMerged({ ...args, decisions }), fails('UNRESOLVED_CONFLICT'))
  }
  await assert.rejects(engine.exportMerged({ ...args, outputPath: compareResult.baseFilePath }),
    fails('OUTPUT_OVERWRITE_SOURCE'))
  await assert.rejects(engine.exportMerged({ ...args, outputPath: join(root, 'missing', 'bad.docx') }),
    fails('EXPORT_FAILED'))
})

test('引擎失败时不写报告也不标记导出，重试仍传回引擎自定义的原始计划', async t => {
  const { root, engine } = await fixture(t)
  const plan = { opaque: ['原样保留', 42, null, { nested: true }] }
  const customEngine: IDocumentEngine = {
    async compare(input) {
      return { ...await engine.compare(input), mergePlan: plan }
    },
    async exportMerged(input) {
      assert.deepEqual(input.compareResult.mergePlan, plan)
      throw new Error('模拟写入失败')
    },
  }
  const manager = new MergeJobManager(root, customEngine)
  const { jobId } = await manager.createJob(simple)
  await assert.rejects(manager.exportJob(jobId), fails('EXPORT_FAILED'))
  assert.equal((await manager.getJob(jobId)).status, 'compared')
  assert.ok(!(await readdir(root)).some(name => name.endsWith('.report.md')))
  customEngine.exportMerged = async input => {
    assert.deepEqual(input.compareResult.mergePlan, plan)
    await writeFile(input.outputPath, '终稿')
    return {
      outputDocxPath: input.outputPath, warnings: ['行内格式降级'],
      stats: { unchanged: 4, autoMerged: 2, resolvedConflicts: 0, deleted: 0 },
    }
  }
  const result = await manager.exportJob(jobId)
  assert.deepEqual(result.warnings, ['行内格式降级'])
  assert.match(await readFile(result.reportMarkdownPath!, 'utf8'), /行内格式降级/)
})

test('任务目录被普通文件占用时读写均返回 FILE_LOCKED，保留原文件', async t => {
  const { manager, root, jobs } = await fixture(t)
  await mkdir(join(root, '.docgit'))
  await writeFile(jobs, '原文件内容')
  await assert.rejects(manager.createJob(request), fails('FILE_LOCKED'))
  await assert.rejects(manager.listJobs(), fails('FILE_LOCKED'))
  await assert.rejects(manager.getJob('blocked'), fails('FILE_LOCKED'))
  assert.equal(await readFile(jobs, 'utf8'), '原文件内容')
})

test('报告写入失败时保留草稿与已生成的文档，重试时安全编号', async t => {
  const { root, engine } = await fixture(t)
  const writer = new MergeReportWriter()
  const manager = new MergeJobManager(root, engine, writer)
  const { jobId } = await manager.createJob(request)
  const saved = await manager.saveDecisions(jobId, [budget, { ...deletion, selectedCandidateId: undefined }])
  const call = t.mock.method(writer, 'write')
  call.mock.mockImplementationOnce(async () => { throw new DocGitError('EXPORT_FAILED', '报告写入失败') })
  await assert.rejects(manager.exportJob(jobId), fails('EXPORT_FAILED'))
  const restored = await manager.getJob(jobId)
  assert.equal(restored.status, 'arbitrating')
  assert.equal(restored.exportResult, undefined)
  assert.deepEqual(restored.decisions, saved.decisions)
  assert.equal(await readFile(join(root, 'merged.docx'), 'utf8'), '原稿.docx')
  const result = await manager.exportJob(jobId)
  assert.equal(result.reportMarkdownPath, join(root, 'merged_2.report.md'))
  assert.equal(result.stats.deleted, 1)
})
