import type { Paragraph } from '../models/paragraph.js'
import type { ParagraphDiff } from '../models/paragraph-diff.js'
import type { ParsedDocument } from '../models/parsed-document.js'
import type { VersionDiff } from '../models/version-diff.js'
import { ParagraphAligner } from './paragraph-aligner.js'

/** 接收 DocxParser.parse() 的结果，逐份和同一份原稿比较。 */
export class DocumentDiffer {
  private readonly aligner = new ParagraphAligner()

  diff(input: { base: ParsedDocument; versions: readonly ParsedDocument[] }): VersionDiff[] {
    return input.versions.map(({ versionId, authorLabel, paragraphs }) => {
      if (versionId === null || authorLabel === null) {
        throw new TypeError('修改稿必须带有版本编号和作者名称。')
      }
      return { versionId, authorLabel, diffs: this.diffParagraphs(input.base.paragraphs, paragraphs) }
    })
  }

  private diffParagraphs(base: readonly Paragraph[], version: readonly Paragraph[]): ParagraphDiff[] {
    const diffs: ParagraphDiff[] = []
    let i = 0
    let j = 0

    const appendUnpaired = (baseEnd: number, versionEnd: number) => {
      while (i < baseEnd) {
        const before = base[i++]
        diffs.push({ operation: 'delete', baseParagraphIndex: before.index, before, after: null })
      }
      // 同一处的连续新增共享原稿位置，序号不受前面的增删影响。
      const baseParagraphIndex = base[i - 1]?.index ?? -1
      while (j < versionEnd) {
        diffs.push({ operation: 'insert', baseParagraphIndex, before: null, after: version[j++] })
      }
    }

    for (const { before, after } of this.aligner.align(base, version)) {
      appendUnpaired(before.index, after.index)
      diffs.push({
        operation: before.text === after.text ? 'unchanged' : 'modify',
        baseParagraphIndex: before.index,
        before,
        after,
      })
      i = before.index + 1
      j = after.index + 1
    }
    appendUnpaired(base.length, version.length)
    return diffs
  }
}
