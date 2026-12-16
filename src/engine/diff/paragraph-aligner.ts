import type { Paragraph } from '../models/paragraph.js'
import { TextSimilarity } from './text-similarity.js'

interface Pair {
  readonly before: Paragraph
  readonly after: Paragraph
}

enum Step { Pair, SkipBase, SkipVersion }

export class ParagraphAligner {
  private readonly similarity = new TextSimilarity()
  private readonly threshold = 0.6

  /** 先用完全相同的段落划分区间，改写的段落只能在各自区间内配对。 */
  align(base: readonly Paragraph[], version: readonly Paragraph[]): Pair[] {
    const pairs: Pair[] = []
    let i = 0
    let j = 0

    const matchChanges = (baseEnd: number, versionEnd: number) => {
      if (i === baseEnd || j === versionEnd) return
      if (baseEnd - i === 1 && versionEnd - j === 1) {
        // 两边各剩一段，整段重写也算修改。
        pairs.push({ before: base[i], after: version[j] })
        return
      }
      const matches = this.orderedPairs(base.slice(i, baseEnd), version.slice(j, versionEnd), (a, b) => {
        const score = this.similarity.compare(a, b)
        return score >= this.threshold ? score : 0
      })
      for (const match of matches) pairs.push(match)
    }

    for (const pair of this.exactPairs(base, version)) {
      matchChanges(pair.before.index, pair.after.index)
      pairs.push(pair)
      i = pair.before.index + 1
      j = pair.after.index + 1
    }
    matchChanges(base.length, version.length)
    return pairs
  }

  private *exactPairs(base: readonly Paragraph[], version: readonly Paragraph[]): Generator<Pair> {
    // 常见的局部改动只需在中间一小段做 LCS，首尾连续相同的部分直接配对。
    let start = 0
    let endA = base.length
    let endB = version.length
    while (start < endA && start < endB && base[start].text === version[start].text) {
      yield { before: base[start], after: version[start] }
      start++
    }
    while (endA > start && endB > start && base[endA - 1].text === version[endB - 1].text) {
      endA--
      endB--
    }
    if (start < endA && start < endB) {
      const originals = base.slice(start, endA)
      const edits = version.slice(start, endB)
      // 全部段落都改过时，不用为寻找相同段落分配整张表。
      const texts = new Set(originals.map(p => p.text))
      if (edits.some(p => texts.has(p.text))) {
        yield* this.orderedPairs(originals, edits, (a, b) => a === b ? 1 : 0)
      }
    }
    while (endA < base.length) yield { before: base[endA++], after: version[endB++] }
  }

  /** 两次配对都要保持顺序。分数为 0 表示不能配对，其他分数在 (0, 1] 内。 */
  private orderedPairs(
    base: readonly Paragraph[],
    version: readonly Paragraph[],
    score: (a: string, b: string) => number,
  ): Pair[] {
    const m = base.length
    const n = version.length
    if (!m || !n) return []

    // 两边一样长且逐段都能配对时，这是唯一能按顺序配满的方案。
    if (m === n && base.every((p, i) => score(p.text, version[i].text) > 0)) {
      return base.map((before, i) => ({ before, after: version[i] }))
    }

    // 先让配对数最多，再选总相似度最高的方案。多配一对的权重超过全部相似度之和。
    const pairWeight = Math.min(m, n) + 1
    const steps = new Uint8Array(m * n)
    let next = new Float64Array(n + 1)
    let row = new Float64Array(n + 1)
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        const similarity = score(base[i].text, version[j].text)
        const paired = next[j + 1] + pairWeight + similarity
        // 同分时优先配对当前位置，避免重复段落在多次比较时跳位。
        if (similarity > 0 && paired >= next[j] && paired >= row[j + 1]) {
          row[j] = paired
          steps[i * n + j] = Step.Pair
        } else if (next[j] >= row[j + 1]) {
          row[j] = next[j]
          steps[i * n + j] = Step.SkipBase
        } else {
          row[j] = row[j + 1]
          steps[i * n + j] = Step.SkipVersion
        }
      }
      const previous = next
      next = row
      row = previous
    }

    const pairs: Pair[] = []
    let i = 0
    let j = 0
    while (i < m && j < n) {
      const step = steps[i * n + j]
      if (step === Step.SkipBase) i++
      else if (step === Step.SkipVersion) j++
      else pairs.push({ before: base[i++], after: version[j++] })
    }
    return pairs
  }
}
