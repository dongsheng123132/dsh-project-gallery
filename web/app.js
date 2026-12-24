// 项目相册 · 前端
//
// 三种形态共用这一份代码（用 body[data-mode] 切换布局）：
//   full  —— 主区整页（DSH 左侧栏「项目相册」入口 / 浏览器直开）
//   dock  —— DSH 里悬停工作区时右侧浮出的窄面板（iframe，由 client.js 摆放）
// 灯箱在同一份代码里，打开时向宿主发消息请求放大，关闭时请求恢复。
const API = '/session-gallery/api'

const params = new URLSearchParams(location.search)
const inRightTab = window.frameElement?.classList.contains('sg-pane-frame')
const overlay = window.parent !== window && !inRightTab
const MODE = params.get('mode') === 'dock' ? 'dock' : 'full'
document.body.dataset.mode = MODE
const densityKey = `dsh-project-gallery:density:${MODE}`

function readDensity() {
  try {
    const value = localStorage.getItem(densityKey)
    if (['sm', 'md', 'lg'].includes(value)) return value
  } catch { /* 禁用本地存储时使用默认值 */ }
  return 'md'
}

const state = {
  mode: MODE,
  density: readDensity(),
  total: 0,
  theme: params.get('theme') === 'light' ? 'light' : 'dark',
  scope: 'all', // all | recent | todo | workspace
  activePath: params.get('path') || '',
  activeSession: params.get('session') || '',
  // 维度：本次对话 / 当前项目 / 全部项目。默认按能拿到的上下文自动落。
  dimension: params.get('dim') === 'all'
    ? 'all'
    : params.get('session')
      ? 'session'
      : params.get('path')
        ? 'workspace'
        : 'all',
  session: null,
  view: params.get('view') === 'board' ? 'board' : 'grid',
  kind: 'all',
  query: '',
  workspaces: [],
  images: [],
  flat: [],
  index: -1,
  showingOriginal: false,
  loadingOriginal: false,
  originalFailed: false,
  focusKey: params.get('focusKey') || '',
  loading: false,
}

const el = id => document.getElementById(id)
const $gridWrap = el('grid-wrap')
const $railList = el('rail-list')
const $railScope = el('rail-scope')
const $toolbarTitle = el('tb-title')
const $toolbarChips = el('tb-chips')
const $railSub = el('rail-sub')
const $railFoot = el('rail-foot')

/* ---------------- 小工具 ---------------- */

function escapeHtml(input) {
  return String(input == null ? '' : input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function kb(bytes) {
  if (!bytes) return '—'
  return bytes > 1048576 ? (bytes / 1048576).toFixed(1) + 'MB' : Math.round(bytes / 1024) + 'KB'
}

function dayKey(ts) {
  const date = new Date(ts || 0)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function dayLabel(ts) {
  const date = new Date(ts || 0)
  const today = new Date()
  const sameDay = (a, b) => a.toDateString() === b.toDateString()
  if (sameDay(date, today)) return '今天'
  const yesterday = new Date(today.getTime() - 86400000)
  if (sameDay(date, yesterday)) return '昨天'
  const sameYear = date.getFullYear() === today.getFullYear()
  return sameYear ? `${date.getMonth() + 1}月${date.getDate()}日` : `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
}

function timeLabel(ts) {
  const date = new Date(ts || 0)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function ago(ts) {
  if (!ts) return ''
  const diff = Date.now() - ts
  if (diff < 3600000) return Math.max(1, Math.round(diff / 60000)) + ' 分钟前'
  if (diff < 86400000) return Math.round(diff / 3600000) + ' 小时前'
  return Math.round(diff / 86400000) + ' 天前'
}

function imageUrl(image, width) {
  const route = width ? 'thumb' : 'file'
  const size = width ? `&w=${width}` : ''
  if (image.filePath) {
    const ts = image.ts || image.mtime
    return `${API}/${route}?path=${encodeURIComponent(image.filePath)}${size}${ts ? '&v=' + encodeURIComponent(ts) : ''}`
  }
  return `${API}/${route}?sha=${encodeURIComponent(image.sha || image.key)}${size}`
}

function thumbUrl(image, width = 320) {
  return imageUrl(image, width)
}

function fullUrl(image) {
  return imageUrl(image)
}

function tryAttachment(img, image, width) {
  if (!image.filePath || !image.sha || img.dataset.fallbackTried) return false
  img.dataset.fallbackTried = '1'
  img.src = imageUrl({ sha: image.sha }, width)
  return true
}

function bindThumbnail(img, image) {
  const cell = img.closest('.cell')
  img.onerror = () => {
    const width = new URL(img.src).searchParams.get('w')
    if (!tryAttachment(img, image, width)) cell?.classList.add('is-broken')
  }
  img.onload = () => cell?.classList.remove('is-broken')
}

let toastTimer = null
function toast(message) {
  const node = el('toast')
  node.textContent = message
  node.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    node.hidden = true
  }, 2200)
}

function postToHost(message) {
  if (window.parent === window) return
  try {
    window.parent.postMessage(message, location.origin)
  } catch (error) {
    /* 跨源宿主不支持时静默：灯箱仍在 iframe 内可用 */
  }
}

/** 本地埋点：只上报事件名 + 工作区路径（服务端只存短哈希），失败静默。 */
function track(event, workspacePath) {
  try {
    fetch(`${API}/usage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event, workspacePath: workspacePath || '' }),
      keepalive: true,
    }).catch(() => {})
  } catch (error) {
    /* 埋点失败不影响看图 */
  }
}

/* ---------------- 数据 ---------------- */

async function fetchJson(url, options) {
  const response = await fetch(url, options)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

async function loadSummary() {
  const data = await fetchJson(`${API}/summary`)
  state.workspaces = (data.workspaces || []).slice().sort((a, b) => (b.lastActivity || 0) - (a.lastActivity || 0))
  renderRail()
  renderRailFoot(data)
}

let requestId = 0
let refreshing = false

async function loadDimension() {
  const id = ++requestId
  if (!el('lb').hidden) closeLightbox()
  state.loading = true
  $gridWrap.setAttribute('aria-busy', 'true')
  state.error = ''
  state.workspace = state.session = null
  state.images = []
  state.total = 0
  $gridWrap.scrollTop = 0
  renderGrid()
  try {
    if (state.dimension === 'all' && state.view === 'board') return
    const query = new URLSearchParams({ limit: '600' })
    let route = 'images'
    if (state.dimension === 'session') {
      route = 'session'
      query.set('id', state.activeSession)
    } else if (state.dimension === 'workspace') {
      route = 'workspace'
      query.set('path', state.activePath)
    } else if (state.kind !== 'all' && state.view === 'grid') {
      query.set('include', state.kind === 'file' ? 'files' : 'session')
    }
    const data = await fetchJson(`${API}/${route}?${query}`)
    if (id !== requestId) return
    state.session = data.session || null
    state.workspace = data.workspace || null
    if (state.dimension === 'session' && data.workspace?.path) state.activePath = data.workspace.path
    state.images = data.images || []
    state.total = Number(data.total) || 0
  } catch (error) {
    if (id === requestId) state.error = `图片加载失败（${error.message}）`
  } finally {
    if (id === requestId) {
      state.loading = false
      $gridWrap.setAttribute('aria-busy', 'false')
      renderGrid()
    }
  }
}

function navigate(dimension, scope = 'all', path = state.activePath) {
  if (path !== state.activePath) track('focus-workspace', path)
  if (state.dimension === 'all' && state.view === 'board' && dimension !== 'all') state.query = el('search').value = ''
  state.activePath = path
  state.dimension = dimension
  state.scope = scope
  if (dimension === 'session') state.kind = 'all'
  loadDimension()
}

async function refreshAll(force) {
  if (refreshing) return
  refreshing = true
  el('refresh').disabled = true
  try {
    if (force) {
      track('rebuild-index', '')
      toast('正在重建索引…')
      await fetchJson(`${API}/reindex`, { method: 'POST' })
    }
    await loadSummary()
    await loadDimension()
    if (force && !state.error) toast('索引已更新')
  } catch (error) {
    if (force) toast(`刷新失败（${error.message}），请重试`)
    else {
      state.error = `相册加载失败（${error.message}）`
      renderGrid()
    }
  } finally {
    refreshing = false
    el('refresh').disabled = false
  }
}

/* ---------------- 渲染：侧栏 ---------------- */

function renderRail() {
  const groups = state.workspaces.filter(workspace => workspace.imageCount > 0)
  const rows = []
  for (const workspace of groups) {
    const todo = workspace.todos
    const open = todo && todo.done < todo.total
    const on = state.scope === 'workspace' && workspace.path === state.activePath
    rows.push(`
      <button class="rail-item${on ? ' is-on' : ''}" data-path="${escapeHtml(workspace.path)}" title="${escapeHtml(workspace.path)}">
        <span class="dot${open ? '' : ' off'}"></span>
        <span class="rail-name">${escapeHtml(workspace.name)}</span>
        <span class="rail-count">${workspace.imageCount}</span>
      </button>`)
  }
  $railList.innerHTML = rows.join('') || '<div class="rail-foot">还没有任何图片记录</div>'
  for (const button of $railList.querySelectorAll('.rail-item')) {
    button.addEventListener('click', () => {
      navigate('workspace', 'workspace', button.dataset.path)
    })
  }
  const total = state.workspaces.reduce((sum, workspace) => sum + (workspace.imageCount || 0), 0)
  $railSub.textContent = `${state.workspaces.filter(workspace => workspace.imageCount > 0).length} 个项目 · ${total} 张会话图`
}

function renderRailFoot(data) {
  const stats = data && data.stats ? data.stats : {}
  const age = data && data.builtAt ? Date.now() - data.builtAt : null
  const ago = age == null
    ? ''
    : age < 60_000
      ? '刚刚更新'
      : age < 3600_000
        ? `${Math.round(age / 60_000)} 分钟前更新`
        : `${Math.round(age / 3600_000)} 小时前更新`
  $railFoot.innerHTML = `索引 ${stats.workspaces || 0} 工作区 / ${stats.sessions || 0} 会话 · 会话图 ${stats.images || 0} 张<br />
    ${ago ? `${ago} · ` : ''}<button id="link-reindex">重建索引</button>`
  const button = el('link-reindex')
  if (button) button.addEventListener('click', () => refreshAll(true))
}

/* ---------------- 渲染：工具条 ---------------- */

/** 进展条：待办完成度。没有待办就整条隐藏，不占位置。 */
function renderProgress(todos) {
  const wrap = el('tb-progress')
  if (!wrap) return
  const total = todos && Number(todos.total) || 0
  if (!total) {
    wrap.hidden = true
    return
  }
  const done = Math.max(0, Math.min(total, Number(todos.done) || 0))
  wrap.hidden = false
  el('tb-progress-bar').style.width = `${Math.round((done / total) * 100)}%`
  el('tb-progress-text').textContent = `进展 ${done}/${total}`
}

/** 维度按钮：当前拿不到会话/项目上下文时把对应按钮藏起来，避免点了没反应。 */
function syncDimensionUI() {
  const sessionButton = document.querySelector('#seg-dim [data-dim="session"]')
  const workspaceButton = document.querySelector('#seg-dim [data-dim="workspace"]')
  const viewSeg = document.querySelector('#seg-view')
  if (viewSeg) viewSeg.hidden = state.dimension !== 'all'
  document.querySelectorAll('#seg-view .seg-item').forEach(button => {
    button.classList.toggle('is-on', button.dataset.view === state.view)
  })
  if (sessionButton) sessionButton.hidden = !state.activeSession
  if (workspaceButton) workspaceButton.hidden = !state.activePath
  if (!state.activeSession && state.dimension === 'session') state.dimension = 'all'
  if (!state.activePath && state.dimension === 'workspace') state.dimension = 'all'
  document.querySelectorAll('#seg-dim .seg-item').forEach(button => {
    button.classList.toggle('is-on', button.dataset.dim === state.dimension)
  })
}

function syncDensity() {
  document.body.dataset.density = state.density
  for (const button of el('seg-density').querySelectorAll('button')) {
    const selected = button.dataset.density === state.density
    button.classList.toggle('is-on', selected)
    button.setAttribute('aria-pressed', String(selected))
  }
}

function changeDensity(density) {
  if (state.density === density) return
  const viewport = $gridWrap.getBoundingClientRect()
  const anchor = Array.from($gridWrap.querySelectorAll('.cell')).find(cell => {
    const rect = cell.getBoundingClientRect()
    return rect.bottom > viewport.top && rect.top < viewport.bottom
  })
  const offset = anchor && anchor.getBoundingClientRect().top - viewport.top
  state.density = density
  syncDensity()
  try { localStorage.setItem(densityKey, density) } catch { /* 只在本页生效 */ }
  if (density === 'lg') {
    for (const img of $gridWrap.querySelectorAll('.cell img')) {
      const url = new URL(img.src)
      if (url.searchParams.get('w') !== '320') continue
      url.searchParams.set('w', '640')
      img.src = url.href
    }
  }
  if (anchor) {
    const delta = anchor.getBoundingClientRect().top - $gridWrap.getBoundingClientRect().top - offset
    $gridWrap.scrollTop += delta
  }
}

function renderToolbar() {
  syncDimensionUI()
  el('compact-scope').hidden = state.dimension !== 'all'
  el('compact-scope').value = state.scope
  const board = state.dimension === 'all' && state.view === 'board'
  el('seg-density').hidden = board
  el('seg').hidden = board || state.dimension === 'session'
  el('search').placeholder = board ? '搜项目名或路径' : '搜图片、会话或项目'
  for (const button of document.querySelectorAll('[data-scope], .rail-item, [data-kind]')) {
    const active = button.dataset.kind ? button.dataset.kind === state.kind
      : button.dataset.path ? state.dimension === 'workspace' && button.dataset.path === state.activePath
      : state.dimension === 'all' && button.dataset.scope === state.scope
    button.classList.toggle('is-on', active)
  }
  for (const button of document.querySelectorAll('.seg-item, .rail-item, .rail-scope-item')) {
    button.setAttribute('aria-pressed', String(button.classList.contains('is-on')))
  }
  renderProgress(null)
  const truncated = state.dimension === 'all' && state.scope === 'all' && state.kind === 'all' &&
    !state.query && state.total > state.images.length
  const count = board ? `${state.projects.length} 个项目`
    : truncated ? `已载 ${state.flat.length} / 共 ${state.total} 张` : `${state.flat.length} 张`
  $toolbarChips.innerHTML = `<span class="chip">${state.loading ? '载入中…' : count}</span>`
  $toolbarTitle.textContent = state.dimension === 'session' ? '本次对话' : state.dimension === 'workspace' ? '当前项目'
    : state.scope === 'recent' ? '最近 7 天' : state.scope === 'todo' ? '有未完成待办' : board ? '全部项目' : '全部图片'
  document.title = `${$toolbarTitle.textContent} · 项目相册`
  if (state.dimension === 'session' && state.session) {
    const session = state.session
    $toolbarTitle.textContent = session.title || '本次对话'
    const chips = [`<span class="chip">${state.flat.length} 张</span>`]
    if (session.todos) chips.push(`<span class="chip">待办 ${session.todos.done}/${session.todos.total}</span>`)
    const tools = session.toolStats || {}
    if (tools.edit) chips.push(`<span class="chip">改文件 ${tools.edit}</span>`)
    if (tools.shell) chips.push(`<span class="chip">跑命令 ${tools.shell}</span>`)
    if (session.turns) chips.push(`<span class="chip">${session.turns} 轮对话</span>`)
    $toolbarChips.innerHTML = chips.join('')
    renderProgress(session.todos)
    document.title = `${session.title || '本次对话'} · 项目相册`
    return
  }
  if (state.dimension === 'workspace' && state.activePath && state.workspace) {
    const workspace = state.workspace
    $toolbarTitle.textContent = workspace.name
    const files = state.flat.filter(image => image.source === 'file').length
    const chips = [`<span class="chip">${count}</span>`]
    if (files && files < state.flat.length) chips.push(`<span class="chip">会话 ${state.flat.length - files} · 目录 ${files}</span>`)
    if (workspace.todos) chips.push(`<span class="chip">待办 ${workspace.todos.done}/${workspace.todos.total}</span>`)
    renderProgress(workspace.todos)
    const tools = workspace.toolStats || {}
    if (tools.edit) chips.push(`<span class="chip">改文件 ${tools.edit}</span>`)
    if (tools.shell) chips.push(`<span class="chip">跑命令 ${tools.shell}</span>`)
    if (workspace.noisy) chips.push('<span class="chip warn">聚合目录</span>')
    $toolbarChips.innerHTML = chips.join('')
    document.title = `${workspace.name} · 项目相册`
    return
  }
}

/* ---------------- 渲染：图墙 ---------------- */

function matchesQuery(image) {
  if (!state.query) return true
  const haystack = `${image.workspaceName || state.workspace?.name || ''} ${image.name || ''} ${image.sessionTitle || ''} ${image.prompt || ''} ${image.filePath || ''}`.toLowerCase()
  return haystack.includes(state.query.toLowerCase())
}

/** 「全部项目」的看板：每个项目一行——最新 3 张 + 最后活动 + 待办进度。点一行就进那个项目。 */
function renderBoard() {
  const wrap = $gridWrap
  const empty = el('empty')

  const projects = state.projects
  if (!projects.length) return showEmpty()
  empty.hidden = true

  const board = document.createElement('div')
  board.className = 'board'
  for (const workspace of projects) {
    const todos = workspace.todos || null
    const total = todos && todos.total ? todos.total : 0
    const done = todos ? Math.min(todos.done || 0, total) : 0
    const tools = workspace.toolStats || {}
    const row = document.createElement('button')
    row.type = 'button'
    row.className = 'board-row'
    row.dataset.path = workspace.path || ''
    row.title = workspace.path || ''
    const lastActivity = workspace.lastActivity ? ago(workspace.lastActivity) : ''
    const meta = [
      workspace.imageCount ? `${workspace.imageCount} 张` : '',
      workspace.sessionCount ? `${workspace.sessionCount} 次会话` : '',
      lastActivity ? `最后活动 ${lastActivity}` : '',
      tools.edit ? `改文件 ${tools.edit}` : '',
      tools.shell ? `跑命令 ${tools.shell}` : '',
    ].filter(Boolean).join(' · ')
    const thumbs = (workspace.thumbs || []).slice(0, 3)
      .map(image => `<img loading="lazy" src="${thumbUrl(image, 200)}" alt="" />`)
      .join('')
    row.innerHTML = `
      <span class="board-main">
        <span class="board-name">${escapeHtml(workspace.name)}</span>
        <span class="board-meta">${escapeHtml(meta)}</span>
        ${total ? `<span class="board-progress"><i style="width:${Math.round((done / total) * 100)}%"></i></span><span class="board-todo">待办 ${done}/${total}</span>` : ''}
      </span>
      <span class="board-thumbs">${thumbs}</span>`
    row.querySelectorAll('img').forEach((img, index) => bindThumbnail(img, workspace.thumbs[index]))
    row.addEventListener('click', () => {
      if (!workspace.path) return
      navigate('workspace', 'workspace', workspace.path)
    })
    board.append(row)
  }
  wrap.prepend(board)
}

function showEmpty() {
  const empty = el('empty')
  empty.hidden = false
  const filtered = state.query || (state.dimension === 'all' && state.scope !== 'all') || (!el('seg').hidden && state.kind !== 'all')
  const message = state.error || (filtered ? '没有匹配的结果' : state.dimension === 'session' ? '这次对话还没有图片' : '还没有可展示的图片')
  empty.innerHTML = `<p><b>${escapeHtml(message)}</b></p><button class="reset"></button>`
  const button = empty.querySelector('button')
  button.textContent = state.error ? '重新加载' : filtered ? '清除筛选' : state.dimension === 'all' ? '刷新相册' : '查看全部项目'
  button.onclick = () => {
    if (state.error) return refreshAll(false)
    if (!filtered) return state.dimension === 'all' ? refreshAll(true) : navigate('all')
    state.query = el('search').value = ''
    state.kind = 'all'
    navigate(state.dimension)
  }
}

function renderGrid() {
  const wrap = $gridWrap
  const empty = el('empty')
  wrap.querySelectorAll('.day-group, .board').forEach(node => node.remove())
  const board = state.dimension === 'all' && state.view === 'board'
  const pending = new Set(state.workspaces.filter(w => w.todos && w.todos.done < w.todos.total).map(w => w.path))
  const cutoff = Date.now() - 7 * 86400000
  const inScope = (path, time) => state.dimension !== 'all' || (state.scope === 'recent' ? time >= cutoff : state.scope !== 'todo' || pending.has(path))
  state.projects = state.workspaces.filter(w => w.imageCount && inScope(w.path, w.lastActivity) &&
    `${w.name} ${w.path}`.toLowerCase().includes(state.query.toLowerCase()))
  const images = state.images.filter(image => inScope(image.workspacePath, image.ts || image.mtime) &&
    (state.kind === 'all' || image.source === state.kind) && matchesQuery(image))
  state.flat = board ? [] : images
  renderToolbar()
  if (state.loading) {
    empty.hidden = false
    empty.textContent = '正在整理图片…'
    return
  }
  if (state.error) return showEmpty()
  if (board) return renderBoard()
  if (!images.length) return showEmpty()
  empty.hidden = true

  const groups = new Map()
  for (const image of images) {
    const key = dayKey(image.ts || image.mtime)
    if (!groups.has(key)) groups.set(key, { ts: image.ts || image.mtime, items: [] })
    groups.get(key).items.push(image)
  }
  const ordered = [...groups.values()].sort((a, b) => b.ts - a.ts)

  state.flat = ordered.flatMap(group => group.items)
  let position = 0
  const html = ordered
    .map(group => {
      const cells = group.items
        .map(image => {
          const kindClass = image.source === 'file' ? 'file' : ''
          const badge = image.name || (image.filePath ? image.filePath.split('/').pop() : '')
          return `<button class="cell" data-index="${position++}" title="${escapeHtml(badge || image.sessionTitle || '查看图片')}">
            <img loading="lazy" src="${thumbUrl(image, state.density === 'lg' ? 640 : 320)}" alt="${escapeHtml(badge)}" />
            <span class="cell-kind ${kindClass}"></span>
            <span class="cell-badge">${escapeHtml(badge)}</span>
          </button>`
        })
        .join('')
      return `<section class="day-group">
        <div class="day-head"><b>${dayLabel(group.ts)}</b><span>${group.items.length} 张</span></div>
        <div class="grid">${cells}</div>
      </section>`
    })
    .join('')
  wrap.insertAdjacentHTML('beforeend', html)

  wrap.querySelectorAll('.cell').forEach(cell => {
    bindThumbnail(cell.querySelector('img'), state.flat[cell.dataset.index])
    cell.addEventListener('click', () => openLightbox(Number(cell.dataset.index)))
  })
}

/* ---------------- 灯箱 ---------------- */

const stage = el('lb-stage')
const viewport = el('lb-viewport')
const img = el('lb-img')
let lightboxToken = 0
const zoom = {
  scale: 1, tx: 0, ty: 0, mode: 'fit',
  pointerId: null, startX: 0, startY: 0, startTx: 0, startTy: 0,
  moved: false, suppressClick: false,
}

function zoomMetrics() {
  if (!img.complete || !img.naturalWidth || !viewport.clientWidth || !viewport.clientHeight) return null
  const image = state.flat[state.index]
  // offsetWidth / offsetHeight 始终是变换前的适应窗口尺寸。
  const baseW = img.offsetWidth
  const baseH = img.offsetHeight
  if (!baseW || !baseH) return null
  const width = Number(image?.width)
  const origW = !state.showingOriginal && Number.isSafeInteger(width) && width > 0 ? width : img.naturalWidth
  const fitRatio = baseW / origW
  const oneToOneScale = origW / baseW
  // 常规放大封顶 64 倍，超大图在极窄视口下至少允许到原始尺寸。
  const maxScale = Math.max(oneToOneScale, Math.min(64, Math.max(8, oneToOneScale * 2)))
  return { baseW, baseH, fitRatio, oneToOneScale, maxScale }
}

function updateZoom(metrics = zoomMetrics()) {
  if (!metrics) {
    for (const button of el('lb-zoom').querySelectorAll('button')) button.disabled = true
    el('lb-zoom-pct').textContent = '适应'
    el('lb-zoom-actual').setAttribute('aria-pressed', 'false')
    stage.classList.remove('is-zoomed')
    img.style.transform = ''
    return
  }
  const { baseW, baseH, fitRatio, oneToOneScale, maxScale } = metrics
  // 磁盘图可能没有尺寸元数据。原图就绪或视口变化后重新对齐 1:1。
  const actual = zoom.mode === 'actual'
  zoom.scale = actual ? Math.max(1, oneToOneScale) : Math.min(maxScale, zoom.scale)
  const maxX = Math.max(0, (baseW * zoom.scale - viewport.clientWidth) / 2)
  const maxY = Math.max(0, (baseH * zoom.scale - viewport.clientHeight) / 2)
  zoom.tx = Math.max(-maxX, Math.min(maxX, zoom.tx))
  zoom.ty = Math.max(-maxY, Math.min(maxY, zoom.ty))
  const enlarged = zoom.scale > 1.005
  img.style.transform = `translate(${zoom.tx}px, ${zoom.ty}px) scale(${zoom.scale})`
  stage.classList.toggle('is-zoomed', enlarged)
  el('lb-zoom-pct').disabled = false
  el('lb-zoom-pct').textContent = enlarged || actual ? `${Math.round(fitRatio * zoom.scale * 100)}%` : '适应'
  el('lb-zoom-out').disabled = !enlarged
  el('lb-zoom-in').disabled = zoom.scale >= maxScale
  el('lb-zoom-actual').disabled = false
  el('lb-zoom-actual').setAttribute('aria-pressed', String(actual && zoom.scale === oneToOneScale))
}

function finishPan(event) {
  const id = zoom.pointerId
  if (id === null || (event?.pointerId != null && event.pointerId !== id)) return
  zoom.pointerId = null
  zoom.moved = false
  stage.classList.remove('is-dragging')
  if (stage.hasPointerCapture(id)) stage.releasePointerCapture(id)
}

function resetZoom() {
  finishPan()
  img.style.maxWidth = ''
  Object.assign(zoom, { scale: 1, tx: 0, ty: 0, mode: 'fit', suppressClick: false })
  updateZoom()
}

function zoomTo(value, point, mode = 'custom') {
  const metrics = zoomMetrics()
  if (!metrics) return
  const scale = Math.min(metrics.maxScale, value)
  if (!Number.isFinite(scale)) return
  if (scale <= 1.005 && mode !== 'actual') return resetZoom()
  const rect = viewport.getBoundingClientRect()
  const px = point ? point.clientX - rect.left - rect.width / 2 : 0
  const py = point ? point.clientY - rect.top - rect.height / 2 : 0
  // 固定指针下的图像坐标，放大后再约束边缘。
  const ratio = scale / zoom.scale
  zoom.tx = px - (px - zoom.tx) * ratio
  zoom.ty = py - (py - zoom.ty) * ratio
  zoom.scale = scale
  zoom.mode = mode
  updateZoom(metrics)
  maybeUpgrade(metrics)
}

function toggleActual(point) {
  const metrics = zoomMetrics()
  if (!metrics) return
  if (zoom.mode === 'actual' || (point && zoom.scale > 1.005)) return resetZoom()
  if (point && metrics.oneToOneScale <= 1.05) return zoomTo(2, point)
  zoomTo(Math.max(1, metrics.oneToOneScale), point, 'actual')
}

function maybeUpgrade(metrics = zoomMetrics()) {
  if (!metrics || state.showingOriginal || state.loadingOriginal || state.originalFailed) return
  if (zoom.mode === 'actual' || (zoom.scale > 1.005 && metrics.baseW * zoom.scale > img.naturalWidth * 1.15)) loadOriginal()
}

function loadOriginal(manual = false) {
  const image = state.flat[state.index]
  if (!image || state.loadingOriginal) return
  const token = lightboxToken
  const button = el('lb-actions').querySelector('[data-action="toggle-original"]')
  state.loadingOriginal = true
  button.disabled = true
  if (manual) button.textContent = '载入中…'
  const probe = new Image()
  probe.onerror = () => {
    if (token !== lightboxToken || tryAttachment(probe, image)) return
    state.loadingOriginal = false
    state.originalFailed = true
    button.disabled = false
    button.textContent = '重试原图'
  }
  probe.onload = () => {
    if (token !== lightboxToken) return
    state.loadingOriginal = false
    state.originalFailed = false
    state.showingOriginal = true
    button.disabled = false
    button.textContent = '看中图'
    // 大屏可容纳超过 1280px 的图片。升级时保持变换前的基准宽度，避免视野跳动。
    if (zoom.scale > 1.005 && img.naturalWidth && probe.naturalWidth > img.naturalWidth) {
      img.style.maxWidth = `min(100%, ${img.naturalWidth}px)`
    }
    img.onerror = null
    if (probe.dataset.fallbackTried) img.dataset.fallbackTried = '1'
    else delete img.dataset.fallbackTried
    img.src = probe.src
  }
  probe.src = fullUrl(image)
}

function showMedium(image) {
  const token = ++lightboxToken
  state.showingOriginal = state.loadingOriginal = state.originalFailed = false
  delete img.dataset.fallbackTried
  img.onload = () => {
    if (token !== lightboxToken) return
    updateZoom()
    maybeUpgrade()
  }
  img.onerror = () => {
    if (token !== lightboxToken || tryAttachment(img, image, 1280)) return
    resetZoom()
    $gridWrap.querySelector(`.cell[data-index="${state.index}"]`)?.classList.add('is-broken')
    toast('预览加载失败，可尝试查看原图')
  }
  img.alt = image.name || ''
  img.src = thumbUrl(image, 1280)
  updateZoom(null)
}

function setInfoOpen(open) {
  el('lb').classList.toggle('is-info-open', open)
  el('lb-info-toggle').setAttribute('aria-expanded', String(open))
}

function bindZoom() {
  const controls = el('lb-zoom')
  for (const type of ['pointerdown', 'click', 'dblclick']) {
    controls.addEventListener(type, event => event.stopPropagation())
  }
  el('lb-zoom-in').addEventListener('click', () => zoomTo(zoom.scale * 1.25))
  el('lb-zoom-out').addEventListener('click', () => zoomTo(zoom.scale / 1.25))
  el('lb-zoom-pct').addEventListener('click', resetZoom)
  el('lb-zoom-actual').addEventListener('click', () => toggleActual())
  el('lb-info-toggle').addEventListener('click', () => setInfoOpen(!el('lb').classList.contains('is-info-open')))

  stage.addEventListener('wheel', event => {
    event.preventDefault()
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1
    const delta = event.deltaY * unit
    zoomTo(zoom.scale * Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.002)), event)
  }, { passive: false })
  stage.addEventListener('pointerdown', event => {
    if (event.button !== 0 || zoom.pointerId !== null || controls.contains(event.target)) return
    zoom.suppressClick = false
    if (zoom.scale <= 1.005) return
    Object.assign(zoom, {
      pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
      startTx: zoom.tx, startTy: zoom.ty, moved: false,
    })
    try { stage.setPointerCapture(event.pointerId) } catch { /* 合成事件没有活动指针 */ }
    stage.classList.add('is-dragging')
  })
  stage.addEventListener('pointermove', event => {
    if (event.pointerId !== zoom.pointerId) return
    const dx = event.clientX - zoom.startX
    const dy = event.clientY - zoom.startY
    if (!zoom.moved && Math.hypot(dx, dy) <= 4) return
    zoom.moved = zoom.suppressClick = true
    zoom.tx = zoom.startTx + dx
    zoom.ty = zoom.startTy + dy
    updateZoom()
  })
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) stage.addEventListener(type, finishPan)
  window.addEventListener('blur', finishPan)
  stage.addEventListener('click', event => {
    if ((event.target === stage || event.target === viewport) && zoom.scale <= 1.005 && !zoom.suppressClick) closeLightbox()
  })
  stage.addEventListener('dblclick', event => {
    if (!controls.contains(event.target) && !zoom.suppressClick) toggleActual(event)
  })
  new ResizeObserver(() => {
    if (el('lb').hidden) return
    updateZoom()
    maybeUpgrade()
  }).observe(viewport)
}

function openLightbox(index) {
  if (!state.flat[index]) return
  const target = state.flat[index]
  track('open-lightbox', target && target.workspacePath ? target.workspacePath : state.activePath)
  state.index = index
  resetZoom()
  const lightbox = el('lb')
  el('app').inert = true
  lightbox.hidden = false
  el('lb-close').focus()
  postToHost({ type: 'dsh-gallery:expand' })
  renderLightbox()
}

function closeLightbox() {
  lightboxToken++
  resetZoom()
  setInfoOpen(false)
  img.onload = img.onerror = null
  img.removeAttribute('src')
  el('lb').hidden = true
  el('app').inert = false
  const cell = $gridWrap.querySelector(`.cell[data-index="${state.index}"]`)
  cell?.focus({ preventScroll: true })
  cell?.scrollIntoView({ block: 'nearest' })
  state.index = -1
  // 只退回上一层：dock 形态关掉大图后仍停在网格，Esc 再按一次才关 dock
  postToHost({ type: 'dsh-gallery:collapse' })
}

function stepLightbox(delta) {
  if (state.index < 0) return
  const next = state.index + delta
  if (next < 0 || next >= state.flat.length) return
  state.index = next
  renderLightbox()
}

function renderLightbox() {
  resetZoom()
  const image = state.flat[state.index]
  if (!image) return
  const workspaceName = state.workspace?.name || image.workspaceName || ''

  el('lb-project').textContent = workspaceName || (image.source === 'file' ? '磁盘图片' : '会话图片')
  el('lb-session').textContent = image.source === 'file' ? (image.filePath || '').replace(/^.*?\/([^/]+)\/([^/]+)$/, '…/$1/$2') : image.sessionTitle || ''
  el('lb-counter').textContent = `${state.index + 1} / ${state.flat.length}`
  el('lb-prev').disabled = state.index <= 0
  el('lb-next').disabled = state.index >= state.flat.length - 1

  showMedium(image)
  // 预取左右各一张中图，翻页不等
  for (const offset of [1, -1]) {
    const neighbour = state.flat[state.index + offset]
    if (neighbour) {
      const probe = new Image()
      probe.src = thumbUrl(neighbour, 1280)
    }
  }
  document.querySelector('.lb-info').scrollTop = 0

  const prompt = image.prompt || ''
  el('lb-prompt').textContent = prompt || (image.source === 'file' ? '这张图不是 AI 看图产生的，是项目目录里的文件。' : '这次会话没有留下人类原话（可能是子代理自己跑的任务）。')

  const meta = []
  const ts = image.ts || image.mtime || 0
  if (ts) meta.push(['时间', `${dayLabel(ts)} ${timeLabel(ts)}`])
  if (image.width && image.height) meta.push(['尺寸', `${image.width}×${image.height}`])
  if (image.bytes) meta.push(['体积', kb(image.bytes)])
  if (image.tool) meta.push(['工具', image.tool])
  if (image.kind === 'prompt') meta.push(['来源', '你贴的图'])
  if (image.kind === 'tool') meta.push(['来源', 'AI 看过的图'])
  if (image.kind === 'present') meta.push(['来源', '交付图'])
  if (image.source === 'file') meta.push(['来源', '项目目录文件'])
  if (image.sessionTitle) meta.push(['会话', image.sessionTitle])
  if (image.turn) meta.push(['位置', `第 ${image.turn} 轮对话`])
  const where = image.filePath || image.diskPath
  if (where) meta.push(['路径', where])
  el('lb-meta').innerHTML = meta.map(([key, value]) => `<dt>${escapeHtml(key)}</dt><dd>${escapeHtml(value)}</dd>`).join('')

  // 底部胶片条：同一会话的图排一排，左右切换也在这里点
  const siblings = state.flat
    .map((candidate, position) => ({ candidate, position }))
    .filter(item => item.candidate.sessionId && item.candidate.sessionId === image.sessionId)
  const stripItems = siblings.length > 1 ? siblings : state.flat.map((candidate, position) => ({ candidate, position }))
  const current = stripItems.findIndex(item => item.position === state.index)
  const start = Math.max(0, Math.min(current - 20, stripItems.length - 40))
  el('lb-strip').innerHTML = stripItems
    .slice(start, start + 40)
    .map(item => `<img src="${thumbUrl(item.candidate, 320)}" data-index="${item.position}" class="${item.position === state.index ? 'is-on' : ''}" alt="" title="${escapeHtml(item.candidate.name || '')}" />`)
    .join('')
  for (const node of el('lb-strip').querySelectorAll('img')) {
    bindThumbnail(node, state.flat[node.dataset.index])
    node.addEventListener('click', () => {
      state.index = Number(node.dataset.index)
      renderLightbox()
    })
  }
  const active = el('lb-strip').querySelector('img.is-on')
  if (active) active.scrollIntoView({ inline: 'center', block: 'nearest' })

  const actions = []
  if (window.parent !== window && image.sessionId) actions.push('<button class="ghost-btn primary" data-action="open-session">回到这次会话</button>')
  if (where) actions.push('<button class="ghost-btn" data-action="copy-path">复制路径</button>')
  actions.push('<button class="ghost-btn" data-action="toggle-original">看原图</button>')
  el('lb-actions').innerHTML = actions.join('')
  for (const button of el('lb-actions').querySelectorAll('button')) {
    button.addEventListener('click', async () => {
      const action = button.dataset.action
      if (action === 'open-session') {
        track('open-session', state.activePath)
        postToHost({ type: 'dsh-gallery:open-session', sessionId: image.sessionId })
      }
      if (action === 'toggle-original') {
        if (state.showingOriginal) {
          resetZoom()
          showMedium(image)
          button.textContent = '看原图'
        } else {
          loadOriginal(true)
        }
        return
      }
      if (action === 'copy-path') {
        try {
          await navigator.clipboard.writeText(where)
          toast('路径已复制')
        } catch (error) {
          toast('复制失败，宿主可能没给剪贴板权限')
        }
      }
    })
  }
}

/* ---------------- 交互 ---------------- */

function bind() {
  syncDensity()
  for (const button of el('seg-density').querySelectorAll('button')) {
    button.addEventListener('click', () => changeDensity(button.dataset.density))
  }
  el('compact-scope').addEventListener('change', event => navigate('all', event.target.value))
  for (const button of $railScope.querySelectorAll('.rail-scope-item')) {
    button.addEventListener('click', () => {
      navigate('all', button.dataset.scope)
    })
  }
  for (const button of el('seg').querySelectorAll('.seg-item')) {
    button.addEventListener('click', () => {
      state.kind = button.dataset.kind
      if (state.dimension === 'all' || state.error) loadDimension()
      else renderGrid()
    })
  }

  el('search').addEventListener('input', event => {
    state.query = event.target.value.trim()
    renderGrid()
  })

  syncDimensionUI()
  document.querySelectorAll('#seg-view .seg-item').forEach(button => {
    button.addEventListener('click', () => {
      if (state.view === button.dataset.view) return
      state.view = button.dataset.view
      state.query = el('search').value = ''
      state.kind = 'all'
      loadDimension()
    })
  })
  document.querySelectorAll('#seg-dim .seg-item').forEach(button => {
    button.addEventListener('click', () => {
      navigate(button.dataset.dim)
    })
  })
  el('refresh').addEventListener('click', () => refreshAll(true))
  const openRight = el('open-right')
  if (openRight) {
    openRight.hidden = !overlay
    openRight.addEventListener('click', () => {
      postToHost({ type: 'dsh-gallery:open-right', path: state.dimension === 'all' ? '' : state.activePath, sessionId: state.dimension === 'session' ? state.activeSession : '' })
    })
  }
  const dockClose = el('dock-close')
  if (dockClose) {
    dockClose.hidden = !overlay
    dockClose.addEventListener('click', () => postToHost({ type: 'dsh-gallery:close' }))
  }
  el('lb-close').addEventListener('click', closeLightbox)
  el('lb-prev').addEventListener('click', () => stepLightbox(-1))
  el('lb-next').addEventListener('click', () => stepLightbox(1))
  bindZoom()

  document.addEventListener('keydown', event => {
    if (event.isComposing) return
    if (el('lb').hidden && event.key === '/' && event.target !== el('search')) {
      event.preventDefault()
      el('search').focus()
      return
    }
    if (event.key === 'Escape' && el('lb').hidden) {
      if (state.query) {
        event.preventDefault()
        state.query = el('search').value = ''
        renderGrid()
        return
      }
      // 大图已经是关的：再按 Esc 就是「退出这一层」——dock 形态直接关掉面板回到对话
      if (overlay) postToHost({ type: 'dsh-gallery:close' })
      return
    }
    if (el('lb').hidden) return
    if (event.target.matches?.('input, textarea, select') || event.target.isContentEditable) return
    // 带 ⌘/Ctrl/⌥ 的组合键留给浏览器与宿主（页面缩放、切标签、前进后退），不要抢。
    if (event.metaKey || event.ctrlKey || event.altKey) return
    switch (event.key) {
      case 'Escape': closeLightbox(); break
      case 'ArrowLeft': stepLightbox(-1); break
      case 'ArrowRight': stepLightbox(1); break
      case 'Home': stepLightbox(-state.index); break
      case 'End': stepLightbox(state.flat.length - 1 - state.index); break
      case '+': case '=': zoomTo(zoom.scale * 1.25); break
      case '-': case '_': zoomTo(zoom.scale / 1.25); break
      case '0': resetZoom(); break
      case '1': toggleActual(); break
      default: return
    }
    event.preventDefault()
  })

  window.addEventListener('message', event => {
    if (event.origin !== location.origin || event.source !== window.parent) return
    const message = event.data || {}
    if (message.type === 'dsh-gallery:theme' && (message.scheme === 'dark' || message.scheme === 'light')) {
      state.theme = message.scheme
      document.documentElement.dataset.theme = message.scheme
    }
    if (message.type === 'dsh-gallery:close') {
      if (!el('lb').hidden) closeLightbox()
    }
    if (message.type === 'dsh-gallery:focus' && message.key) {
      const index = state.flat.findIndex(image => (image.sha || image.filePath || image.key) === message.key)
      if (index >= 0) openLightbox(index)
    }
  })
}

/* ---------------- 启动 ---------------- */

async function boot() {
  document.documentElement.dataset.theme = state.theme
  if (state.dimension === 'workspace') state.scope = 'workspace'
  bind()
  postToHost({ type: 'dsh-gallery:ready', mode: MODE })
  await refreshAll(false)
  track(MODE === 'dock' ? 'open-dock' : 'open-full', state.activePath)
  if (state.focusKey) {
    const index = state.flat.findIndex(image => (image.sha || image.filePath || image.key) === state.focusKey)
    if (index >= 0) openLightbox(index)
    state.focusKey = ''
  }
}

boot()
