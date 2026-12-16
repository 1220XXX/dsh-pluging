import assert from 'node:assert/strict'
import { copyFile, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'
import { DocxParser } from '../../src/engine/parser/docx-parser.js'
import type { CommandDefinition, ToolDefinition } from '../../src/plugin/dsh-types.js'
import type { ScannedDocx } from '../../src/plugin/file-scanner.js'
import plugin from '../../src/plugin/index.js'
import type { MergeJobRecord } from '../../src/plugin/job-manager.js'
import type {
  AiConflictSuggestion, ArbitrationDecision, CompareResult, ExportResult,
} from '../../src/shared/index.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const examples = join(basename(root) === '.test-dist' ? dirname(root) : root, 'examples')
const baseFilePath = '项目计划_原稿.docx'
const versions = ['张三', '李四'].map(authorLabel => ({
  authorLabel, filePath: '项目计划_' + authorLabel + '.docx',
}))
const names = [baseFilePath, ...versions.map(v => v.filePath)]

async function workspace(t: TestContext, copyExamples = true) {
  const dir = await mkdtemp(join(tmpdir(), 'docgit-e2e-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  if (copyExamples) {
    for (const name of names) await copyFile(join(examples, name), join(dir, name))
  }
  return dir
}

interface Outputs {
  docgit_scan_files: { files: ScannedDocx[] }
  docgit_compare: { jobId: string } & Pick<CompareResult, 'summary' | 'conflicts'>
  docgit_save_suggestions: { arbitrationUrl: string; savedCount: number }
  docgit_open_arbitration: { arbitrationUrl: string }
  docgit_export: ExportResult
}

// 仅模拟 Cordis 注册与卸载。工具通过插件入口创建默认工作区、引擎和 HTTP 服务。
function start(t: TestContext, workspaceDir: string) {
  const tools = new Map<string, ToolDefinition>()
  const commands = new Map<string, CommandDefinition>()
  const effects: Array<() => void | Promise<void>> = []
  function registry<T extends { name: string }>(map: Map<string, T>) {
    return {
      register(entry: T) {
        map.set(entry.name, entry)
        return () => map.delete(entry.name)
      },
    }
  }
  async function close() {
    for (const dispose of effects.splice(0).reverse()) await dispose()
  }
  t.after(close)
  plugin.apply({
    tools: registry(tools), commands: registry(commands),
    effect(setup) {
      const dispose = setup()
      if (dispose) effects.push(dispose)
      return () => dispose?.()
    },
  }, { workspaceDir })

  async function call<K extends keyof Outputs>(name: K, args: unknown) {
    const tool = tools.get(name)
    assert.ok(tool, name)
    return await tool.execute(args, {}) as Outputs[K]
  }
  async function command(rawInput: string) {
    const command = commands.get('docgit')
    assert.ok(command)
    const result = await command.handler({ rawInput })
    assert.equal(result.kind, 'success', result.text)
    assert.ok(result.text)
    return result.text
  }
  return { call, command, close }
}

async function apiFor(page: string, jobId: string) {
  assert.equal(new URL(page).pathname, '/jobs/' + jobId)
  const html = await fetch(page)
  assert.equal(html.status, 200)
  assert.match(await html.text(), /DocGit/i)
  const url = new URL('/api/jobs/' + jobId, page)
  async function request<T>(suffix: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url + suffix, init)
    const body = await response.json()
    assert.equal(response.status, 200, body.message)
    return body
  }
  return {
    get: () => request<MergeJobRecord>(''),
    save: (decisions: ArbitrationDecision[]) => request<{ resolvedCount: number; status: string }>('/decisions', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decisions }),
    }),
    export: () => request<ExportResult>('/export', { method: 'POST' }),
  }
}

async function paragraphs(path: string) {
  const doc = await new DocxParser().parseFile(path)
  return doc.paragraphs.map(p => p.text)
}

async function parts(path: string) {
  const archive = await JSZip.loadAsync(await readFile(path), { checkCRC32: true })
  async function xml(name: string) {
    const entry = archive.file(name)
    assert.ok(entry, name)
    return entry.async('string')
  }
  return {
    document: await xml('word/document.xml'), styles: await xml('word/styles.xml'),
    types: await xml('[Content_Types].xml'), rels: await xml('_rels/.rels'),
    documentRels: await xml('word/_rels/document.xml.rels'),
  }
}

async function readReport(result: ExportResult) {
  assert.ok(result.reportMarkdownPath)
  assert.equal(result.reportMarkdownPath, result.outputDocxPath.replace(/\.docx$/, '.report.md'))
  return readFile(result.reportMarkdownPath, 'utf8')
}

const sources = (dir: string) => Promise.all(names.map(name => readFile(join(dir, name))))

async function scanAndCompare(call: ReturnType<typeof start>['call'], directory: string, outputPath: string) {
  const { files } = await call('docgit_scan_files', { directory })
  const bases = files.filter(f => f.isLikelyBase)
  assert.deepEqual(bases.map(f => f.filePath), [join(directory, baseFilePath)])
  const edits = files.filter(f => !f.isLikelyBase).map(({ filePath, authorLabel }) => ({ filePath, authorLabel }))
  assert.deepEqual(edits, versions.map(v => ({ ...v, filePath: join(directory, v.filePath) })))
  const { jobId, summary, conflicts } = await call('docgit_compare', {
    baseFilePath: bases[0].filePath, versions: edits, outputPath,
  })
  assert.equal(summary.autoMergedCount, 2)
  assert.equal(summary.conflictCount, 2)
  const budget = conflicts.find(c => c.kind === 'modify_modify')
  const meeting = conflicts.find(c => c.kind === 'modify_delete')
  assert.ok(budget && meeting)
  assert.match(budget.baseText!, /预算为 4 万元/)
  assert.match(meeting.baseText!, /每周五召开例会/)
  return { jobId, budget, meeting }
}

test('真实 Word 仲裁：保存建议、采纳候选和多段建议，HTTP 与工具均可导出并追溯来源', async t => {
  const dir = await workspace(t)
  const original = await sources(dir)
  const base = join(dir, baseFilePath)
  const { call } = start(t, dir)
  const { jobId, budget, meeting } = await scanAndCompare(call, dir, '终稿.docx')
  const candidate = budget.candidates.find(c => c.sources.some(s => s.authorLabel === '张三'))
  assert.ok(candidate?.text)
  assert.equal(candidate.text, '项目预算为 5 万元，用于采购书架、补充图书和制作标识。')
  const proposal = '志愿者每周五在线提交借还记录。\n需要调配图书时，项目组召集站点负责人开会。'
  const suggestions: AiConflictSuggestion[] = [
    {
      conflictId: budget.conflictId, category: 'contradictory', suggestedText: null,
      analysis: '两稿预算分别为 5 万元和 3 万元。', recommendation: '请核对批复金额。',
    },
    {
      conflictId: meeting.conflictId, category: 'contradictory', suggestedText: proposal,
      analysis: '张三降低开会频率，李四删除例会。', recommendation: '请确认是否改为按需开会。',
    },
  ]
  const saved = await call('docgit_save_suggestions', { jobId, suggestions })
  assert.equal(saved.savedCount, 2)
  const api = await apiFor(saved.arbitrationUrl, jobId)
  const job = await api.get()
  assert.equal(job.jobId, jobId)
  assert.deepEqual(job.aiSuggestions, Object.fromEntries(suggestions.map(s => [s.conflictId, s])))
  assert.deepEqual(job.compareResult.autoMerged.map(item => item.sources), [
    [{ authorLabel: '张三', versionId: 'v1' }], [{ authorLabel: '李四', versionId: 'v2' }],
  ])
  const draft = await api.save([
    {
      conflictId: budget.conflictId, choice: 'take_candidate', selectedCandidateId: candidate.candidateId,
      finalText: candidate.text, note: '已核对采购批复。',
    },
    { conflictId: meeting.conflictId, choice: 'accept_ai', finalText: proposal },
  ])
  assert.equal(draft.resolvedCount, 2)
  const output = await api.export()
  assert.equal(output.outputDocxPath, join(dir, '终稿.docx'))
  assert.deepEqual(output.stats, { unchanged: 9, autoMerged: 2, resolvedConflicts: 2, deleted: 0 })
  assert.deepEqual(output.warnings, [])

  const expected = (await paragraphs(base)).flatMap(line => {
    if (line === budget.baseText) return candidate.text!
    if (line === meeting.baseText) return proposal.split('\n')
    return line.replace('图书馆和学生中心', '图书馆、学生中心和东区食堂').replace('100 次借阅', '150 次借阅')
  })
  assert.deepEqual(await paragraphs(output.outputDocxPath), expected)

  // 比对原始 XML，避免仅验证提取的纯文本而漏掉表格、标题和混排文字的样式变化。
  const { document: before, ...baseParts } = await parts(base)
  const { document: after, ...finalParts } = await parts(output.outputDocxPath)
  assert.deepEqual(finalParts, baseParts)
  assert.match(baseParts.styles, /w:styleId="Title"/)
  const tables = before.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g)
  assert.equal(tables?.length, 1)
  assert.deepEqual(after.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g), tables)
  const baseParagraphs = before.replace(tables![0], '').match(/<w:p>[\s\S]*?<\/w:p>/g)
  assert.ok(baseParagraphs)
  assert.equal(baseParagraphs.length, job.compareResult.summary.totalBaseParagraphs)
  const changed = new Set([...job.compareResult.autoMerged, budget, meeting].map(item => item.baseParagraphIndex))
  const unchanged = baseParagraphs.filter((_, index) => !changed.has(index))
  assert.equal(unchanged.length, output.stats.unchanged)
  for (const p of unchanged) assert.ok(after.includes(p), p)

  const report = await readReport(output)
  for (const text of [
    jobId, ...names, '来源：张三（v1）', '来源：李四（v2）', '东区食堂', '150 次借阅',
    'modify_modify（' + budget.conflictId + '）', 'modify_delete（' + meeting.conflictId + '）',
    '采纳候选：' + candidate.candidateId + ' · 张三（v1）', '最终裁决：采纳候选（take_candidate）',
    '裁决理由：已核对采购批复。', '最终裁决：采纳 AI 建议（accept_ai）',
    ...suggestions.flatMap(s => [s.analysis, s.recommendation]), ...proposal.split('\n'),
  ]) assert.ok(report.includes(text), text)
  for (const conflict of [budget, meeting]) {
    assert.ok(report.includes(conflict.baseText!))
    for (const c of conflict.candidates) {
      const { authorLabel, versionId } = c.sources[0]
      assert.ok(report.includes('候选 ' + c.candidateId + ' · ' + authorLabel + '（' + versionId + '）'))
      assert.ok(report.includes(c.text ?? '（删除整段）'))
    }
  }
  const again = await call('docgit_export', { jobId, outputPath: '复核.docx' })
  assert.deepEqual(await paragraphs(again.outputDocxPath), expected)
  assert.equal(await readReport(again), report.replace(output.outputDocxPath, again.outputDocxPath))
  assert.deepEqual(await sources(dir), original)
})

test('单修改版没有冲突，比较后直接通过工具导出真实 Word 和报告', async t => {
  const dir = await workspace(t)
  const { call } = start(t, dir)
  const { jobId, conflicts, summary } = await call('docgit_compare', { baseFilePath, versions: [versions[0]] })
  assert.deepEqual(conflicts, [])
  assert.equal(summary.autoMergedCount, 3)
  const result = await call('docgit_export', { jobId })
  assert.equal(result.stats.resolvedConflicts, 0)
  assert.deepEqual(await paragraphs(result.outputDocxPath), await paragraphs(join(dir, versions[0].filePath)))
  const report = await readReport(result)
  assert.match(report, /无冲突，已直接导出/)
  assert.match(report, /来源：张三（v1）/)
})

test('无 AI 时通过命令仲裁，插件重建后恢复任务、改选并递增导出，不覆盖首版', async t => {
  const dir = await workspace(t)
  const first = start(t, dir)
  const { jobId, budget, meeting } = await scanAndCompare(first.call, dir, 'merged.docx')
  const api = await apiFor(await first.command('open ' + jobId), jobId)
  assert.deepEqual((await api.get()).aiSuggestions, {})
  const deletion = meeting.candidates.find(c => c.operation === 'delete')
  assert.ok(deletion)
  const decisions: ArbitrationDecision[] = [
    { conflictId: budget.conflictId, choice: 'keep_base', finalText: budget.baseText },
    { conflictId: meeting.conflictId, choice: 'delete', selectedCandidateId: deletion.candidateId, finalText: null },
  ]
  await api.save(decisions)
  const initial = await first.call('docgit_export', { jobId })
  assert.equal(initial.outputDocxPath, join(dir, 'merged.docx'))
  assert.equal(initial.stats.deleted, 1)
  const firstText = await paragraphs(initial.outputDocxPath)
  assert.ok(firstText.includes(budget.baseText!))
  assert.ok(!firstText.some(line => line.includes('例会')))
  const bytes = await readFile(initial.outputDocxPath)
  const report = await readReport(initial)
  assert.match(report, /无 AI 建议/)
  assert.match(report, /最终内容：（删除整段）/)
  await first.close()

  const second = start(t, dir)
  const list = await second.command('list')
  assert.ok(list.includes(jobId) && list.includes(initial.outputDocxPath))
  const reopened = await apiFor(await second.command('open ' + jobId), jobId)
  const restored = await reopened.get()
  assert.equal(restored.status, 'exported')
  assert.deepEqual(restored.decisions, Object.fromEntries(decisions.map(d => [d.conflictId, d])))
  const custom = '项目预算以校图书馆的最终批复为准。'
  const modified = meeting.candidates.find(c => c.operation === 'modify')
  assert.ok(modified?.text)
  const updated = await reopened.save([
    { conflictId: budget.conflictId, choice: 'custom', finalText: custom },
    {
      conflictId: meeting.conflictId, choice: 'take_candidate',
      selectedCandidateId: modified.candidateId, finalText: modified.text,
    },
  ])
  assert.equal(updated.status, 'arbitrating')
  const revised = await second.call('docgit_export', { jobId })
  assert.equal(revised.outputDocxPath, join(dir, 'merged_2.docx'))
  const revisedText = await paragraphs(revised.outputDocxPath)
  assert.ok(revisedText.includes(custom) && revisedText.includes(modified.text))
  assert.ok(!revisedText.includes(budget.baseText!))
  assert.match(await readReport(revised), /最终裁决：手动编辑（custom）/)
  assert.deepEqual(await readFile(initial.outputDocxPath), bytes)
  assert.equal(await readReport(initial), report)
})

test('直接扫描并比较仓库 examples，任务、终稿和报告只写入临时工作区', async t => {
  const dir = await workspace(t, false)
  const before = (await readdir(examples)).sort()
  const originals = await sources(examples)
  for (const name of names) {
    const file = await parts(join(examples, name))
    assert.match(file.types, /word\/document\.xml/)
    assert.match(file.rels, /Target="word\/document\.xml"/)
    assert.match(file.documentRels, /Target="styles\.xml"/)
    assert.match(file.document, /<w:tbl>/)
  }
  const { call } = start(t, dir)
  const outputPath = join(dir, '演示.docx')
  const { jobId, budget, meeting } = await scanAndCompare(call, examples, outputPath)
  const { arbitrationUrl } = await call('docgit_open_arbitration', { jobId })
  const api = await apiFor(arbitrationUrl, jobId)
  await api.save([budget, meeting].map(c => ({
    conflictId: c.conflictId, choice: 'keep_base', finalText: c.baseText,
  })))
  const result = await call('docgit_export', { jobId, outputPath })
  assert.equal(result.outputDocxPath, outputPath)
  assert.ok((await paragraphs(outputPath)).includes(meeting.baseText!))
  assert.match(await readReport(result), /最终裁决：保留原稿（keep_base）/)
  assert.deepEqual((await readdir(examples)).sort(), before)
  assert.deepEqual(await sources(examples), originals)
})
