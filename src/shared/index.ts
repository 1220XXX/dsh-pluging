/**
 * DocGit 公共契约与基础工具统一导出入口
 */

export type {
  AiConflictSuggestion,
  ArbitrationChoice,
  ArbitrationDecision,
  AutoMergeItem,
  ChangeSource,
  CompareRequest,
  CompareResult,
  CompareSummary,
  ConflictCandidate,
  ConflictItem,
  ConflictKind,
  ExportRequest,
  ExportResult,
  ExportStats,
  IDocumentEngine,
  VersionInput,
} from './types.js'

export { DocGitError, isDocGitError } from './errors.js'
export type { DocGitErrorCode } from './errors.js'

/**
 * 统一跨平台换行符：将 CRLF (\r\n) 与 CR (\r) 归一化为 LF (\n)。
 * 多段插入与手动编辑文本在持久化、预览和导出前均按此规则处理。
 */
export function normalizeParagraphText(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}
