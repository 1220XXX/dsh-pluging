import type { CompareRequest, CompareResult, ExportRequest, ExportResult, IDocumentEngine } from '../shared/index.js'
import { ConflictDetector } from './conflict/conflict-detector.js'
import { DocumentDiffer } from './diff/document-differ.js'
import { DocxWriter } from './export/docx-writer.js'
import { EditPlanner } from './export/edit-planner.js'
import { ExportValidator } from './export/export-validator.js'
import { AutoMerger } from './merge/auto-merger.js'
import { DocxParser } from './parser/docx-parser.js'
import { MergePlanBuilder } from './plan/merge-plan-builder.js'

/** 比较与导出独立运行，任务重启后只需提供保存的结果和最新决定。 */
export class DocumentEngine implements IDocumentEngine {
  private readonly parser = new DocxParser()
  private readonly differ = new DocumentDiffer()
  private readonly merger = new AutoMerger()
  private readonly detector = new ConflictDetector()
  private readonly planBuilder = new MergePlanBuilder()
  private readonly validator = new ExportValidator()
  private readonly planner = new EditPlanner()
  private readonly writer = new DocxWriter()

  async exportMerged(request: ExportRequest): Promise<ExportResult> {
    const { compareResult, outputPath } = request
    const { original, decisions } = await this.validator.validate(request)
    const { edits, stats } = this.planner.plan(compareResult, decisions)
    const warnings = await this.writer.write(original, edits, outputPath)
    return { outputDocxPath: outputPath, stats, warnings }
  }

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
