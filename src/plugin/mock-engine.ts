import { constants, copyFile } from 'node:fs/promises'
import {
  DocGitError, type AutoMergeItem, type ChangeSource, type CompareRequest, type CompareResult,
  type ConflictItem, type ExportRequest, type ExportResult, type IDocumentEngine,
} from '../shared/index.js'
import { checkInputs, checkOutput } from './file-scanner.js'
import { validatedDecisions } from './job-manager.js'

const planVersion = 'docgit-mock-v1'

/** 仅供插件联调。单份修改版演示无冲突流程，两份及以上演示人工仲裁。 */
export class MockDocumentEngine implements IDocumentEngine {
  async compare(request: CompareRequest): Promise<CompareResult> {
    await checkInputs(request)
    const sources: ChangeSource[] = request.versions.map(({ versionId, authorLabel }) => ({ versionId, authorLabel }))
    const autoMerged: AutoMergeItem[] = [
      {
        changeId: 'title', operation: 'modify', baseParagraphIndex: 0, sources,
        beforeText: '项目计划', afterText: '年度项目计划',
      },
      {
        changeId: 'schedule', operation: 'insert', baseParagraphIndex: 4, sources: [sources[0]],
        beforeText: null, afterText: '六月完成初验。\n七月提交验收报告。',
      },
    ]
    const budget = '项目预算为4万元。'
    const meeting = '每周召开一次项目例会。'
    const conflicts: ConflictItem[] = sources.length < 2 ? [] : [
      {
        conflictId: 'budget', kind: 'modify_modify', baseParagraphIndex: 2, baseText: budget,
        contextBefore: ['项目经费由学院拨付。'], contextAfter: [meeting],
        candidates: [
          { candidateId: 'budget-5', operation: 'modify', text: '项目预算为5万元。', sources: [sources[0]] },
          { candidateId: 'budget-3', operation: 'modify', text: '项目预算为3万元。', sources: sources.slice(1) },
        ],
      },
      {
        conflictId: 'meeting', kind: 'modify_delete', baseParagraphIndex: 3, baseText: meeting,
        contextBefore: [budget], contextAfter: ['项目分阶段验收。'],
        candidates: [
          { candidateId: 'meeting-delete', operation: 'delete', text: null, sources: [sources[0]] },
          { candidateId: 'meeting-edit', operation: 'modify', text: '每两周召开一次项目例会。', sources: sources.slice(1) },
        ],
      },
    ]
    return {
      baseFilePath: request.baseFilePath, versions: request.versions,
      summary: {
        totalBaseParagraphs: 5, unchangedCount: 4 - conflicts.length,
        autoMergedCount: autoMerged.length, conflictCount: conflicts.length,
      },
      autoMerged, conflicts, mergePlan: { version: planVersion },
    }
  }

  async exportMerged({ compareResult, decisions, outputPath }: ExportRequest): Promise<ExportResult> {
    const { mergePlan, conflicts, autoMerged, summary } = compareResult
    if (!mergePlan || typeof mergePlan !== 'object' || !('version' in mergePlan) || mergePlan.version !== planVersion) {
      throw new DocGitError('INVALID_MERGE_PLAN', '无法识别 Mock 合并计划')
    }
    const resolved = validatedDecisions(conflicts, decisions)
    await checkOutput(compareResult, outputPath)
    await checkInputs(compareResult)
    try {
      await copyFile(compareResult.baseFilePath, outputPath, constants.COPYFILE_EXCL)
    } catch (error) {
      throw new DocGitError('EXPORT_FAILED', `无法写入模拟终稿：${outputPath}`, { cause: String(error) })
    }
    return {
      outputDocxPath: outputPath,
      stats: {
        unchanged: summary.unchangedCount, autoMerged: autoMerged.length, resolvedConflicts: resolved.length,
        deleted: autoMerged.filter(item => item.operation === 'delete').length
          + resolved.filter((d, i) => d.finalText === null && conflicts[i].baseText !== null).length,
      },
      warnings: ['Mock 引擎仅复制原稿，模拟变更与裁决见溯源报告，未实际修改 Word 正文。'],
    }
  }
}
