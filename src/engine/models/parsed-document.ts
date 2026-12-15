import type { Paragraph } from './paragraph.js'

export interface ParsedDocument {
  readonly filePath: string
  /** 原稿没有版本编号和作者标签。 */
  readonly versionId: string | null
  readonly authorLabel: string | null
  readonly paragraphs: readonly Paragraph[]
}
