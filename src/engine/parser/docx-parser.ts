import { DocGitError, type CompareRequest, type VersionInput } from '../../shared/index.js'
import type { ParsedDocument } from '../models/parsed-document.js'
import { DocxReader } from './docx-reader.js'
import { ParagraphExtractor } from './paragraph-extractor.js'

/** 引擎内部的读取入口。F02 接收独立的原稿和修改稿清单。 */
export class DocxParser {
  private readonly reader = new DocxReader()
  private readonly extractor = new ParagraphExtractor()

  async parse(request: CompareRequest) {
    if (request.versions.length === 0) {
      throw new DocGitError('INSUFFICIENT_VERSIONS', '请至少提供一份修改稿。')
    }

    const { xml, baseFileSha256 } = await this.reader.readBase(request.baseFilePath)
    const base = this.toDocument(xml, request.baseFilePath)
    const versions: ParsedDocument[] = []
    // 逐份解压，避免同时在内存中保留多份 Word 的正文 XML。
    for (const version of request.versions) {
      versions.push(await this.parseFile(version))
    }
    return { base, versions, baseFileSha256 }
  }

  async parseFile(input: string | VersionInput): Promise<ParsedDocument> {
    const filePath = typeof input === 'string' ? input : input.filePath
    return this.toDocument(await this.reader.read(filePath), input)
  }

  private toDocument(xml: string, input: string | VersionInput): ParsedDocument {
    const source = typeof input === 'string'
      ? { filePath: input, versionId: null, authorLabel: null }
      : input
    return {
      filePath: source.filePath,
      versionId: source.versionId,
      authorLabel: source.authorLabel,
      paragraphs: this.extractor.extract(xml, source.filePath),
    }
  }
}
