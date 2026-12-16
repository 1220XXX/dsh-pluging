import {
  normalizeParagraphText, type ArbitrationDecision, type CompareResult, type ExportStats,
} from '../../shared/index.js'
import type { ParagraphEdit } from '../models/paragraph-edit.js'

export class EditPlanner {
  /** 决定已经过校验并按冲突顺序排列。每次导出独立生成，不修改保存的比较结果。 */
  plan(result: CompareResult, decisions: readonly ArbitrationDecision[]) {
    const edits: ParagraphEdit[] = []
    let unchanged = result.summary.totalBaseParagraphs
    let deleted = 0

    function add(baseParagraphIndex: number, before: string | null, after: string | null) {
      const text = after === null ? null : normalizeParagraphText(after)
      if (before === null) {
        // 取消新增不能删掉前面的原段。
        if (text !== null) edits.push({ operation: 'insert', baseParagraphIndex, text })
      } else if (text !== before) {
        unchanged--
        if (text === null) {
          deleted++
          edits.push({ operation: 'delete', baseParagraphIndex, text })
        } else {
          edits.push({ operation: 'modify', baseParagraphIndex, text })
        }
      }
    }

    for (const item of result.autoMerged) add(item.baseParagraphIndex, item.beforeText, item.afterText)
    const autoMerged = edits.length
    for (const [i, conflict] of result.conflicts.entries()) {
      if (decisions[i].choice === 'keep_base') continue
      add(conflict.baseParagraphIndex, conflict.baseText, decisions[i].finalText)
    }

    // 原段和段后新增共享序号。先插入，再删除或替换原段。
    edits.sort((a, b) => b.baseParagraphIndex - a.baseParagraphIndex
      || Number(b.operation === 'insert') - Number(a.operation === 'insert'))
    const stats: ExportStats = { unchanged, autoMerged, resolvedConflicts: decisions.length, deleted }
    return { edits, stats }
  }
}
