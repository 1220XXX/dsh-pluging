import type { AutoMergeItem } from '../../shared/index.js'
import type { AutoMergeResult } from '../models/auto-merge-result.js'
import type { ChangeGroup } from '../models/change-group.js'
import type { VersionDiff } from '../models/version-diff.js'
import { ChangeGrouper } from './change-grouper.js'

/** 接收 DocumentDiffer.diff() 的结果，只有一种改法的位置才能自动合并。 */
export class AutoMerger {
  private readonly grouper = new ChangeGrouper()

  merge(versions: readonly VersionDiff[]): AutoMergeResult {
    const autoMerged: AutoMergeItem[] = []
    const pendingGroups: ChangeGroup[] = []
    let unchangedCount = 0

    for (const group of this.grouper.group(versions)) {
      if (group.proposals.length === 0) {
        unchangedCount++
      } else if (group.proposals.length > 1) {
        pendingGroups.push(group)
      } else {
        const [proposal] = group.proposals
        autoMerged.push({
          changeId: `change-${autoMerged.length + 1}`,
          operation: proposal.operation,
          baseParagraphIndex: group.baseParagraphIndex,
          beforeText: group.baseText,
          afterText: proposal.text,
          sources: proposal.sources,
        })
      }
    }
    return { autoMerged, pendingGroups, unchangedCount }
  }
}
