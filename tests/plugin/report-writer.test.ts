import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { MergeJobManager } from '../../src/plugin/job-manager.js'
import { MockDocumentEngine } from '../../src/plugin/mock-engine.js'
import { MergeReportWriter } from '../../src/plugin/report-writer.js'
import { DocGitError, type ExportResult } from '../../src/shared/index.js'

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'docgit-report-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const baseFilePath = join(root, '原稿.docx')
  const versions = ['张三', '李四', '王五'].map(authorLabel => ({
    authorLabel, filePath: join(root, authorLabel + '.docx'),
  }))
  await writeFile(baseFilePath, '')
  for (const v of versions) await writeFile(v.filePath, '')
  const manager = new MergeJobManager(root, new MockDocumentEngine())
  const job = await manager.createJob({ baseFilePath, versions })
  const result: ExportResult = {
    outputDocxPath: join(root, '项目.v2.DOCX'),
    stats: { unchanged: 2, autoMerged: 2, resolvedConflicts: 2, deleted: 1 },
    warnings: ['格式降级', '保留原样式'],
  }
  return { root, job, result, writer: new MergeReportWriter() }
}

test('同名前缀报告完整记录所有来源、原稿和候选、AI 分析、采纳及删除提案来源和人工理由', async t => {
  const { root, job, result, writer } = await fixture(t)
  job.aiSuggestions.budget = {
    conflictId: 'budget', category: 'contradictory', analysis: '两个金额相互矛盾。',
    suggestedText: null, recommendation: '请核实预算批复。',
  }
  job.decisions = {
    budget: {
      conflictId: 'budget', choice: 'take_candidate', selectedCandidateId: 'budget-3',
      finalText: '项目预算为3万元。', note: '以财务批复为准。',
    },
    meeting: { conflictId: 'meeting', choice: 'delete', selectedCandidateId: 'meeting-delete', finalText: null },
  }
  const path = await writer.write(job, result)
  assert.equal(path, join(root, '项目.v2.report.md'))
  const report = await readFile(path, 'utf8')
  assert.equal(report, writer.render(job, result))
  for (const value of [job.jobId, job.compareResult.baseFilePath, ...job.compareResult.versions.map(v => v.filePath),
    result.outputDocxPath, ...result.warnings, '未修改 2 段，自动合并 2 项，已裁决 2 条，删除 1 段',
    '来源：张三（v1）、李四（v2）、王五（v3）', '年度项目计划', '六月完成初验。\n    七月提交验收报告。',
    'modify_modify', '4万元', '5万元', '3万元', 'contradictory', '两个金额相互矛盾。', '请核实预算批复。',
    '未提供建议文本', 'take_candidate', '采纳候选：budget-3 · 李四（v2）、王五（v3）', '以财务批复为准。',
    'modify_delete', '无 AI 建议', '每两周召开一次项目例会。', '采纳候选：meeting-delete · 张三（v1）',
    '最终内容：（删除整段）']) {
    assert.ok(report.includes(value), value)
  }
  await assert.rejects(writer.write(job, result), error => error instanceof DocGitError && error.code === 'EXPORT_FAILED')
  assert.equal(await readFile(path, 'utf8'), report)
})

test('保留空段、多段和 Markdown 字面内容，并把 AI 建议与最终文本分开呈现', async t => {
  const { job, result, writer } = await fixture(t)
  job.decisions = {
    budget: { conflictId: 'budget', choice: 'custom', finalText: '' },
    meeting: { conflictId: 'meeting', choice: 'accept_ai', finalText: '旧建议\n\n# 标题' },
  }
  job.aiSuggestions.meeting = {
    conflictId: 'meeting', category: 'complementary', analysis: '意见可互补。',
    suggestedText: '新建议\r\n\r第二项', recommendation: '补充记录要求。',
  }
  const report = writer.render(job, { ...result, stats: { ...result.stats, deleted: 0 } })
  assert.doesNotMatch(report, /\r|^# 标题/m)
  assert.match(report, /手动编辑（custom）\s+最终内容：\s+（空白段落）/)
  assert.match(report, /新建议\n    （空白段落）\n    第二项/)
  assert.match(report, /AI 建议已更新/)
  assert.match(report, /采纳 AI 建议（accept_ai）\s+最终内容：\s+旧建议\n    （空白段落）\n    # 标题/)
  assert.doesNotMatch(report, /最终内容：（删除整段）/)
})

test('缺少裁决时不生成报告，无冲突时区分文首插入、自动删除与空变更', async t => {
  const { job, writer, result } = await fixture(t)
  await assert.rejects(writer.write(job, result), error => error instanceof DocGitError && error.code === 'UNRESOLVED_CONFLICT')
  const sources = job.compareResult.autoMerged[0].sources
  const direct = { ...result, stats: { ...result.stats, resolvedConflicts: 0 } }
  const report = writer.render({
    ...job,
    compareResult: {
      ...job.compareResult, conflicts: [], autoMerged: [
        { changeId: 'head', operation: 'insert', baseParagraphIndex: -1, beforeText: null, afterText: '前言', sources },
        { changeId: 'cut', operation: 'delete', baseParagraphIndex: 2, beforeText: '旧段', afterText: null, sources },
      ],
    },
  }, direct)
  assert.match(report, /文首 · 插入/)
  assert.match(report, /变更前：（无原文）/)
  assert.match(report, /变更后：（删除整段）/)
  assert.match(report, /无冲突，已直接导出/)
  assert.match(writer.render({
    ...job, compareResult: { ...job.compareResult, autoMerged: [], conflicts: [] },
  }, { ...direct, stats: { ...direct.stats, autoMerged: 0, deleted: 0 } }), /无兼容修改/)
})
