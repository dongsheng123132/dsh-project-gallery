// node test/gallery-browser.mjs → open the printed loopback URL. No real sessions or disk scans.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

function fixture() {
  const now = Date.now()
  const workspaces = ['海报', '图标'].map((name, i) => ({ name, path: '/' + i, imageCount: i ? 1 : 45,
    lastActivity: now - i * 9 * 86400000, todos: { done: i, total: 1 } }))
  const images = Array.from({ length: 46 }, (_, i) => ({ name: `图-${i}.jpg`, source: 'session', sha: String(i),
    width: i === 0 ? 7680 : i === 2 ? undefined : 3840, height: i === 0 ? 4320 : i === 2 ? undefined : 2880,
    filePath: i === 0 ? '/0/missing.jpg' : '',
    sessionId: i ? 'b' : 'a', workspacePath: i === 45 ? '/1' : '/0', ts: workspaces[Number(i === 45)].lastActivity }))
  window.fetch = async url => {
    const { pathname, searchParams: q } = new URL(url, location.href)
    const workspace = workspaces.find(w => w.path === q.get('path'))
    const data = { summary: { workspaces }, session: { workspace: workspaces[0], session: { title: '草稿' }, images: images.slice(0, 1) },
      workspace: { workspace, images: images.filter(i => i.workspacePath === workspace?.path && (!q.has('session') || i.sessionId === q.get('session'))) },
      images: { images, total: 68 }, usage: {} }
    return Response.json(data[pathname.split('/').pop()] || {}, { status: pathname.endsWith('/reindex') ? 503 : 200 })
  }
}

async function check() {
  const one = s => document.querySelector(s)
  const verify = (ok, message) => { if (!ok) throw new Error(message) }
  const waitFor = async (test, message) => {
    const end = performance.now() + 4000
    while (!test() && performance.now() < end) await new Promise(requestAnimationFrame)
    verify(test(), message)
  }
  const compact = innerWidth <= 760 || document.body.dataset.mode === 'dock'
  const noOverflow = () => {
    for (const node of [one('.tb-side'), one('.toolbar'), one('#grid-wrap'), document.body, document.documentElement]) {
      verify(node.scrollWidth <= node.clientWidth, '横向溢出 ' + (node.className || node.tagName))
    }
  }
  const snapshot = []
  const record = () => snapshot.push([one('#tb-title').textContent, document.querySelectorAll('.cell').length, document.querySelectorAll('.board-row').length])
  const click = async s => { one(s).click(); await new Promise(requestAnimationFrame) }
  await waitFor(() => one('.cell'), '网格未加载')
  record()
  const first = one('.cell img')
  const fallbackReady = img => img.dataset.fallbackTried === '1' && img.src.includes('?sha=0') && img.complete && img.naturalWidth > 0
  await waitFor(() => fallbackReady(first), '网格破图未回退')
  const firstWidth = document.body.dataset.density === 'lg' ? 640 : 320
  verify(performance.getEntriesByType('resource').filter(r => r.name.includes('thumb?path=') && r.name.includes(`w=${firstWidth}&v=`)).length === 1,
    '路径请求应带版本且只尝试一次')
  await click('[data-dim="workspace"]')
  record()
  await click('[data-dim="all"]')
  await click('[data-view="board"]')
  verify(one('#seg-density').hidden, '看板应隐藏密度')
  noOverflow()
  record()
  await click('[data-view="grid"]')
  record()
  verify(!one('#seg-density').hidden, '网格应提供密度')
  verify(one('#tb-chips').textContent === '已载 46 / 共 68 张', '截断时展示总数')
  const wrap = one('#grid-wrap')
  for (const [density, columns, fullGap] of [['sm', 4, 3], ['lg', 2, 6], ['md', 3, 4]]) {
    const cell = one('.cell')
    if (density === 'lg') wrap.scrollTop = 170
    const top = wrap.getBoundingClientRect().top
    const anchor = [...wrap.querySelectorAll('.cell')].find(item => item.getBoundingClientRect().bottom > top)
    const before = anchor.getBoundingClientRect().top - top
    await click(`#seg-density [data-density="${density}"]`)
    verify(cell === one('.cell'), '切换密度不应重建网格')
    verify(document.body.dataset.density === density, '密度未更新')
    verify(localStorage.getItem('dsh-project-gallery:density:' + document.body.dataset.mode) === density, '密度未持久化')
    const grid = getComputedStyle(one('.grid'))
    if (compact) verify(grid.gridTemplateColumns.split(' ').length === columns, '窄栏列数错误 ' + density)
    verify(parseFloat(grid.gap) === (compact ? (columns === 2 ? 4 : 3) : fullGap), '间距错误')
    if (density === 'lg') {
      verify([...document.querySelectorAll('.cell img')].every(img => img.src.includes('w=640')), '已有图片未升级')
      verify(Math.abs(anchor.getBoundingClientRect().top - top - before) < 2, '密度切换丢失滚动位置')
      await click('[data-kind="all"]')
      verify(one('.cell img').src.includes('w=640'), '大图档新网格应直接使用 640')
    }
    noOverflow()
  }
  await click('[data-scope="recent"]')
  verify(one('#tb-chips').textContent === '45 张', '筛选后不显示截断提示')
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
  document.body.dataset.snapshot = JSON.stringify(snapshot)
  verify(JSON.stringify(snapshot) === JSON.stringify(expected), '原有检查失败 ' + JSON.stringify(snapshot))

  await click('.cell')
  const stage = one('#lb-stage')
  const img = one('#lb-img')
  const info = one('#lb-info-toggle')
  const viewport = one('#lb-viewport')
  const checkHud = () => {
    const hud = one('#lb-zoom').getBoundingClientRect()
    verify(hud.left >= 0 && hud.right <= innerWidth && hud.bottom <= innerHeight, '缩放条超出视口')
    verify(hud.top >= viewport.getBoundingClientRect().bottom, '缩放条遮挡图片')
    verify(hud.left > one('#lb-prev').getBoundingClientRect().right && hud.right < one('#lb-next').getBoundingClientRect().left, '缩放条遮挡翻页')
  }
  const visible = node => getComputedStyle(node).display !== 'none'
  const zoomed = () => stage.classList.contains('is-zoomed') && one('#lb-zoom-pct').textContent.endsWith('%')
  const fit = () => !stage.classList.contains('is-zoomed') && one('#lb-zoom-pct').textContent === '适应'
  const matrix = () => new DOMMatrix(getComputedStyle(img).transform)
  const key = (key, options = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
    document.activeElement.dispatchEvent(event)
    verify(event.defaultPrevented, '快捷键未拦截 ' + key)
  }
  await waitFor(() => fallbackReady(img) && img.src.includes('w=1280'), '灯箱中图未回退到附件')
  verify(fit(), '开图应适应窗口')
  verify(visible(info) === (innerWidth <= 760), '详情按钮显隐错误')
  if (innerWidth <= 760) {
    verify(!visible(one('.lb-info')) && info.ariaExpanded === 'false', '窄栏默认折叠详情')
    checkHud()
    await click('#lb-info-toggle')
    verify(visible(one('.lb-info')) && info.ariaExpanded === 'true', '展开详情失败')
    checkHud()
    await click('#lb-info-toggle')
    verify(!visible(one('.lb-info')) && info.ariaExpanded === 'false', '折叠详情失败')
  } else verify(visible(one('.lb-info')), '宽屏应显示详情')

  const rect = viewport.getBoundingClientRect()
  const point = { clientX: rect.left + rect.width / 2 + 30, clientY: rect.top + rect.height / 2 }
  const wheel = new WheelEvent('wheel', { ...point, deltaMode: 1, deltaY: -12, bubbles: true, cancelable: true })
  stage.dispatchEvent(wheel)
  verify(wheel.defaultPrevented && zoomed(), '滚轮缩放失败')
  const scale = matrix().a
  stage.dispatchEvent(new WheelEvent('wheel', { ...point, ctrlKey: true, deltaY: -10, cancelable: true }))
  verify(matrix().a > scale, '触摸板捏合未放大')
  await click('#lb-zoom-pct')
  verify(fit() && !one('#lb').hidden, '百分比按钮未复位')
  await click('#lb-zoom-in')
  verify(zoomed(), '放大按钮未生效')
  await click('#lb-zoom-out')
  verify(fit(), '缩小按钮未生效')
  await click('#lb-zoom-actual')
  verify(zoomed(), '原始尺寸按钮未生效')
  await waitFor(() => fallbackReady(img) && img.src.includes('/file?sha=') &&
    one('[data-action="toggle-original"]').textContent === '看中图', '自动升级原图并回退附件失败')
  verify(Math.abs(matrix().a * img.offsetWidth - 7680) < 2, '8K 原始尺寸错误')
  verify(one('#lb-zoom-pct').textContent === '100%' && one('#lb-zoom-actual').ariaPressed === 'true', '1:1 比例或按钮状态错误')
  const start = matrix().e
  const pointer = (type, dx) => stage.dispatchEvent(new PointerEvent(type, {
    ...point, pointerId: 7, clientX: point.clientX + dx, bubbles: true,
  }))
  pointer('pointerdown', 0)
  pointer('pointermove', 36)
  verify(stage.classList.contains('is-dragging') && matrix().e > start, '拖拽平移失败')
  pointer('pointermove', 50000)
  verify(Math.abs(matrix().e - (7680 - viewport.clientWidth) / 2) < 1, '拖拽未夹在图片内容区')
  pointer('pointerup', 50000)
  stage.click()
  verify(!stage.classList.contains('is-dragging') && !one('#lb').hidden, '松手误关灯箱或未释放')
  stage.dispatchEvent(new WheelEvent('wheel', { ...point, deltaY: -1e6, cancelable: true }))
  verify(matrix().a <= 64 && one('#lb-zoom-in').disabled && one('#lb-zoom-actual').ariaPressed === 'false', '缩放上限或按钮状态错误')
  await click('#lb-zoom-pct')
  key('+')
  verify(zoomed(), '键盘放大失败')
  key('-')
  verify(fit(), '键盘缩小失败')
  const altBefore = img.alt
  for (const [k, options] of [['=', { ctrlKey: true }], ['_', { metaKey: true }], ['0', { metaKey: true }], ['1', { ctrlKey: true }], ['ArrowRight', { altKey: true }]]) {
    const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...options })
    document.activeElement.dispatchEvent(event)
    verify(!event.defaultPrevented, '不应抢占系统组合键 ' + k)
  }
  verify(fit() && img.alt === altBefore, '系统组合键不应触发灯箱缩放或翻页')
  key('1')
  verify(zoomed(), '键盘原始尺寸失败')
  key('0')
  verify(fit(), '键盘重置失败')
  const doubleClick = () => img.dispatchEvent(new MouseEvent('dblclick', { ...point, bubbles: true }))
  doubleClick()
  verify(zoomed() && matrix().e < 0, '双击没有以指针为锚点放大')
  doubleClick()
  verify(fit(), '双击未复位')
  key('1')
  key('ArrowRight')
  verify(fit() && img.alt === '图-1.jpg', '翻页未复位')
  key('ArrowRight')
  await waitFor(() => img.complete && img.naturalWidth === 1280 && !one('#lb-zoom-actual').disabled, '无尺寸中图未加载')
  key('1')
  await waitFor(() => img.complete && img.naturalWidth === 3840 && Math.abs(matrix().a * img.offsetWidth - 3840) < 2, '无尺寸原图升级后未校准 1:1')
  verify(one('#lb-zoom-pct').textContent === '100%', '无尺寸原图比例错误')
  key('End')
  verify(img.alt === '图-44.jpg', 'End 未到末图')
  verify(!img.complete && one('#lb-zoom-in').disabled && one('#lb-zoom-actual').disabled, '加载前应禁用缩放')
  key('+')
  key('1')
  stage.dispatchEvent(wheel)
  verify(fit() && !/NaN|Infinity/.test(img.style.transform), '加载前缩放状态异常')
  await waitFor(() => !one('#lb-zoom-in').disabled && img.complete && img.naturalWidth, '加载后未恢复缩放')
  key('1')
  verify(one('#lb-zoom-pct').textContent === '100%', '加载后原始比例错误')
  key('Home')
  verify(img.alt === '图-0.jpg', 'Home 未到首图')
  if (innerWidth <= 760) await click('#lb-info-toggle')
  key('Escape')
  verify(one('#lb').hidden && info.ariaExpanded === 'false', '关图未复位')
  noOverflow()
  document.title = 'PASS'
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
  if (searchParams.get('path') === '/0/missing.jpg') {
    res.writeHead(404)
    return res.end()
  }
  const eightK = searchParams.get('sha') === '0'
  const width = Number(searchParams.get('w')) || (eightK ? 7680 : 3840)
  const height = width * (eightK ? 9 / 16 : 3 / 4)
  if (searchParams.get('sha') === '44' && width === 1280) {
    res.setHeader('Cache-Control', 'no-store')
    await new Promise(resolve => setTimeout(resolve, 80))
  }
  res.setHeader('Content-Type', 'image/svg+xml')
  res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#bfd8ea"/><text x="180" y="150" font-size="36">${Number(searchParams.get('sha'))}</text></svg>`)
})
server.listen(0, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}/?test&session=a&path=/0`))
