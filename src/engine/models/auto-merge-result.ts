import type { AutoMergeItem } from '../../shared/index.js'
import type { ChangeGroup } from './change-group.js'

/** F03 的内部结果。待处理的分组交给 F04，原文和上下文仍从 F01 获取。 */
export interface AutoMergeResult {
  readonly autoMerged: readonly AutoMergeItem[]
  readonly pendingGroups: readonly ChangeGroup[]
  readonly unchangedCount: number
}
