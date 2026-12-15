import { XMLParser } from 'fast-xml-parser'
import { DocGitError } from '../../shared/index.js'
import type { Paragraph } from '../models/paragraph.js'

// preserveOrder 模式下，每个元素的值是子节点列表，#text 的值是文字。
type XmlNode = { [tag: string]: XmlNode[] | string }

const excludedContent = new Set([
  'w:drawing', 'w:pict', 'w:object', 'mc:AlternateContent', 'm:oMath', 'm:oMathPara',
])

export class ParagraphExtractor {
  private readonly parser = new XMLParser({
    preserveOrder: true,
    ignorePiTags: true,
    trimValues: false,
    parseTagValue: false,
    htmlEntities: true, // 还原 Word 中用数字表示的字符，如 &#x4E00;。
  })

  extract(xml: string, filePath: string): Paragraph[] {
    const body = this.readBody(xml, filePath)
    const paragraphs: Paragraph[] = []
    let bodyIndex = 0
    for (const node of body) {
      // XML 缩进产生的空白文本不占位置，表格等直接子元素占位置。
      if ('#text' in node) continue
      const paragraph = node['w:p']
      if (Array.isArray(paragraph)) {
        const text = this.readText(paragraph)
        if (text !== null) paragraphs.push({ index: paragraphs.length, bodyIndex, text })
      }
      bodyIndex++
    }
    return paragraphs
  }

  private readBody(xml: string, filePath: string): XmlNode[] {
    try {
      if (xml.includes('<!DOCTYPE')) throw new Error('正文不支持 DOCTYPE 声明')
      const roots: XmlNode[] = this.parser.parse(xml, true)
      const document = roots[0]?.['w:document']
      if (roots.length !== 1 || !Array.isArray(document)) throw new Error('缺少 w:document')
      const bodies = document.filter(node => 'w:body' in node)
      const body = bodies[0]?.['w:body']
      if (bodies.length !== 1 || !Array.isArray(body)) throw new Error('正文需要一个 w:body')
      return body
    } catch (error) {
      throw new DocGitError('INVALID_DOCX', `Word 正文结构无效：${filePath}`, {
        filePath,
        reason: error instanceof Error ? error.message : String(error),
      })
    }
  }

  /** null 表示只有图片或公式等内容，空字符串表示真正的空段落。 */
  private readText(paragraph: XmlNode[]): string | null {
    const parts: string[] = []
    let hasExcludedContent = false
    function visit(nodes: XmlNode[]): void {
      for (const node of nodes) {
        const tag = Object.keys(node)[0]
        const children = node[tag]
        if (!Array.isArray(children)) continue
        if (excludedContent.has(tag)) {
          hasExcludedContent = true
        } else if (tag === 'w:t') {
          for (const child of children) {
            const value = child['#text']
            if (typeof value === 'string') parts.push(value)
          }
        } else if (tag === 'w:tab') {
          parts.push('\t')
        } else if (tag === 'w:br' || tag === 'w:cr') {
          parts.push('\u2028') // 段内换行，避免和多段插入约定的 \n 混淆。
        } else if (tag !== 'w:pPr' && tag !== 'w:rPr' && tag !== 'w:del' && tag !== 'w:p') {
          visit(children)
        }
      }
    }
    visit(paragraph)
    const text = parts.join('')
    return hasExcludedContent && !text.trim() ? null : text
  }
}
