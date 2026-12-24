// node test/gallery-browser.mjs → open the printed loopback URL. No real sessions or disk scans.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

function fixture() {
  const now = Date.now()
  const workspaces = ['海报', '图标'].map((name, i) => ({ name, path: '/' + i, imageCount: i ? 1 : 45,
    lastActivity: now - i * 9 * 86400000, todos: { done: i, total: 1 } }))
  const images = Array.from({ length: 46 }, (_, i) => ({ name: `图-${i}.jpg`, source: 'session', sha: String(i),
    sessionId: i ? 'b' : 'a', workspacePath: i === 45 ? '/1' : '/0', ts: workspaces[Number(i === 45)].lastActivity }))
  window.fetch = async url => {
    const { pathname, searchParams: q } = new URL(url, location.href)
    const workspace = workspaces.find(w => w.path === q.get('path'))
    const data = { summary: { workspaces }, session: { workspace: workspaces[0], session: { title: '草稿' }, images: images.slice(0, 1) },
      workspace: { workspace, images: images.filter(i => i.workspacePath === workspace?.path && (!q.has('session') || i.sessionId === q.get('session'))) },
      images: { images }, usage: {} }
    return Response.json(data[pathname.split('/').pop()] || {}, { status: pathname.endsWith('/reindex') ? 503 : 200 })
  }
}

async function check() {
  const one = s => document.querySelector(s)
  const snapshot = []
  const record = () => snapshot.push([one('#tb-title').textContent, document.querySelectorAll('.cell').length, document.querySelectorAll('.board-row').length])
  const click = async s => { one(s).click(); await new Promise(requestAnimationFrame) }
  const deadline = performance.now() + 3000
  while (!one('.cell') && performance.now() < deadline) await new Promise(requestAnimationFrame)
  record()
  await click('[data-dim="workspace"]')
  record()
  await click('[data-dim="all"]')
  await click('[data-view="board"]')
  record()
  await click('[data-view="grid"]')
  record()
  await click('[data-scope="recent"]')
  record()
  await click('[data-scope="todo"]')
  record()
  for (let n = 0; n < 2; n++) {
    const search = one('#search')
    search.value = '图-4'
    search.dispatchEvent(new Event('input'))
    await click('.cell')
    await click('#lb-next')
    snapshot.push([one('#lb-counter').textContent, one('#lb-img').alt])
    await click('#lb-close')
  }
  await click('#search')
  one('#search').value = ''
  one('#search').dispatchEvent(new Event('input'))
  await click('.cell[data-index="44"]')
  snapshot.push(one('#lb-strip .is-on')?.dataset.index)
  await click('#lb-close')
  snapshot.push(document.activeElement.dataset.index)
  await click('#refresh')
  snapshot.push(one('#toast').textContent.includes('失败'))
  const expected = [['草稿', 1, 0], ['海报', 45, 0], ['全部项目', 0, 2], ['全部图片', 46, 0], ['最近 7 天', 45, 0], ['有未完成待办', 45, 0], ['2 / 6', '图-40.jpg'], ['2 / 6', '图-40.jpg'], '44', '44', true]
  document.title = JSON.stringify(snapshot) === JSON.stringify(expected) ? 'PASS' : 'FAIL'
  document.body.dataset.snapshot = JSON.stringify(snapshot)
}

const server = createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, 'http://localhost')
  if (pathname === '/') {
    const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8')
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    return res.end(html.replace('</body>', `<script>(${fixture})()</script>${searchParams.has('test') ? `<script type="module">(${check})().catch(error => { document.title = 'FAIL'; document.body.dataset.snapshot = error.message })</script>` : ''}</body>`))
  }
  if (['/app.js', '/style.css'].includes(pathname)) {
    res.setHeader('Content-Type', pathname.endsWith('.js') ? 'text/javascript' : 'text/css')
    return res.end(await readFile(new URL('../web' + pathname, import.meta.url)))
  }
  res.setHeader('Content-Type', 'image/svg+xml')
  res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#bfd8ea"/><text x="180" y="150" font-size="36">${Number(searchParams.get('sha'))}</text></svg>`)
})
server.listen(0, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}/?test&session=a&path=/0`))
