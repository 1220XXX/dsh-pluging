import { randomUUID } from 'node:crypto'
import { link, open, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type JSZip from 'jszip'
import { DocGitError } from '../../shared/index.js'
import type { ParagraphEdit } from '../models/paragraph-edit.js'
import type { XmlNode } from '../parser/paragraph-extractor.js'
import { appendContent, changeParagraph, fragment, inspectParagraph, newParagraph, span } from './paragraph-xml.js'

interface OriginalDocument {
  data: Buffer
  archive: JSZip
  xml: string
  body: XmlNode
  elements: XmlNode[]
  nodes: XmlNode[]
}

export class DocxWriter {
  async write(original: OriginalDocument, edits: readonly ParagraphEdit[], outputPath: string) {
    const warnings: string[] = []
    try {
      let bytes = original.data
      if (edits.length) {
        const xml = this.editBody(original, edits, warnings)
        original.archive.file('word/document.xml', xml)
        bytes = await original.archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
      }
      await this.saveNew(outputPath, bytes)
      return warnings
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new DocGitError('EXPORT_FAILED', '无法保存 Word 终稿：' + outputPath, { outputPath, reason })
    }
  }

  private editBody(original: OriginalDocument, edits: readonly ParagraphEdit[], warnings: string[]) {
    const { xml, body, nodes, elements } = original
    const cache = new Map<number, ReturnType<typeof inspectParagraph>>()
    function paragraph(index: number) {
      if (!nodes[index]) return undefined
      if (!cache.has(index)) cache.set(index, inspectParagraph(xml, nodes[index]))
      return cache.get(index)
    }
    function adjacent(index: number) {
      for (const position of [index, index + 1, index - 1]) {
        const info = paragraph(position)
        if (info?.bodyStyle) return info
      }
    }

    // 从右向左收集未修改的原始片段与替换内容，最后只拼接一次，所有位置都指向原稿。
    let cursor = xml.length
    const pieces: string[] = []
    function replace(start: number, end: number, value: string) {
      if (end > cursor || start > end) throw new Error('段落修改位置重叠')
      pieces.push(xml.slice(end, cursor), value)
      cursor = start
    }

    for (const edit of edits) {
      const index = edit.baseParagraphIndex
      const lines = edit.text?.split('\n') ?? []
      if (edit.operation === 'insert') {
        const style = adjacent(index)
        const inserted = lines.map(line => newParagraph(line, style)).join('')
        if (index === -1 && !elements.length) {
          const { start, end } = span(body)
          replace(start, end, appendContent(fragment(xml, body), 'w:body', inserted))
        } else {
          const pos = index === -1 ? span(elements[0]).start : span(nodes[index]).end
          replace(pos, pos, inserted)
        }
        continue
      }

      const info = paragraph(index)!
      const { start, end } = span(info.node)
      const first = changeParagraph(xml, info, lines[0] ?? null)
      const style = lines.length > 1 ? adjacent(index) : undefined
      const extra = lines.slice(1).map(line => newParagraph(line, style)).join('')
      replace(start, end, first + extra)
      if (edit.operation === 'modify' && info.mixed) {
        warnings.push(`原稿第 ${index + 1} 段包含多种文字样式，改写后请检查局部加粗、颜色等格式。`)
      }
      if (edit.operation === 'delete' && info.protectedContent) {
        warnings.push(`原稿第 ${index + 1} 段的文字已删除，保留了其中的图片、公式或分节设置。`)
      }
    }
    pieces.push(xml.slice(0, cursor))
    return pieces.reverse().join('')
  }

  /** 完整写入同目录临时文件后，再以新名称发布。即使同名文件刚刚出现也不会覆盖。 */
  private async saveNew(path: string, bytes: Buffer) {
    const temp = join(dirname(path), '.docgit-' + randomUUID() + '.tmp')
    const file = await open(temp, 'wx', 0o600)
    try {
      try {
        await file.writeFile(bytes)
      } finally {
        await file.close()
      }
      await link(temp, path)
    } finally {
      await unlink(temp)
    }
  }
}
