import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { CommandDefinition, DshContext, ExecutionContext, JsonSchema, ToolDefinition } from '../../src/plugin/dsh-types.js'
import type { ScannedDocx } from '../../src/plugin/file-scanner.js'
import plugin, { apply, inject, name, type DocGitPluginConfig } from '../../src/plugin/index.js'
import type { MergeJobRecord } from '../../src/plugin/job-manager.js'
import { MockDocumentEngine } from '../../src/plugin/mock-engine.js'
import type { CompareResult, ExportResult } from '../../src/shared/index.js'

const toolNames = [
  'docgit_scan_files', 'docgit_compare', 'docgit_save_suggestions',
  'docgit_open_arbitration', 'docgit_status', 'docgit_export',
]
const input = {
  baseFilePath: '报告_原稿.docx',
  versions: [
    { versionId: 'zhang', authorLabel: '张三', filePath: '报告_张三.docx' },
    { authorLabel: '李四', filePath: '报告_李四.docx' },
  ],
}
const suggestion = {
  conflictId: 'budget', category: 'contradictory', analysis: '数值不一致。',
  suggestedText: null, recommendation: '请核对财务批复。',
}
const meeting = {
  conflictId: 'meeting', category: 'complementary', analysis: '会议频率可调整。',
  suggestedText: '双周开会。\r\n记录纪要。', recommendation: '保留会议。',
}

interface Progress {
  jobId: string
  status: string
  resolvedCount: number
  pendingCount: number
  totalConflicts: number
  arbitrationUrl?: string
  exportResult?: ExportResult
}

interface Outputs {
  docgit_scan_files: { directory: string; files: ScannedDocx[] }
  docgit_compare: { jobId: string } & Pick<CompareResult, 'conflicts' | 'summary'>
  docgit_save_suggestions: { jobId: string; savedCount: number; arbitrationUrl: string }
  docgit_open_arbitration: Progress & { arbitrationUrl: string }
  docgit_status: { jobs: Progress[] }
  docgit_export: ExportResult
}

function checkSchema(schema: JsonSchema) {
  assert.ok(!('$ref' in schema) && !('anyOf' in schema))
  if ('oneOf' in schema) {
    assert.deepEqual(schema.oneOf, [{ type: 'string' }, { type: 'null' }])
  } else if (schema.type === 'object') {
    assert.equal(schema.additionalProperties, false)
    for (const key of schema.required) assert.ok(Object.hasOwn(schema.properties, key))
    Object.values(schema.properties).forEach(checkSchema)
  } else if (schema.type === 'array') {
    checkSchema(schema.items)
  } else {
    assert.ok(['integer', 'string', 'boolean', 'null'].includes(schema.type))
  }
}

// 对所有成功调用检查实际返回值，避免声明与持久化数据的字段发生偏移。
function checkOutput(schema: JsonSchema, value: unknown) {
  if ('oneOf' in schema) {
    assert.ok(value === null || typeof value === 'string')
  } else if (schema.type === 'object') {
    assert.ok(value && typeof value === 'object' && !Array.isArray(value))
    for (const key of schema.required) assert.ok(Object.hasOwn(value, key), key)
    for (const [key, field] of Object.entries(value)) {
      assert.ok(Object.hasOwn(schema.properties, key), key)
      checkOutput(schema.properties[key], field)
    }
  } else if (schema.type === 'array') {
    assert.ok(Array.isArray(value))
    value.forEach(item => checkOutput(schema.items, item))
  } else if (schema.type === 'integer') {
    assert.ok(Number.isInteger(value))
  } else {
    assert.equal(typeof value, schema.type)
    if (schema.type === 'string' && schema.enum) assert.ok(schema.enum.includes(String(value)))
  }
}

async function workspace(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'docgit-cordis-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  for (const file of [input.baseFilePath, ...input.versions.map(v => v.filePath), '~$报告.docx', 'merged_2.docx']) {
    await writeFile(join(directory, file), file)
  }
  return directory
}

function host(t: TestContext, config?: DocGitPluginConfig, services: Pick<DshContext, 'workingDirectory' | 'get'> = {}) {
  const tools = new Map<string, ToolDefinition>()
  const commands = new Map<string, CommandDefinition>()
  const effects: Array<() => void | Promise<void>> = []
  const disposed: string[] = []
  function registry<T extends { name: string }>(entries: Map<string, T>) {
    return {
      register(definition: T) {
        assert.ok(!entries.has(definition.name))
        entries.set(definition.name, definition)
        return () => {
          disposed.push(definition.name)
          entries.delete(definition.name)
        }
      },
    }
  }
  const context: DshContext = {
    ...services,
    tools: registry(tools),
    commands: registry(commands),
    effect(callback) {
      const dispose = callback()
      if (dispose) effects.push(dispose)
      return () => {
        if (dispose && effects.includes(dispose)) {
          effects.splice(effects.indexOf(dispose), 1)
          return dispose()
        }
      }
    },
  }
  async function unload() {
    for (const dispose of effects.splice(0).reverse()) await dispose()
  }
  t.after(unload)
  plugin.apply(context, config)

  async function call<K extends keyof Outputs>(toolName: K, args: unknown, exec: ExecutionContext = {}) {
    const tool = tools.get(toolName)!
    const value = await tool.execute(args, exec)
    assert.deepEqual(JSON.parse(JSON.stringify(value)), value)
    checkOutput(tool.output.schema, value)
    const blocks = tool.output.render(args, value)
    assert.ok(blocks.length && blocks.every(block => block.type === 'text' && block.text.length))
    return value as Outputs[K]
  }
  const command = (rawInput: string, exec: ExecutionContext = {}) =>
    commands.get('docgit')!.handler({ ...exec, rawInput })
  return { tools, commands, call, command, unload, disposed }
}

test('Cordis 入口只依赖 tools 和 commands，注册六个封闭 Schema 工具和一个命令并全部回收', async t => {
  assert.equal(name, 'docgit')
  assert.deepEqual(inject, ['tools', 'commands'])
  assert.deepEqual(plugin, { name, inject, apply })
  const { tools, commands, disposed, unload, call } = host(t)
  assert.deepEqual([...tools.keys()].sort(), [...toolNames].sort())
  assert.deepEqual([...commands.keys()], ['docgit'])
  assert.equal(commands.get('docgit')!.input?.hint, 'list | open <jobId>')
  for (const tool of tools.values()) {
    assert.ok(tool.description.trim())
    for (const schema of [tool.parameters, tool.output.schema]) {
      assert.equal(schema.type, 'object')
      checkSchema(schema)
    }
  }
  assert.equal((await call('docgit_scan_files', {})).directory, process.cwd())
  await unload()
  assert.equal(tools.size + commands.size, 0)
  assert.deepEqual(disposed.sort(), [...toolNames, 'docgit'].sort())
})

test('工具串行完成扫描、比较、增量建议、HTTP 人工裁决、导出和查询', async t => {
  const root = await workspace(t)
  const { tools, call, command } = host(t, { workspaceDir: root, engineFactory: () => new MockDocumentEngine() })
  const scan = await call('docgit_scan_files', { directory: '.' })
  assert.equal(scan.directory, root)
  assert.equal(scan.files.length, 3)
  assert.equal(scan.files.find(f => f.isLikelyBase)?.filePath, join(root, input.baseFilePath))
  assert.ok(scan.files.some(f => f.authorLabel === '李四'))
  const result = await call('docgit_compare', input)
  const { jobId, summary, conflicts } = result
  assert.equal(summary.conflictCount, 2)
  assert.ok(conflicts.every(c => c.contextBefore.length && c.contextAfter.length && c.candidates.length))
  assert.equal(conflicts[0].candidates[0].sources[0].versionId, 'zhang')
  const guidance = tools.get('docgit_compare')!.output.render(input, result).map(b => b.text).join('\n')
  for (const term of ['complementary', 'contradictory', 'wording', '5万', '3万', '折中', 'docgit_save_suggestions', '人工仲裁']) {
    assert.ok(guidance.includes(term), term)
  }
  const initial = (await call('docgit_status', { jobId })).jobs[0]
  assert.equal(initial.pendingCount, 2)
  assert.equal(initial.arbitrationUrl, undefined)
  await assert.rejects(call('docgit_export', { jobId }), /UNRESOLVED_CONFLICT/)

  const saved = await call('docgit_save_suggestions', { jobId, suggestions: [suggestion, meeting] })
  assert.equal(saved.savedCount, 2)
  assert.match(saved.arbitrationUrl, /^http:\/\/127\.0\.0\.1:\d+\/jobs\//)
  assert.equal((await fetch(saved.arbitrationUrl)).status, 200)
  const api = new URL('/api/jobs/' + jobId, saved.arbitrationUrl)
  const update = await call('docgit_save_suggestions', { jobId, suggestions: [{ ...suggestion, analysis: '已核实。' }] })
  assert.equal(update.savedCount, 1)
  assert.equal(update.arbitrationUrl, saved.arbitrationUrl)
  const job: MergeJobRecord = await (await fetch(api)).json()
  assert.equal(job.aiSuggestions.budget.analysis, '已核实。')
  assert.equal(job.aiSuggestions.meeting.suggestedText, '双周开会。\n记录纪要。')
  const candidate = conflicts[0].candidates[0]
  const response = await fetch(api + '/decisions', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ decisions: [
      { conflictId: 'budget', choice: 'take_candidate', selectedCandidateId: candidate.candidateId, finalText: candidate.text },
      { conflictId: 'meeting', choice: 'accept_ai', finalText: job.aiSuggestions.meeting.suggestedText },
    ] }),
  })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).resolvedCount, 2)
  const output = await call('docgit_export', { jobId, outputPath: '终稿.docx' })
  assert.equal(output.outputDocxPath, join(root, '终稿.docx'))
  assert.equal(output.reportMarkdownPath, join(root, '终稿.report.md'))
  assert.equal(await readFile(output.outputDocxPath, 'utf8'), input.baseFilePath)
  assert.match(await readFile(output.reportMarkdownPath, 'utf8'), /双周开会/)
  assert.equal(output.stats.resolvedConflicts, 2)
  const status = (await call('docgit_status', { jobId })).jobs[0]
  assert.equal(status.status, 'exported')
  assert.equal(status.pendingCount, 0)
  assert.equal(status.arbitrationUrl, saved.arbitrationUrl)
  assert.deepEqual(status.exportResult, output)
  assert.match((await command('list')).text!, /终稿\.report\.md/)
})

test('/docgit 支持空输入、list 与无 AI 直接打开，非法命令和不存在的任务返回错误', async t => {
  const { call, command } = host(t, {
    workspaceDir: await workspace(t), engineFactory: () => new MockDocumentEngine(),
  })
  assert.match((await command('')).text!, /暂无/)
  const { jobId } = await call('docgit_compare', input)
  const list = await command('  list ')
  assert.equal(list.kind, 'success')
  assert.deepEqual(await command('   '), list)
  assert.ok(list.text!.includes(jobId) && list.text!.includes('compared') && list.text!.includes('0/2'))
  assert.ok(list.text!.includes('/docgit open ' + jobId))
  for (const value of ['open', 'close', 'open a b', 'list 1', 'open ../invalid']) {
    assert.deepEqual(await command(value), { kind: 'error', text: '用法：/docgit [list | open <jobId>]' })
  }
  const absent = await command('open absent')
  assert.equal(absent.kind, 'error')
  assert.match(absent.text!, /FILE_NOT_FOUND/)
  const opened = await command('  open  ' + jobId + ' ')
  assert.equal(opened.kind, 'success')
  assert.equal(new URL(opened.text!).pathname, '/jobs/' + jobId)
  assert.match(await (await fetch(opened.text!)).text(), /冲突仲裁/)
  const status = (await call('docgit_status', {})).jobs[0]
  assert.equal(status.status, 'arbitrating')
  assert.equal(status.arbitrationUrl, opened.text)
  assert.equal(status.pendingCount, 2)
  assert.deepEqual(await call('docgit_open_arbitration', { jobId }), status)
})

test('按每次调用的 session 解析目录，同一目录复用引擎和端口，跨目录隔离，卸载释放所有监听', async t => {
  const a = await workspace(t)
  const b = await workspace(t)
  const paths = new Map<unknown, string>([['A', a], ['B', b]])
  const created: string[] = []
  const { call, command, unload, tools, commands, disposed } = host(t, {
    workspaceDir: join(a, 'unused'),
    engineFactory(directory) {
      created.push(directory)
      return new MockDocumentEngine()
    },
  }, { workingDirectory: { defaultDirectory: b, get: session => paths.get(session)! } })
  const first = { agent: { session: 'A' } }
  const second = { agent: { session: 'B' } }
  assert.deepEqual(created, [])
  const one = await call('docgit_compare', input, first)
  const two = await call('docgit_compare', input, second)
  assert.deepEqual((await call('docgit_status', {}, first)).jobs.map(j => j.jobId), [one.jobId])
  assert.deepEqual((await call('docgit_status', {})).jobs.map(j => j.jobId), [two.jobId])
  await assert.rejects(call('docgit_status', { jobId: one.jobId }, second), /FILE_NOT_FOUND/)
  assert.equal((await command('open ' + two.jobId, first)).kind, 'error')
  const urlA = (await call('docgit_open_arbitration', { jobId: one.jobId }, first)).arbitrationUrl
  const urlB = (await command('open ' + two.jobId, second)).text!
  assert.notEqual(new URL(urlA).port, new URL(urlB).port)
  assert.equal((await fetch(new URL('/api/jobs/' + two.jobId, urlA))).status, 404)
  paths.set('A', b)
  assert.equal((await command('open ' + two.jobId, first)).text, urlB)
  assert.deepEqual(created, [a, b])
  const stale = tools.get('docgit_open_arbitration')!
  for (const url of [urlA, urlB]) assert.equal((await fetch(url)).status, 200)
  await unload()
  assert.equal(tools.size + commands.size, 0)
  assert.deepEqual(disposed.sort(), [...toolNames, 'docgit'].sort())
  await assert.rejects(stale.execute({ jobId: two.jobId }, second), /卸载/)
  for (const url of [urlA, urlB]) await assert.rejects(fetch(url))
})

test('可选服务通过 Cordis get 读取，单份修改版可无冲突直接导出', async t => {
  const root = await workspace(t)
  const { call, tools } = host(t, {
    workspaceDir: join(root, 'unused'), engineFactory: () => new MockDocumentEngine(),
  }, {
    get(key) {
      assert.equal(key, 'workingDirectory')
      return { defaultDirectory: root }
    },
  })
  const single = { ...input, versions: input.versions.slice(0, 1), outputPath: '直接导出.docx' }
  const result = await call('docgit_compare', single)
  assert.match(tools.get('docgit_compare')!.output.render(single, result)[0].text, /docgit_export/)
  const output = await call('docgit_export', { jobId: result.jobId })
  assert.equal(output.outputDocxPath, join(root, single.outputPath))
  assert.equal(output.stats.resolvedConflicts, 0)
  assert.equal((await call('docgit_status', {})).jobs[0].arbitrationUrl, undefined)
})

test('所有工具拒绝非法参数和已取消的执行，命令取消不创建工作区', async t => {
  const { tools, command, call } = host(t, {
    engineFactory() { throw new Error('不应创建引擎') },
  })
  const signal = AbortSignal.abort()
  for (const tool of tools.values()) {
    await assert.rejects(tool.execute({}, { signal }), { name: 'AbortError' })
    for (const invalid of [null, [], { unknown: 1 }]) {
      await assert.rejects(tool.execute(invalid, {}), /必须是对象|不支持字段|缺少必填字段/)
    }
  }
  assert.equal((await command('list', { signal })).kind, 'error')
  await assert.rejects(call('docgit_scan_files', { directory: 1 }), /directory/)
  await assert.rejects(call('docgit_compare', { ...input, versions: [] }), /versions/)
  await assert.rejects(call('docgit_compare', { ...input, versions: [{ filePath: 'a.docx' }] }), /authorLabel/)
  await assert.rejects(call('docgit_save_suggestions', {
    jobId: 'test', suggestions: [{ ...suggestion, category: 'unknown' }],
  }), /category/)
  await assert.rejects(call('docgit_save_suggestions', {
    jobId: 'test', suggestions: [{ ...suggestion, suggestedText: false }],
  }), /suggestedText/)
  await assert.rejects(call('docgit_open_arbitration', { jobId: '../outside' }), /jobId/)
  await assert.rejects(call('docgit_status', { jobId: 1 }), /jobId/)
  await assert.rejects(call('docgit_export', { jobId: 'test', outputPath: ' ' }), /outputPath/)
})
