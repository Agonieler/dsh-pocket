import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { defaultDshHome } from './config.mjs'
import { isAlive, nowIso, readCmdline, readJson, sleep, tailLines, writeJsonAtomic } from './util.mjs'
import { packageBin, resolveCurrent } from './installer.mjs'

const URL_RE = /dsh web:\s+(https?:\/\/[^\s]+)/

export function parseEngineUrl (text) {
  const match = URL_RE.exec(text)
  if (!match) return null
  try {
    const url = new URL(match[1])
    return {
      url: url.href,
      host: url.hostname,
      port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)),
      token: url.searchParams.get('token')
    }
  } catch {
    return null
  }
}

export function isPortFree (host, port) {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.unref()
    server.once('error', () => resolve(false))
    server.listen({ host, port }, () => {
      server.close(() => resolve(true))
    })
  })
}

export async function pickPort (host, preferred, { autoPort = true, attempts = 20 } = {}) {
  for (let index = 0; index < (autoPort ? attempts : 1); index++) {
    const port = preferred + index
    if (port > 65535) break
    if (await isPortFree(host, port)) return port
  }
  throw new Error(`端口 ${preferred}${autoPort ? `-${preferred + attempts - 1}` : ''} 都被占用，请换一个端口`)
}

export async function checkHealth (url, timeoutMs = 3000) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' })
    return { ok: response.status >= 200 && response.status < 400, status: response.status }
  } catch (error) {
    return { ok: false, status: 0, error: error.message }
  }
}

function engineArgs ({ bin, host, port }) {
  return [bin, 'web', '--host', host, '--port', String(port), '--no-open']
}

function engineEnv (config, env) {
  const dshHome = defaultDshHome(config, env)
  const nodeDir = path.dirname(process.execPath)
  return {
    ...env,
    DSH_HOME: dshHome,
    PATH: `${nodeDir}${path.delimiter}${env.PATH || ''}`,
    NO_COLOR: '1',
    DSH_POCKET: '1'
  }
}

async function waitForUrl ({ logFile, offset, child, timeoutMs = 120_000 }) {
  const deadline = Date.now() + timeoutMs
  let cursor = offset
  let buffer = ''
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) {
      throw new Error(`DSH 引擎提前退出（退出码 ${child.exitCode}）`)
    }
    let handle
    try {
      handle = await fsp.open(logFile, 'r')
      const stat = await handle.stat()
      if (stat.size > cursor) {
        const length = Math.min(stat.size - cursor, 256 * 1024)
        const chunk = Buffer.alloc(length)
        await handle.read(chunk, 0, length, cursor)
        cursor += length
        buffer += chunk.toString('utf8')
        const parsed = parseEngineUrl(buffer)
        if (parsed) return parsed
        if (buffer.length > 512 * 1024) buffer = buffer.slice(-256 * 1024)
      }
    } catch {
      // The log file may not exist for the first few milliseconds.
    } finally {
      await handle?.close().catch(() => {})
    }
    await sleep(350)
  }
  throw new Error('等待 DSH 引擎启动超时')
}

export async function readEngineState (paths) {
  const state = await readJson(paths.engineState, null)
  if (!state || !state.pid) return null
  if (!isAlive(state.pid)) return null
  const cmdline = await readCmdline(state.pid)
  if (cmdline && !/@deepseek-ai[\\/]dsh/.test(cmdline)) return null
  return state
}

export async function engineStatus (paths, config) {
  const state = await readEngineState(paths)
  if (!state) return { running: false, healthy: false }
  const health = await checkHealth(state.url, 2500)
  return { running: true, healthy: health.ok, ...state }
}

export async function startEngine ({
  paths,
  config,
  version,
  env = process.env,
  foreground = false,
  log = () => {},
  timeoutMs = 120_000
} = {}) {
  const current = version || await resolveCurrent(paths)
  if (!current) throw new Error('还没有安装任何 DSH 版本，请先安装')
  const existing = await engineStatus(paths, config)
  if (existing.running && existing.healthy) {
    log(`DSH 引擎已在运行：${existing.url}`)
    return { ...existing, alreadyRunning: true }
  }
  if (existing.running && !existing.healthy) {
    log('发现无响应的旧引擎，先停止它')
    await stopEngine({ paths, log })
  }

  const bin = packageBin(path.join(paths.versions, current))
  const host = config.engine.host
  const port = await pickPort(host, config.engine.port, { autoPort: config.engine.autoPort })
  const childEnv = engineEnv(config, env)
  const args = engineArgs({ bin, host, port })

  if (foreground) {
    log(`前台启动 DSH ${current}：http://${host}:${port}/`)
    const child = spawn(process.execPath, args, { stdio: 'inherit', env: childEnv })
    const code = await new Promise((resolve) => child.on('exit', resolve))
    return { foreground: true, code, port, version: current }
  }

  await fsp.mkdir(path.dirname(paths.engineLog), { recursive: true })
  const offset = await fsp.stat(paths.engineLog).then((stat) => stat.size).catch(() => 0)
  const fd = fs.openSync(paths.engineLog, 'a')
  fs.writeSync(fd, `\n=== dsh-pocket engine ${nowIso()} version=${current} port=${port} ===\n`)

  let child
  try {
    child = spawn(process.execPath, args, {
      env: childEnv,
      detached: true,
      stdio: ['ignore', fd, fd]
    })
  } finally {
    fs.closeSync(fd)
  }
  child.unref()
  log(`DSH ${current} 启动中（端口 ${port}）…`)

  let parsed
  try {
    parsed = await waitForUrl({ logFile: paths.engineLog, offset, child, timeoutMs })
  } catch (error) {
    try { process.kill(-child.pid, 'SIGKILL') } catch {}
    try { child.kill('SIGKILL') } catch {}
    const tail = await tailLines(paths.engineLog, 30)
    throw new Error(`${error.message}\n${tail.join('\n')}`)
  }

  let health = { ok: false }
  for (let attempt = 0; attempt < 25; attempt++) {
    health = await checkHealth(parsed.url, 2500)
    if (health.ok) break
    await sleep(500)
  }
  if (!health.ok) {
    try { process.kill(-child.pid, 'SIGKILL') } catch {}
    const tail = await tailLines(paths.engineLog, 30)
    throw new Error(`DSH 引擎没有响应（HTTP ${health.status || '无'}）\n${tail.join('\n')}`)
  }

  const state = {
    pid: child.pid,
    port: parsed.port,
    host: parsed.host,
    url: parsed.url,
    version: current,
    startedAt: nowIso(),
    log: paths.engineLog
  }
  await writeJsonAtomic(paths.engineState, state)
  log(`DSH 已就绪：${parsed.url}`)
  return { ...state, running: true, healthy: true }
}

export async function stopEngine ({ paths, log = () => {}, timeoutMs = 10_000 } = {}) {
  const state = await readEngineState(paths)
  if (!state) {
    await fsp.rm(paths.engineState, { force: true }).catch(() => {})
    return { stopped: false, reason: 'not-running' }
  }
  const pid = state.pid
  const cmdline = await readCmdline(pid)
  if (cmdline && !/@deepseek-ai[\\/]dsh/.test(cmdline)) {
    await fsp.rm(paths.engineState, { force: true }).catch(() => {})
    return { stopped: false, reason: 'pid-reused' }
  }
  log(`正在停止 DSH 引擎（pid ${pid}）…`)
  try { process.kill(-pid, 'SIGTERM') } catch { try { process.kill(pid, 'SIGTERM') } catch {} }
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isAlive(pid)) break
    await sleep(200)
  }
  if (isAlive(pid)) {
    try { process.kill(-pid, 'SIGKILL') } catch { try { process.kill(pid, 'SIGKILL') } catch {} }
    await sleep(300)
  }
  await fsp.rm(paths.engineState, { force: true }).catch(() => {})
  return { stopped: true, pid }
}

export async function restartEngine (options) {
  await stopEngine(options)
  return startEngine(options)
}

export async function readEngineUrl (paths) {
  const state = await readJson(paths.engineState, null)
  if (!state?.url) return null
  if (!isAlive(state.pid)) return null
  return state.url
}
