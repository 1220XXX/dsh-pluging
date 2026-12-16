import type { ChangeSource } from '../../shared/index.js'

/** 相同改法只列一次，所有提出该改法的版本都保留在 sources 中。 */
export type ChangeProposal = { readonly sources: readonly ChangeSource[] } & Readonly<
  | { operation: 'modify' | 'insert'; text: string }
  | { operation: 'delete'; text: null }
>

/** 同一原稿序号可以同时有原段改动和段后新增，二者独立判断。 */
export interface ChangeGroup {
  readonly baseParagraphIndex: number
  readonly positionType: 'paragraph' | 'insertion'
  readonly baseText: string | null
  readonly proposals: readonly ChangeProposal[]
}
