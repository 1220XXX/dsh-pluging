import { DocGitError } from '../shared/index.js'
import type { CommandDefinition } from './dsh-types.js'
import type { WorkspaceRuntimePool } from './index.js'

const usage = '用法：/docgit [list | open <jobId>]'

export function docgitCommand(pool: WorkspaceRuntimePool): CommandDefinition {
  return {
    name: 'docgit',
    description: '列出当前工作区的 Word 合并任务或打开冲突仲裁页',
    input: { hint: 'list | open <jobId>' },
    async handler(invocation) {
      const { signal, rawInput } = invocation
      try {
        signal?.throwIfAborted()
        const input = rawInput.trim()
        const open = /^open\s+([a-zA-Z0-9_-]+)$/.exec(input)
        if (input && input !== 'list' && !open) return { kind: 'error', text: usage }
        const runtime = pool.get(invocation)
        if (open) {
          const { arbitrationUrl } = await runtime.open(open[1], signal)
          return { kind: 'success', text: arbitrationUrl }
        }
        const jobs = await runtime.manager.listJobs()
        signal?.throwIfAborted()
        const lines = jobs.map(job => {
          const info = runtime.describe(job)
          const paths = info.exportResult
            ? [info.exportResult.outputDocxPath, info.exportResult.reportMarkdownPath].filter(Boolean).join(' · ')
            : info.arbitrationUrl ?? '/docgit open ' + info.jobId
          return [info.jobId, info.status, '已裁决 ' + info.resolvedCount + '/' + info.totalConflicts, paths].join(' · ')
        })
        return { kind: 'success', text: lines.join('\n') || '当前工作区暂无合并任务。' }
      } catch (error) {
        if (signal?.aborted) return { kind: 'error', text: 'DocGit 操作已取消' }
        const text = error instanceof DocGitError ? '[' + error.code + '] ' + error.message
          : error instanceof Error ? error.message : 'DocGit 命令执行失败'
        return { kind: 'error', text }
      }
    },
  }
}
