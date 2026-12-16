import type { ConflictItem, ConflictKind } from '../../shared/index.js'
import type { ChangeGroup } from '../models/change-group.js'
import type { Paragraph } from '../models/paragraph.js'
import { ContextExtractor } from './context-extractor.js'

/** 每个待处理分组生成一条冲突，沿用 F03 的原稿顺序和候选方案顺序。 */
export class ConflictDetector {
  detect(pendingGroups: readonly ChangeGroup[], baseParagraphs: readonly Paragraph[]): ConflictItem[] {
    if (pendingGroups.length === 0) return []
    const context = new ContextExtractor(baseParagraphs)

    return pendingGroups.map((group, index) => {
      const conflictNumber = index + 1
      return {
        conflictId: `conflict-${conflictNumber}`,
        kind: this.classify(group),
        baseParagraphIndex: group.baseParagraphIndex,
        baseText: group.baseText,
        ...context.extract(group),
        candidates: group.proposals.map((proposal, i) => ({
          candidateId: `candidate-${conflictNumber}-${i + 1}`,
          ...proposal,
        })),
      }
    })
  }

  private classify(group: ChangeGroup): ConflictKind {
    if (group.positionType === 'insertion') return 'insert_insert'
    // 同一组中即使有多种改写，只要还包含删除，就按删改冲突处理。
    return group.proposals.some(p => p.operation === 'delete') ? 'modify_delete' : 'modify_modify'
  }
}
