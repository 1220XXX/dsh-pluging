import { XMLParser, type XMLMetaData } from 'fast-xml-parser'
import { visitParagraph, type XmlNode } from '../parser/paragraph-extractor.js'

const location = XMLParser.getMetaDataSymbol() as symbol

/** 以解析器给出的原始字符区间为准。只替换目标元素，避免重新序列化整篇 XML。 */
export function span(node: XmlNode) {
  const meta: XMLMetaData | undefined = Reflect.get(node, location)
  if (meta?.startIndex === undefined || meta.endIndex === undefined) throw new Error('无法确定 Word 元素的位置')
  return { start: meta.startIndex, end: meta.endIndex }
}

export function fragment(xml: string, node?: XmlNode) {
  if (!node) return ''
  const { start, end } = span(node)
  return xml.slice(start, end)
}

function children(node: XmlNode, tag: string) {
  const value = node[tag]
  return Array.isArray(value) ? value : []
}

function child(node: XmlNode, parent: string, tag: string) {
  return children(node, parent).find(n => tag in n)
}

/** 既支持 <w:p/> 这样的空段，也支持没有正文内容的 <w:body/>。 */
export function appendContent(raw: string, tag: 'w:p' | 'w:body', content: string) {
  if (raw.endsWith('/>')) return raw.slice(0, -2) + '>' + content + '</' + tag + '>'
  const close = raw.lastIndexOf('</' + tag)
  if (close < 0) throw new Error('无法定位 ' + tag + ' 结束标签')
  return raw.slice(0, close) + content + raw.slice(close)
}

function textXml(text: string) {
  if (/[^\u0009\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u.test(text)) {
    throw new Error('文字中包含 Word 不支持的控制字符')
  }
  return text.split(/([\t\u2028])/u).map(part => {
    if (part === '\t') return '<w:tab/>'
    if (part === '\u2028') return '<w:br/>'
    if (!part) return ''
    const escaped = part.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    return '<w:t xml:space="preserve">' + escaped + '</w:t>'
  }).join('')
}

/** 只收集 F01 读作正文的文字。图形、公式和分节符随原段保留。 */
export function inspectParagraph(xml: string, node: XmlNode) {
  const properties = child(node, 'w:p', 'w:pPr')
  const pPr = fragment(xml, properties)
  const parts: { node: XmlNode; style: string }[] = []
  const weights = new Map<string, number>()
  const hasObjects = visitParagraph(children(node, 'w:p'), (part, text, run) => {
    const style = run ? fragment(xml, child(run, 'w:r', 'w:rPr')) : ''
    parts.push({ node: part, style })
    weights.set(style, (weights.get(style) ?? 0) + text.length)
  })
  // 文字最多的样式作为基础格式，避免段首少量加粗文字决定整段样式。
  const rPr = [...weights].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''
  const section = properties && child(properties, 'w:pPr', 'w:sectPr')
  const style = properties && child(properties, 'w:pPr', 'w:pStyle')
  // 新段落不能复制标题、编号或分节符，否则可能改变目录、编号和分页。
  const bodyStyle = !section && !hasObjects && !/<w:(?:numPr|outlineLvl)\b/.test(pPr)
    && (!style || /\bw:val\s*=\s*["'](?:Normal|BodyText\d*|正文)["']/i.test(fragment(xml, style)))
  return { node, parts, pPr, rPr, bodyStyle, protectedContent: !!section || hasObjects, mixed: weights.size > 1 }
}

type ParagraphInfo = ReturnType<typeof inspectParagraph>

export function newParagraph(text: string, template?: ParagraphInfo) {
  const run = '<w:r>' + (template?.rPr ?? '') + textXml(text) + '</w:r>'
  return '<w:p>' + (template?.pPr ?? '') + run + '</w:p>'
}

export function changeParagraph(xml: string, info: ParagraphInfo, text: string | null) {
  if (text === null && !info.protectedContent) return ''
  const replacement = text === null ? '' : textXml(text)
  if (!info.parts.length) {
    const raw = fragment(xml, info.node)
    return replacement ? appendContent(raw, 'w:p', '<w:r>' + replacement + '</w:r>') : raw
  }

  // 复用基础样式所在的文字块，其余文字清空。图片、书签、段落属性等保留原 XML。
  const { start, end } = span(info.node)
  const target = info.parts.find(part => part.style === info.rPr)
  const pieces: string[] = []
  let cursor = start
  for (const part of info.parts) {
    const range = span(part.node)
    pieces.push(xml.slice(cursor, range.start))
    if (part === target) pieces.push(replacement)
    cursor = range.end
  }
  pieces.push(xml.slice(cursor, end))
  return pieces.join('')
}
