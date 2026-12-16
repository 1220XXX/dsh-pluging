/** 引擎内部的定位信息。改动文字和候选方案留在 CompareResult 的两份清单里。 */
export interface MergePlan {
  readonly version: 1
  readonly baseFileSha256: string
  /** 按原稿段落序号查找 w:body 中的位置，表格等不参与比较的元素也占位置。 */
  readonly paragraphBodyIndexes: readonly number[]
}
