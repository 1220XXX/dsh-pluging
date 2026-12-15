import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, parse, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  DocGitError, normalizeParagraphText,
  type AiConflictSuggestion, type ArbitrationDecision, type CompareResult,
  type ConflictItem, type ExportResult, type IDocumentEngine, type VersionInput,
} from '../shared/index.js'
import { checkInputs, checkOutput } from './file-scanner.js'
import { MergeReportWriter, reportPathFor } from './report-writer.js'

export interface CreateJobRequest {
  readonly baseFilePath: string
  readonly versions: readonly (Omit<VersionInput, 'versionId'> & { versionId?: string })[]
  readonly outputPath?: string
}

export interface MergeJobRecord {
  readonly jobId: string
  readonly createdAt: string
  readonly updatedAt: string
  status: 'compared' | 'analyzed' | 'arbitrating' | 'exported'
  readonly defaultOutputPath: string
  readonly compareResult: CompareResult
  aiSuggestions: Record<string, AiConflictSuggestion>
  decisions: Record<string, ArbitrationDecision>
  exportResult?: ExportResult
}

function unresolved(conflictId: string): DocGitError {
  return new DocGitError('UNRESOLVED_CONFLICT', `冲突缺少有效裁决：${conflictId}`, { conflictId })
}

function normalizeText(text: string | null): string | null {
  return text === null ? null : normalizeParagraphText(text)
}

function validateDecision(conflict: ConflictItem, decision: ArbitrationDecision): ArbitrationDecision {
  const { choice, selectedCandidateId, finalText, conflictId } = decision
  if (finalText !== null && typeof finalText !== 'string') throw unresolved(conflictId)
  if (selectedCandidateId !== undefined && choice !== 'take_candidate' && choice !== 'delete') {
    throw unresolved(conflictId)
  }
  const text = normalizeText(finalText)
  const candidate = conflict.candidates.find(c => c.candidateId === selectedCandidateId)
  switch (choice) {
    case 'take_candidate':
      if (!candidate || candidate.operation === 'delete' || text !== normalizeText(candidate.text)) {
        throw unresolved(conflictId)
      }
      break
    case 'delete':
      if (text !== null || (selectedCandidateId !== undefined && candidate?.operation !== 'delete')) {
        throw unresolved(conflictId)
      }
      break
    case 'keep_base':
      if (text !== normalizeText(conflict.baseText)) throw unresolved(conflictId)
      break
    case 'accept_ai':
    case 'custom':
      if (text === null) throw unresolved(conflictId)
      break
    default:
      throw unresolved(conflictId)
  }
  // 可选字段缺省时直接省略，使返回的草稿与 JSON 重新读取的结果一致。
  return {
    conflictId, choice, finalText: text,
    ...(selectedCandidateId === undefined ? {} : { selectedCandidateId }),
    ...(decision.note === undefined ? {} : { note: decision.note }),
  }
}

// 按原文顺序回传，不能用决定总数代替逐条匹配。
export function validatedDecisions(
  conflicts: readonly ConflictItem[], decisions: readonly ArbitrationDecision[],
): ArbitrationDecision[] {
  const byId = new Map(decisions.map(d => [d.conflictId, d]))
  const ordered = conflicts.map(conflict => {
    const decision = byId.get(conflict.conflictId)
    if (!decision) throw unresolved(conflict.conflictId)
    return validateDecision(conflict, decision)
  })
  if (decisions.length !== ordered.length) {
    throw new DocGitError('UNRESOLVED_CONFLICT', '存在重复或未知的冲突裁决')
  }
  return ordered
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function availableOutput(path: string): Promise<string> {
  const { dir, name, ext } = parse(path)
  await mkdir(dir, { recursive: true })
  let candidate = path
  for (let n = 2; await exists(candidate) || await exists(reportPathFor(candidate)); n++) {
    candidate = join(dir, `${name}_${n}${ext}`)
  }
  return candidate
}

export class MergeJobManager {
  private readonly jobsDir: string
  private pending = Promise.resolve()

  constructor(
    private readonly workspace: string,
    private readonly engine: IDocumentEngine,
    private readonly writer = new MergeReportWriter(),
  ) {
    this.jobsDir = resolve(workspace, '.docgit', 'jobs')
  }

  async createJob(request: CreateJobRequest): Promise<MergeJobRecord> {
    const baseFilePath = resolve(this.workspace, request.baseFilePath)
    const versions = request.versions.map((v, i) => ({
      versionId: v.versionId ?? `v${i + 1}`,
      authorLabel: v.authorLabel,
      filePath: resolve(this.workspace, v.filePath),
    }))
    if (new Set(versions.map(v => v.versionId)).size !== versions.length) {
      throw new DocGitError('INVALID_MERGE_PLAN', '修改版 versionId 不可重复')
    }
    const inputs = { baseFilePath, versions }
    await checkInputs(inputs)
    const defaultOutputPath = request.outputPath === undefined
      ? join(dirname(baseFilePath), 'merged.docx') : resolve(this.workspace, request.outputPath)
    await checkOutput(inputs, defaultOutputPath)
    const compareResult = await this.engine.compare(inputs)
    const now = new Date().toISOString()
    const job: MergeJobRecord = {
      jobId: randomUUID(), createdAt: now, updatedAt: now, status: 'compared',
      defaultOutputPath, compareResult, aiSuggestions: {}, decisions: {},
    }
    await this.persist(job)
    return job
  }

  private jobPath(jobId: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(jobId)) {
      throw new DocGitError('FILE_NOT_FOUND', '无效的任务编号', { jobId })
    }
    return join(this.jobsDir, `${jobId}.json`)
  }

  private async persist(job: MergeJobRecord): Promise<void> {
    const path = this.jobPath(job.jobId)
    const temp = `${path}.${randomUUID()}.tmp`
    try {
      await mkdir(this.jobsDir, { recursive: true })
      try {
        await writeFile(temp, JSON.stringify(job, null, 2), { flag: 'wx', mode: 0o600 })
        await rename(temp, path)
      } catch (error) {
        await rm(temp, { force: true })
        throw error
      }
    } catch (error) {
      throw new DocGitError('FILE_LOCKED', `无法保存任务：${path}`, { cause: String(error) })
    }
  }

  async getJob(jobId: string): Promise<MergeJobRecord> {
    const path = this.jobPath(jobId)
    const json = await readFile(path, 'utf8').catch(error => {
      if (error.code === 'ENOENT') throw new DocGitError('FILE_NOT_FOUND', `任务不存在：${jobId}`, { jobId })
      throw new DocGitError('FILE_LOCKED', `无法读取任务：${jobId}`, { jobId })
    })
    try {
      const job: MergeJobRecord = JSON.parse(json)
      if (job.jobId !== jobId || !['compared', 'analyzed', 'arbitrating', 'exported'].includes(job.status)
        || !job.decisions || !job.aiSuggestions || !Array.isArray(job.compareResult.conflicts)
        || !Array.isArray(job.compareResult.versions) || !Array.isArray(job.compareResult.autoMerged)
        || typeof job.updatedAt !== 'string' || typeof job.defaultOutputPath !== 'string') {
        throw new Error('任务字段缺失或无效')
      }
      return job
    } catch {
      throw new DocGitError('INVALID_MERGE_PLAN', `任务数据损坏：${jobId}`, { jobId })
    }
  }

  async listJobs(): Promise<MergeJobRecord[]> {
    const files = await readdir(this.jobsDir).catch(error => {
      if (error.code === 'ENOENT') return []
      throw new DocGitError('FILE_LOCKED', `无法读取任务目录：${this.jobsDir}`)
    })
    const results = await Promise.allSettled(
      files.filter(f => f.endsWith('.json')).map(f => this.getJob(f.slice(0, -5))),
    )
    const jobs = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    return jobs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  // 同一实例内串行执行读改写，防止并发保存丢失草稿或两次导出选中相同文件名。
  // 回调返回 false 表示无需写盘，也不刷新 updatedAt。
  private update(jobId: string, change: (job: MergeJobRecord) => false | void | Promise<void>): Promise<MergeJobRecord> {
    const next = this.pending.then(async () => {
      const job = await this.getJob(jobId)
      if (await change(job) === false) return job
      const updated = { ...job, updatedAt: new Date().toISOString() }
      await this.persist(updated)
      return updated
    })
    this.pending = next.then(() => {}, () => {})
    return next
  }

  openArbitration(jobId: string): Promise<MergeJobRecord> {
    return this.update(jobId, job => {
      if (job.status !== 'compared' && job.status !== 'analyzed') return false
      job.status = 'arbitrating'
    })
  }

  saveSuggestions(jobId: string, suggestions: readonly AiConflictSuggestion[]): Promise<MergeJobRecord> {
    return this.update(jobId, job => {
      if (!Array.isArray(suggestions)) {
        throw new DocGitError('UNRESOLVED_CONFLICT', 'AI 建议必须为数组')
      }
      const ids = new Set(job.compareResult.conflicts.map(c => c.conflictId))
      const updates = Array.from(suggestions, (s: AiConflictSuggestion) => {
        if (!s || !ids.has(s.conflictId)
          || !['complementary', 'contradictory', 'wording'].includes(s.category)
          || typeof s.analysis !== 'string' || typeof s.recommendation !== 'string'
          || (s.suggestedText !== null && typeof s.suggestedText !== 'string')) {
          throw new DocGitError('UNRESOLVED_CONFLICT', 'AI 建议字段无效或冲突不存在', { conflictId: s?.conflictId })
        }
        return [s.conflictId, { ...s, suggestedText: normalizeText(s.suggestedText) }] as const
      })
      job.aiSuggestions = { ...job.aiSuggestions, ...Object.fromEntries(updates) }
      if (updates.length && job.status === 'compared') job.status = 'analyzed'
    })
  }

  saveDecisions(jobId: string, decisions: readonly ArbitrationDecision[]): Promise<MergeJobRecord> {
    return this.update(jobId, job => {
      const conflicts = new Map(job.compareResult.conflicts.map(c => [c.conflictId, c]))
      const updates = decisions.map(d => {
        const conflict = conflicts.get(d.conflictId)
        if (!conflict) throw unresolved(d.conflictId)
        const decision = validateDecision(conflict, d)
        // 仅在采纳时核对建议。后续追问刷新建议不能改变已经确认的文本。
        if (d.choice === 'accept_ai' && job.aiSuggestions[d.conflictId]?.suggestedText !== decision.finalText) {
          throw unresolved(d.conflictId)
        }
        return [d.conflictId, decision] as const
      })
      const merged = { ...job.decisions, ...Object.fromEntries(updates) }
      if (job.status === 'exported' && isDeepStrictEqual(merged, job.decisions)) return false
      job.decisions = merged
      job.status = 'arbitrating'
    })
  }

  async exportJob(jobId: string, outputPath?: string): Promise<ExportResult> {
    const updated = await this.update(jobId, async job => {
      const { compareResult } = job
      const decisions = validatedDecisions(compareResult.conflicts, Object.values(job.decisions))
      const requested = outputPath === undefined ? job.defaultOutputPath : resolve(this.workspace, outputPath)
      await checkOutput(compareResult, requested)
      await checkInputs(compareResult)
      try {
        const safePath = await availableOutput(requested)
        const result = await this.engine.exportMerged({ compareResult, decisions, outputPath: safePath })
        const reportMarkdownPath = await this.writer.write(job, result)
        job.exportResult = { ...result, reportMarkdownPath }
        job.status = 'exported'
      } catch (error) {
        if (error instanceof DocGitError) throw error
        throw new DocGitError('EXPORT_FAILED', `导出失败：${requested}`, { cause: String(error) })
      }
    })
    return updated.exportResult!
  }
}
