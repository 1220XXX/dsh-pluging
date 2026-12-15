import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import JSZip from 'jszip'
import { DocxParser } from '../../src/engine/parser/docx-parser.js'
import { ParagraphExtractor } from '../../src/engine/parser/paragraph-extractor.js'
import { DocGitError, type DocGitErrorCode } from '../../src/shared/index.js'

const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const math = 'http://schemas.openxmlformats.org/officeDocument/2006/math'

function documentXml(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
    <w:document xmlns:w="${word}" xmlns:m="${math}">
      <w:body>
        ${body}
        <w:sectPr/>
      </w:body>
    </w:document>`
}

async function fixtureDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'docgit-parser-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

// 只构造读取器实际访问的文件，方便精确控制正文顺序和损坏情况。
async function writeFixture(filePath: string, xml?: string): Promise<Buffer> {
  const zip = new JSZip()
  if (xml !== undefined) zip.file('word/document.xml', xml)
  zip.file('word/header1.xml', `<w:hdr xmlns:w="${word}"><w:p><w:r><w:t>页眉</w:t></w:r></w:p></w:hdr>`)
  zip.file('word/footer1.xml', `<w:ftr xmlns:w="${word}"><w:p><w:r><w:t>页脚</w:t></w:r></w:p></w:ftr>`)
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  await writeFile(filePath, bytes)
  return bytes
}

function expectedError(code: DocGitErrorCode, filePath?: string) {
  return (error: unknown) => {
    assert.ok(error instanceof DocGitError)
    assert.equal(error.code, code)
    if (filePath) {
      assert.equal(error.details?.filePath, filePath)
      assert.ok(error.message.includes(filePath))
    }
    return true
  }
}

test('F01 按原顺序读取标题、正文、空段和列表，跳过表格但保留其位置', async t => {
  const file = join(await fixtureDir(t), '报告.docx')
  const original = await writeFixture(file, documentXml(`
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>项目计划</w:t></w:r></w:p>
    <w:p>
      <w:r><w:t>预计</w:t></w:r>
      <w:r><w:rPr><w:b/></w:rPr><w:t>六月</w:t></w:r>
      <w:r><w:t>交付。</w:t></w:r>
    </w:p>
    <w:p/>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>负责人：小王</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    <w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>提交验收报告</w:t></w:r></w:p>
  `))

  const result = await new DocxParser().parseFile(file)
  assert.deepEqual(result, {
    filePath: file, versionId: null, authorLabel: null,
    paragraphs: [
      { index: 0, bodyIndex: 0, text: '项目计划' },
      { index: 1, bodyIndex: 1, text: '预计六月交付。' },
      { index: 2, bodyIndex: 2, text: '' },
      { index: 3, bodyIndex: 4, text: '提交验收报告' },
    ],
  })
  assert.deepEqual(await readFile(file), original)
})

test('原稿和两份修改稿分别保留路径、版本、作者和文字，改变样式不影响文字', async t => {
  const dir = await fixtureDir(t)
  const baseFilePath = join(dir, '原稿.docx')
  const versions = [
    { filePath: join(dir, '小王.docx'), versionId: 'v1', authorLabel: '小王' },
    { filePath: join(dir, '小李.DOCX'), versionId: 'v2', authorLabel: '小李' },
  ]
  const files = [baseFilePath, ...versions.map(v => v.filePath)]
  const contents = [
    '<w:p><w:r><w:t>预计六月交付。</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>预计</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>六月</w:t></w:r><w:r><w:t>交付。</w:t></w:r></w:p>',
    '<w:p/><w:p><w:r><w:t>预计七月交付。</w:t></w:r></w:p>',
  ]
  const originals = await Promise.all(files.map((f, i) => writeFixture(f, documentXml(contents[i]))))
  const parsed = await new DocxParser().parse({ baseFilePath, versions })

  assert.equal(parsed.base.filePath, baseFilePath)
  assert.deepEqual(parsed.versions.map(({ paragraphs, ...source }) => source), versions)
  assert.deepEqual(parsed.versions[0].paragraphs, parsed.base.paragraphs)
  assert.deepEqual(parsed.versions[1].paragraphs, [
    { index: 0, bodyIndex: 0, text: '' },
    { index: 1, bodyIndex: 1, text: '预计七月交付。' },
  ])
  for (const [i, file] of files.entries()) assert.deepEqual(await readFile(file), originals[i])
})

test('保留连续空段，跳过纯图、纯公式及图内文字，保留混排的正文', () => {
  const xml = documentXml(`
    <w:p/><w:p><w:pPr><w:tabs><w:tab w:pos="720"/></w:tabs></w:pPr></w:p>
    <w:p><w:r><w:drawing><w:t>图中文字</w:t></w:drawing></w:r></w:p>
    <w:p><m:oMathPara><m:oMath><m:r><m:t>x</m:t></m:r></m:oMath></m:oMathPara></w:p>
    <w:p><w:r><w:pict/></w:r></w:p>
    <w:p><w:r><w:t>见图</w:t><w:drawing/></w:r><w:hyperlink><w:r><w:t>一</w:t></w:r></w:hyperlink></w:p>
  `)
  assert.deepEqual(new ParagraphExtractor().extract(xml, '正文.docx'), [
    { index: 0, bodyIndex: 0, text: '' },
    { index: 1, bodyIndex: 1, text: '' },
    { index: 2, bodyIndex: 5, text: '见图一' },
  ])
})

test('保留前导零、空格、制表符和段内换行，正确读取转义字符', () => {
  const xml = documentXml(`
    <w:p><w:r><w:t>001</w:t><w:t xml:space="preserve"> A &amp; B </w:t><w:tab/>
      <w:t>&#x4E00;</w:t><w:br/><w:t>末尾</w:t></w:r></w:p>
  `)
  assert.deepEqual(new ParagraphExtractor().extract(xml, '正文.docx'), [
    { index: 0, bodyIndex: 0, text: '001 A & B \t一\u2028末尾' },
  ])
})

test('没有可比较段落的有效正文返回空清单', () => {
  assert.deepEqual(new ParagraphExtractor().extract(documentXml(''), '空.docx'), [])
})

test('缺少修改稿、路径不存在、临时锁文件和无法读取的路径使用对应错误码', async t => {
  const dir = await fixtureDir(t)
  const parser = new DocxParser()
  const absent = join(dir, '不存在.docx')
  const lock = join(dir, '~$报告.docx')
  const unreadable = join(dir, '目录.docx')
  await mkdir(unreadable)
  await assert.rejects(parser.parse({ baseFilePath: absent, versions: [] }), expectedError('INSUFFICIENT_VERSIONS'))
  await assert.rejects(parser.parseFile(absent), expectedError('FILE_NOT_FOUND', absent))
  await assert.rejects(parser.parseFile(lock), expectedError('FILE_LOCKED', lock))
  await assert.rejects(parser.parseFile(unreadable), expectedError('FILE_LOCKED', unreadable))
})

test('修改稿损坏时指出出错文件，停止解析并保留原文件', async t => {
  const dir = await fixtureDir(t)
  const baseFilePath = join(dir, '原稿.docx')
  const original = await writeFixture(baseFilePath, documentXml('<w:p/>'))
  const filePath = join(dir, '损坏.docx')
  const damaged = Buffer.from('not a zip')
  await writeFile(filePath, damaged)
  await assert.rejects(new DocxParser().parse({
    baseFilePath,
    versions: [{ filePath, versionId: 'v1', authorLabel: '小王' }],
  }), expectedError('INVALID_DOCX', filePath))
  assert.deepEqual(await readFile(filePath), damaged)
  assert.deepEqual(await readFile(baseFilePath), original)
})

test('拒绝缺少正文文件、缺少正文节点或 XML 破损的文档', async t => {
  const dir = await fixtureDir(t)
  const parser = new DocxParser()
  const invalid = [undefined, '<w:document/>', documentXml('<w:p>'), '<w:document><w:body/><w:body/></w:document>']
  for (const [i, xml] of invalid.entries()) {
    const path = join(dir, `无效-${i}.docx`)
    await writeFixture(path, xml)
    await assert.rejects(parser.parseFile(path), expectedError('INVALID_DOCX', path))
  }
})
