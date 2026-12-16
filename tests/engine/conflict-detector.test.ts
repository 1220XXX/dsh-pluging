import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import JSZip from 'jszip'
import { ConflictDetector } from '../../src/engine/conflict/conflict-detector.js'
import { DocumentDiffer } from '../../src/engine/diff/document-differ.js'
import { AutoMerger } from '../../src/engine/merge/auto-merger.js'
import type { ParsedDocument } from '../../src/engine/models/parsed-document.js'
import { DocxParser } from '../../src/engine/parser/docx-parser.js'

const differ = new DocumentDiffer()
const merger = new AutoMerger()
const detector = new ConflictDetector()
const wang = { versionId: 'v2', authorLabel: '小王' }
const li = { versionId: 'v1', authorLabel: '小李' }
const zhang = { versionId: 'v3', authorLabel: '小张' }
const chen = { versionId: 'v4', authorLabel: '小陈' }
const authors = [wang, li, zhang, chen, { versionId: 'v5', authorLabel: '小王' }]
const plan = ['项目计划', '预计六月交付。', '', '提交验收报告']

// 每个场景都从 F03 的实际结果检查一一对应、来源完整、编号稳定和 JSON 往返。
function verify(parsed: { base: ParsedDocument; versions: readonly ParsedDocument[] }) {
  const { pendingGroups } = merger.merge(differ.diff(parsed))
  const base = parsed.base.paragraphs
  const original = structuredClone({ pendingGroups, base })
  const conflicts = detector.detect(pendingGroups, base)
  assert.deepEqual({ pendingGroups, base }, original)
  assert.deepEqual(detector.detect(pendingGroups, base), conflicts)
  assert.deepEqual(JSON.parse(JSON.stringify(conflicts)), conflicts)
  assert.equal(conflicts.length, pendingGroups.length)
  for (const [i, conflict] of conflicts.entries()) {
    const group = pendingGroups[i]
    assert.equal(conflict.conflictId, `conflict-${i + 1}`)
    assert.equal(conflict.baseParagraphIndex, group.baseParagraphIndex)
    assert.equal(conflict.baseText, group.baseText)
    assert.deepEqual(conflict.candidates, group.proposals.map((proposal, j) => ({
      candidateId: `candidate-${i + 1}-${j + 1}`, ...proposal,
    })))
  }
  return conflicts
}

function paragraphs(texts: string[]) {
  return texts.map((text, index) => ({ text, index, bodyIndex: index + 1 }))
}

function detect(base: string[], ...versions: string[][]) {
  return verify({
    base: { versionId: null, authorLabel: null, filePath: '原稿.docx', paragraphs: paragraphs(base) },
    versions: versions.map((texts, i) => ({
      ...authors[i], filePath: authors[i].versionId + '.docx', paragraphs: paragraphs(texts),
    })),
  })
}

test('F04 T01 没有分歧时返回空清单，自动合并的改动不进入冲突清单', () => {
  assert.deepEqual(detect(plan, plan, plan), [])
  assert.deepEqual(detect(['原文'], ['改写'], ['改写']), [])
  assert.deepEqual(detect([], []), [])
})

test('F04 T02 仅交付时间冲突，前后文取自原稿，忽略自动新增和删除', () => {
  const result = detect(plan,
    ['项目计划', '负责人是小王。', '预计七月交付。', ''],
    ['项目计划', '负责人是小王。', '预计八月交付。', '', '提交验收报告'])
  assert.deepEqual(result, [{
    conflictId: 'conflict-1', kind: 'modify_modify', baseParagraphIndex: 1,
    baseText: '预计六月交付。', contextBefore: ['项目计划'], contextAfter: ['提交验收报告'],
    candidates: [
      { candidateId: 'candidate-1-1', operation: 'modify', text: '预计七月交付。', sources: [wang] },
      { candidateId: 'candidate-1-2', operation: 'modify', text: '预计八月交付。', sources: [li] },
    ],
  }])
})

test('F04 T03 修改与删除保留两个方案，删除用 null 表示', () => {
  const [item] = detect(['原文'], ['改写'], [])
  assert.equal(item.kind, 'modify_delete')
  assert.deepEqual(item.candidates.map(c => [c.operation, c.text, c.sources]), [
    ['modify', '改写', [wang]], ['delete', null, [li]],
  ])
})

test('F04 T04 段后新增没有原文，前文包含插入位置紧挨的原段', () => {
  const [item] = detect(plan, plan.toSpliced(2, 0, '甲'), plan.toSpliced(2, 0, '乙'))
  assert.equal(item.kind, 'insert_insert')
  assert.equal(item.baseText, null)
  assert.equal(item.baseParagraphIndex, 1)
  assert.deepEqual(item.contextBefore, ['项目计划', '预计六月交付。'])
  assert.deepEqual(item.contextAfter, ['提交验收报告'])
})

test('F04 T05 两种改写加删除，四位作者只产生一条删改冲突', () => {
  const result = detect(['六月'], ['七月'], ['七月'], ['八月'], [])
  assert.equal(result.length, 1)
  assert.equal(result[0].kind, 'modify_delete')
  assert.deepEqual(result[0].candidates.map(c => [c.text, c.sources]), [
    ['七月', [wang, li]], ['八月', [zhang]], [null, [chen]],
  ])
})

test('F04 T06 同样的删除和改写各列一次，同名作者按版本保留来源', () => {
  const [item] = detect(['六月'], [], ['七月'], ['七月'], ['六月'], [])
  assert.deepEqual(item.candidates.map(c => [c.operation, c.sources]), [
    ['delete', [wang, authors[4]]], ['modify', [li, zhang]],
  ])
})

test('F04 T07 原段和段后新增各有分歧，先列原段再列新增，分别编号', () => {
  const result = detect(['六月交付', '结束'], ['七月交付', '负责人甲', '结束'], ['八月交付', '负责人乙', '结束'])
  assert.deepEqual(result.map(c => [c.conflictId, c.kind, c.baseParagraphIndex, c.baseText, c.contextBefore]), [
    ['conflict-1', 'modify_modify', 0, '六月交付', []],
    ['conflict-2', 'insert_insert', 0, null, ['六月交付']],
  ])
  assert.deepEqual(result[1].candidates.map(c => c.candidateId), ['candidate-2-1', 'candidate-2-2'])
})

test('F04 T08 连续新增整组保留，空段与段内手动换行都不丢失', () => {
  const [item] = detect(['标题'], ['标题', '甲', '', '乙\u2028丙'], ['标题', '甲', '乙', '丙'])
  assert.deepEqual(item.candidates.map(c => c.text), ['甲\n\n乙\u2028丙', '甲\n乙\n丙'])
})

test('F04 T09 前后各取最近两段，保留阅读顺序和正文原有空格', () => {
  const base = ['远', ' 前一 ', '前二', '原文', '后一', '后二', '尾']
  const [item] = detect(base, base.with(3, '新'), base.toSpliced(3, 1))
  assert.deepEqual(item.contextBefore, [' 前一 ', '前二'])
  assert.deepEqual(item.contextAfter, ['后一', '后二'])
})

test('F04 T10 跳过空段、空格和制表符，某一侧全是空白时留空', () => {
  const base = ['甲', '', '乙', ' \t', '原文', '\t', '丙', '　', '丁']
  const [item] = detect(base, base.with(4, '新一'), base.with(4, '新二'))
  assert.deepEqual(item.contextBefore, ['甲', '乙'])
  assert.deepEqual(item.contextAfter, ['丙', '丁'])
  const [only] = detect([' ', '原文', '\t'], [' ', '新一', '\t'], [' ', '新二', '\t'])
  assert.deepEqual(only.contextBefore, [])
  assert.deepEqual(only.contextAfter, [])
})

test('F04 T11 文首和文末同时新增，只有一段原文时不补齐', () => {
  const result = detect(['正文'], ['甲', '正文', '乙'], ['丙', '正文', '丁'])
  assert.deepEqual(result.map(c => [c.baseParagraphIndex, c.contextBefore, c.contextAfter]), [
    [-1, [], ['正文']], [0, ['正文'], []],
  ])
})

test('F04 T12 原稿为空，所有不同新增属于同一个文首冲突', () => {
  const result = detect([], ['甲', '乙'], ['丙'])
  assert.equal(result.length, 1)
  const [item] = result
  assert.equal(item.kind, 'insert_insert')
  assert.equal(item.baseParagraphIndex, -1)
  assert.equal(item.baseText, null)
  assert.deepEqual(item.contextBefore, [])
  assert.deepEqual(item.contextAfter, [])
})

test('F04 T13 空段可以是冲突原段，清空文字与删除整段分别保留', () => {
  const [blank] = detect(['标题', '', '尾'], ['标题', '预算', '尾'], ['标题', '负责', '尾'])
  assert.equal(blank.kind, 'modify_modify')
  assert.equal(blank.baseText, '')
  assert.deepEqual(blank.contextBefore, ['标题'])
  assert.deepEqual(blank.contextAfter, ['尾'])
  const [cleared] = detect(['原文'], [''], [])
  assert.equal(cleared.kind, 'modify_delete')
  assert.deepEqual(cleared.candidates.map(c => c.text), ['', null])
})

test('F04 T14 相邻三段冲突各自保留，前后文仍是原稿中的段落', () => {
  const base = ['标题', '六月启动', '七月施工', '八月交付', '结束']
  const result = detect(base,
    ['标题', '三月启动', '四月施工', '五月交付', '结束'],
    ['标题', '七月启动', '八月施工', '九月交付', '结束'])
  assert.deepEqual(result.map(c => c.baseParagraphIndex), [1, 2, 3])
  assert.deepEqual(result[1].contextBefore, ['标题', '六月启动'])
  assert.deepEqual(result[1].contextAfter, ['八月交付', '结束'])
})

test('F04 T15 从三份《项目计划》DOCX 读取、对齐、自动合并，按原稿顺序识别三类冲突', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'docgit-conflict-'))
  t.after(() => rm(directory, { recursive: true, force: true }))

  async function writeDocx(name: string, texts: string[]) {
    const zip = new JSZip()
    const body = texts.map(text => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')
    // 表格占用原文件的位置，冲突序号仍按参与比较的段落清单计算。
    zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body><w:tbl/>${body}</w:body></w:document>`)
    const filePath = join(directory, name + '.docx')
    await writeFile(filePath, await zip.generateAsync({ type: 'nodebuffer' }))
    return filePath
  }

  const request = {
    baseFilePath: await writeDocx('原稿', plan),
    versions: [
      { ...wang, filePath: await writeDocx('小王', ['项目计划', '负责人是小王。', '预计七月交付。', '']) },
      { ...li, filePath: await writeDocx('小李', ['项目计划', '负责人是小李。', '预计八月交付。', '', '提交最终验收报告']) },
    ],
  }
  const parser = new DocxParser()
  const result = verify(await parser.parse(request))
  assert.deepEqual(verify(await parser.parse(request)), result)
  assert.deepEqual(result.map(c => [c.conflictId, c.kind, c.baseParagraphIndex, c.baseText]), [
    ['conflict-1', 'insert_insert', 0, null],
    ['conflict-2', 'modify_modify', 1, '预计六月交付。'],
    ['conflict-3', 'modify_delete', 3, '提交验收报告'],
  ])
  assert.deepEqual(result.flatMap(c => c.candidates.map(p => [p.candidateId, p.operation, p.text, p.sources])), [
    ['candidate-1-1', 'insert', '负责人是小王。', [wang]],
    ['candidate-1-2', 'insert', '负责人是小李。', [li]],
    ['candidate-2-1', 'modify', '预计七月交付。', [wang]],
    ['candidate-2-2', 'modify', '预计八月交付。', [li]],
    ['candidate-3-1', 'delete', null, [wang]],
    ['candidate-3-2', 'modify', '提交最终验收报告', [li]],
  ])
  assert.deepEqual(result.map(c => [c.contextBefore, c.contextAfter]), [
    [['项目计划'], ['预计六月交付。', '提交验收报告']],
    [['项目计划'], ['提交验收报告']],
    [['项目计划', '预计六月交付。'], []],
  ])
})
