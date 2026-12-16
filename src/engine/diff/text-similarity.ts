/** 用 Levenshtein 编辑距离计算相似度，结果在 0 到 1 之间。 */
export class TextSimilarity {
  compare(left: string, right: string): number {
    if (left === right) return 1
    if (!left || !right) return 0

    // 按 Unicode 码点计数，避免把一个生僻汉字拆成两个字符。
    const a = Array.from(left)
    const b = Array.from(right)
    const length = Math.max(a.length, b.length)

    // 略过相同的开头和结尾，但计算比例时仍使用完整段落的长度。
    let start = 0
    let endA = a.length
    let endB = b.length
    while (start < endA && start < endB && a[start] === b[start]) start++
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
      endA--
      endB--
    }
    const distance = this.distance(a.slice(start, endA), b.slice(start, endB))
    return (length - distance) / length
  }

  private distance(a: string[], b: string[]): number {
    if (a.length < b.length) return this.distance(b, a)
    if (!b.length) return a.length

    // 只存一行距离。更新前 row[j] 是上方的值，更新后是当前格的值。
    const row = new Uint32Array(b.length + 1)
    for (let j = 0; j <= b.length; j++) row[j] = j
    for (let i = 1; i <= a.length; i++) {
      let diagonal = row[0]
      row[0] = i
      for (let j = 1; j <= b.length; j++) {
        const above = row[j]
        row[j] = a[i - 1] === b[j - 1]
          ? diagonal
          : 1 + Math.min(diagonal, above, row[j - 1])
        diagonal = above
      }
    }
    return row[b.length]
  }
}
