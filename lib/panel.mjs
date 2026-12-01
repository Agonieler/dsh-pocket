import http from 'node:http'
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  deepMerge,
  effectiveRegistry,
  normalizeConfig,
  saveConfig,
  defaultDshHome
} from './config.mjs'
import { checkForUpdate, isNewer, resolveVersion } from './registry.mjs'
import {
  cleanupVersions,
  installVersion,
  listInstalled,
  removeVersion,
  resolveCurrent,
  switchCurrent
} from './installer.mjs'
import { engineStatus, restartEngine, startEngine, stopEngine } from './engine.mjs'
import { loadState, recordCheck, recordSwitch } from './state.mjs'
import { isValidVersion } from './semver.mjs'
import { nowIso, tailLines, writeJsonAtomic } from './util.mjs'

const PANEL_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'panel')
const BODY_LIMIT = 64 * 1024

const STATIC_FILES = {
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8']
}

class HttpError extends Error {
  constructor (status, message) {
    super(message)
    this.status = status
  }
}

function readBody (req) {
  return new Promise((resolve, reject) => {
    let data = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      data += chunk
      if (data.length > BODY_LIMIT) {
        reject(new HttpError(413, '请求体太大'))
        req.destroy()
      }
    })
    req.on('end', () => {
      if (!data) return resolve({})
      try {
        resolve(JSON.parse(data))
      } catch {
        reject(new HttpError(400, 'JSON 格式错误'))
      }
    })
    req.on('error', reject)
  })
}

function sendJson (res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  })
  res.end(JSON.stringify(payload))
}

function logLine (paths, line) {
  void fsp.appendFile(paths.panelLog, `[${nowIso()}] ${line}\n`).catch(() => {})
}

export async function startPanel ({
  paths,
  config,
  env = process.env,
  host = config.panel.host,
  port = config.panel.port,
  appVersion = '0.1.0',
  log = () => {}
} = {}) {
  let activeConfig = config
  const token = crypto.randomBytes(24).toString('base64url')
  const startedAt = nowIso()
  let operation = null
  let latest = null
  let lastCheck = null
  let checkError = null
  let closed = false

  logLine(paths, `panel starting on ${host}:${port}`)

  function beginOperation (kind, message) {
    if (operation?.running) throw new HttpError(409, '已有操作正在进行，请稍候')
    operation = {
      kind,
      running: true,
      ok: null,
      phase: 'starting',
      message,
      startedAt: nowIso(),
      finishedAt: null,
      error: null
    }
    logLine(paths, `operation ${kind} started`)
    return operation
  }

  function patchOperation (patch) {
    if (operation) Object.assign(operation, patch)
  }

  function finishOperation (error) {
    if (!operation) return
    operation.running = false
    operation.finishedAt = nowIso()
    operation.ok = !error
    operation.error = error ? error.message : null
    if (error) operation.phase = 'failed'
    logLine(paths, `operation ${operation.kind} ${error ? `failed: ${error.message}` : 'done'}`)
  }

  async function currentVersions () {
    const installed = await listInstalled(paths)
    const current = await resolveCurrent(paths)
    return { installed, current }
  }

  async function statusPayload () {
    const { installed, current } = await currentVersions()
    const engine = await engineStatus(paths, activeConfig)
    const state = await loadState(paths)
    const updateAvailable = Boolean(current && latest && isNewer(latest, current))
    return {
      ok: true,
      app: {
        name: 'DSH Pocket',
        version: appVersion,
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        home: paths.home,
        startedAt
      },
      engine: engine.running
        ? {
            running: true,
            healthy: engine.healthy,
            pid: engine.pid,
            port: engine.port,
            url: engine.url,
            version: engine.version,
            startedAt: engine.startedAt
          }
        : { running: false, healthy: false },
      current,
      previous: state.previous || null,
      latest,
      lastCheck,
      checkError,
      updateAvailable,
      versions: installed.map((item) => ({
        version: item.version,
        installedAt: item.installedAt,
        size: item.size || 0,
        current: item.version === current
      })),
      config: {
        channel: activeConfig.channel,
        engine: activeConfig.engine,
        panel: activeConfig.panel,
        keepVersions: activeConfig.keepVersions,
        autoCheck: activeConfig.autoCheck,
        checkIntervalHours: activeConfig.checkIntervalHours,
        prune: activeConfig.prune,
        registry: effectiveRegistry(activeConfig, env),
        dshHome: defaultDshHome(activeConfig, env)
      },
      operation,
      disk: await diskInfo(paths)
    }
  }

  async function diskInfo () {
    try {
      const stat = await fsp.statfs(paths.home)
      return {
        free: Number(stat.bavail) * Number(stat.bsize),
        total: Number(stat.blocks) * Number(stat.bsize)
      }
    } catch {
      return null
    }
  }

  async function runCheck () {
    const current = await resolveCurrent(paths)
    const result = await checkForUpdate({
      registry: effectiveRegistry(activeConfig, env),
      channel: activeConfig.channel,
      current
    })
    latest = result.latest
    lastCheck = nowIso()
    checkError = null
    await recordCheck(paths, latest)
    return result
  }

  async function doInstall (version) {
    const before = await resolveCurrent(paths)
    if (before) throw new HttpError(409, `已安装 ${before}，请使用更新`)
    const target = version || await resolveVersion({
      registry: effectiveRegistry(activeConfig, env),
      channel: activeConfig.channel
    })
    beginOperation('install', `准备安装 DSH ${target}`)
    void (async () => {
      try {
        patchOperation({ phase: 'installing', message: `正在安装 DSH ${target}` })
        await installVersion({
          paths,
          version: target,
          config: activeConfig,
          env,
          log: (line) => logLine(paths, line),
          onPhase: (phase, message) => patchOperation({ phase, message })
        })
        await switchCurrent(paths, target)
        await recordSwitch(paths, target)
        patchOperation({ phase: 'starting', message: '正在启动 DSH 引擎' })
        await startEngine({
          paths,
          config: activeConfig,
          version: target,
          env,
          log: (line) => logLine(paths, line)
        })
        latest = target
        finishOperation(null)
      } catch (error) {
        finishOperation(error)
      }
    })()
  }

  async function doUpdate (version) {
    const before = await resolveCurrent(paths)
    if (!before) return doInstall(version)
    const target = version || await resolveVersion({
      registry: effectiveRegistry(activeConfig, env),
      channel: activeConfig.channel
    })
    if (target === before) throw new HttpError(409, `当前已经是最新版本 ${before}`)
    const wasRunning = (await engineStatus(paths, activeConfig)).running
    beginOperation('update', `准备更新到 ${target}`)
    void (async () => {
      try {
        patchOperation({ phase: 'installing', message: `正在安装 DSH ${target}` })
        await installVersion({
          paths,
          version: target,
          config: activeConfig,
          env,
          log: (line) => logLine(paths, line),
          onPhase: (phase, message) => patchOperation({ phase, message })
        })
        await switchCurrent(paths, target)
        await recordSwitch(paths, target)
        latest = target
        if (wasRunning) {
          patchOperation({ phase: 'restarting', message: '正在重启 DSH 引擎' })
          try {
            await restartEngine({
              paths,
              config: activeConfig,
              version: target,
              env,
              log: (line) => logLine(paths, line)
            })
          } catch (error) {
            patchOperation({ phase: 'rollback', message: `新版本启动失败，正在回滚到 ${before}` })
            await switchCurrent(paths, before)
            await recordSwitch(paths, before, { previous: target })
            try {
              await startEngine({
                paths,
                config: activeConfig,
                version: before,
                env,
                log: (line) => logLine(paths, line)
              })
            } catch {}
            throw new Error(`DSH ${target} 启动失败，已回滚到 ${before}：${error.message}`)
          }
        }
        await cleanupVersions(paths, { current: target, keep: activeConfig.keepVersions })
        finishOperation(null)
      } catch (error) {
        finishOperation(error)
      }
    })()
  }

  async function doUse (version) {
    if (!isValidVersion(version)) throw new HttpError(400, '版本号无效')
    const before = await resolveCurrent(paths)
    if (version === before) throw new HttpError(409, '这个版本已经在使用')
    const installed = await listInstalled(paths)
    if (!installed.some((item) => item.version === version)) throw new HttpError(404, '版本未安装')
    const wasRunning = (await engineStatus(paths, activeConfig)).running
    beginOperation('use', `正在切换到 ${version}`)
    void (async () => {
      try {
        await switchCurrent(paths, version)
        await recordSwitch(paths, version)
        if (wasRunning) {
          patchOperation({ phase: 'restarting', message: '正在重启 DSH 引擎' })
          try {
            await restartEngine({ paths, config: activeConfig, version, env, log: (line) => logLine(paths, line) })
          } catch (error) {
            await switchCurrent(paths, before)
            await recordSwitch(paths, before, { previous: version })
            try {
              await startEngine({ paths, config: activeConfig, version: before, env, log: (line) => logLine(paths, line) })
            } catch {}
            throw new Error(`切换失败，已回滚：${error.message}`)
          }
        }
        finishOperation(null)
      } catch (error) {
        finishOperation(error)
      }
    })()
  }

  async function doEngine (action) {
    const status = await engineStatus(paths, activeConfig)
    beginOperation(`engine-${action}`, action === 'stop' ? '正在停止引擎' : '正在启动引擎')
    void (async () => {
      try {
        if (action === 'stop') await stopEngine({ paths, log: (line) => logLine(paths, line) })
        else if (action === 'restart') await restartEngine({ paths, config: activeConfig, env, log: (line) => logLine(paths, line) })
        else {
          if (status.running && status.healthy) throw new Error('引擎已经在运行')
          await startEngine({ paths, config: activeConfig, env, log: (line) => logLine(paths, line) })
        }
        finishOperation(null)
      } catch (error) {
        finishOperation(error)
      }
    })()
  }

  function isAuthorized (req) {
    return req.headers['x-panel-token'] === token
  }

  function isAllowedOrigin (req) {
    const origin = req.headers.origin
    if (!origin) return true
    try {
      const url = new URL(origin)
      return (url.hostname === '127.0.0.1' || url.hostname === 'localhost') && Number(url.port) === actualPort
    } catch {
      return false
    }
  }

  async function handle (req, res) {
    const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`)
    const pathname = url.pathname

    if (pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, pid: process.pid })
    }

    if (pathname === '/' || pathname === '/index.html') {
      let html = await fsp.readFile(path.join(PANEL_DIR, 'index.html'), 'utf8')
      html = html.replaceAll('__TOKEN__', token).replaceAll('__APP_VERSION__', appVersion)
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
        'referrer-policy': 'no-referrer'
      })
      return res.end(html)
    }

    if (STATIC_FILES[pathname]) {
      const [file, type] = STATIC_FILES[pathname]
      try {
        const body = await fsp.readFile(path.join(PANEL_DIR, file))
        res.writeHead(200, {
          'content-type': type,
          'cache-control': file === 'sw.js' ? 'no-store' : 'public, max-age=300',
          'x-content-type-options': 'nosniff'
        })
        return res.end(body)
      } catch {
        return sendJson(res, 404, { error: 'not found' })
      }
    }

    if (!pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'not found' })

    if (!isAuthorized(req)) return sendJson(res, 401, { error: '未授权' })
    if (req.method === 'POST' && !isAllowedOrigin(req)) return sendJson(res, 403, { error: '来源不被允许' })

    try {
      if (pathname === '/api/status' && req.method === 'GET') {
        return sendJson(res, 200, await statusPayload())
      }

      if (pathname === '/api/check' && req.method === 'POST') {
        const result = await runCheck()
        return sendJson(res, 200, { ok: true, ...result })
      }

      if (pathname === '/api/install' && req.method === 'POST') {
        const body = await readBody(req)
        await doInstall(body.version ? String(body.version) : null)
        return sendJson(res, 202, { ok: true, operation })
      }

      if (pathname === '/api/update' && req.method === 'POST') {
        const body = await readBody(req)
        await doUpdate(body.version ? String(body.version) : null)
        return sendJson(res, 202, { ok: true, operation })
      }

      if (pathname === '/api/engine' && req.method === 'POST') {
        const body = await readBody(req)
        const action = String(body.action || '')
        if (!['start', 'stop', 'restart'].includes(action)) throw new HttpError(400, '未知操作')
        await doEngine(action)
        return sendJson(res, 202, { ok: true, operation })
      }

      if (pathname === '/api/version' && req.method === 'POST') {
        const body = await readBody(req)
        const action = String(body.action || '')
        const version = String(body.version || '')
        if (action === 'use') {
          await doUse(version)
          return sendJson(res, 202, { ok: true, operation })
        }
        if (action === 'remove') {
          const current = await resolveCurrent(paths)
          const engine = await engineStatus(paths, activeConfig)
          await removeVersion(paths, version, { current, running: engine.version })
          return sendJson(res, 200, { ok: true })
        }
        throw new HttpError(400, '未知操作')
      }

      if (pathname === '/api/rollback' && req.method === 'POST') {
        const state = await loadState(paths)
        if (!state.previous) throw new HttpError(409, '没有可回滚的版本')
        await doUse(state.previous)
        return sendJson(res, 202, { ok: true, operation })
      }

      if (pathname === '/api/config' && req.method === 'POST') {
        const body = await readBody(req)
        const next = normalizeConfig(deepMerge(activeConfig, body || {}))
        await saveConfig(paths.home, next)
        activeConfig = next
        return sendJson(res, 200, { ok: true, config: next })
      }

      if (pathname === '/api/logs' && req.method === 'GET') {
        const kind = url.searchParams.get('kind') === 'panel' ? 'panel' : 'engine'
        const lines = Math.min(1000, Math.max(20, Number(url.searchParams.get('lines')) || 200))
        const file = kind === 'panel' ? paths.panelLog : paths.engineLog
        return sendJson(res, 200, { ok: true, kind, lines: await tailLines(file, lines) })
      }

      return sendJson(res, 404, { error: 'not found' })
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      if (status >= 500) logLine(paths, `api error: ${error.stack || error.message}`)
      return sendJson(res, status, { error: error.message })
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      logLine(paths, `unhandled: ${error.stack || error.message}`)
      if (!res.headersSent) sendJson(res, 500, { error: '内部错误' })
      else res.end()
    })
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, resolve)
  })
  const actualPort = server.address().port
  const panelUrl = `http://${host}:${actualPort}/`
  await writeJsonAtomic(paths.panelState, {
    pid: process.pid,
    host,
    port: actualPort,
    url: panelUrl,
    startedAt
  })
  log(`控制台已启动：${panelUrl}`)

  let timer = null
  if (activeConfig.autoCheck) {
    const tick = async () => {
      try {
        await runCheck()
      } catch (error) {
        checkError = error.message
      }
    }
    timer = setInterval(tick, Math.max(0.5, activeConfig.checkIntervalHours) * 3600 * 1000)
    timer.unref?.()
    setTimeout(tick, 1500).unref?.()
  }

  async function close () {
    if (closed) return
    closed = true
    if (timer) clearInterval(timer)
    await new Promise((resolve) => server.close(resolve))
    await fsp.rm(paths.panelState, { force: true }).catch(() => {})
  }

  return {
    server,
    token,
    port: actualPort,
    host,
    url: panelUrl,
    close,
    getConfig: () => activeConfig,
    setConfig: (next) => { activeConfig = next },
    status: statusPayload,
    check: runCheck
  }
}

export { PANEL_DIR }
