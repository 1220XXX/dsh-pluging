import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import JSZip from 'jszip'
import { DocGitError } from '../../shared/index.js'

/** 仅读取 DOCX 中的正文，页眉、页脚和媒体文件无需解压。 */
export class DocxReader {
  async read(filePath: string): Promise<string> {
    const data = await this.readBytes(filePath)
    return (await this.openDocument(data, filePath)).xml
  }

  /** 指纹和正文来自同一次读取。指纹覆盖整个 DOCX，包括未参与比较的内容。 */
  async readBase(filePath: string) {
    const data = await this.readBytes(filePath)
    const baseFileSha256 = createHash('sha256').update(data).digest('hex')
    const { xml, archive } = await this.openDocument(data, filePath)
    // 导出直接使用这份已核对指纹的副本，避免检查后再次打开路径时读到另一份文件。
    return { xml, baseFileSha256, data, archive }
  }

  private async readBytes(filePath: string): Promise<Buffer> {
    if (basename(filePath).startsWith('~$')) {
      throw new DocGitError('FILE_LOCKED', `请选择原文件，不能使用 Word 临时文件：${filePath}`, { filePath })
    }
    if (extname(filePath).toLowerCase() !== '.docx') {
      throw new DocGitError('INVALID_DOCX', `请选择 .docx 文件：${filePath}`, { filePath })
    }

    try {
      return await readFile(filePath)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        throw new DocGitError('FILE_NOT_FOUND', `找不到文件：${filePath}`, { filePath })
      }
      throw new DocGitError('FILE_LOCKED', `无法读取文件：${filePath}`, { filePath, code })
    }
  }

  private async openDocument(data: Buffer, filePath: string) {
    try {
      const archive = await JSZip.loadAsync(data)
      const document = archive.file('word/document.xml')
      if (!document) throw new Error('缺少 word/document.xml')
      return { archive, xml: await document.async('string') }
    } catch (error) {
      throw new DocGitError('INVALID_DOCX', `无法读取 Word 正文：${filePath}`, {
        filePath,
        reason: error instanceof Error ? error.message : String(error),
      })
    }
  }
}
