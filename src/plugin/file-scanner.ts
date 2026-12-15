import { access, constants, readdir, stat } from 'node:fs/promises'
import { basename, extname, join, parse, resolve } from 'node:path'
import { DocGitError, type CompareRequest } from '../shared/index.js'

export interface ScannedDocx {
  readonly filePath: string
  readonly modifiedAt: string
  readonly authorLabel: string
  readonly isLikelyBase: boolean
}

function fileError(filePath: string, error: unknown): DocGitError {
  const code = (error as NodeJS.ErrnoException).code
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return new DocGitError('FILE_NOT_FOUND', `找不到文件或目录：${filePath}`, { filePath })
  }
  return new DocGitError('FILE_LOCKED', `无法访问文件或目录：${filePath}`, { filePath })
}

function checkDocxName(filePath: string): void {
  if (basename(filePath).startsWith('~$')) {
    throw new DocGitError('FILE_LOCKED', `不能使用 Word 锁文件：${filePath}`, { filePath })
  }
  if (extname(filePath).toLowerCase() !== '.docx') {
    throw new DocGitError('INVALID_DOCX', `需要 .docx 文件：${filePath}`, { filePath })
  }
}

export async function checkInputs(request: CompareRequest): Promise<void> {
  if (!request.versions.length) {
    throw new DocGitError('INSUFFICIENT_VERSIONS', '请至少提供一份修改版')
  }
  for (const filePath of sourcePaths(request)) {
    checkDocxName(filePath)
    try {
      if (!(await stat(filePath)).isFile()) {
        throw new DocGitError('INVALID_DOCX', `不是普通文件：${filePath}`, { filePath })
      }
      await access(filePath, constants.R_OK)
    } catch (error) {
      if (error instanceof DocGitError) throw error
      throw fileError(filePath, error)
    }
  }
}

function sourcePaths(request: CompareRequest): string[] {
  return [request.baseFilePath, ...request.versions.map(v => v.filePath)]
}

// 既检查规范化路径，也比较文件身份，防止通过软链接、硬链接或大小写别名覆盖源文件。
export async function checkOutput(request: CompareRequest, outputPath: string): Promise<void> {
  const sources = sourcePaths(request)
  const overwrite = new DocGitError('OUTPUT_OVERWRITE_SOURCE', `不能覆盖源文件：${outputPath}`, { outputPath })
  if (sources.some(path => resolve(path) === resolve(outputPath))) throw overwrite
  checkDocxName(outputPath)
  const target = await stat(outputPath, { bigint: true }).catch(error => {
    if (error.code !== 'ENOENT') throw fileError(outputPath, error)
  })
  if (!target) return
  for (const path of sources) {
    const source = await stat(path, { bigint: true }).catch(error => { throw fileError(path, error) })
    if (source.dev === target.dev && source.ino === target.ino) throw overwrite
  }
}

function inferName(stem: string, names: string[]) {
  const withoutVersion = stem.replace(/[-_\s]+v(?:er(?:sion)?)?\d+(?:\.\d+)*$/i, '')
  const parts = withoutVersion.split(/[-_\s()（）]+/).filter(Boolean)
  const authorLabel = parts.at(-1) ?? stem
  const isLikelyBase = /(?:原稿|初稿|原版|原文)$/.test(withoutVersion)
    || /^(?:base|original|draft)$/i.test(authorLabel)
    || names.some(name => name.startsWith(stem) && /^[-_\s(（]/.test(name.slice(stem.length)))
  return { authorLabel, isLikelyBase }
}

export class WorkspaceDocxScanner {
  async scan(directory: string): Promise<ScannedDocx[]> {
    const root = resolve(directory)
    const entries = await readdir(root, { withFileTypes: true }).catch(error => { throw fileError(root, error) })
    const files = entries
      .filter(entry => entry.isFile() && extname(entry.name).toLowerCase() === '.docx'
        && !entry.name.startsWith('~$') && !/merged/i.test(entry.name))
      .map(entry => entry.name)
      .sort()
    const names = files.map(file => parse(file).name)
    return Promise.all(files.map(async (file, index) => {
      const filePath = join(root, file)
      const { mtime } = await stat(filePath).catch(error => { throw fileError(filePath, error) })
      return { filePath, modifiedAt: mtime.toISOString(), ...inferName(names[index], names) }
    }))
  }
}
