import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { link, readFile, readdir, rename, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import JSZip from 'jszip'
import { DocumentEngine } from '../../src/engine/document-engine.js'
import type { MergePlan } from '../../src/engine/models/merge-plan.js'
import { DocxParser } from '../../src/engine/parser/docx-parser.js'
import { MergeJobManager } from '../../src/plugin/job-manager.js'
import type { ArbitrationDecision, ExportResult } from '../../src/shared/index.js'
import { files, image, paragraphs as p, project, table } from './fixtures/word-files.js'

const engine = new DocumentEngine()
const parser = new DocxParser()
const august: ArbitrationDecision = {
  conflictId: 'conflict-1', choice: 'take_candidate', selectedCandidateId: 'candidate-1-2', finalText: '预计八月交付。',
}
const july: ArbitrationDecision = { ...august, selectedCandidateId: 'candidate-1-1', finalText: '预计七月交付。' }
const keep: ArbitrationDecision = { conflictId: 'conflict-1', choice: 'keep_base', finalText: '预计六月交付。' }
const remove: ArbitrationDecision = { conflictId: 'conflict-1', choice: 'delete', finalText: null }
const stats = { unchanged: 2, autoMerged: 2, resolvedConflicts: 1, deleted: 1 }
const finalText = ['项目计划', '负责人是小王。', '预计八月交付。', '']
const pPr = '<w:pPr><w:spacing w:line="360"/><w:ind w:firstLine="480"/><w:jc w:val="both"/></w:pPr>'
const rPr = '<w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="24"/></w:rPr>'
const styled = '<w:p>' + pPr + '<w:r>' + rPr + '<w:t>预计六月交付。</w:t></w:r></w:p>'
const mixed = '<w:p><w:r><w:t>预计</w:t></w:r><w:r><w:rPr><w:b/><w:color w:val="FF0000"/></w:rPr>'
  + '<w:t>六月</w:t></w:r><w:r><w:t>交付。</w:t></w:r></w:p>'

async function readOutput(path: string) {
  const zip = await JSZip.loadAsync(await readFile(path), { checkCRC32: true })
  const xml = await zip.file('word/document.xml')!.async('string')
  const texts = (await parser.parseFile(path)).paragraphs.map(para => para.text)
  return { zip, xml, texts }
}

async function prepare(t: TestContext, base: string, ...edits: string[]) {
  const { request, directory } = await files(t, base, ...edits)
  const compareResult = await engine.compare(request)
  const snapshot = structuredClone(compareResult)
  t.after(() => assert.deepEqual(compareResult, snapshot))
  const outputPath = join(directory, '终稿.docx')
  async function save(decisions: ArbitrationDecision[] = [], path = outputPath) {
    const result = await engine.exportMerged({ compareResult, decisions, outputPath: path })
    assert.equal(result.outputDocxPath, path)
    return { ...result, ...await readOutput(path) }
  }
  return { request, directory, compareResult, outputPath, save }
}

test('F06 T01 无改动时直接另存原稿，文件逐字节相同', async t => {
  const { save, request } = await prepare(t, p('原稿', ''), p('原稿', ''))
  const result = await save()
  assert.deepEqual(result.stats, { unchanged: 2, autoMerged: 0, resolvedConflicts: 0, deleted: 0 })
  assert.deepEqual(await readFile(result.outputDocxPath), await readFile(request.baseFilePath))
})

test('F06 T02 空文档、文首、段后新增，整组保持顺序和空段', async t => {
  const blank = await prepare(t, '', p('一', '', '三'))
  const first = await blank.save()
  assert.deepEqual(first.texts, ['一', '', '三'])
  assert.equal(first.stats.autoMerged, 1)
  const { save } = await prepare(t, p('标题'), p('前言', '标题', '一', '', '三'))
  const result = await save()
  assert.deepEqual(result.texts, ['前言', '标题', '一', '', '三'])
  assert.deepEqual(result.stats, { unchanged: 1, autoMerged: 2, resolvedConflicts: 0, deleted: 0 })
})

test('F06 T03 同一位置先插入再删除，原段和邻段不混淆', async t => {
  const { save } = await prepare(t, p('首', '旧', '尾'), p('首', '尾'), p('首', '旧', '甲', '乙', '尾'))
  const result = await save()
  assert.deepEqual(result.texts, ['首', '甲', '乙', '尾'])
  assert.deepEqual(result.stats, { unchanged: 2, autoMerged: 2, resolvedConflicts: 0, deleted: 1 })
})

test('F06 T04 自动改写还原制表符和段内换行，保留空格、特殊字符及未改的 XML', async t => {
  const ending = '<w:p><w:r><w:t>&#x5c3e;</w:t></w:r></w:p>'
  const replacement = '<w:p><w:r><w:t> A &amp; B </w:t><w:tab/><w:br/><w:t>&lt;末&gt; 📝 </w:t></w:r></w:p>'
  const { save } = await prepare(t, p('首', '原文') + ending, p('首') + replacement + ending)
  const result = await save()
  assert.deepEqual(result.texts, ['首', ' A & B \t\u2028<末> 📝 ', '尾'])
  assert.ok(result.xml.includes(ending))
  assert.match(result.xml, /xml:space="preserve"> A &amp; B /)
  assert.equal(result.stats.autoMerged, 1)
})

test('F06 T05 保留六月交付也算已裁决，报告统计原样保留三段。拒绝新增不多算', async t => {
  const { directory, request } = await files(t, ...project)
  const jobs = new MergeJobManager(directory, engine)
  const job = await jobs.createJob(request)
  await jobs.saveDecisions(job.jobId, [keep])
  const result = await jobs.exportJob(job.jobId)
  assert.deepEqual(result.stats, { ...stats, unchanged: 3 })
  assert.deepEqual((await readOutput(result.outputDocxPath)).texts, finalText.with(2, '预计六月交付。'))
  assert.match(await readFile(result.reportMarkdownPath!, 'utf8'), /未修改 3 段，自动合并 2 项，已裁决 1 条，删除 1 段/)
  const insertion = await prepare(t, p('首'), p('首', '甲'), p('首', '乙'))
  const skipped = await insertion.save([{ ...keep, finalText: null }])
  assert.deepEqual(skipped.texts, ['首'])
  assert.deepEqual(skipped.stats, { unchanged: 1, autoMerged: 0, resolvedConflicts: 1, deleted: 0 })
})

test('F06 T06 按候选编号采用小李的文字，来源仍可追溯', async t => {
  const { save, compareResult } = await prepare(t, ...project)
  assert.deepEqual((await save([august])).texts, finalText)
  assert.equal(compareResult.conflicts[0].candidates[1].sources[0].authorLabel, '小李')
})

test('F06 T07 采纳多段 AI 建议，第一段继承原段格式，后续段落使用正文格式', async t => {
  const { save } = await prepare(t, styled, p('预计七月交付。'), p('预计八月交付。'))
  const result = await save([{ conflictId: 'conflict-1', choice: 'accept_ai', finalText: '七月试用。\r\n八月交付。' }])
  assert.deepEqual(result.texts, ['七月试用。', '八月交付。'])
  assert.equal(result.xml.split(pPr).length - 1, 2)
  assert.equal(result.xml.split(rPr).length - 1, 2)
})

test('F06 T08 删除原段和取消段后新增是两条独立决定，允许乱序传入', async t => {
  const { save, compareResult } = await prepare(t, p('首', '预计六月交付。'),
    p('首', '预计七月交付。', '新增甲'), p('首', '预计八月交付。', '新增乙'))
  assert.deepEqual(compareResult.conflicts.map(c => c.kind), ['modify_modify', 'insert_insert'])
  const result = await save([{ ...keep, conflictId: 'conflict-2', finalText: null }, remove])
  assert.deepEqual(result.texts, ['首'])
  assert.deepEqual(result.stats, { unchanged: 1, autoMerged: 0, resolvedConflicts: 2, deleted: 1 })
  const deletion = await prepare(t, p('首', '原段'), p('首'), p('首', '改写'))
  const chosen = await deletion.save([{ ...remove, selectedCandidateId: 'candidate-1-1' }])
  assert.deepEqual(chosen.texts, ['首'])
  assert.equal(chosen.stats.deleted, 1)
  const inserted = await prepare(t, p('首'), p('首', '甲'), p('首', '乙'))
  const skipped = await inserted.save([remove])
  assert.deepEqual(skipped.texts, ['首'])
  assert.equal(skipped.stats.deleted, 0)
})

test('F06 T09 手动清空保留空段，换行归一后中间的空段不丢失', async t => {
  const { save, directory } = await prepare(t, ...project)
  const custom = { conflictId: 'conflict-1', choice: 'custom', finalText: '' } as const
  const empty = await save([custom])
  assert.deepEqual(empty.texts, finalText.with(2, ''))
  assert.equal(empty.stats.deleted, 1)
  const result = await save([{ ...custom, finalText: '一\r\n\r三' }], join(directory, '多段.docx'))
  assert.deepEqual(result.texts, ['项目计划', '负责人是小王。', '一', '', '三', ''])
  const insertion = await prepare(t, '', p('甲'), p('乙'))
  const inserted = await insertion.save([{ ...custom, finalText: '开头\n末尾' }])
  assert.deepEqual(inserted.texts, ['开头', '末尾'])
})

test('F06 T10 保留基础格式，标题后新增不复制标题或编号', async t => {
  const title = '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>项目计划</w:t></w:r></w:p>'
  const { save } = await prepare(t, title + styled, title + p('负责人是小王。', '预计八月交付。'))
  const result = await save()
  assert.deepEqual(result.texts, ['项目计划', '负责人是小王。', '预计八月交付。'])
  assert.equal(result.xml.split('Heading1').length - 1, 1)
  assert.equal(result.xml.split(pPr).length - 1, 2)
  assert.equal(result.xml.split(rPr).length - 1, 2)
  assert.deepEqual(result.warnings, [])
})

test('F06 T11 未改段和保留原稿的冲突段包含局部样式，原 XML 完整保留', async t => {
  const { save } = await prepare(t, mixed + p('中间') + mixed,
    mixed + p('中间', '预计七月交付。', '末尾'), mixed + p('中间', '预计八月交付。', '末尾'))
  const result = await save([keep])
  assert.equal(result.xml.split(mixed).length - 1, 2)
  assert.deepEqual(result.warnings, [])
})

test('F06 T12 保留表格、图片、公式、页眉、页脚、页面设置和图文混排中的图片', async t => {
  const middle = table + image + '<w:p><m:oMath><m:r><m:t>x</m:t></m:r></m:oMath></w:p>'
  const end = '<w:sectPr><w:pgSz w:w="11906"/></w:sectPr>'
  const withImage = '<w:p><w:r><w:drawing/><w:t>原图说明</w:t></w:r></w:p>'
  const { request, save } = await prepare(t, p('前') + middle + withImage + end, p('前改') + middle + p('新图说明') + end)
  const result = await save()
  assert.deepEqual(result.texts, ['前改', '新图说明'])
  assert.ok(result.xml.includes(middle) && result.xml.includes(end))
  assert.ok(result.xml.includes('<w:drawing/><w:t xml:space="preserve">新图说明'))
  const removed = await prepare(t, withImage, '')
  const protectedImage = await removed.save()
  assert.ok(protectedImage.xml.includes('<w:drawing/>'))
  assert.ok(!protectedImage.xml.includes('原图说明'))
  assert.match(protectedImage.warnings.join(''), /第 1 段/)
  const original = await JSZip.loadAsync(await readFile(request.baseFilePath))
  for (const path of ['word/header1.xml', 'word/footer1.xml', 'word/media/example.png']) {
    assert.deepEqual(await result.zip.file(path)!.async('nodebuffer'), await original.file(path)!.async('nodebuffer'))
  }
})

test('F06 T13 局部样式不能全部保留时指出原稿段落，仍能读回终稿', async t => {
  const { save } = await prepare(t, p('项目计划') + mixed, p('项目计划', '预计七月交付。'))
  const result = await save()
  assert.deepEqual(result.texts, ['项目计划', '预计七月交付。'])
  assert.match(result.warnings.join(''), /第 2 段/)
})

test('F06 T14 原稿缺失、被替换或仅有格式变化时停止，恢复原文件后可继续', async t => {
  const { directory, request, save } = await prepare(t, ...project)
  const path = request.baseFilePath
  const original = await readFile(path)
  const names = await readdir(directory)
  const outside = join(directory, '暂存原稿.docx')
  await rename(path, outside)
  try {
    await assert.rejects(save([august]), { code: 'FILE_NOT_FOUND' })
    const other = await readFile(request.versions[0].filePath)
    await writeFile(path, other)
    await assert.rejects(save([august]), { code: 'INVALID_MERGE_PLAN' })
    assert.deepEqual(await readFile(path), other)
    const zip = await JSZip.loadAsync(original)
    const xml = await zip.file('word/document.xml')!.async('string')
    zip.file('word/document.xml', xml.replace('<w:r>', '<w:r><w:rPr><w:b/></w:rPr>'))
    const formatted = await zip.generateAsync({ type: 'nodebuffer' })
    await writeFile(path, formatted)
    await assert.rejects(save([august]), { code: 'INVALID_MERGE_PLAN' })
    assert.deepEqual(await readFile(path), formatted)
  } finally {
    await rename(outside, path)
  }
  assert.deepEqual(await readdir(directory), names)
  assert.deepEqual((await save([august])).texts, finalText)
})

test('F06 T15 拒绝损坏、越界、缺段、指向表格或重复操作的合并计划', async t => {
  const { directory, compareResult, outputPath } = await prepare(t, ...project)
  const names = await readdir(directory)
  const plan = compareResult.mergePlan as MergePlan
  const bad = [
    null, {}, { ...plan, version: 2 }, { ...plan, paragraphBodyIndexes: [0, 1, 2] },
    { ...plan, paragraphBodyIndexes: [0, 1, 2, 3] }, { ...plan, paragraphBodyIndexes: [0, 1, 2, 5] },
    { ...plan, paragraphBodyIndexes: [0, 1, 2, 2] },
  ]
  for (const mergePlan of bad) {
    await assert.rejects(engine.exportMerged({
      compareResult: { ...compareResult, mergePlan }, decisions: [august], outputPath,
    }), { code: 'INVALID_MERGE_PLAN' })
  }
  const deletion = compareResult.autoMerged[1]
  await assert.rejects(engine.exportMerged({
    compareResult: { ...compareResult, autoMerged: [deletion, deletion] }, decisions: [august], outputPath,
  }), { code: 'INVALID_MERGE_PLAN' })
  assert.deepEqual(await readdir(directory), names)
})

test('F06 T16 缺少决定、冲突编号或候选无效、文字不匹配均停止导出', async t => {
  const { directory, save } = await prepare(t, ...project)
  const names = await readdir(directory)
  const bad: ArbitrationDecision[][] = [
    [], [august, august], [{ ...august, conflictId: 'conflict-2' }], [august, { ...july, conflictId: 'extra' }],
    [{ ...august, selectedCandidateId: 'candidate-2-2' }], [{ ...august, finalText: '预计七月交付。' }],
    [{ ...keep, finalText: null }], [{ ...remove, selectedCandidateId: july.selectedCandidateId }],
    [{ ...remove, choice: 'custom' }], [{ ...remove, choice: 'accept_ai' }],
  ]
  for (const decisions of bad) await assert.rejects(save(decisions), { code: 'UNRESOLVED_CONFLICT' })
  assert.deepEqual(await readdir(directory), names)
})

test('F06 T17 原稿、修改稿、链接和历史终稿都不覆盖，写入失败清理临时文件', async t => {
  const { directory, request, save, outputPath } = await prepare(t, p('原段'), p('修改'))
  const soft = join(directory, '软链接.docx')
  const hard = join(directory, '硬链接.docx')
  await symlink(request.baseFilePath, soft)
  await link(request.versions[0].filePath, hard)
  for (const path of [soft, hard, request.baseFilePath, request.versions[0].filePath]) {
    await assert.rejects(save([], path), { code: 'OUTPUT_OVERWRITE_SOURCE' })
  }
  await writeFile(outputPath, '已存在的终稿')
  await assert.rejects(save(), { code: 'EXPORT_FAILED' })
  const report = join(directory, '终稿_2.report.md')
  await writeFile(report, '已存在的报告')
  const jobs = new MergeJobManager(directory, engine)
  const job = await jobs.createJob({ ...request, outputPath })
  assert.equal((await jobs.exportJob(job.jobId)).outputDocxPath, join(directory, '终稿_3.docx'))
  assert.equal(await readFile(outputPath, 'utf8'), '已存在的终稿')
  assert.equal(await readFile(report, 'utf8'), '已存在的报告')

  // 悬空链接在文件发布时才会触发同名冲突，确保已写完的临时文件也会被清理。
  const blocked = join(directory, '不可写.docx')
  await symlink(join(directory, '不存在.docx'), blocked)
  const names = await readdir(directory)
  await assert.rejects(save([], blocked), { code: 'EXPORT_FAILED' })
  assert.deepEqual(await readdir(directory), names)
  const parallel = join(directory, '同时导出.docx')
  const results = await Promise.allSettled([save([], parallel), save([], parallel)])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.deepEqual((await readOutput(parallel)).texts, ['修改'])
  assert.equal((await readdir(directory)).some(name => name.endsWith('.tmp')), false)
})

async function savedProject(t: TestContext) {
  const { directory, request } = await files(t, ...project)
  const jobs = new MergeJobManager(directory, engine)
  const { jobId } = await jobs.createJob(request)
  await jobs.saveDecisions(jobId, [august])
  return { jobs, jobId, directory }
}

test('F06 T18 从三份项目计划到 Word 终稿和报告，逐一核对位置、来源、文字与统计', async t => {
  const { jobs, jobId } = await savedProject(t)
  const result = await jobs.exportJob(jobId)
  const { texts, xml } = await readOutput(result.outputDocxPath)
  assert.deepEqual(texts, finalText)
  assert.ok(xml.includes(table))
  assert.ok(xml.indexOf(table) > xml.indexOf('预计八月交付。'))
  assert.equal(xml.split('负责人是小王。').length - 1, 1)
  assert.deepEqual(result.stats, stats)
  assert.deepEqual(result.warnings, [])
  const report = await readFile(result.reportMarkdownPath!, 'utf8')
  assert.match(report, /小王（v1）、小李（v2）/)
  assert.match(report, /未修改 2 段，自动合并 2 项，已裁决 1 条，删除 1 段/)
  assert.match(report, /预计八月交付。/)
})

test('F06 T19 用新进程读取已保存的任务，禁止重新比较也能导出', async t => {
  const { directory, jobId } = await savedProject(t)
  const script = fileURLToPath(new URL('./fixtures/export-job.js', import.meta.url))
  const { stdout } = await promisify(execFile)(process.execPath, [script, directory, jobId])
  const result: ExportResult = JSON.parse(stdout)
  const { texts, xml } = await readOutput(result.outputDocxPath)
  assert.deepEqual(texts, finalText)
  assert.ok(xml.includes(table))
  assert.deepEqual(result.stats, stats)
})

test('F06 T20 改选七月后从原稿另存新版，不重复插入，也不改动八月版', async t => {
  const { jobs, jobId } = await savedProject(t)
  const first = await jobs.exportJob(jobId)
  const original = await readFile(first.outputDocxPath)
  const comparison = (await jobs.getJob(jobId)).compareResult
  await jobs.saveDecisions(jobId, [july])
  const second = await jobs.exportJob(jobId)
  assert.notEqual(second.outputDocxPath, first.outputDocxPath)
  assert.deepEqual((await jobs.getJob(jobId)).compareResult, comparison)
  assert.deepEqual(await readFile(first.outputDocxPath), original)
  assert.deepEqual((await readOutput(first.outputDocxPath)).texts, finalText)
  assert.deepEqual((await readOutput(second.outputDocxPath)).texts, finalText.with(2, '预计七月交付。'))
  assert.deepEqual(second.stats, stats)
})
