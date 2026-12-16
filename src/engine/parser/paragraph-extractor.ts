import { XMLParser } from 'fast-xml-parser'
import { DocGitError } from '../../shared/index.js'
import type { Paragraph } from '../models/paragraph.js'

// preserveOrder 模式下，每个元素的值是子节点列表，#text 的值是文字。
export type XmlNode = { [tag: string]: XmlNode[] | string }

const excludedContent = new Set([
  'w:drawing', 'w:pict', 'w:object', 'mc:AlternateContent', 'm:oMath', 'm:oMathPara',
])

/** 读取和改写只处理相同的正文节点。返回是否跳过了段内图片、公式等内容。 */
export function visitParagraph(
  paragraph: XmlNode[],
  onText: (node: XmlNode, value: string, run?: XmlNode) => void,
): boolean {
  let hasObjects = false
  function visit(nodes: XmlNode[], run?: XmlNode) {
    for (const node of nodes) {
      const tag = Object.keys(node)[0]
      const children = node[tag]
      if (!Array.isArray(children)) continue
      if (excludedContent.has(tag)) {
        hasObjects = true
      } else if (tag === 'w:t') {
        let text = ''
        for (const child of children) {
          const value = child['#text']
          if (typeof value === 'string') text += value
        }
        onText(node, text, run)
      } else if (tag === 'w:tab') {
        onText(node, '\t', run)
      } else if (tag === 'w:br' || tag === 'w:cr') {
        onText(node, '\u2028', run) // 段内换行，避免和多段插入约定的 \n 混淆。
      } else if (tag !== 'w:pPr' && tag !== 'w:rPr' && tag !== 'w:del' && tag !== 'w:p') {
        visit(children, tag === 'w:r' ? node : run)
      }
    }
  }
  visit(paragraph)
  return hasObjects
}

export class ParagraphExtractor {
  private readonly parser: XMLParser

  constructor(captureMetaData = false) {
    this.parser = new XMLParser({
      preserveOrder: true,
      ignorePiTags: true,
      trimValues: false,
      parseTagValue: false,
      htmlEntities: true, // 还原 Word 中用数字表示的字符，如 &#x4E00;。
      captureMetaData, // 仅在导出时记录每个元素在原始 XML 中的起止位置。
    })
  }

  extract(xml: string, filePath: string): Paragraph[] {
    return this.inspect(xml, filePath).paragraphs
  }

  /** 比较和导出共用同一套段落筛选及编号规则。 */
  inspect(xml: string, filePath: string) {
    const { body, elements } = this.readBody(xml, filePath)
    const paragraphs: Paragraph[] = []
    for (const [bodyIndex, node] of elements.entries()) {
      const paragraph = node['w:p']
      if (Array.isArray(paragraph)) {
        const text = this.readText(paragraph)
        if (text !== null) paragraphs.push({ index: paragraphs.length, bodyIndex, text })
      }
    }
    return { body, elements, paragraphs }
  }

  private readBody(xml: string, filePath: string) {
    try {
      if (xml.includes('<!DOCTYPE')) throw new Error('正文不支持 DOCTYPE 声明')
      const nodes: XmlNode[] = this.parser.parse(xml, true)
      const roots = nodes.filter(node => typeof node['#text'] !== 'string' || node['#text'].trim() !== '')
      const document = roots[0]?.['w:document']
      if (roots.length !== 1 || !Array.isArray(document)) throw new Error('缺少 w:document')
      const bodies = document.filter(node => 'w:body' in node)
      const body = bodies[0]?.['w:body']
      if (bodies.length !== 1 || !Array.isArray(body)) throw new Error('正文需要一个 w:body')
      return { body: bodies[0], elements: body.filter(node => !('#text' in node)) }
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
    const hasExcludedContent = visitParagraph(paragraph, (_, value) => parts.push(value))
    const text = parts.join('')
    return hasExcludedContent && !text.trim() ? null : text
  }
}
