import { DocGitError, normalizeParagraphText, type ChangeSource } from '../../shared/index.js'
import type { ChangeGroup, ChangeProposal } from '../models/change-group.js'
import type { VersionDiff } from '../models/version-diff.js'

// 同一位置按完整文字归集来源。null 专指删除，空字符串是一个空段。
type SourcesByText = Map<string | null, ChangeSource[]>
type ChangesByIndex = Map<number, SourcesByText>

export class ChangeGrouper {
  /** 按原稿顺序依次给出文首新增、原段本身、该段之后的新增。 */
  *group(versions: readonly VersionDiff[]): Generator<ChangeGroup> {
    if (versions.length === 0) {
      throw new DocGitError('INSUFFICIENT_VERSIONS', '请至少提供一份修改稿。')
    }

    const paragraphs: ChangesByIndex = new Map()
    const insertions: ChangesByIndex = new Map()
    for (const { versionId, authorLabel, diffs } of versions) {
      const source = { versionId, authorLabel }
      for (let i = 0; i < diffs.length; i++) {
        const diff = diffs[i]
        const index = diff.baseParagraphIndex
        if (diff.operation === 'unchanged') continue
        if (diff.operation !== 'insert') {
          const text = diff.after === null ? null : normalizeParagraphText(diff.after.text)
          this.record(paragraphs, index, text, source)
          continue
        }

        // 先收齐这份修改稿在同一处新增的所有段落，再和其他版本整组比较。
        const lines = [normalizeParagraphText(diff.after.text)]
        while (i + 1 < diffs.length) {
          const next = diffs[i + 1]
          if (next.operation !== 'insert' || next.baseParagraphIndex !== index) break
          lines.push(normalizeParagraphText(next.after.text))
          i++
        }
        this.record(insertions, index, lines.join('\n'), source)
      }
    }

    // F02 的每份清单都按顺序包含全部原段，取第一份即可，不重复统计未修改段落。
    const leading = insertions.get(-1)
    if (leading) yield this.makeGroup(-1, null, leading)
    for (const { before, baseParagraphIndex } of versions[0].diffs) {
      if (before === null) continue
      yield this.makeGroup(baseParagraphIndex, before.text, paragraphs.get(baseParagraphIndex))
      const added = insertions.get(baseParagraphIndex)
      if (added) yield this.makeGroup(baseParagraphIndex, null, added)
    }
  }

  private record(changes: ChangesByIndex, index: number, text: string | null, source: ChangeSource) {
    let byText = changes.get(index)
    if (!byText) {
      byText = new Map()
      changes.set(index, byText)
    }
    const sources = byText.get(text)
    if (sources) sources.push(source)
    else byText.set(text, [source])
  }

  private makeGroup(baseParagraphIndex: number, baseText: string | null, byText?: SourcesByText): ChangeGroup {
    const proposals: ChangeProposal[] = []
    for (const [text, sources] of byText ?? []) {
      if (text === null) proposals.push({ operation: 'delete', text, sources })
      else proposals.push({ operation: baseText === null ? 'insert' : 'modify', text, sources })
    }
    return { baseParagraphIndex, positionType: baseText === null ? 'insertion' : 'paragraph', baseText, proposals }
  }
}
