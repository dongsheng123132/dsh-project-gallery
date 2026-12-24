// 图库 API 端到端测试：造一个假 sessions + 假 attachments，走真实 Request → Response 路径。
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { ensureThumb, clearThumbs, thumbsDir } from '../core/lib/thumbs.mjs'
import { createGalleryApi } from '../core/lib/api.mjs'

/** 造一张够真（体积过 2KB 噪声阈值）的 PNG，避免依赖外部图片库。 */
function makePng(width = 120, height = 120) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(zlib.crc32 ? zlib.crc32(body) : 0)
    return Buffer.concat([length, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // truecolor
  // 像素用随机噪声，保证压缩后仍 >2KB（扫描器的噪声阈值）
  const raw = crypto.randomBytes((width * 3 + 1) * height)
  for (let row = 0; row < height; row += 1) raw[row * (width * 3 + 1)] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const PNG_1PX = makePng()

function makeFixture({ original = false, log } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-api-'))
  const sessionsRoot = path.join(root, 'sessions')
  const attachmentsRoot = path.join(root, 'attachments')
  const storeDir = path.join(root, 'store')
  const workspaceDir = path.join(root, 'workspace')
  fs.mkdirSync(workspaceDir, { recursive: true })
  fs.writeFileSync(path.join(workspaceDir, 'design.png'), PNG_1PX)

  const sha = 'a'.repeat(64)
  const sha2 = 'b'.repeat(64)
  const attachDir = path.join(attachmentsRoot, sha.slice(0, 2))
  fs.mkdirSync(attachDir, { recursive: true })
  fs.writeFileSync(path.join(attachDir, sha), PNG_1PX)
  fs.mkdirSync(path.join(attachmentsRoot, sha2.slice(0, 2)), { recursive: true })
  fs.writeFileSync(path.join(attachmentsRoot, sha2.slice(0, 2), sha2), PNG_1PX)

  const projectDir = path.join(sessionsRoot, '--tmp-sg-workspace--')
  const sessionDir = path.join(projectDir, 'session-test')
  fs.mkdirSync(sessionDir, { recursive: true })
  const events = [
    { type: 'session', version: 4, id: 'session-test', createdAt: 1700000000000, cwd: workspaceDir },
    { type: 'session/title', time: 1700000001000, data: { title: '做一张首页设计稿' } },
    {
      type: 'user/message',
      time: 1700000002000,
      data: { turn: 1, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '把首页做成深色，截个图' }] },
    },
    { type: 'tool/call', time: 1700000003000, data: { turn: 1, step: 1, callId: 'call_a', name: 'read_image', arguments: '{}' } },
    {
      type: 'tool/result',
      time: 1700000004000,
      data: {
        turn: 1,
        step: 1,
        toolCallId: 'call_a',
        message: {
          role: 'tool',
          content: [
            {
              type: 'image',
              attachment: { attachmentId: `sha256:${sha}`, mediaType: 'image/png', bytes: PNG_1PX.length, width: 1, height: 1, name: 'shot.png' },
            },
          ],
        },
        meta: { path: path.join(workspaceDir, original ? 'design.png' : 'shot.png') },
      },
    },
    { type: 'todo/write', time: 1700000005000, data: { todos: [{ content: '做设计稿', status: 'completed' }] } },
    { type: 'turn/end', time: 1700000006000, data: { turn: 1 } },
  ]
  const frames = zlib.zstdCompressSync(Buffer.from(events.map(event => JSON.stringify(event)).join('\n') + '\n'))
  fs.writeFileSync(path.join(sessionDir, 'session.v4.jsonl.zstd'), frames)

  const api = createGalleryApi({
    storeDir,
    log,
    attachmentsRoot,
    sessionsRoot,
    getWorkspaces: () => [{ id: 'ws-1', path: workspaceDir, title: 'demo' }],
  })
  const call = (route, init) => api.handle(request(`http://127.0.0.1/session-gallery/api/${route}`, init))
  function addImage() {
    const event = structuredClone(events.find(event => event.type === 'tool/result'))
    event.data.message.content[0].attachment.attachmentId = `sha256:${sha2}`
    event.data.meta.path = path.join(workspaceDir, 'second.png')
    events.push(event)
    fs.writeFileSync(path.join(sessionDir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(events.map(event => JSON.stringify(event)).join('\n') + '\n')))
    fs.writeFileSync(path.join(workspaceDir, 'new.png'), PNG_1PX)
  }
  return { root, sessionsRoot, attachmentsRoot, storeDir, workspaceDir, sha, sha2, api, call, addImage }
}

function request(url, init) {
  return new Request(url, init)
}

test('summary 把宿主的 workspace id 与索引里的图片对上', async () => {
  const fixture = makeFixture()
  const response = await fixture.api.handle(request('http://127.0.0.1/session-gallery/api/summary'))
  const body = await response.json()
  assert.equal(response.status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.stats.sessions, 1)
  assert.equal(body.stats.images, 1)
  const workspace = body.workspaces.find(entry => entry.path === fixture.workspaceDir)
  assert.ok(workspace, '应按 cwd 归到工作区')
  assert.equal(workspace.id, 'ws-1', '宿主 registry 的 id 要能映射进来')
  assert.equal(workspace.name, 'workspace')
  assert.equal(workspace.thumbs[0].sha, fixture.sha)
  assert.equal(workspace.todos.total, 1)
})

test('workspace 详情同时给会话图与磁盘图', async () => {
  const fixture = makeFixture()
  const url = `http://127.0.0.1/session-gallery/api/workspace?path=${encodeURIComponent(fixture.workspaceDir)}`
  const body = await (await fixture.api.handle(request(url))).json()
  assert.equal(body.ok, true)
  const sources = body.images.map(image => image.source)
  assert.ok(sources.includes('session'), '要包含会话图')
  assert.ok(sources.includes('file'), '要包含磁盘图 design.png')
  const sessionImage = body.images.find(image => image.source === 'session')
  assert.equal(sessionImage.prompt, '把首页做成深色，截个图')
  assert.equal(sessionImage.tool, 'read_image')
})

test('指定会话时不混入工作区磁盘图片', async () => {
  const fixture = makeFixture()
  const url = `http://127.0.0.1/session-gallery/api/workspace?path=${encodeURIComponent(fixture.workspaceDir)}&session=session-test`
  const body = await (await fixture.api.handle(request(url))).json()
  assert.equal(body.images.length, 1)
  assert.equal(body.images[0].sessionId, 'session-test')
  assert.equal(body.workspace.fileImageCount, 0)
})

test('同一附件出现在两个会话时两个会话均能找到', async () => {
  const fixture = makeFixture()
  const project = path.join(fixture.sessionsRoot, '--tmp-sg-workspace--')
  const first = path.join(project, 'session-test', 'session.v4.jsonl.zstd')
  const text = zlib.zstdDecompressSync(fs.readFileSync(first)).toString('utf8')
  const second = path.join(project, 'session-other')
  fs.mkdirSync(second)
  fs.writeFileSync(path.join(second, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(text.replaceAll('session-test', 'session-other'))))
  for (const id of ['session-test', 'session-other']) {
    const response = await fixture.api.handle(request(`http://127.0.0.1/session-gallery/api/session?id=${id}`))
    const body = await response.json()
    assert.equal(body.images.length, 1, id)
    assert.equal(body.images[0].sha, fixture.sha)
    assert.equal(body.images[0].sessionId, id)
  }
})

test('session 详情按会话 id 过滤', async () => {
  const fixture = makeFixture()
  const body = await (await fixture.api.handle(request('http://127.0.0.1/session-gallery/api/session?id=session-test'))).json()
  assert.equal(body.ok, true)
  assert.equal(body.session.title, '做一张首页设计稿')
  assert.equal(body.images.length, 1)
})

test('缩略图会真的被 sips 生成并缓存', async () => {
  const fixture = makeFixture()
  const url = `http://127.0.0.1/session-gallery/api/thumb?sha=${fixture.sha}&w=320`
  const first = await fixture.api.handle(request(url))
  assert.equal(first.status, 200)
  const bytes = Buffer.from(await first.arrayBuffer())
  assert.ok(bytes.length > 0, '缩略图不能是空文件')
  const cacheDir = path.join(fixture.storeDir, 'thumbs')
  const files = fs.readdirSync(cacheDir)
  assert.ok(files.some(name => name.includes(fixture.sha.slice(0, 8))), '缓存文件名要带 sha 前缀')
  const second = await fixture.api.handle(request(url))
  assert.equal(second.status, 200)
})

test('磁盘图路径不在工作区内时拒绝读取（防任意文件读取）', async () => {
  const fixture = makeFixture()
  const outside = path.join(fixture.root, 'outside.png')
  fs.writeFileSync(outside, PNG_1PX)
  for (const route of ['file', 'thumb']) {
    assert.equal((await fixture.call(`${route}?path=${encodeURIComponent(outside)}`)).status, 403)
  }
})

test('未知接口返回 404 而不是抛错', async () => {
  const fixture = makeFixture()
  const response = await fixture.api.handle(request('http://127.0.0.1/session-gallery/api/nope'))
  assert.equal(response.status, 404)
})

test('sha 参数不能被路径穿越（曾经的任意文件读取口）', async () => {
  const fixture = makeFixture()
  const evil = encodeURIComponent('../../../../../../../../etc/hosts')
  for (const route of ['file', 'thumb']) {
    const response = await fixture.api.handle(request(`http://127.0.0.1/session-gallery/api/${route}?sha=${evil}&w=320`))
    assert.ok([400, 403, 404].includes(response.status), `${route}?sha= 必须被拒绝，实际 ${response.status}`)
    const body = await response.text()
    assert.equal(body.includes('localhost'), false, '绝不能把 /etc/hosts 内容吐出来')
  }
})

test('非 sha256 形状的标识一律拒绝', async () => {
  const fixture = makeFixture()
  const response = await fixture.api.handle(request('http://127.0.0.1/session-gallery/api/file?sha=deadbeef'))
  assert.equal(response.status, 400)
})

test('工作区内非图片返回 415，带图片扩展名的目录不会当成文件', async () => {
  const { call, workspaceDir, storeDir } = makeFixture()
  const secret = path.join(workspaceDir, 'secret.txt')
  const dir = path.join(workspaceDir, 'dir.png')
  fs.writeFileSync(secret, 'private text')
  fs.mkdirSync(dir)
  for (const route of ['file', 'thumb']) {
    const response = await call(`${route}?path=${encodeURIComponent(secret)}`)
    assert.equal(response.status, 415)
    assert.equal((await response.json()).ok, false)
    assert.equal((await call(`${route}?path=${encodeURIComponent(dir)}`)).status, 404)
  }
  assert.equal(fs.existsSync(thumbsDir(storeDir)), false)
})

test('重建索引立即更新全部图片、会话映射和两个深度的目录扫描', async () => {
  const { call, workspaceDir, addImage, sha2 } = makeFixture()
  const images = async route => (await (await call(route)).json()).images
  const workspace = 'workspace?path=' + encodeURIComponent(workspaceDir)
  const session = 'session?id=session-test'
  assert.equal((await images('images')).length, 2)
  assert.equal((await images(session)).length, 1)
  assert.equal((await images(workspace)).length, 2)
  addImage()
  assert.equal((await call('reindex', { method: 'POST' })).status, 200)
  assert.ok((await images(session)).some(image => image.sha === sha2))
  for (const route of ['images', workspace]) {
    const result = await images(route)
    assert.equal(result.length, 4)
    assert.ok(result.some(image => image.name === 'new.png'))
    assert.ok(result.some(image => image.sha === sha2))
  }
})

test('普通构建期间多个强制请求等待并共用一次后续重建', async () => {
  let builds = 0
  const { api } = makeFixture({ log: message => { if (message.startsWith('索引完成')) builds++ } })
  const [initial, forced, other] = await Promise.all([api.index(false), api.index(true), api.index(true)])
  assert.equal(builds, 2)
  assert.notEqual(initial, forced)
  assert.equal(forced, other)
})

test('全部项目按路径去重，同路径优先返回会话图和提示词', async () => {
  const { call, workspaceDir } = makeFixture({ original: true })
  const { images, total } = await (await call('images')).json()
  assert.equal(total, 1)
  assert.equal(images.length, 1)
  assert.equal(images[0].source, 'session')
  assert.equal(images[0].sessionId, 'session-test')
  assert.equal(images[0].filePath, path.join(workspaceDir, 'design.png'))
  assert.equal(images[0].prompt, '把首页做成深色，截个图')
})

test('全部项目的深度 2、80 张缓存不会截断工作区深度 3、400 张扫描', async () => {
  const { call, workspaceDir } = makeFixture()
  const deep = path.join(workspaceDir, 'one', 'two', 'three')
  fs.mkdirSync(deep, { recursive: true })
  fs.writeFileSync(path.join(deep, 'deep.png'), PNG_1PX)
  for (let i = 0; i < 83; i++) fs.writeFileSync(path.join(workspaceDir, i + '.png'), PNG_1PX)
  const all = await (await call('images')).json()
  assert.equal(all.images.filter(image => image.source === 'file').length, 80)
  const result = await (await call('workspace?path=' + encodeURIComponent(workspaceDir))).json()
  assert.equal(result.workspace.fileImageCount, 85)
  assert.ok(result.images.some(image => image.name === 'deep.png'))
})

test('路径图片可用 ETag 重验证和覆盖刷新，附件按内容永久标识缓存', async () => {
  const { call, workspaceDir, sha } = makeFixture()
  const file = path.join(workspaceDir, 'design.png')
  const stat = fs.statSync(file)
  for (const route of ['file', 'thumb']) {
    const url = route + '?path=' + encodeURIComponent(file)
    const initial = await call(url)
    assert.equal(initial.status, 200)
    const etag = initial.headers.get('etag')
    assert.match(etag, /^"\d+-\d+"$/)
    if (route === 'file') assert.equal(etag, `"${Math.round(stat.mtimeMs)}-${stat.size}"`)
    const cached = await call(url, { headers: { 'if-none-match': etag } })
    assert.equal(cached.status, 304)
    assert.equal(cached.body, null)
    for (const response of [initial, cached]) {
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
      assert.equal(response.headers.get('cache-control'), 'private, no-cache')
      assert.equal(response.headers.get('etag'), etag)
    }
    const attachment = await call(route + '?sha=' + sha)
    assert.equal(attachment.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(attachment.headers.get('cache-control'), 'public, max-age=86400, immutable')
    if (route === 'file') assert.equal(attachment.headers.get('content-type'), 'image/png')
  }
  fs.writeFileSync(file, makePng(140, 140))
  const changed = await call('file?path=' + encodeURIComponent(file), {
    headers: { 'if-none-match': `"${Math.round(stat.mtimeMs)}-${stat.size}"` },
  })
  assert.equal(changed.status, 200)
})

test('无扩展名附件按文件头识别类型，未知格式拒绝返回', async () => {
  const { call, attachmentsRoot, sha } = makeFixture()
  const file = path.join(attachmentsRoot, sha.slice(0, 2), sha)
  for (const [head, mime] of [['\xff\xd8\xff', 'jpeg'], ['GIF89a', 'gif'], ['RIFF1234WEBP', 'webp'],
    ['1234ftypavif', 'avif'], ['1234ftypavis', 'avif']]) {
    fs.writeFileSync(file, head, 'latin1')
    assert.equal((await call('file?sha=' + sha)).headers.get('content-type'), 'image/' + mime)
  }
  fs.writeFileSync(file, '<html>')
  assert.equal((await call('file?sha=' + sha)).status, 415)
})

test('同目标并发缩图只生成一份，成功后没有临时文件', async () => {
  const { workspaceDir, storeDir } = makeFixture()
  const options = { source: path.join(workspaceDir, 'design.png'), key: 'parallel', width: 320, storeDir }
  const results = await Promise.all(Array.from({ length: 24 }, () => ensureThumb(options)))
  assert.ok(results[0]?.file)
  assert.ok(results.every(item => item === results[0]))
  assert.deepEqual(fs.readdirSync(thumbsDir(storeDir)), ['parallel-320.jpg'])
  assert.equal((await ensureThumb(options)).cached, true)
})

test('失败的缩图在修改时间变化、清空缓存或五分钟过期后可以重试', async t => {
  const { workspaceDir, storeDir } = makeFixture()
  const source = path.join(workspaceDir, 'broken.png')
  const generate = () => ensureThumb({ source, key: 'retry', width: 320, storeDir })
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  for (const action of ['mtime', 'clear', 'ttl']) {
    fs.writeFileSync(source, 'broken')
    fs.utimesSync(source, 1000, 1000)
    assert.equal(await generate(), null)
    fs.writeFileSync(source, PNG_1PX)
    fs.utimesSync(source, 1000, 1000)
    assert.equal(await generate(), null, '同 mtime 应先命中失败记录')
    if (action === 'mtime') fs.utimesSync(source, 2000, 2000)
    if (action === 'clear') assert.ok(await clearThumbs(storeDir))
    if (action === 'ttl') Date.now.mock.mockImplementation(() => now + 300_000)
    assert.ok((await generate())?.file, action)
    await clearThumbs(storeDir)
  }
})
