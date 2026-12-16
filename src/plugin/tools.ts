import { resolve } from 'node:path'
import { DocGitError, type AiConflictSuggestion } from '../shared/index.js'
import type { JsonSchema, ObjectSchema, ToolDefinition } from './dsh-types.js'
import { WorkspaceDocxScanner } from './file-scanner.js'
import type { WorkspaceRuntime, WorkspaceRuntimePool } from './index.js'
import type { CreateJobRequest } from './job-manager.js'

const text: JsonSchema = { type: 'string' }
const integer: JsonSchema = { type: 'integer' }
const nullableText: JsonSchema = { oneOf: [{ type: 'string' }, { type: 'null' }] }
const array = (items: JsonSchema): JsonSchema => ({ type: 'array', items })
const enumeration = (...values: string[]): JsonSchema => ({ type: 'string', enum: values })

function object(properties: Record<string, JsonSchema>, optional: string[] = []): ObjectSchema {
  return {
    type: 'object', properties, additionalProperties: false,
    required: Object.keys(properties).filter(key => !optional.includes(key)),
  }
}

const source = object({ versionId: text, authorLabel: text })
const version = object({ versionId: text, authorLabel: text, filePath: text }, ['versionId'])
const file = object({ filePath: text, modifiedAt: text, authorLabel: text, isLikelyBase: { type: 'boolean' } })
const summary = object({
  totalBaseParagraphs: integer, unchangedCount: integer, autoMergedCount: integer, conflictCount: integer,
})
const candidate = object({
  candidateId: text, operation: enumeration('insert', 'modify', 'delete'), text: nullableText, sources: array(source),
})
const conflict = object({
  conflictId: text, kind: enumeration('modify_modify', 'modify_delete', 'insert_insert'),
  baseParagraphIndex: integer, baseText: nullableText, contextBefore: array(text), contextAfter: array(text),
  candidates: array(candidate),
})
const suggestion = object({
  conflictId: text, category: enumeration('complementary', 'contradictory', 'wording'),
  analysis: text, suggestedText: nullableText, recommendation: text,
})
const exported = object({
  outputDocxPath: text, reportMarkdownPath: text, warnings: array(text),
  stats: object({ unchanged: integer, autoMerged: integer, resolvedConflicts: integer, deleted: integer }),
})
const progress = {
  jobId: text, baseFilePath: text, status: enumeration('compared', 'analyzed', 'arbitrating', 'exported'),
  updatedAt: text, resolvedCount: integer, totalConflicts: integer, pendingCount: integer,
  arbitrationUrl: text, exportResult: exported,
}

// 注册的是原始 ToolDefinition，直接调用 execute 时也要校验模型输入。
// 当前入参的 oneOf 仅用于可空文本；空字符串与 null 在文档中有不同语义。
function validateInput(schema: JsonSchema, value: unknown, path: string): void {
  if ('oneOf' in schema) {
    if (typeof value !== 'string' && value !== null) throw new Error(path + ' 必须是字符串或 null')
    return
  }
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(path + ' 必须是对象')
    for (const key of schema.required) {
      if (!Object.hasOwn(value, key)) throw new Error(path + ' 缺少必填字段 ' + key)
    }
    for (const [key, field] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties, key)) throw new Error(path + ' 不支持字段 ' + key)
      validateInput(schema.properties[key], field, path + '.' + key)
    }
    return
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value) || !value.length) throw new Error(path + ' 必须是非空数组')
    for (const [i, item] of value.entries()) validateInput(schema.items, item, path + '[' + i + ']')
    return
  }
  if (schema.type !== 'string' || typeof value !== 'string' || !value.trim()) {
    throw new Error(path + ' 必须是非空字符串')
  }
  if (schema.enum && !schema.enum.includes(value)) throw new Error(path + ' 必须是 ' + schema.enum.join('、') + ' 之一')
  if (path.endsWith('.jobId') && !/^[a-zA-Z0-9_-]+$/.test(value)) throw new Error('jobId 格式无效')
}

const guidance = [
  '请结合原稿上下文及全部候选，逐条判断 complementary（内容互补）、contradictory（实质矛盾）或 wording（措辞差异）。',
  '事实或数值存在强矛盾时（例如预算 5万 vs 3万），严禁擅自折中编造数值。将 suggestedText 设为 null，提醒用户人工决定。',
  '说明分析、融合建议和理由，随后调用 docgit_save_suggestions，并将仲裁页链接交给用户。严禁跳过人工仲裁直接改写原文档。',
].join('\n')

export function docgitTools(pool: WorkspaceRuntimePool): ToolDefinition[] {
  const scanner = new WorkspaceDocxScanner()

  function defineTool<Args>(
    name: string, description: string, parameters: ObjectSchema, schema: ObjectSchema,
    run: (args: Args, runtime: WorkspaceRuntime, signal?: AbortSignal) => Promise<unknown>,
    guidanceText?: (value: unknown) => string,
  ): ToolDefinition {
    return {
      name, description, parameters,
      output: {
        schema,
        render(_args, value) {
          const body = JSON.stringify(value)
          return [{ type: 'text', text: guidanceText ? body + '\n' + guidanceText(value) : body }]
        },
      },
      async execute(args, exec) {
        exec.signal?.throwIfAborted()
        validateInput(parameters, args, name)
        try {
          const result = await run(args as Args, pool.get(exec), exec.signal)
          exec.signal?.throwIfAborted()
          return result
        } catch (error) {
          exec.signal?.throwIfAborted()
          if (error instanceof DocGitError) throw new Error('[' + error.code + '] ' + error.message, { cause: error })
          throw error
        }
      },
    }
  }

  return [
    defineTool<{ directory?: string }>(
      'docgit_scan_files', '扫描当前工作区或指定目录的 Word 文档，推断作者标签和疑似原稿，忽略锁文件和合并输出。',
      object({ directory: text }, ['directory']), object({ directory: text, files: array(file) }),
      async (args, runtime) => {
        const directory = resolve(runtime.directory, args.directory ?? '.')
        return { directory, files: await scanner.scan(directory) }
      },
      () => 'isLikelyBase 标记疑似原稿，authorLabel 是根据文件名推断的作者标签。请确认后再比较。',
    ),
    defineTool<CreateJobRequest>(
      'docgit_compare', '比较一份原稿与至少一份修改版，创建合并任务并返回待仲裁冲突。路径可相对当前工作区。',
      object({ baseFilePath: text, versions: array(version), outputPath: text }, ['outputPath']),
      object({ jobId: text, summary, conflicts: array(conflict) }),
      async (args, runtime) => {
        const { jobId, compareResult } = await runtime.manager.createJob(args)
        return { jobId, summary: compareResult.summary, conflicts: compareResult.conflicts }
      },
      value => (value as { conflicts: unknown[] }).conflicts.length
        ? guidance : '没有冲突，可以调用 docgit_export 导出，或调用 docgit_open_arbitration 审阅自动合并项。',
    ),
    defineTool<{ jobId: string; suggestions: AiConflictSuggestion[] }>(
      'docgit_save_suggestions', '批量或局部更新冲突分析与建议，保留人工裁决并返回本地仲裁页。强矛盾的 suggestedText 应为 null。',
      object({ jobId: text, suggestions: array(suggestion) }),
      object({ jobId: text, savedCount: integer, arbitrationUrl: text }),
      async ({ jobId, suggestions }, runtime, signal) => {
        await runtime.manager.saveSuggestions(jobId, suggestions)
        const arbitrationUrl = await runtime.startPage(jobId, signal)
        return { jobId, savedCount: new Set(suggestions.map(s => s.conflictId)).size, arbitrationUrl }
      },
    ),
    defineTool<{ jobId: string }>(
      'docgit_open_arbitration', '打开指定合并任务的本地仲裁页并查询进度，无 AI 建议时也可使用。',
      object({ jobId: text }), object(progress, ['exportResult']),
      ({ jobId }, runtime, signal) => runtime.open(jobId, signal),
    ),
    defineTool<{ jobId?: string }>(
      'docgit_status', '查询指定任务或按更新时间列出当前工作区任务，显示裁决进度、已启动的仲裁页和导出结果。',
      object({ jobId: text }, ['jobId']),
      object({ jobs: array(object(progress, ['arbitrationUrl', 'exportResult'])) }),
      async ({ jobId }, runtime) => {
        const jobs = jobId ? [await runtime.manager.getJob(jobId)] : await runtime.manager.listJobs()
        return { jobs: jobs.map(job => runtime.describe(job)) }
      },
    ),
    defineTool<{ jobId: string; outputPath?: string }>(
      'docgit_export', '无冲突或所有冲突已由用户裁决后，导出 Word 终稿和 Markdown 变更溯源报告。',
      object({ jobId: text, outputPath: text }, ['outputPath']), exported,
      ({ jobId, outputPath }, runtime) => runtime.manager.exportJob(jobId, outputPath),
    ),
  ]
}
