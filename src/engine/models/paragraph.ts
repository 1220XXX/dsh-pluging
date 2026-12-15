/** 两个序号都从 0 开始，仅在当前文件中有效。 */
export interface Paragraph {
  /** 在参与比较的段落清单中的序号。 */
  readonly index: number
  /** 在原文件 w:body 的直接子元素中的位置，包括跳过的表格等元素。 */
  readonly bodyIndex: number
  readonly text: string
}
