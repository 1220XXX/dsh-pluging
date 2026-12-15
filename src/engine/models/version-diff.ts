import type { ChangeSource } from '../../shared/index.js'
import type { ParagraphDiff } from './paragraph-diff.js'

/** 一份修改稿对应一份清单，未改动的段落也按原顺序保留。 */
export interface VersionDiff extends ChangeSource {
  readonly diffs: readonly ParagraphDiff[]
}
