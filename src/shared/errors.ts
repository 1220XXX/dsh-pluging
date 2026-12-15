/**
 * DocGit 统一错误码与错误类型
 *
 * 对应文档：docs/public/接口说明.md
 */

export type DocGitErrorCode =
  | 'FILE_NOT_FOUND'
  | 'INVALID_DOCX'
  | 'FILE_LOCKED'
  | 'INSUFFICIENT_VERSIONS'
  | 'UNRESOLVED_CONFLICT'
  | 'OUTPUT_OVERWRITE_SOURCE'
  | 'INVALID_MERGE_PLAN'
  | 'EXPORT_FAILED'

export class DocGitError extends Error {
  public readonly code: DocGitErrorCode
  public readonly details?: Record<string, unknown>

  constructor(
    code: DocGitErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'DocGitError'
    this.code = code
    this.details = details
  }
}

export function isDocGitError(error: unknown): error is DocGitError {
  return error instanceof DocGitError
}
