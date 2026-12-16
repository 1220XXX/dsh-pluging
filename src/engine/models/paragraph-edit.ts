/** 本次导出的临时清单。新增时序号指向前一段，-1 表示文首。 */
export type ParagraphEdit = { readonly baseParagraphIndex: number } & (
  | { readonly operation: 'insert' | 'modify'; readonly text: string }
  | { readonly operation: 'delete'; readonly text: null }
)
