import type { ConflictItem } from '../../shared/index.js'
import type { ChangeGroup } from '../models/change-group.js'
import type { Paragraph } from '../models/paragraph.js'

/** 每份原稿只扫描一次，多个冲突共用同一份原文。 */
export class ContextExtractor {
  private readonly texts: string[] = []
  // countBefore[i] 表示原稿前 i 段中有文字的段落数，文首为 0。
  private readonly countBefore: number[] = [0]

  constructor(paragraphs: readonly Paragraph[]) {
    for (const { text } of paragraphs) {
      if (text.trim().length > 0) this.texts.push(text)
      this.countBefore.push(this.texts.length)
    }
  }

  extract(
    { baseParagraphIndex, positionType }: Pick<ChangeGroup, 'baseParagraphIndex' | 'positionType'>,
  ): Pick<ConflictItem, 'contextBefore' | 'contextAfter'> {
    // 段后新增时，原段也算前文。改写或删除时，原段在冲突记录中单独显示。
    const afterStart = this.countBefore[baseParagraphIndex + 1]
    const beforeEnd = positionType === 'insertion' ? afterStart : this.countBefore[baseParagraphIndex]
    return {
      contextBefore: this.texts.slice(Math.max(0, beforeEnd - 2), beforeEnd),
      contextAfter: this.texts.slice(afterStart, afterStart + 2),
    }
  }
}
