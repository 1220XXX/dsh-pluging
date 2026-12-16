import { stat } from 'node:fs/promises'
import { basename, extname, resolve } from 'node:path'
import {
  DocGitError, normalizeParagraphText, type ArbitrationDecision,
  type CompareResult, type ConflictItem, type ExportRequest,
} from '../../shared/index.js'
import type { MergePlan } from '../models/merge-plan.js'
import type { Paragraph } from '../models/paragraph.js'
import { DocxReader } from '../parser/docx-reader.js'
import { ParagraphExtractor } from '../parser/paragraph-extractor.js'

function invalidPlan(message: string): never {
  throw new DocGitError('INVALID_MERGE_PLAN', message + '，请重新比较文档。')
}

function invalidDecision(conflictId: string): never {
  throw new DocGitError('UNRESOLVED_CONFLICT', '请检查冲突的选择：' + conflictId, { conflictId })
}

function normalize(value: string | null) {
  return value === null ? null : normalizeParagraphText(value)
}

export class ExportValidator {
  private readonly reader = new DocxReader()
  private readonly extractor = new ParagraphExtractor(true)

  async validate({ compareResult: result, decisions, outputPath }: ExportRequest) {
    if (typeof result?.baseFilePath !== 'string' || !Array.isArray(result.versions)
      || result.versions.some(v => typeof v?.filePath !== 'string')) invalidPlan('比较结果缺少文件路径')
    await this.checkOutput(result, outputPath)
    const base = await this.reader.readBase(result.baseFilePath)
    const plan = result.mergePlan as Partial<MergePlan> | null
    if (plan?.version !== 1 || !Array.isArray(plan.paragraphBodyIndexes)) {
      invalidPlan('合并计划缺失或版本不兼容')
    }
    if (plan.baseFileSha256 !== base.baseFileSha256) {
      invalidPlan('原稿与比较时的文件不一致，请恢复原稿或使用新原稿')
    }

    const document = this.extractor.inspect(base.xml, result.baseFilePath)
    const { paragraphs, elements } = document
    const positions = plan.paragraphBodyIndexes
    if (positions.length !== paragraphs.length || paragraphs.some(p => positions[p.index] !== p.bodyIndex)) {
      invalidPlan('原稿段落位置不匹配')
    }
    this.checkChanges(result, paragraphs)
    const ordered = this.checkDecisions(result.conflicts, decisions)
    const nodes = positions.map(index => elements[index])
    return { original: { ...base, body: document.body, elements, nodes }, decisions: ordered }
  }

  /** 同一路径、大小写别名、软硬链接都不能覆盖。普通同名文件由插件另取新名。 */
  private async checkOutput(result: CompareResult, outputPath: string) {
    const sources = [result.baseFilePath, ...result.versions.map(v => v.filePath)]
    const overwrite = new DocGitError('OUTPUT_OVERWRITE_SOURCE', '不能覆盖输入文件：' + outputPath, { outputPath })
    if (sources.some(path => resolve(path) === resolve(outputPath))) throw overwrite
    if (extname(outputPath).toLowerCase() !== '.docx') {
      throw new DocGitError('INVALID_DOCX', '终稿须为 .docx 文件。', { outputPath })
    }
    if (basename(outputPath).startsWith('~$')) {
      throw new DocGitError('FILE_LOCKED', '不能使用 Word 临时文件。', { outputPath })
    }

    const target = await stat(outputPath, { bigint: true }).catch(error => {
      if (error.code !== 'ENOENT') throw new DocGitError('EXPORT_FAILED', '无法访问输出路径。', { outputPath })
    })
    if (!target) return
    for (const path of sources) {
      const source = await stat(path, { bigint: true }).catch(() => undefined)
      if (source?.dev === target.dev && source.ino === target.ino) throw overwrite
    }
    throw new DocGitError('EXPORT_FAILED', '输出文件已经存在，请选择新文件名。', { outputPath })
  }

  /** 允许原段和段后新增各改一次，防止损坏的任务重复删除或改错段落。 */
  private checkChanges(result: CompareResult, paragraphs: readonly Paragraph[]) {
    if (!Array.isArray(result.autoMerged) || !Array.isArray(result.conflicts)
      || result.summary?.totalBaseParagraphs !== paragraphs.length
      || result.summary.autoMergedCount !== result.autoMerged.length
      || result.summary.conflictCount !== result.conflicts.length) invalidPlan('比较结果不完整')

    const occupied = new Set<string>()
    function check(index: number, insertion: boolean, before: string | null) {
      const key = index + (insertion ? '-after' : '-original')
      if (!Number.isInteger(index) || index < (insertion ? -1 : 0) || index >= paragraphs.length
        || before !== (insertion ? null : paragraphs[index].text) || occupied.has(key)) {
        invalidPlan('改动与原稿位置不匹配')
      }
      occupied.add(key)
    }

    for (const item of result.autoMerged) {
      if (!item || !['insert', 'modify', 'delete'].includes(item.operation)
        || (item.operation === 'delete' ? item.afterText !== null : typeof item.afterText !== 'string')) {
        invalidPlan('自动合并内容无效')
      }
      check(item.baseParagraphIndex, item.operation === 'insert', item.beforeText)
    }
    const ids = new Set<string>()
    const candidateIds = new Set<string>()
    for (const item of result.conflicts) {
      if (!item?.conflictId || ids.has(item.conflictId) || !Array.isArray(item.candidates)
        || !['modify_modify', 'modify_delete', 'insert_insert'].includes(item.kind)) invalidPlan('冲突记录无效')
      ids.add(item.conflictId)
      check(item.baseParagraphIndex, item.kind === 'insert_insert', item.baseText)
      for (const candidate of item.candidates) {
        if (!candidate?.candidateId || candidateIds.has(candidate.candidateId)) invalidPlan('候选方案编号缺失或重复')
        candidateIds.add(candidate.candidateId)
      }
    }
  }

  private checkDecisions(conflicts: readonly ConflictItem[], decisions: readonly ArbitrationDecision[]) {
    if (!Array.isArray(decisions)) invalidDecision('缺少决定清单')
    const byId = new Map<string, ArbitrationDecision>()
    for (const decision of decisions) {
      if (!decision?.conflictId || byId.has(decision.conflictId)) invalidDecision(decision?.conflictId ?? '未知')
      byId.set(decision.conflictId, decision)
    }
    const ordered = conflicts.map(conflict => {
      const id = conflict.conflictId
      const decision = byId.get(id)
      if (!decision || !this.matches(conflict, decision)) invalidDecision(id)
      byId.delete(id)
      return decision
    })
    for (const unknown of byId.keys()) invalidDecision(unknown)
    return ordered
  }

  private matches(conflict: ConflictItem, decision: ArbitrationDecision) {
    const { choice, finalText, selectedCandidateId: id } = decision
    if (finalText !== null && typeof finalText !== 'string') return false
    if (id !== undefined && (typeof id !== 'string' || (choice !== 'take_candidate' && choice !== 'delete'))) return false
    const candidate = id === undefined ? undefined : conflict.candidates.find(c => c?.candidateId === id)
    switch (choice) {
      case 'keep_base': return normalize(finalText) === normalize(conflict.baseText)
      case 'take_candidate':
        return candidate?.operation === (conflict.baseText === null ? 'insert' : 'modify')
          && typeof candidate.text === 'string' && normalize(finalText) === normalize(candidate.text)
      case 'delete':
        return finalText === null && (id === undefined || (candidate?.operation === 'delete' && candidate.text === null))
      case 'accept_ai':
      case 'custom': return typeof finalText === 'string'
      default: return false
    }
  }
}
