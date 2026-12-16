import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import JSZip from 'jszip'
import { DocumentDiffer } from '../../src/engine/diff/document-differ.js'
import { AutoMerger } from '../../src/engine/merge/auto-merger.js'
import type { VersionDiff } from '../../src/engine/models/version-diff.js'
import { DocxParser } from '../../src/engine/parser/docx-parser.js'

const differ = new DocumentDiffer()
const merger = new AutoMerger()
const wang = { versionId: 'v2', authorLabel: '小王' }
const li = { versionId: 'v1', authorLabel: '小李' }
const authors = [
  wang, li, { versionId: 'v3', authorLabel: '小王' },
  { versionId: 'v4', authorLabel: '小张' }, { versionId: 'v5', authorLabel: '小田' },
]

function paragraphs(texts: string[]) {
  return texts.map((text, index) => ({ index, bodyIndex: index, text }))
}

function verify(versions: VersionDiff[]) {
  const original = structuredClone(versions)
  const result = merger.merge(versions)
  assert.deepEqual(versions, original)
  assert.deepEqual(merger.merge(versions), result)
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result)
  const ids = result.autoMerged.map(item => item.changeId)
  assert.equal(new Set(ids).size, ids.length)
  assert.ok(ids.every(id => id.length > 0))
  for (const group of result.pendingGroups) assert.ok(group.proposals.length >= 2)
  return result
}

// 从段落文字开始，直接把 F02 产生的多份差异清单交给 F03。
function merge(base: string[], ...edits: string[][]) {
  return verify(differ.diff({
    base: { versionId: null, authorLabel: null, filePath: '原稿.docx', paragraphs: paragraphs(base) },
    versions: edits.map((texts, i) => ({
      ...authors[i], filePath: authors[i].versionId + '.docx', paragraphs: paragraphs(texts),
    })),
  }))
}

test('F03 T01 未修改段落只计一次，保留空段计数', () => {
  const base = ['标题', '', '正文']
  assert.deepEqual(merge(base, base, base), { autoMerged: [], pendingGroups: [], unchangedCount: 3 })
})

test('F03 T02 只有一份修改稿，自动采用全部增删改', () => {
  const result = merge(['标题', '六月', '备注', '附录'], ['前言', '标题', '七月', '备注'])
  assert.deepEqual(result.autoMerged.map(item =>
    [item.operation, item.baseParagraphIndex, item.beforeText, item.afterText, item.sources]), [
    ['insert', -1, null, '前言', [wang]],
    ['modify', 1, '六月', '七月', [wang]],
    ['delete', 3, '附录', null, [wang]],
  ])
  assert.equal(result.unchangedCount, 2)
  assert.deepEqual(result.pendingGroups, [])
})

test('F03 T03 各改各的，文首文末新增相同文字也按原稿顺序分别保留', () => {
  const result = merge(['六月启动', '分工', '九月交付'],
    ['六月启动', '分工', '十月交付', '附注'], ['附注', '七月启动', '分工', '九月交付'])
  assert.deepEqual(result.autoMerged.map(item => [item.baseParagraphIndex, item.afterText, item.sources]), [
    [-1, '附注', [li]], [0, '七月启动', [li]], [2, '十月交付', [wang]], [2, '附注', [wang]],
  ])
  assert.equal(result.unchangedCount, 1)
  assert.deepEqual(result.pendingGroups, [])
})

test('F03 T04 同样的改写只记一次，同名作者的两个版本都能追溯', () => {
  const result = merge(['六月'], ['七月'], ['六月'], ['七月'])
  assert.equal(result.autoMerged.length, 1)
  assert.deepEqual(result.autoMerged[0].sources, [wang, authors[2]])
  assert.equal(result.unchangedCount, 0)
})

test('F03 T05 同段改不同词、只差空格或标点都交给 F04', () => {
  const base = '六月交付，预算五万元。'
  const first = '七月交付，预算五万元。'
  for (const second of ['六月交付，预算六万元。', first + ' ', '七月交付，预算五万元！']) {
    const result = merge([base], [first], [second])
    assert.deepEqual(result, {
      autoMerged: [], unchangedCount: 0,
      pendingGroups: [{
        positionType: 'paragraph', baseParagraphIndex: 0, baseText: base,
        proposals: [
          { operation: 'modify', text: first, sources: [wang] },
          { operation: 'modify', text: second, sources: [li] },
        ],
      }],
    })
  }
})

test('F03 T06 多人删除只记一次，未改的人不计入来源', () => {
  const result = merge(['原文'], [], [], ['原文'])
  assert.equal(result.autoMerged.length, 1)
  assert.equal(result.autoMerged[0].operation, 'delete')
  assert.equal(result.autoMerged[0].afterText, null)
  assert.deepEqual(result.autoMerged[0].sources, [wang, li])
})

test('F03 T07 同一段的多种改写与删除都在一组里，不能提前采用', () => {
  const result = merge(['六月'], ['七月'], [], ['八月'], [])
  assert.deepEqual(result.autoMerged, [])
  assert.equal(result.pendingGroups.length, 1)
  assert.deepEqual(result.pendingGroups[0].proposals, [
    { operation: 'modify', text: '七月', sources: [wang] },
    { operation: 'delete', text: null, sources: [li, authors[3]] },
    { operation: 'modify', text: '八月', sources: [authors[2]] },
  ])
})

test('F03 T08 同处新增相同段落只插入一次，包括只新增一个空段', () => {
  for (const text of ['负责人是小王。', '']) {
    const result = merge(['标题'], ['标题', text], ['标题', text])
    assert.equal(result.autoMerged.length, 1)
    const [item] = result.autoMerged
    assert.deepEqual([item.operation, item.baseParagraphIndex, item.beforeText, item.afterText, item.sources],
      ['insert', 0, null, text, [wang, li]])
    assert.equal(result.unchangedCount, 1)
  }
})

test('F03 T09 同处新增不同内容，保留各自的文字和来源', () => {
  const result = merge(['标题'], ['标题', '甲'], ['标题', '乙'])
  assert.deepEqual(result, {
    autoMerged: [], unchangedCount: 1,
    pendingGroups: [{
      positionType: 'insertion', baseParagraphIndex: 0, baseText: null,
      proposals: [
        { operation: 'insert', text: '甲', sources: [wang] },
        { operation: 'insert', text: '乙', sources: [li] },
      ],
    }],
  })
})

test('F03 T10 连续新增整组比较，保留空段、重复段落和段内手动换行', () => {
  const first = ['标题', '甲', '', '乙\u2028丙', '尾']
  const same = merge(['标题', '尾'], first, first)
  assert.equal(same.autoMerged.length, 1)
  assert.equal(same.autoMerged[0].afterText, '甲\n\n乙\u2028丙')
  assert.deepEqual(same.autoMerged[0].sources, [wang, li])
  for (const added of [['乙\u2028丙', '', '甲'], ['甲', '乙\u2028丙'], ['甲', '', '甲'], ['甲', '', '乙', '丙']]) {
    const result = merge(['标题', '尾'], first, ['标题', ...added, '尾'])
    assert.deepEqual(result.autoMerged, [])
    assert.equal(result.pendingGroups.length, 1)
    assert.deepEqual(result.pendingGroups[0].proposals.map(p => p.text), ['甲\n\n乙\u2028丙', added.join('\n')])
  }
})

test('F03 T11 删除原段与该段后新增可以同时采用，顺序不受版本先后影响', () => {
  const result = merge(['甲', '乙', '丙'], ['甲', '乙', '新增', '丙'], ['甲', '丙'])
  assert.deepEqual(result.autoMerged.map(item => [item.operation, item.baseParagraphIndex, item.afterText, item.sources]),
    [['delete', 1, null, [li]], ['insert', 1, '新增', [wang]]])
  assert.equal(result.unchangedCount, 2)
  assert.deepEqual(result.pendingGroups, [])
})

test('F03 T11 同一份稿子的删除和连续新增按 F02 的结果分别处理', () => {
  // 多段中“甲”与“甲改”只有 50% 相似，F02 会先记录删除，再记录两段新增。
  const result = merge(['甲', '乙'], ['附注', '甲改', '乙'], ['甲', '乙'])
  assert.deepEqual(result.autoMerged.map(item => [item.operation, item.baseParagraphIndex, item.afterText]),
    [['delete', 0, null], ['insert', 0, '附注\n甲改']])
  assert.equal(result.unchangedCount, 1)
})

test('F03 原段和段后新增各有不同改法时，交给 F04 两个独立的分组', () => {
  const result = merge(['六月启动'], ['七月启动', '甲'], ['八月启动', '乙'])
  assert.deepEqual(result.autoMerged, [])
  assert.deepEqual(result.pendingGroups.map(group =>
    [group.baseParagraphIndex, group.positionType, group.baseText, group.proposals.map(p => p.text)]), [
    [0, 'paragraph', '六月启动', ['七月启动', '八月启动']],
    [0, 'insertion', null, ['甲', '乙']],
  ])
  assert.equal(result.unchangedCount, 0)
})

test('F03 按公共接口统一换行符，保留原有空白和段落之间的空行', () => {
  const result = merge([], [' 首行\r\n中间\r', '末行 '], [' 首行\n中间\n', '末行 '])
  assert.equal(result.autoMerged.length, 1)
  assert.equal(result.autoMerged[0].afterText, ' 首行\n中间\n\n末行 ')
  assert.deepEqual(result.autoMerged[0].sources, [wang, li])
})

test('F03 T12 清空文字保留空段，删除整段用 null', () => {
  const same = merge(['原文'], [''], [''])
  assert.equal(same.autoMerged[0].operation, 'modify')
  assert.equal(same.autoMerged[0].afterText, '')
  const different = merge(['原文'], [''], [])
  assert.deepEqual(different.autoMerged, [])
  assert.deepEqual(different.pendingGroups[0].proposals, [
    { operation: 'modify', text: '', sources: [wang] },
    { operation: 'delete', text: null, sources: [li] },
  ])
})

test('F03 T13 四人改成七月、一人改成八月，仍然保留两个方案', () => {
  const result = merge(['六月'], ['七月'], ['八月'], ['七月'], ['七月'], ['七月'])
  assert.deepEqual(result.autoMerged, [])
  assert.equal(result.pendingGroups.length, 1)
  assert.deepEqual(result.pendingGroups[0].proposals, [
    { operation: 'modify', text: '七月', sources: [wang, ...authors.slice(2)] },
    { operation: 'modify', text: '八月', sources: [li] },
  ])
})

test('F03 T14 原稿为空时在文首新增，修改稿为空时逐段删除', () => {
  assert.deepEqual(merge([], [], []), { autoMerged: [], pendingGroups: [], unchangedCount: 0 })
  const start = merge([], [], ['', '前言', ''])
  assert.equal(start.autoMerged[0].baseParagraphIndex, -1)
  assert.equal(start.autoMerged[0].afterText, '\n前言\n')
  assert.equal(start.unchangedCount, 0)
  const competing = merge([], ['甲', '乙'], ['甲'])
  assert.equal(competing.pendingGroups[0].baseParagraphIndex, -1)
  assert.deepEqual(competing.pendingGroups[0].proposals.map(p => p.text), ['甲\n乙', '甲'])
  const removed = merge(['标题', '', '正文'], [], [])
  assert.deepEqual(removed.autoMerged.map(item => [item.operation, item.beforeText]),
    [['delete', '标题'], ['delete', ''], ['delete', '正文']])
  assert.equal(removed.unchangedCount, 0)
  assert.throws(() => merger.merge([]), { code: 'INSUFFICIENT_VERSIONS' })
})

test('F03 T15 《项目计划》从 DOCX 读取、对齐到自动合并，得到两项改动、一组待处理、两段未改', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'docgit-merge-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  async function writeDocx(name: string, texts: string[]) {
    const zip = new JSZip()
    const body = texts.map(text => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')
    zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body><w:tbl/>${body}</w:body></w:document>`)
    const filePath = join(directory, name + '.docx')
    await writeFile(filePath, await zip.generateAsync({ type: 'nodebuffer' }))
    return filePath
  }
  const parsed = await new DocxParser().parse({
    baseFilePath: await writeDocx('原稿', ['项目计划', '预计六月交付。', '', '提交验收报告']),
    versions: [
      { ...wang, filePath: await writeDocx('小王', ['项目计划', '负责人是小王。', '预计七月交付。', '']) },
      { ...li, filePath: await writeDocx('小李', ['项目计划', '负责人是小王。', '预计八月交付。', '', '提交验收报告']) },
    ],
  })
  const result = verify(differ.diff(parsed))
  assert.equal(result.unchangedCount, 2)
  assert.deepEqual(result.autoMerged.map(item =>
    [item.operation, item.baseParagraphIndex, item.beforeText, item.afterText, item.sources]), [
    ['insert', 0, null, '负责人是小王。', [wang, li]],
    ['delete', 3, '提交验收报告', null, [wang]],
  ])
  assert.deepEqual(result.pendingGroups, [{
    positionType: 'paragraph', baseParagraphIndex: 1, baseText: '预计六月交付。',
    proposals: [
      { operation: 'modify', text: '预计七月交付。', sources: [wang] },
      { operation: 'modify', text: '预计八月交付。', sources: [li] },
    ],
  }])
})
