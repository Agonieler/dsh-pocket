'use strict'

const token = document.querySelector('meta[name="dsh-panel-token"]').content
const $ = (id) => document.getElementById(id)

let status = null
let logKind = 'engine'
let refreshTimer = null
let refreshing = false
let settingsReady = false
let toastTimer = null
let lastOperationKey = ''

async function api (path, { method = 'GET', body } = {}) {
  const headers = { 'x-panel-token': token }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const response = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store'
  })
  let data = {}
  try { data = await response.json() } catch {}
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`)
  return data
}

function toast (message, isError = false) {
  const element = $('toast')
  element.textContent = message
  element.className = isError ? 'toast error' : 'toast'
  element.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { element.hidden = true }, 3800)
}

function formatBytes (bytes) {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index++ }
  return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`
}

function formatDate (iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

function since (iso) {
  if (!iso) return ''
  const ms = Date.now() - new Date(iso).getTime()
  if (!Number.isFinite(ms) || ms < 0) return ''
  const minutes = Math.floor(ms / 60000)
  if (minutes < 1) return '刚刚启动'
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  return `${hours} 小时 ${minutes % 60} 分`
}

function setHidden (element, hidden) {
  if (!element) return
  element.hidden = Boolean(hidden)
}

function operationLabel (kind) {
  return ({
    install: '安装 DSH',
    update: '更新 DSH',
    use: '切换版本',
    'engine-start': '启动引擎',
    'engine-stop': '停止引擎',
    'engine-restart': '重启引擎'
  })[kind] || '处理中'
}

function render () {
  if (!status) return
  const current = status.current
  const engine = status.engine || { running: false }
  const op = status.operation
  const busy = Boolean(op && op.running)

  $('current-version').textContent = current || '未安装'
  const dot = $('status-dot')
  dot.className = 'dot'
  if (current) {
    if (engine.running && engine.healthy) dot.classList.add('on')
    else if (engine.running) dot.classList.add('warn')
    else dot.classList.add('off')
  }

  if (!current) {
    $('engine-meta').textContent = '首次使用：先安装 DSH，之后升级都在这里进行。'
  } else if (engine.running && engine.healthy) {
    $('engine-meta').textContent = `运行中 · 127.0.0.1:${engine.port} · ${since(engine.startedAt)}`
  } else if (engine.running) {
    $('engine-meta').textContent = '进程还在，但引擎暂时没有响应。'
  } else {
    $('engine-meta').textContent = '已停止 · 打开 DSH 前需要先启动引擎。'
  }

  setHidden($('btn-install'), current)
  setHidden($('btn-open'), !(current && engine.running && engine.healthy))
  setHidden($('btn-start'), !(current && !engine.running))
  setHidden($('btn-stop'), !engine.running)
  setHidden($('btn-restart'), !(current && engine.running))
  for (const id of ['btn-install', 'btn-open', 'btn-start', 'btn-stop', 'btn-restart', 'btn-check', 'btn-update', 'btn-rollback', 'btn-save']) {
    $(id).disabled = busy
  }

  const badge = $('update-badge')
  const updateButton = $('btn-update')
  if (!current) {
    badge.textContent = '未安装'
    badge.className = 'badge'
    $('update-text').textContent = '安装 DSH 后，App 与 DSH 版本解耦，更新 DSH 不需要重装 APK。'
    updateButton.textContent = '安装最新版'
    setHidden(updateButton, busy)
  } else if (status.updateAvailable) {
    badge.textContent = '可更新'
    badge.className = 'badge warn'
    $('update-text').textContent = `当前 ${current}，最新 ${status.latest}。`
    updateButton.textContent = '立即更新'
    setHidden(updateButton, busy)
  } else if (status.latest) {
    badge.textContent = '已是最新'
    badge.className = 'badge good'
    $('update-text').textContent = `当前 ${current}，${status.latest === current ? '与最新版一致' : `最新 ${status.latest}`}。`
    setHidden(updateButton, true)
  } else {
    badge.textContent = '—'
    badge.className = 'badge'
    $('update-text').textContent = '还没有检查过更新。'
    setHidden(updateButton, true)
  }
  if (status.checkError) $('update-text').textContent = `检查更新失败：${status.checkError}`
  if (status.lastCheck) $('update-text').textContent += ` 上次检查：${formatDate(status.lastCheck)}`

  setHidden($('btn-rollback'), !(status.previous && !busy))

  const list = $('versions-list')
  list.textContent = ''
  if (!status.versions.length) {
    const empty = document.createElement('p')
    empty.className = 'muted'
    empty.textContent = '还没有安装 DSH。'
    list.appendChild(empty)
  } else {
    for (const item of status.versions) {
      const row = document.createElement('div')
      row.className = 'version-row' + (item.current ? ' current' : '')
      const info = document.createElement('div')
      const name = document.createElement('div')
      name.className = 'name'
      name.textContent = item.version
      const meta = document.createElement('div')
      meta.className = 'meta'
      meta.textContent = `${formatDate(item.installedAt) || '已安装'}${item.size ? ` · ${formatBytes(item.size)}` : ''}`
      info.appendChild(name)
      info.appendChild(meta)
      row.appendChild(info)
      const spacer = document.createElement('div')
      spacer.className = 'spacer'
      row.appendChild(spacer)
      if (item.current) {
        const badge = document.createElement('span')
        badge.className = 'badge good'
        badge.textContent = '使用中'
        row.appendChild(badge)
      } else {
        const use = document.createElement('button')
        use.className = 'small'
        use.textContent = '使用'
        use.disabled = busy
        use.addEventListener('click', () => useVersion(item.version))
        row.appendChild(use)
        if (!busy) {
          const remove = document.createElement('button')
          remove.className = 'small danger'
          remove.textContent = '删除'
          remove.addEventListener('click', () => removeVersion(item.version))
          row.appendChild(remove)
        }
      }
      list.appendChild(row)
    }
  }
  $('versions-count').textContent = status.versions.length ? `${status.versions.length} 个` : ''

  const opBox = $('op')
  if (!op) {
    opBox.hidden = true
  } else {
    opBox.hidden = false
    $('op-label').textContent = operationLabel(op.kind)
    $('op-state').textContent = op.running ? '进行中' : op.ok ? '完成' : '失败'
    const progress = $('op-progress')
    if (op.running && !op.progress) {
      progress.removeAttribute('value')
    } else {
      progress.value = op.ok === false ? 1 : (op.progress || 1)
    }
    const message = $('op-message')
    message.textContent = op.error || op.message || ''
    message.className = op.error ? 'muted error' : 'muted'
    const key = `${op.kind}:${op.startedAt}:${op.running}:${op.ok}`
    if (key !== lastOperationKey) {
      lastOperationKey = key
      if (!op.running && op.ok) toast(`${operationLabel(op.kind)}完成`)
      if (!op.running && op.ok === false) toast(op.error || '操作失败', true)
    }
  }

  $('fact-home').textContent = status.app.home || '—'
  $('fact-dsh-home').textContent = status.config.dshHome || '—'
  $('fact-node').textContent = `${status.app.node} · ${status.app.platform}/${status.app.arch}`
  $('fact-disk').textContent = status.disk ? `可用 ${formatBytes(status.disk.free)} / 共 ${formatBytes(status.disk.total)}` : '—'

  if (!settingsReady) {
    const config = status.config
    const select = $('set-channel')
    if (config.channel && !['latest', 'next', 'alpha'].includes(config.channel)) {
      const option = document.createElement('option')
      option.value = config.channel
      option.textContent = config.channel
      select.appendChild(option)
    }
    select.value = config.channel
    $('set-engine-port').value = config.engine.port
    $('set-panel-port').value = config.panel.port
    $('set-keep').value = config.keepVersions
    $('set-autocheck').checked = config.autoCheck
    $('set-prune').checked = config.prune
    $('set-registry').value = config.registry || ''
    settingsReady = true
  }
}

async function refresh () {
  if (refreshing) return
  refreshing = true
  try {
    status = await api('/api/status')
    render()
  } catch (error) {
    $('engine-meta').textContent = `控制台连接中断：${error.message}`
  } finally {
    refreshing = false
    clearTimeout(refreshTimer)
    const delay = status?.operation?.running ? 1200 : 2500
    refreshTimer = setTimeout(refresh, delay)
  }
}

async function post (path, body, message) {
  try {
    await api(path, { method: 'POST', body })
    if (message) toast(message)
    await refresh()
  } catch (error) {
    toast(error.message, true)
  }
}

function useVersion (version) {
  post('/api/version', { action: 'use', version }, `正在切换到 ${version}`)
}

function removeVersion (version) {
  if (!confirm(`删除 DSH ${version}？删除后需要重新下载才能使用。`)) return
  post('/api/version', { action: 'remove', version }, `已删除 ${version}`)
}

async function loadLogs () {
  try {
    const data = await api(`/api/logs?kind=${encodeURIComponent(logKind)}&lines=300`)
    const log = $('log')
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60
    log.textContent = data.lines.length ? data.lines.join('\n') : '（暂无日志）'
    if (nearBottom) log.scrollTop = log.scrollHeight
  } catch (error) {
    $('log').textContent = `读取日志失败：${error.message}`
  }
}

function saveSettings () {
  const patch = {
    channel: $('set-channel').value,
    engine: { port: Number($('set-engine-port').value) },
    panel: { port: Number($('set-panel-port').value) },
    keepVersions: Number($('set-keep').value),
    autoCheck: $('set-autocheck').checked,
    prune: $('set-prune').checked,
    registry: $('set-registry').value.trim()
  }
  post('/api/config', patch, '设置已保存')
}

$('btn-install').addEventListener('click', () => post('/api/install', {}, '开始安装 DSH'))
$('btn-update').addEventListener('click', () => post('/api/update', {}, '开始更新 DSH'))
$('btn-check').addEventListener('click', async () => {
  try {
    const result = await api('/api/check', { method: 'POST', body: {} })
    toast(result.updateAvailable ? `发现新版本 ${result.latest}` : '已经是最新版本')
    await refresh()
  } catch (error) {
    toast(error.message, true)
  }
})
$('btn-rollback').addEventListener('click', () => post('/api/rollback', {}, '正在回滚'))
$('btn-start').addEventListener('click', () => post('/api/engine', { action: 'start' }, '正在启动'))
$('btn-stop').addEventListener('click', () => post('/api/engine', { action: 'stop' }, '正在停止'))
$('btn-restart').addEventListener('click', () => post('/api/engine', { action: 'restart' }, '正在重启'))
$('btn-save').addEventListener('click', saveSettings)
$('btn-refresh-logs').addEventListener('click', loadLogs)

$('btn-open').addEventListener('click', () => {
  if (!status?.engine?.url) return toast('引擎还没有就绪', true)
  window.location.href = status.engine.url
})

for (const tab of document.querySelectorAll('.tab')) {
  tab.addEventListener('click', () => {
    logKind = tab.dataset.kind
    for (const item of document.querySelectorAll('.tab')) item.classList.toggle('active', item === tab)
    loadLogs()
  })
}

refresh()
loadLogs()
setInterval(loadLogs, 5000)
