import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import JSZip from 'jszip'

export const wang = { versionId: 'v1', authorLabel: '小王' }
export const li = { versionId: 'v2', authorLabel: '小李' }
const authors = [wang, li, { versionId: 'v3', authorLabel: '小张' }]
export const table = '<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>'
export const image = '<w:p><w:r><w:drawing/></w:r></w:p>'

export function paragraphs(...texts: string[]) {
  return texts.map(text => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')
}

export const project = [
  paragraphs('项目计划', '预计六月交付。', '') + table + paragraphs('提交验收报告'),
  paragraphs('项目计划', '负责人是小王。', '预计七月交付。', '') + table,
  paragraphs('项目计划', '负责人是小王。', '预计八月交付。', '') + table + paragraphs('提交验收报告'),
] as const

export async function files(t: TestContext, base: string, ...edits: (string | null)[]) {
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
    const math = 'http://schemas.openxmlformats.org/officeDocument/2006/math'
    zip.file('word/document.xml', `<w:document xmlns:w="${ns}" xmlns:m="${math}"><w:body>${body}</w:body></w:document>`)
    // 正文完全相同的文件也可以有不同的页眉，文件指纹应能区分它们。
    zip.file('word/header1.xml', `<w:hdr xmlns:w="${ns}">${paragraphs(name)}</w:hdr>`)
    zip.file('word/footer1.xml', `<w:ftr xmlns:w="${ns}">${paragraphs('页脚')}</w:ftr>`)
    zip.file('word/media/example.png', Buffer.from([137, 80, 78, 71]))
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
