const $ = selector => document.querySelector(selector)
const jobId = location.pathname.split('/').at(-1)
const api = '/api/jobs/' + encodeURIComponent(jobId)
const kinds = { modify_modify: '改写冲突', modify_delete: '删改冲突', insert_insert: '插入冲突' }
const categories = { contradictory: '实质矛盾', complementary: '内容互补', wording: '措辞差异' }
const operations = { insert: '新增', modify: '改写', delete: '删除' }
const normalize = text => text.replace(/\r\n?/g, '\n')
const number = n => String(n).padStart(2, '0')
const position = index => index === -1 ? '文首' : '第 ' + (index + 1) + ' 段'
let job, current, timer, toastTimer
let conflicts = []
let filter = 'all'
let preview = false
let busy = false
let saving = false
let saveError = false
const drafts = new Map()
const decision = c => drafts.get(c.conflictId) ?? job.decisions[c.conflictId]
const suggestion = c => job.aiSuggestions[c.conflictId]

function element(tag, className, text) {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (text != null) el.textContent = text
  return el
}

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  const use = document.createElementNS(ns, 'use')
  use.setAttribute('href', '#' + name)
  svg.setAttribute('aria-hidden', 'true')
  svg.append(use)
  return svg
}

function badge(source) {
  const index = job.compareResult.versions.findIndex(v => v.versionId === source.versionId)
  const chip = element('span', 'author color-' + (Math.max(0, index) % 6), source.authorLabel)
  chip.title = source.versionId
  return chip
}

function paragraphs(container, text) {
  for (const line of normalize(text).split('\n')) {
    container.append(element('p', line ? '' : 'blank', line || '（空白段落）'))
  }
}

async function request(path = '', method = 'GET', body) {
  const response = await fetch(api + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body && JSON.stringify(body),
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.message || '请求失败')
  return data
}

function toast(message) {
  clearTimeout(toastTimer)
  $('#toast').textContent = message
  $('#toast').hidden = false
  toastTimer = setTimeout(() => { $('#toast').hidden = true }, 3000)
}

function showError(error, retry) {
  $('#error span').textContent = error.message
  $('#error').hidden = false
  $('#retry').onclick = retry
  $('#discard').hidden = !saveError
}

// 用最长公共子序列标注字符变化。先剥离共同首尾，限制长段落的矩阵开销。
function diff(target, before, after) {
  const a = Array.from(normalize(before))
  const b = Array.from(normalize(after))
  let start = 0, endA = a.length, endB = b.length
  while (start < endA && a[start] === b[start]) start++
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  target.append(a.slice(0, start).join(''))
  const m = endA - start, n = endB - start
  if (!m || !n || m * n > 1_000_000) {
    if (m) target.append(element('del', '', a.slice(start, endA).join('')))
    if (n) target.append(element('ins', '', b.slice(start, endB).join('')))
  } else {
    const width = n + 1
    const lengths = new Uint32Array((m + 1) * width)
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        const k = i * width + j
        lengths[k] = a[start + i] === b[start + j]
          ? 1 + lengths[k + width + 1] : Math.max(lengths[k + width], lengths[k + 1])
      }
    }
    let i = 0, j = 0, run
    while (i < m || j < n) {
      const k = i * width + j
      let tag, char
      if (i < m && j < n && a[start + i] === b[start + j]) {
        tag = 'span'
        char = a[start + i++]
        j++
      } else if (j === n || (i < m && lengths[k + width] >= lengths[k + 1])) {
        tag = 'del'
        char = a[start + i++]
      } else {
        tag = 'ins'
        char = b[start + j++]
      }
      if (run?.localName !== tag) {
        run = element(tag)
        target.append(run)
      }
      run.append(char)
    }
  }
  target.append(a.slice(endA).join(''))
}

function eligible(c) {
  const s = suggestion(c)
  return !decision(c) && ['complementary', 'wording'].includes(s?.category) && s.suggestedText?.trim()
}

function visibleConflicts() {
  if (filter === 'pending') return conflicts.filter(c => !decision(c))
  if (filter === 'contradictory') return conflicts.filter(c => suggestion(c)?.category === filter)
  return conflicts
}

function renderStatus() {
  const total = conflicts.length
  const resolved = conflicts.filter(decision).length
  const remaining = total - resolved
  const unsaved = drafts.size > 0 || saving
  $('#count').textContent = '已裁决 ' + resolved + ' / ' + total
  $('#meter').max = total || 1
  $('#meter').value = total ? resolved : 1
  $('#total').textContent = total
  $('#remaining').textContent = remaining ? remaining + ' 条未决' : '全部已决'
  $('#export').disabled = busy || unsaved || remaining > 0
  $('#export').title = remaining ? '还有 ' + remaining + ' 条冲突待裁决' : unsaved ? '请等待草稿保存' : job.defaultOutputPath
  $('#batch').disabled = busy || unsaved || !conflicts.some(eligible)
  $('#refresh-job').disabled = busy || unsaved
  $('#save-state').textContent = saveError ? '草稿未保存' : unsaved ? '正在保存…' : current && decision(current) ? '草稿已保存' : '自动保存'
  $('#show-result').hidden = !job.exportResult
  $('#review-tab').setAttribute('aria-pressed', !preview)
  $('#preview-tab').setAttribute('aria-pressed', preview)
  $('#next-open').disabled = !conflicts.some(c => c !== current && !decision(c))
}

function renderList() {
  $('#filters').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', filter === b.dataset.filter))
  const items = visibleConflicts()
  const list = $('#conflicts')
  list.replaceChildren()
  if (!items.length) list.append(element('p', 'empty', conflicts.length ? '此筛选下没有冲突' : '没有冲突'))
  for (const c of items) {
    const button = element('button', 'item')
    button.setAttribute('aria-current', c === current && !preview)
    const row = element('span', 'row')
    const status = element('span', decision(c) ? 'resolved' : 'pending', decision(c) ? '已决' : '未决')
    status.prepend(icon(decision(c) ? 'check' : 'pending'))
    row.append(element('strong', '', '#' + number(c.ordinal)), element('span', 'tag ' + c.kind, kinds[c.kind]), status)
    const excerpt = c.baseText ?? c.candidates[0]?.text
    button.append(row, element('span', 'excerpt', excerpt || '（空白段落）'))
    button.onclick = () => select(c)
    list.append(button)
  }
  const index = items.indexOf(current)
  $('#prev').disabled = index <= 0
  $('#next').disabled = index === items.length - 1 || !items.length
  $('#position').textContent = (current?.ordinal ?? 0) + ' / ' + conflicts.length
}

function select(c) {
  if (drafts.size && !saveError) flush()
  preview = false
  current = c
  render()
  $('main').scrollTop = 0
  $('#conflicts [aria-current=true]')?.scrollIntoView({ block: 'nearest' })
}

function move(step) {
  const items = visibleConflicts()
  const index = items.indexOf(current)
  const target = items[index + step]
  if (target) select(target)
}

function renderAdvice() {
  const s = suggestion(current)
  $('#analysis').hidden = !s
  if (!s) return
  $('#category').textContent = categories[s.category]
  $('#category').className = 'tag ' + s.category
  const box = $('#advice')
  box.replaceChildren()
  paragraphs(box, s.analysis)
  if (s.suggestedText !== null) {
    const proposed = element('div', 'proposal')
    proposed.append(element('strong', '', '融合建议'))
    paragraphs(proposed, s.suggestedText)
    box.append(proposed)
  }
  if (s.recommendation) box.append(element('p', 'recommendation', s.recommendation))
}

function options() {
  const items = [{ label: '保留原稿', choice: 'keep_base', finalText: current.baseText }]
  for (const c of current.candidates) {
    const names = c.sources.map(s => s.authorLabel).join('、')
    const deleted = c.operation === 'delete'
    items.push({
      label: deleted ? '删除本段（' + names + '）' : '采用 ' + names,
      choice: deleted ? 'delete' : 'take_candidate', selectedCandidateId: c.candidateId, finalText: c.text,
    })
  }
  const s = suggestion(current)
  if (s?.suggestedText != null) items.push({ label: '采纳 AI 建议', choice: 'accept_ai', finalText: s.suggestedText })
  items.push({ label: '手动编辑', choice: 'custom', finalText: decision(current)?.finalText ?? current.baseText ?? '' })
  return items
}

function renderComparison() {
  $('#title').textContent = '冲突 ' + number(current.ordinal)
  $('#kind').textContent = kinds[current.kind]
  $('#kind').className = 'tag ' + current.kind
  $('#location').textContent = position(current.baseParagraphIndex)
  const context = $('#context-text')
  context.replaceChildren()
  $('#contexts').hidden = !current.contextBefore.length && !current.contextAfter.length
  for (const [label, lines] of [['前文', current.contextBefore], ['后文', current.contextAfter]]) {
    if (!lines.length) continue
    context.append(element('strong', '', label))
    lines.forEach(line => paragraphs(context, line))
  }

  const cards = $('#cards')
  cards.replaceChildren()
  const choices = options()
  for (const [i, candidate] of [null, ...current.candidates].entries()) {
    const card = element('button', 'version')
    const top = element('span', 'badges')
    if (candidate) top.append(...candidate.sources.map(badge))
    else top.append(icon('file'), '原稿')
    if (i < 3) top.append(element('kbd', '', i + 1))
    const body = element('span', 'prose')
    if (!candidate) body.textContent = current.baseText === null ? '（此处无原文）' : current.baseText || '（空白段落）'
    else if (candidate.operation === 'delete') body.append(element('span', 'deleted', '该版本删除了本段'))
    else {
      diff(body, current.baseText ?? '', candidate.text)
      if (candidate.text === '') body.append(element('span', 'blank', '（空白段落）'))
    }
    card.append(top, body)
    card.setAttribute('aria-label', choices[i].label)
    card.onclick = () => choose(i)
    cards.append(card)
  }
  $('#choices').replaceChildren(...choices.map((item, i) => {
    const button = element('button', item.choice, item.label)
    button.onclick = () => choose(i)
    return button
  }))
  renderAdvice()
  updateSelection(true)
}

function updateSelection(fill) {
  const d = decision(current)
  const choices = options()
  for (const group of [$('#cards'), $('#choices')]) {
    Array.from(group.children).forEach((button, i) => {
      const item = choices[i]
      const selected = d?.choice === item.choice && (item.selectedCandidateId === d.selectedCandidateId
        || (d.choice === 'delete' && !d.selectedCandidateId))
      button.setAttribute('aria-pressed', selected)
    })
  }
  const removed = d?.finalText === null
  const editor = $('#editor')
  if (fill) editor.value = d?.finalText ?? ''
  editor.disabled = removed
  editor.placeholder = removed ? (current.baseText === null ? '此处不插入段落' : '本段将被删除') : '选择上方方案，或直接输入最终文本'
  $('#hint').textContent = removed ? '如需恢复，请选择其他方案' : d?.finalText === '' ? '将保留一个空白段落'
    : d?.choice === 'accept_ai' && d.finalText !== suggestion(current)?.suggestedText ? '建议已更新，当前保留采纳时的文本'
    : '编辑后自动保存，换行将生成新段落'
}

function renderPreview() {
  const changes = job.compareResult.autoMerged.map(item => ({
    index: item.baseParagraphIndex, text: item.afterText, label: '自动' + operations[item.operation], sources: item.sources,
  }))
  let remaining = 0
  for (const c of conflicts) {
    const d = decision(c)
    if (!d) {
      remaining++
      continue
    }
    const candidate = c.candidates.find(item => item.candidateId === d.selectedCandidateId)
    const labels = { keep_base: '保留原稿', accept_ai: 'AI 融合', custom: '人工编辑', delete: '人工删除', take_candidate: '采纳候选' }
    changes.push({
      index: c.baseParagraphIndex, text: d.finalText, sources: candidate?.sources ?? [],
      label: labels[d.choice], conflict: c,
    })
  }
  $('#summary').textContent = changes.length + ' 项变更' + (remaining ? ' · 未列出 ' + remaining + ' 条未决冲突' : '')
  const container = $('#changes')
  container.replaceChildren()
  if (!changes.length) container.append(element('div', 'empty', '暂无可预览的变更'))
  for (const item of changes.sort((a, b) => a.index - b.index)) {
    const block = element('article', 'change')
    const head = element('div', 'badges')
    head.append(position(item.index), element('span', 'tag', item.label), ...item.sources.map(badge))
    if (item.conflict) {
      const edit = element('button', '', '查看裁决')
      edit.onclick = () => {
        filter = 'all'
        select(item.conflict)
      }
      head.append(edit)
    }
    block.append(head)
    if (item.text === null) block.append(element('p', 'deleted', item.conflict?.baseText === null ? '此处不插入段落' : '删除本段'))
    else paragraphs(block, item.text)
    container.append(block)
  }
}

function render() {
  $('.workspace').hidden = false
  $('#review').hidden = preview || !current
  $('#preview').hidden = !preview
  $('#empty').hidden = preview || !!current
  $('#empty').textContent = conflicts.length ? '此筛选下没有冲突' : '没有冲突，可以直接导出或查看合并总览。'
  renderStatus()
  renderList()
  if (preview) renderPreview()
  else if (current) renderComparison()
}

function choose(index) {
  const { label, ...item } = options()[index]
  draft(item, false)
  if (item.choice === 'custom') $('#editor').focus()
}

function draft(item, typing) {
  if (busy) return
  const conflictId = current.conflictId
  const previous = decision(current)
  const note = previous?.note
  drafts.set(conflictId, { conflictId, ...item, ...(note === undefined ? {} : { note }) })
  updateSelection(!typing)
  if (!previous) renderList()
  renderStatus()
  clearTimeout(timer)
  if (typing) timer = setTimeout(flush, 400)
  else flush()
}

// 串行提交，保存期间的新输入保留在 drafts 中，下轮继续写入。
async function flush() {
  clearTimeout(timer)
  if (saving || !drafts.size) return
  saving = true
  saveError = false
  $('#error').hidden = true
  renderStatus()
  try {
    while (drafts.size) {
      const decisions = [...drafts.values()]
      const result = await request('/decisions', 'PUT', { decisions })
      // 建议只在主动刷新后替换，避免用户点选时采纳尚未展示的新文本。
      job.decisions = result.job.decisions
      job.status = result.status
      for (const d of decisions) {
        if (drafts.get(d.conflictId) === d) drafts.delete(d.conflictId)
      }
    }
  } catch (error) {
    saveError = true
    showError(error, flush)
  } finally {
    saving = false
    renderStatus()
  }
}

function lock(value) {
  busy = value
  $('.workspace').inert = value
  if (job) renderStatus()
}

async function load() {
  if (busy || drafts.size) return
  lock(true)
  $('#error').hidden = true
  try {
    const initial = !job
    job = await request()
    const result = job.compareResult
    conflicts = [...result.conflicts]
      .sort((a, b) => a.baseParagraphIndex - b.baseParagraphIndex)
      .map((c, i) => ({ ...c, ordinal: i + 1 }))
    const visible = visibleConflicts()
    current = visible.find(c => c.conflictId === current?.conflictId) ?? visible.find(c => !decision(c)) ?? visible[0]
    if (initial) preview = !conflicts.length
    const name = result.baseFilePath.split(/[/\\]/).at(-1)
    $('#filename').textContent = name
    $('#filename').title = result.baseFilePath
    document.title = name + ' · DocGit'
    $('#authors').replaceChildren(...result.versions.map(badge))
    render()
    if (!initial) toast('已刷新建议')
  } catch (error) {
    showError(error, load)
    if (!job) $('#filename').textContent = '无法加载任务'
  } finally {
    lock(false)
  }
}

function showResult() {
  const result = job.exportResult
  const stats = result.stats
  const output = $('#output')
  output.replaceChildren()
  for (const [label, path] of [['Word 终稿', result.outputDocxPath], ['溯源报告', result.reportMarkdownPath]]) {
    if (path) output.append(element('strong', '', label), element('p', 'path', path))
  }
  output.append(element('p', '', '未修改 ' + stats.unchanged + ' 段 · 自动合并 ' + stats.autoMerged
    + ' 项 · 已裁决 ' + stats.resolvedConflicts + ' 条 · 删除 ' + stats.deleted + ' 段'))
  for (const warning of result.warnings) output.append(element('p', 'warning', warning))
  $('#result').showModal()
}

$('#export').onclick = async () => {
  if (busy || drafts.size || saving || conflicts.some(c => !decision(c))) return
  lock(true)
  $('#error').hidden = true
  try {
    job.exportResult = await request('/export', 'POST', {})
    job.status = 'exported'
    showResult()
  } catch (error) {
    showError(error, () => $('#export').click())
  } finally {
    lock(false)
  }
}
$('#show-result').onclick = showResult
$('#batch').onclick = () => {
  for (const c of conflicts.filter(eligible)) {
    drafts.set(c.conflictId, { conflictId: c.conflictId, choice: 'accept_ai', finalText: suggestion(c).suggestedText })
  }
  render()
  flush()
}
$('#discard').onclick = () => {
  drafts.clear()
  saveError = false
  load()
}
$('#editor').oninput = event => draft({ choice: 'custom', finalText: normalize(event.target.value) }, true)
$('#editor').onblur = () => { if (!saveError) flush() }
window.addEventListener('beforeunload', event => {
  if (drafts.size) event.preventDefault()
})
$('#copy-prompt').onclick = async () => {
  const prompt = '请重新分析 DocGit 任务 jobId=' + jobId + ' 中的冲突 conflictId=' + current.conflictId
    + '。保留其他建议和人工裁决，调用 docgit_save_suggestions 仅更新这一条。我的补充要求是：'
  try {
    await navigator.clipboard.writeText(prompt)
    toast('已复制追问词，可粘贴到 DSH 会话')
  } catch {
    window.prompt('请复制以下追问词', prompt)
  }
}
$('#refresh-job').onclick = load
$('#prev').onclick = () => move(-1)
$('#next').onclick = () => move(1)
$('#next-open').onclick = () => {
  filter = 'all'
  const rest = conflicts.slice(conflicts.indexOf(current) + 1)
  select([...rest, ...conflicts].find(c => c !== current && !decision(c)))
}
$('#filters').onclick = event => {
  if (!event.target.dataset.filter) return
  filter = event.target.dataset.filter
  const visible = visibleConflicts()
  select(visible.includes(current) ? current : visible[0])
}
$('#review-tab').onclick = () => { if (job && !busy) select(current) }
$('#preview-tab').onclick = () => {
  if (!job || busy) return
  preview = true
  render()
  $('main').scrollTop = 0
}
window.addEventListener('keydown', event => {
  if (!current || preview || busy || $('#result').open || event.isComposing || event.metaKey || event.ctrlKey || event.altKey
    || event.target.matches('input,textarea,select') || event.target.isContentEditable) return
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    event.preventDefault()
    move(event.key === 'ArrowUp' ? -1 : 1)
  } else if (/^[123]$/.test(event.key) && Number(event.key) <= current.candidates.length + 1) {
    event.preventDefault()
    choose(Number(event.key) - 1)
  }
})

function theme(light) {
  document.documentElement.dataset.theme = light ? 'light' : 'dark'
  const toggle = $('#theme')
  toggle.replaceChildren(icon(light ? 'moon' : 'sun'))
  toggle.title = light ? '切换至深色主题' : '切换至浅色主题'
  toggle.setAttribute('aria-label', toggle.title)
}
$('#theme').onclick = () => {
  theme(document.documentElement.dataset.theme !== 'light')
  try { localStorage.setItem('docgit-theme', document.documentElement.dataset.theme) } catch {}
}
try { theme(localStorage.getItem('docgit-theme') === 'light') } catch { theme(false) }
load()
