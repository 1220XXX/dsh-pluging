import { resolve } from 'node:path'
import { DocumentEngine } from '../engine/document-engine.js'
import type { IDocumentEngine } from '../shared/index.js'
import { docgitCommand } from './commands.js'
import type { DshContext, ExecutionContext } from './dsh-types.js'
import { ArbitrationServer } from './http-server.js'
import { MergeJobManager, type MergeJobRecord } from './job-manager.js'
import { docgitTools } from './tools.js'

export const name = 'docgit'
export const inject = ['tools', 'commands'] as const

export interface DocGitPluginConfig {
  workspaceDir?: string
  engineFactory?: (workspaceDir: string) => IDocumentEngine
}

export class WorkspaceRuntime {
  readonly manager: MergeJobManager
  private readonly server: ArbitrationServer
  private started = false
  private closed = false

  constructor(readonly directory: string, engine: IDocumentEngine) {
    this.manager = new MergeJobManager(directory, engine)
    this.server = new ArbitrationServer(this.manager)
  }

  describe(job: MergeJobRecord) {
    const totalConflicts = job.compareResult.conflicts.length
    const resolvedCount = Object.keys(job.decisions).length
    return {
      jobId: job.jobId, status: job.status, updatedAt: job.updatedAt,
      baseFilePath: job.compareResult.baseFilePath,
      resolvedCount, totalConflicts, pendingCount: totalConflicts - resolvedCount,
      ...(this.started ? { arbitrationUrl: this.server.jobUrl(job.jobId) } : {}),
      ...(job.exportResult ? { exportResult: job.exportResult } : {}),
    }
  }

  async startPage(jobId: string, signal?: AbortSignal): Promise<string> {
    // 写盘期间可能发生卸载，禁止在 close() 之后重新监听。
    signal?.throwIfAborted()
    if (this.closed) throw new Error('DocGit 插件已卸载')
    await this.server.ensureStarted()
    if (this.closed) throw new Error('DocGit 插件已卸载')
    this.started = true
    signal?.throwIfAborted()
    return this.server.jobUrl(jobId)
  }

  async open(jobId: string, signal?: AbortSignal) {
    const job = await this.manager.openArbitration(jobId)
    const arbitrationUrl = await this.startPage(jobId, signal)
    return { ...this.describe(job), arbitrationUrl }
  }

  close(): Promise<void> {
    this.closed = true
    this.started = false
    return this.server.close()
  }
}

export class WorkspaceRuntimePool {
  private readonly runtimes = new Map<string, WorkspaceRuntime>()
  private closed = false

  constructor(private readonly ctx: DshContext, private readonly config: DocGitPluginConfig = {}) {}

  get({ agent, signal }: ExecutionContext): WorkspaceRuntime {
    signal?.throwIfAborted()
    if (this.closed) throw new Error('DocGit 插件已卸载')
    const service = this.ctx.get ? this.ctx.get('workingDirectory') : this.ctx.workingDirectory
    const sessionDir = agent?.session == null ? undefined : service?.get?.(agent.session)
    const directory = resolve(sessionDir || service?.defaultDirectory || this.config.workspaceDir || process.cwd())
    let runtime = this.runtimes.get(directory)
    if (!runtime) {
      const engine = this.config.engineFactory?.(directory) ?? new DocumentEngine()
      runtime = new WorkspaceRuntime(directory, engine)
      this.runtimes.set(directory, runtime)
    }
    return runtime
  }

  async closeAll(): Promise<void> {
    this.closed = true
    const closing = Array.from(this.runtimes.values(), runtime => runtime.close())
    this.runtimes.clear()
    await Promise.all(closing)
  }
}

export function apply(ctx: DshContext, config?: DocGitPluginConfig): void {
  const pool = new WorkspaceRuntimePool(ctx, config)
  // Cordis 逆序调用各 effect 返回的 disposer，先注销入口，再等待所有工作区关闭。
  ctx.effect(() => () => pool.closeAll())
  for (const tool of docgitTools(pool)) ctx.effect(() => ctx.tools.register(tool))
  ctx.effect(() => ctx.commands.register(docgitCommand(pool)))
}

export default { name, inject, apply }
