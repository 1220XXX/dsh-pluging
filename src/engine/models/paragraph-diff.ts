import type { Paragraph } from './paragraph.js'

/** 新增时记录插在哪一段之后（文首为 -1），其余操作记录原段序号。 */
export type ParagraphDiff = { readonly baseParagraphIndex: number } & Readonly<
  | { operation: 'unchanged' | 'modify'; before: Paragraph; after: Paragraph }
  | { operation: 'insert'; before: null; after: Paragraph }
  | { operation: 'delete'; before: Paragraph; after: null }
>
