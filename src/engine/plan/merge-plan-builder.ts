import type { MergePlan } from '../models/merge-plan.js'
import type { Paragraph } from '../models/paragraph.js'

export class MergePlanBuilder {
  build(baseParagraphs: readonly Paragraph[], baseFileSha256: string): MergePlan {
    return {
      version: 1,
      baseFileSha256,
      paragraphBodyIndexes: baseParagraphs.map(paragraph => paragraph.bodyIndex),
    }
  }
}
