/**
 * DocGit 公共数据结构与模块契约（v1.0）
 *
 * 对应文档：docs/public/接口说明.md
 * 修改本文件前须由 sqa 与 xht 共同确认。
 */

/** 修改来源（单个版本与对应作者标签） */
export interface ChangeSource {
  readonly versionId: string
  readonly authorLabel: string
}

/** 单个参与合并的修改版文件 */
export interface VersionInput {
  /** 任务内唯一版本标识，如 "v1"、"v2" */
  readonly versionId: string
  /** 面向用户展示的修改来源标签，如 "张三"、"李四" */
  readonly authorLabel: string
  /** 修改版 .docx 的绝对路径 */
  readonly filePath: string
}

/** 比较请求 */
export interface CompareRequest {
  /** 原始初稿 .docx 的绝对路径 */
  readonly baseFilePath: string
  /** 至少 1 份修改版 */
  readonly versions: readonly VersionInput[]
}

/** 可自动合并的兼容修改项 */
export interface AutoMergeItem {
  readonly changeId: string
  readonly operation: 'insert' | 'modify' | 'delete'
  /** 原稿参考段落序号；文首新增为 -1 */
  readonly baseParagraphIndex: number
  /** 提出相同改动的全部来源（至少 1 项） */
  readonly sources: readonly ChangeSource[]
  readonly beforeText: string | null
  readonly afterText: string | null
}

/** 结构性冲突类型 */
export type ConflictKind =
  | 'modify_modify'
  | 'modify_delete'
  | 'insert_insert'

/** 冲突项中的聚合候选方案（相同改法合并展示，保留全部来源） */
export interface ConflictCandidate {
  readonly candidateId: string
  readonly operation: 'modify' | 'delete' | 'insert'
  /** operation 为 'delete' 时为 null；多段插入用 '\n' 分隔 */
  readonly text: string | null
  readonly sources: readonly ChangeSource[]
}

/** 需要人工 / AI 仲裁的单条冲突 */
export interface ConflictItem {
  readonly conflictId: string
  readonly kind: ConflictKind
  /** 原稿段落序号（insert_insert 为锚定插入位置，文首为 -1） */
  readonly baseParagraphIndex: number
  /** 原稿段落文本（insert_insert 时为 null） */
  readonly baseText: string | null
  /** 冲突位置前 1~2 段原稿正文 */
  readonly contextBefore: readonly string[]
  /** 冲突位置后 1~2 段原稿正文 */
  readonly contextAfter: readonly string[]
  readonly candidates: readonly ConflictCandidate[]
}

/** 比较结果统计摘要 */
export interface CompareSummary {
  readonly totalBaseParagraphs: number
  readonly unchangedCount: number
  readonly autoMergedCount: number
  readonly conflictCount: number
}

/** 引擎返回的完整比较结果（要求纯 JSON 可序列化，以便持久化恢复） */
export interface CompareResult {
  readonly baseFilePath: string
  readonly versions: readonly VersionInput[]
  readonly summary: CompareSummary
  readonly autoMerged: readonly AutoMergeItem[]
  readonly conflicts: readonly ConflictItem[]
  /** 引擎私有、可 JSON 序列化的合并执行计划，由插件原样持久化并在导出时回传 */
  readonly mergePlan: unknown
}

/** AI 语义冲突分析建议（插件层持久化，引擎导出时不消费） */
export interface AiConflictSuggestion {
  readonly conflictId: string
  readonly category: 'complementary' | 'contradictory' | 'wording'
  readonly analysis: string
  /** 事实/数值强矛盾时可为 null，提醒人工拍板 */
  readonly suggestedText: string | null
  readonly recommendation: string
}

/** 用户仲裁选择类型 */
export type ArbitrationChoice =
  | 'keep_base'
  | 'take_candidate'
  | 'accept_ai'
  | 'delete'
  | 'custom'

/** 用户对单条冲突的最终裁决 */
export interface ArbitrationDecision {
  readonly conflictId: string
  readonly choice: ArbitrationChoice
  /** choice === 'take_candidate' 时必填；choice === 'delete' 时可选 */
  readonly selectedCandidateId?: string
  /** 最终写入 Word 的文本（已归一化为 '\n'）；null 表示删除整段，"" 表示保留空段 */
  readonly finalText: string | null
  readonly note?: string
}

/** 导出请求 */
export interface ExportRequest {
  readonly compareResult: CompareResult
  readonly decisions: readonly ArbitrationDecision[]
  /** 最终合并版 .docx 的输出绝对路径 */
  readonly outputPath: string
}

/** 导出统计 */
export interface ExportStats {
  readonly unchanged: number
  readonly autoMerged: number
  readonly resolvedConflicts: number
  readonly deleted: number
}

/** 导出结果 */
export interface ExportResult {
  readonly outputDocxPath: string
  /** 变更溯源 Markdown 报告路径（由插件层补充写入） */
  readonly reportMarkdownPath?: string
  readonly stats: ExportStats
  /** 非致命提示（如局部行内格式降级说明） */
  readonly warnings: readonly string[]
}

/** Word 文档处理引擎抽象接口（src/engine 实现，src/plugin 消费） */
export interface IDocumentEngine {
  compare(request: CompareRequest): Promise<CompareResult>
  exportMerged(request: ExportRequest): Promise<ExportResult>
}
