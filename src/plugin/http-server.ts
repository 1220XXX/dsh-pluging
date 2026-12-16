import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { isIPv4 } from 'node:net'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DocGitError, type ArbitrationDecision } from '../shared/index.js'
import type { MergeJobManager } from './job-manager.js'

export interface ArbitrationServerOptions {
  host?: string
  port?: number
  webDir?: string
}

interface Endpoint {
  url: string
  port: number
}

const root = fileURLToPath(new URL('../../', import.meta.url))
const defaultWebDir = join(basename(root) === '.test-dist' ? dirname(root) : root, 'src', 'web')
const maxBodyBytes = 2 * 1024 * 1024
const jobIdPattern = /^[a-zA-Z0-9_-]+$/

class RequestError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message)
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

function fail(res: ServerResponse, error: unknown): void {
  if (error instanceof RequestError || error instanceof DocGitError) {
    const status = error instanceof RequestError ? error.status : error.code === 'FILE_NOT_FOUND' ? 404 : 400
    json(res, status, { code: error.code, message: error.message })
  } else {
    json(res, 500, { code: 'INTERNAL_ERROR', message: '本地服务处理请求失败' })
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

async function readBody(req: IncomingMessage, optional = false): Promise<Record<string, unknown>> {
  const type = req.headers['content-type']?.split(';')[0].trim().toLowerCase()
  if (type !== 'application/json' && (!optional || type !== undefined)) {
    throw new RequestError('INVALID_CONTENT_TYPE', '请使用 application/json')
  }
  const chunks: Buffer[] = []
  let size = 0
  // 即使没有 Content-Length 也按实际收到的字节数检查大小，超限时保留连接以返回 JSON 错误。
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > maxBodyBytes) {
      req.resume()
      throw new RequestError('BODY_TOO_LARGE', '请求体不得超过 2 MiB')
    }
    chunks.push(chunk)
  }
  if (!size && optional) return {}
  if (!type) throw new RequestError('INVALID_CONTENT_TYPE', '请使用 application/json')
  let body: unknown
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new RequestError('INVALID_JSON', '无法解析 JSON 请求体')
  }
  if (!isObject(body)) throw new RequestError('INVALID_BODY', '请求体必须为 JSON 对象')
  return body
}

// 具体候选、文本和选择之间的对应关系由 MergeJobManager 统一校验。
function isDecision(value: unknown): value is ArbitrationDecision {
  return isObject(value) && typeof value.conflictId === 'string'
    && typeof value.choice === 'string'
    && ['keep_base', 'take_candidate', 'accept_ai', 'delete', 'custom'].includes(value.choice)
    && (typeof value.finalText === 'string' || value.finalText === null)
    && (value.selectedCandidateId === undefined || typeof value.selectedCandidateId === 'string')
    && (value.note === undefined || typeof value.note === 'string')
}

export class ArbitrationServer {
  private readonly host: string
  private readonly webDir: string
  private readonly server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'")
    void this.handle(req, res).catch(error => fail(res, error))
  })
  private starting?: Promise<Endpoint>
  private closing?: Promise<void>
  private endpoint?: Endpoint

  constructor(private readonly manager: MergeJobManager, private readonly options: ArbitrationServerOptions = {}) {
    this.host = options.host ?? '127.0.0.1'
    if (this.host !== 'localhost' && this.host !== '::1' && !(isIPv4(this.host) && this.host.startsWith('127.'))) {
      throw new Error('仲裁服务仅允许监听本机回环地址')
    }
    this.webDir = options.webDir ?? defaultWebDir
  }

  private listen(port: number): Promise<Endpoint> {
    return new Promise((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException) => {
        this.server.off('listening', onReady)
        if (port && error.code === 'EADDRINUSE') resolve(this.listen(0))
        else reject(error)
      }
      const onReady = () => {
        this.server.off('error', onError)
        const address = this.server.address()
        if (!address || typeof address === 'string') return reject(new Error('无法获取本地服务端口'))
        const host = this.host.includes(':') ? '[' + this.host + ']' : this.host
        this.endpoint = { url: 'http://' + host + ':' + address.port, port: address.port }
        resolve(this.endpoint)
      }
      this.server.once('error', onError)
      this.server.once('listening', onReady)
      this.server.listen(port, this.host)
    })
  }

  ensureStarted(): Promise<Endpoint> {
    if (this.closing) return this.closing.then(() => this.ensureStarted())
    this.starting ??= this.listen(this.options.port ?? 0).catch(error => {
      this.starting = undefined
      throw error
    })
    return this.starting
  }

  jobUrl(jobId: string): string {
    if (!jobIdPattern.test(jobId)) throw new RequestError('INVALID_JOB_ID', '任务编号无效')
    if (!this.endpoint) throw new Error('请先启动本地仲裁服务')
    return this.endpoint.url + '/jobs/' + jobId
  }

  close(): Promise<void> {
    if (this.closing) return this.closing
    if (!this.starting) return Promise.resolve()
    this.closing = this.starting.then(() => new Promise<void>((resolve, reject) => {
      this.server.close(error => error ? reject(error) : resolve())
      this.server.closeAllConnections()
    }), () => {}).finally(() => {
      this.endpoint = undefined
      this.starting = undefined
      this.closing = undefined
    })
    return this.closing
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // 只匹配原始路径，不先解码或折叠 ../。文件名始终来自静态白名单。
    const path = req.url?.split('?')[0] ?? ''
    const { method } = req
    if (method === 'GET') {
      if (/^\/jobs\/[a-zA-Z0-9_-]+$/.test(path)) return this.asset(res, 'index.html', 'text/html')
      if (path === '/assets/styles.css') return this.asset(res, 'styles.css', 'text/css')
      if (path === '/assets/app.js') return this.asset(res, 'app.js', 'application/javascript')
    }

    const route = /^\/api\/jobs\/([a-zA-Z0-9_-]+)(?:\/(decisions|export))?$/.exec(path)
    if (!route) throw new RequestError('NOT_FOUND', '资源不存在', 404)
    const [, jobId, action] = route
    if ('http://' + req.headers.host !== this.endpoint?.url
      || (req.headers.origin && req.headers.origin !== this.endpoint.url)) {
      throw new RequestError('INVALID_ORIGIN', '请从本地仲裁页面访问')
    }
    if (method === 'GET' && !action) {
      return json(res, 200, await this.manager.getJob(jobId))
    }
    if (method === 'PUT' && action === 'decisions') {
      const { decisions } = await readBody(req)
      if (!Array.isArray(decisions) || !decisions.length || !decisions.every(isDecision)) {
        throw new RequestError('UNRESOLVED_CONFLICT', '请提供有效的裁决列表')
      }
      const job = await this.manager.saveDecisions(jobId, decisions)
      return json(res, 200, {
        status: job.status, resolvedCount: Object.keys(job.decisions).length,
        totalConflicts: job.compareResult.conflicts.length, job,
      })
    }
    if (method === 'POST' && action === 'export') {
      const body = await readBody(req, true)
      if (Object.keys(body).some(key => key !== 'outputPath')) {
        throw new RequestError('INVALID_BODY', '导出请求仅支持 outputPath 字段')
      }
      const { outputPath } = body
      if (outputPath !== undefined && (typeof outputPath !== 'string' || !outputPath.trim())) {
        throw new RequestError('INVALID_BODY', '输出路径必须为非空字符串')
      }
      return json(res, 200, await this.manager.exportJob(jobId, outputPath))
    }
    throw new RequestError('NOT_FOUND', '资源不存在', 404)
  }

  private async asset(res: ServerResponse, name: string, type: string): Promise<void> {
    const data = await readFile(join(this.webDir, name)).catch(() => {
      throw new RequestError('NOT_FOUND', '静态资源不存在', 404)
    })
    res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' })
    res.end(data)
  }
}
