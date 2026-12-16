import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import JSZip from 'jszip'
import { DocumentDiffer } from '../../src/engine/diff/document-differ.js'
import { TextSimilarity } from '../../src/engine/diff/text-similarity.js'
import type { Paragraph } from '../../src/engine/models/paragraph.js'
import type { ParagraphDiff } from '../../src/engine/models/paragraph-diff.js'
import { DocxParser } from '../../src/engine/parser/docx-parser.js'

const differ = new DocumentDiffer()

function paragraphs(texts: string[]): Paragraph[] {
  return texts.map((text, index) => ({ index, bodyIndex: index, text }))
}

// 每个场景都检查两边是否逐段对应，并用原稿和操作记录还原修改稿。
function verify(base: readonly Paragraph[], version: readonly Paragraph[], diffs: readonly ParagraphDiff[]) {
  let i = 0
  let j = 0
  for (const diff of diffs) {
    const { operation, before, after, baseParagraphIndex } = diff
    if (operation === 'insert') {
      assert.equal(before, null)
      assert.equal(baseParagraphIndex, i - 1)
    } else {
      assert.equal(baseParagraphIndex, i)
      assert.equal(before, base[i++])
    }
    if (operation === 'delete') {
      assert.equal(after, null)
      continue
    }
    assert.equal(after, version[j++])
    if (operation === 'modify') assert.notEqual(before.text, after.text)
  }
  assert.equal(i, base.length)
  assert.equal(j, version.length)

  // 从末尾往前应用，避免前面的增删改变后面尚未处理的原稿位置。
  const restored = base.map(p => p.text)
  for (const diff of diffs.toReversed()) {
    const index = diff.baseParagraphIndex
    if (diff.operation === 'insert') restored.splice(index + 1, 0, diff.after.text)
    if (diff.operation === 'delete') restored.splice(index, 1)
    if (diff.operation === 'modify') restored[index] = diff.after.text
  }
  assert.deepEqual(restored, version.map(p => p.text))
}

function compare(original: string[], edited: string[], expected: ParagraphDiff['operation'][]) {
  const base = { filePath: '原稿.docx', versionId: null, authorLabel: null, paragraphs: paragraphs(original) }
  const version = { filePath: '小王.docx', versionId: 'v1', authorLabel: '小王', paragraphs: paragraphs(edited) }
  const [result] = differ.diff({ base, versions: [version] })
  assert.deepEqual(result.diffs.map(d => d.operation), expected)
  verify(base.paragraphs, version.paragraphs, result.diffs)
  return result.diffs
}

test('F02 T01 完全相同的段落全部保留，段内换行不拆段', () => {
  const text = ['项目计划', ' 第一期\u2028第二期 ', '', '']
  compare(text, text, ['unchanged', 'unchanged', 'unchanged', 'unchanged'])
})

test('F02 T02 修改一段时保留前后整段文字', () => {
  const diffs = compare(['标题', '预计六月交付。'], ['标题', '预计七月交付。'], ['unchanged', 'modify'])
  assert.equal(diffs[1].before?.text, '预计六月交付。')
  assert.equal(diffs[1].after?.text, '预计七月交付。')
})

test('F02 T03 文首新增的参考位置为 -1', () => {
  compare(['标题'], ['前言', '标题'], ['insert', 'unchanged'])
})

test('F02 T04 文中新增不影响后续段落的对应关系', () => {
  compare(['甲', '乙', '丙'], ['甲', '新增', '乙', '丙'], ['unchanged', 'insert', 'unchanged', 'unchanged'])
})

test('F02 T05 文末新增指向最后一个原稿段落', () => {
  compare(['甲', '乙'], ['甲', '乙', '总结'], ['unchanged', 'unchanged', 'insert'])
})

test('F02 T06 删除一段后其余段落仍能对齐', () => {
  compare(['甲', '乙', '丙'], ['甲', '丙'], ['unchanged', 'delete', 'unchanged'])
})

test('F02 T07 同一位置连续新增三段，保留顺序和空行', () => {
  const diffs = compare(['标题', '结尾'], ['标题', '甲', '', '乙', '结尾'],
    ['unchanged', 'insert', 'insert', 'insert', 'unchanged'])
  assert.deepEqual(diffs.slice(1, 4).map(d => d.baseParagraphIndex), [0, 0, 0])
})

test('F02 T08 连删两段分别记录原稿位置', () => {
  compare(['甲', '乙', '丙', '丁'], ['甲', '丁'], ['unchanged', 'delete', 'delete', 'unchanged'])
})

test('F02 T09 项目计划中的新增、改写、空段和删除', () => {
  const diffs = compare(
    ['项目计划', '预计六月交付。', '', '提交验收报告'],
    ['项目计划', '负责人是小王。', '预计七月交付。', ''],
    ['unchanged', 'insert', 'modify', 'unchanged', 'delete'],
  )
  assert.deepEqual(diffs.map(d => d.baseParagraphIndex), [0, 0, 1, 2, 3])
})

test('F02 T09 移动、拆段和合段用已有操作表示', () => {
  compare(['甲', '乙', '丙'], ['丙', '甲', '乙'], ['insert', 'unchanged', 'unchanged', 'delete'])
  compare(['项目计划及预算'], ['项目计划及', '预算'], ['modify', 'insert'])
  compare(['项目计划及', '预算'], ['项目计划及预算'], ['modify', 'delete'])
})

test('F02 T10 首段、中间段、末段和唯一一段可完全重写', () => {
  const base = ['甲', '乙', '丙']
  compare(base, ['新', '乙', '丙'], ['modify', 'unchanged', 'unchanged'])
  compare(base, ['甲', '新', '丙'], ['unchanged', 'modify', 'unchanged'])
  compare(base, ['甲', '乙', '新'], ['unchanged', 'unchanged', 'modify'])
  compare(['六月交初稿'], ['延期至暑假后'], ['modify'])
})

test('F02 T11 重复的“暂无内容”按章节对齐，多次执行结果相同', () => {
  const base = ['第一章', '暂无内容', '第二章', '暂无内容']
  const version = ['第一章', '暂无内容', '第二章', '本章介绍系统架构']
  const run = () => compare(base, version, ['unchanged', 'unchanged', 'unchanged', 'modify'])
  assert.deepEqual(run(), run())
  // 首尾也发生变化，迫使对齐器在文中找到两个章节的对应关系。
  compare(['开头', ...base, '第三章', '结尾'], ['前言', ...version, '第三章', '附录'],
    ['modify', 'unchanged', 'unchanged', 'unchanged', 'modify', 'unchanged', 'modify'])
})

test('F02 T12 清空文字、删除整段、新增空段有不同结果', () => {
  const base = ['甲', '乙', '丙']
  compare(base, ['甲', '', '丙'], ['unchanged', 'modify', 'unchanged'])
  compare(base, ['甲', '丙'], ['unchanged', 'delete', 'unchanged'])
  compare(base, ['甲', '', '乙', '丙'], ['unchanged', 'insert', 'unchanged', 'unchanged'])
})

test('F02 T13 多段匹配接受恰好 60%，拒绝 40% 和四舍五入才达到 60% 的结果', () => {
  const note = '负责人是小王。'
  compare(['六月交初稿'], ['七月交终稿', note], ['modify', 'insert'])
  compare(['六月交初稿'], ['七月发终稿', note], ['delete', 'insert', 'insert'])
  compare(['甲'.repeat(250)], ['甲'.repeat(149) + '乙'.repeat(101), note], ['delete', 'insert', 'insert'])
})

test('F02 多个候选中优先保持顺序，再挑选最相似的段落', () => {
  compare(['六月交初稿'], ['七月交终稿', '八月交初稿'], ['insert', 'modify'])
  compare(['六月交初稿', '报告由小王提交'], ['七月交初稿', '补充说明', '报告由小李提交'],
    ['modify', 'insert', 'modify'])
  compare(['六月交初稿', '七月交终稿'], ['七月交初稿', '八月交文稿'], ['modify', 'modify'])
  // 前两段都有相似候选，但要给第二段留出匹配位置。
  compare(['六月交初稿', '七月交终稿'], ['八月交文稿', '七月交初稿', '补充说明'],
    ['modify', 'modify', 'insert'])
})

test('F02 T14 直接比较 F01 读出的多份 DOCX，忽略样式并保留各自的原文件位置', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'docgit-diff-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  async function writeDocx(name: string, month: string, bold = false) {
    const zip = new JSZip()
    zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:tbl/>
        <w:p><w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t>预计${month}月交付。</w:t></w:r></w:p>
      </w:body>
    </w:document>`)
    const filePath = join(directory, name + '.docx')
    await writeFile(filePath, await zip.generateAsync({ type: 'nodebuffer' }))
    return filePath
  }
  const parsed = await new DocxParser().parse({
    baseFilePath: await writeDocx('原稿', '六'),
    versions: [
      { versionId: 'v2', authorLabel: '小王', filePath: await writeDocx('小王', '七') },
      { versionId: 'v1', authorLabel: '小李', filePath: await writeDocx('小李', '八') },
      { versionId: 'v3', authorLabel: '小张', filePath: await writeDocx('小张', '六', true) },
    ],
  })
  const original = structuredClone(parsed)
  const results = differ.diff(parsed)
  assert.deepEqual(parsed, original)
  assert.deepEqual(results.map(({ versionId, authorLabel, diffs }) =>
    [versionId, authorLabel, diffs[0].operation, diffs[0].after?.text]), [
    ['v2', '小王', 'modify', '预计七月交付。'],
    ['v1', '小李', 'modify', '预计八月交付。'],
    ['v3', '小张', 'unchanged', '预计六月交付。'],
  ])
  for (const [i, { diffs }] of results.entries()) {
    verify(parsed.base.paragraphs, parsed.versions[i].paragraphs, diffs)
    assert.equal(diffs[0].before?.bodyIndex, 1)
    assert.equal(diffs[0].baseParagraphIndex, 0)
  }
})

test('F02 T15 没有正文和保留一个空段是不同情况', () => {
  compare([], ['甲', '乙'], ['insert', 'insert'])
  compare(['甲', '乙'], [], ['delete', 'delete'])
  compare([], [], [])
  compare([], [''], ['insert'])
  compare([''], [], ['delete'])
  compare([''], [''], ['unchanged'])
})

test('F02 编辑距离按完整字符计算，保留空格，增删和替换各算一步', () => {
  const similarity = new TextSimilarity()
  assert.equal(similarity.compare('', ''), 1)
  assert.equal(similarity.compare('', '字'), 0)
  assert.equal(similarity.compare('𠮷甲', '𠮸甲'), 0.5)
  assert.equal(similarity.compare(' 甲', '甲'), 0.5)
  assert.equal(similarity.compare('甲乙', '甲中乙'), 2 / 3)
  assert.equal(similarity.compare('甲中乙', '甲乙'), 2 / 3)
  assert.equal(similarity.compare('kitten', 'sitting'), 4 / 7)
})
