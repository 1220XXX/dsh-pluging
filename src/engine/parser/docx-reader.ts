import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import JSZip from 'jszip'
import { DocGitError } from '../../shared/index.js'

/** 仅读取 DOCX 中的正文，页眉、页脚和媒体文件无需解压。 */
export class DocxReader {
  async read(filePath: string): Promise<string> {
    if (basename(filePath).startsWith('~$')) {
      throw new DocGitError('FILE_LOCKED', `请选择原文件，不能使用 Word 临时文件：${filePath}`, { filePath })
    }
    if (extname(filePath).toLowerCase() !== '.docx') {
      throw new DocGitError('INVALID_DOCX', `请选择 .docx 文件：${filePath}`, { filePath })
    }

    let data: Buffer
    try {
      data = await readFile(filePath)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        throw new DocGitError('FILE_NOT_FOUND', `找不到文件：${filePath}`, { filePath })
      }
      throw new DocGitError('FILE_LOCKED', `无法读取文件：${filePath}`, { filePath, code })
    }

    try {
      const archive = await JSZip.loadAsync(data)
      const document = archive.file('word/document.xml')
      if (!document) throw new Error('缺少 word/document.xml')
      return await document.async('string')
    } catch (error) {
      throw new DocGitError('INVALID_DOCX', `无法读取 Word 正文：${filePath}`, {
        filePath,
        reason: error instanceof Error ? error.message : String(error),
      })
    }
  }
}
