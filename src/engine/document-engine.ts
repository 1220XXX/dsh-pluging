import type { CompareRequest, CompareResult, IDocumentEngine } from '../shared/index.js'
import { ConflictDetector } from './conflict/conflict-detector.js'
import { DocumentDiffer } from './diff/document-differ.js'
import { AutoMerger } from './merge/auto-merger.js'
import { DocxParser } from './parser/docx-parser.js'
import { MergePlanBuilder } from './plan/merge-plan-builder.js'

/** F01～F05 的统一比较入口。Word 导出由 F06 实现。 */
export class DocumentEngine implements Pick<IDocumentEngine, 'compare'> {
  private readonly parser = new DocxParser()
  private readonly differ = new DocumentDiffer()
  private readonly merger = new AutoMerger()
  private readonly detector = new ConflictDetector()
  private readonly planBuilder = new MergePlanBuilder()

  async compare(request: CompareRequest): Promise<CompareResult> {
    // 只保留公共接口约定的版本信息，比较和保存使用同一份输入。
    const { baseFilePath } = request
    const versions = request.versions.map(({ versionId, authorLabel, filePath }) => ({
      versionId, authorLabel, filePath,
    }))
    const parsed = await this.parser.parse({ baseFilePath, versions })
    const paragraphs = parsed.base.paragraphs
    const diffs = this.differ.diff(parsed)
    const { autoMerged, pendingGroups, unchangedCount } = this.merger.merge(diffs)
    const conflicts = this.detector.detect(pendingGroups, paragraphs)

    return {
      baseFilePath,
      versions,
      summary: {
        totalBaseParagraphs: paragraphs.length,
        unchangedCount,
        autoMergedCount: autoMerged.length,
        conflictCount: conflicts.length,
      },
      autoMerged,
      conflicts,
      mergePlan: this.planBuilder.build(paragraphs, parsed.baseFileSha256),
    }
  }
}
