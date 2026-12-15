import { writeFile } from 'node:fs/promises'
import { join, parse } from 'node:path'
import {
  DocGitError, normalizeParagraphText,
  type ArbitrationChoice, type ChangeSource, type ExportResult,
} from '../shared/index.js'
import type { MergeJobRecord } from './job-manager.js'

const choices: Record<ArbitrationChoice, string> = {
  keep_base: '保留原稿', take_candidate: '采纳候选', accept_ai: '采纳 AI 建议',
  delete: '删除', custom: '手动编辑',
}
const operations = { insert: '插入', modify: '改写', delete: '删除' }

export function reportPathFor(docxPath: string): string {
  const { dir, name } = parse(docxPath)
  return join(dir, `${name}.report.md`)
}

function inline(value: string): string {
  return normalizeParagraphText(value).replace(/\n/g, ' ').replace(/([\\`*\[\]<>])/g, '\\$1')
}

function sources(items: readonly ChangeSource[]): string {
  return items.map(s => `${inline(s.authorLabel)}（${inline(s.versionId)}）`).join('、')
}

// 文档正文独占缩进代码块，保留段落边界并避免把正文解析成 Markdown。
function paragraphs(text: string | null, absent = '（删除整段）'): string {
  if (text === null) return absent
  return '\n\n' + normalizeParagraphText(text).split('\n').map(p => '    ' + (p || '（空白段落）')).join('\n') + '\n'
}

export class MergeReportWriter {
  render(job: MergeJobRecord, result: ExportResult): string {
    const { baseFilePath, versions, autoMerged, conflicts } = job.compareResult
    const { stats, warnings } = result
    const lines = [
      '# DocGit 变更溯源报告', '',
      `- 任务编号：${inline(job.jobId)}`,
      `- 原稿：${inline(baseFilePath)}`,
      ...versions.map(v => `- 修改版 ${sources([v])}：${inline(v.filePath)}`),
      `- 终稿：${inline(result.outputDocxPath)}`, '',
      '## 合并统计', '',
      `未修改 ${stats.unchanged} 段，自动合并 ${stats.autoMerged} 项，已裁决 ${stats.resolvedConflicts} 条，删除 ${stats.deleted} 段。`,
      '', ...warnings.map(w => `> 告警：${inline(w)}`),
      '', '## 兼容自动合并', '',
    ]
    if (!autoMerged.length) lines.push('无兼容修改。', '')
    for (const item of autoMerged) {
      const location = item.baseParagraphIndex === -1 ? '文首' : `原稿第 ${item.baseParagraphIndex + 1} 段`
      lines.push(
        `### ${location} · ${operations[item.operation]}（${inline(item.changeId)}）`, '',
        `来源：${sources(item.sources)}`, '',
        `变更前：${paragraphs(item.beforeText, '（无原文）')}`, '',
        `变更后：${paragraphs(item.afterText)}`, '',
      )
    }
    lines.push('## 冲突与人工裁决', '')
    if (!conflicts.length) lines.push('无冲突，已直接导出。', '')
    for (const conflict of conflicts) {
      const { conflictId, kind, baseText, candidates, baseParagraphIndex } = conflict
      const suggestion = job.aiSuggestions[conflictId]
      const decision = job.decisions[conflictId]
      if (!decision) throw new DocGitError('UNRESOLVED_CONFLICT', `缺少裁决：${conflictId}`)
      const location = baseParagraphIndex === -1 ? '文首' : `原稿第 ${baseParagraphIndex + 1} 段`
      lines.push(`### ${location} · ${kind}（${inline(conflictId)}）`, '', `原文：${paragraphs(baseText, '（无原文）')}`, '')
      for (const c of candidates) {
        lines.push(`候选 ${inline(c.candidateId)} · ${sources(c.sources)} · ${operations[c.operation]}：${paragraphs(c.text)}`, '')
      }
      if (suggestion) {
        lines.push(
          `AI 分析（${suggestion.category}）：${inline(suggestion.analysis)}`, '',
          `AI 建议：${paragraphs(suggestion.suggestedText, '（未提供建议文本，需人工决定）')}`, '',
          `建议理由：${inline(suggestion.recommendation)}`, '',
        )
      } else {
        lines.push('无 AI 建议。', '')
      }
      const selected = candidates.find(c => c.candidateId === decision.selectedCandidateId)
      if (decision.choice === 'accept_ai' && suggestion && suggestion.suggestedText !== decision.finalText) {
        lines.push('AI 建议已更新，最终内容保留用户采纳时的文本。', '')
      }
      lines.push(`最终裁决：${choices[decision.choice]}（${decision.choice}）`, '')
      if (selected) lines.push(`采纳候选：${inline(selected.candidateId)} · ${sources(selected.sources)}`, '')
      if (decision.note) lines.push(`裁决理由：${inline(decision.note)}`, '')
      lines.push(`最终内容：${paragraphs(decision.finalText, baseText === null ? '（不插入）' : '（删除整段）')}`, '')
    }
    return lines.join('\n')
  }

  async write(job: MergeJobRecord, result: ExportResult): Promise<string> {
    const path = reportPathFor(result.outputDocxPath)
    const markdown = this.render(job, result)
    try {
      await writeFile(path, markdown, { flag: 'wx' })
      return path
    } catch (error) {
      throw new DocGitError('EXPORT_FAILED', `无法写入溯源报告：${path}`, { cause: String(error) })
    }
  }
}
