import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { ArbitrationServer } from '../../src/plugin/http-server.js'
import { MergeJobManager } from '../../src/plugin/job-manager.js'
import { MockDocumentEngine } from '../../src/plugin/mock-engine.js'

const testRoot = fileURLToPath(new URL('../../', import.meta.url))
const webDir = join(basename(testRoot) === '.test-dist' ? dirname(testRoot) : testRoot, 'src', 'web')
const content = { 'Content-Type': 'application/json; charset=utf-8' }
const budget = { conflictId: 'budget', choice: 'take_candidate', selectedCandidateId: 'budget-5', finalText: '项目预算为5万元。' }
const meeting = { conflictId: 'meeting', choice: 'delete', selectedCandidateId: 'meeting-delete', finalText: null }

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'docgit-http-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const name of ['原稿.docx', '甲.docx', '乙.docx']) await writeFile(join(root, name), name)
  const manager = new MergeJobManager(root, new MockDocumentEngine())
  const job = await manager.createJob({
    baseFilePath: '原稿.docx',
    versions: [{ authorLabel: '甲', filePath: '甲.docx' }, { authorLabel: '乙', filePath: '乙.docx' }],
  })
  const server = new ArbitrationServer(manager)
  t.after(() => server.close())
  const [first, second] = await Promise.all([server.ensureStarted(), server.ensureStarted()])
  assert.deepEqual(first, second)
  assert.equal(first.url, 'http://127.0.0.1:' + first.port)
  return { ...first, manager, server, job, root, api: first.url + '/api/jobs/' + job.jobId }
}

function put(api: string, decisions: unknown[]) {
  return fetch(api + '/decisions', { method: 'PUT', headers: content, body: JSON.stringify({ decisions }) })
}

function post(api: string, body?: unknown) {
  return fetch(api + '/export', { method: 'POST', headers: body ? content : {}, body: JSON.stringify(body) })
}

async function expectError(response: Response, status: number, code: string) {
  assert.equal(response.status, status)
  assert.match(response.headers.get('content-type')!, /^application\/json/)
  const data = await response.json()
  assert.deepEqual(Object.keys(data).sort(), ['code', 'message'])
  assert.equal(data.code, code)
  assert.equal(typeof data.message, 'string')
  assert.ok(data.message.length > 0)
}

test('仲裁页、CSS 和 ESM 脚本可读，仅允许白名单路径和合法任务编号', async t => {
  const { server, url, job } = await fixture(t)
  assert.equal(server.jobUrl(job.jobId), url + '/jobs/' + job.jobId)
  assert.throws(() => server.jobUrl('../x'))
  const page = await fetch(server.jobUrl(job.jobId))
  assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8')
  const html = await page.text()
  assert.match(html, /冲突仲裁/)
  assert.match(html, /type="module" src="\/assets\/app.js"/)
  for (const [name, type] of [['styles.css', 'text/css'], ['app.js', 'application/javascript']]) {
    const res = await fetch(url + '/assets/' + name)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), type + '; charset=utf-8')
    assert.equal(await res.text(), await readFile(join(webDir, name), 'utf8'))
  }
  for (const path of ['/assets/index.html', '/assets/foo.js', '/assets/../package.json', '/assets/..%2Fapp.js',
    '/assets/%2e%2e%5cstyles.css', '/assets/app.js/other', '/jobs/a.b', '/jobs/..%2fsecret',
    '/api/jobs/%2e%2e%2fsecret', '/api/jobs/bad%00id', '/api/unknown']) {
    await expectError(await fetch(url + path), 404, 'NOT_FOUND')
  }
})

test('GET 读取任务，PUT 保存草稿并返回进度，POST 拦截未决冲突和覆盖源文件后可完整导出', async t => {
  const { api, job, root } = await fixture(t)
  const fetched = await fetch(api)
  assert.equal(fetched.status, 200)
  assert.deepEqual(await fetched.json(), job)
  await expectError(await post(api), 400, 'UNRESOLVED_CONFLICT')
  const first = await put(api, [budget])
  assert.equal(first.status, 200)
  const saved = await first.json()
  assert.equal(saved.status, 'arbitrating')
  assert.equal(saved.resolvedCount, 1)
  assert.equal(saved.totalConflicts, 2)
  assert.deepEqual(saved.job.decisions, { budget })
  assert.deepEqual(await (await fetch(api)).json(), saved.job)
  await expectError(await post(api, {}), 400, 'UNRESOLVED_CONFLICT')
  const second = await put(api, [meeting])
  assert.equal((await second.json()).resolvedCount, 2)
  await expectError(await post(api, { outputPath: '甲.docx' }), 400, 'OUTPUT_OVERWRITE_SOURCE')
  const response = await post(api, { outputPath: '终稿.docx' })
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.equal(result.outputDocxPath, join(root, '终稿.docx'))
  assert.equal(result.reportMarkdownPath, join(root, '终稿.report.md'))
  assert.equal(result.stats.deleted, 1)
  assert.equal(result.stats.resolvedConflicts, 2)
  assert.match(await readFile(result.reportMarkdownPath, 'utf8'), /meeting-delete/)
  assert.equal((await post(api)).status, 200)
  assert.equal((await (await fetch(api)).json()).status, 'exported')
})

test('不存在的任务响应 404，非法裁决或输出路径响应 400，不落盘', async t => {
  const { api, url, job } = await fixture(t)
  const missing = url + '/api/jobs/absent'
  for (const response of [await fetch(missing), await put(missing, [budget]), await post(missing)]) {
    await expectError(response, 404, 'FILE_NOT_FOUND')
  }
  for (const decisions of [[], [null], [budget, { ...meeting, finalText: '' }], [{ ...budget, note: 3 }],
    [{ ...budget, choice: 'unknown' }], [{ ...budget, selectedCandidateId: 'other' }]]) {
    await expectError(await put(api, decisions), 400, 'UNRESOLVED_CONFLICT')
  }
  await expectError(await post(api, { outputPath: 42 }), 400, 'INVALID_BODY')
  await expectError(await post(api, { path: '错误字段.docx' }), 400, 'INVALID_BODY')
  await expectError(await post(api, []), 400, 'INVALID_BODY')
  assert.deepEqual(await (await fetch(api)).json(), job)
})

test('两个写入接口均限制 JSON 类型、语法、来源和 2 MiB 实际字节数', async t => {
  const { api } = await fixture(t)
  const limit = 2 * 1024 * 1024
  for (const [action, method] of [['decisions', 'PUT'], ['export', 'POST']]) {
    const path = api + '/' + action
    await expectError(await fetch(path, { method, body: '{}' }), 400, 'INVALID_CONTENT_TYPE')
    await expectError(await fetch(path, { method, headers: content, body: '{' }), 400, 'INVALID_JSON')
    await expectError(await fetch(path, { method, headers: { ...content, Origin: 'https://example.org' }, body: '{}' }),
      400, 'INVALID_ORIGIN')
    await expectError(await fetch(path, { method, headers: content, body: '汉'.repeat(Math.ceil(limit / 3)) }),
      400, 'BODY_TOO_LARGE')
  }
  const valid = JSON.stringify({ decisions: [budget] })
  const body = valid + ' '.repeat(limit - Buffer.byteLength(valid))
  assert.equal((await fetch(api + '/decisions', { method: 'PUT', headers: content, body })).status, 200)
})

test('意外错误不向 API 泄漏堆栈或内部消息', async t => {
  const { manager, api } = await fixture(t)
  t.mock.method(manager, 'getJob', async () => { throw new Error('private-path') })
  const response = await fetch(api)
  assert.equal(response.status, 500)
  assert.deepEqual(await response.json(), { code: 'INTERNAL_ERROR', message: '本地服务处理请求失败' })
})

test('幂等启动与关闭、占用端口回退、webDir 覆盖、释放后可在原端口重启', async t => {
  const { server, root, manager, port, url, job } = await fixture(t)
  assert.throws(() => new ArbitrationServer(manager, { host: '0.0.0.0' }), /回环地址/)
  assert.deepEqual(await server.ensureStarted(), { url, port })
  await writeFile(join(root, 'index.html'), '自定义仲裁页')
  const other = new ArbitrationServer(manager, { host: '127.0.0.1', port, webDir: root })
  t.after(() => other.close())
  assert.notEqual((await other.ensureStarted()).port, port)
  assert.equal(await (await fetch(other.jobUrl(job.jobId))).text(), '自定义仲裁页')
  await Promise.all([server.close(), server.close()])
  await server.close()
  await assert.rejects(fetch(url + '/jobs/' + job.jobId))
  await other.close()
  assert.deepEqual(await other.ensureStarted(), { port, url })
  assert.equal(await (await fetch(other.jobUrl(job.jobId))).text(), '自定义仲裁页')
})
