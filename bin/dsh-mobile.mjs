#!/usr/bin/env node
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { loadConfig, saveConfig, effectiveRegistry } from '../lib/config.mjs'
import { ensureLayout, resolveHome } from '../lib/paths.mjs'
import { checkForUpdate, resolveVersion } from '../lib/registry.mjs'
import {
  cleanupVersions,
  installVersion,
  listInstalled,
  nodeVersionOk,
  removeVersion,
  resolveCurrent,
  switchCurrent
} from '../lib/installer.mjs'
import { engineStatus, restartEngine, startEngine, stopEngine } from '../lib/engine.mjs'
import { startPanel } from '../lib/panel.mjs'
import { loadState, recordSwitch } from '../lib/state.mjs'
import { isValidVersion } from '../lib/semver.mjs'
import {
  formatBytes,
  formatDuration,
  isProot,
  isTermux,
  readJson,
  sleep,
  tailLines,
  which
} from '../lib/util.mjs'

const SELF = fileURLToPath(import.meta.url)
const APP_ROOT = path.dirname(path.dirname(SELF))
const pkg = JSON.parse(await fsp.readFile(path.join(APP_ROOT, 'package.json'), 'utf8'))
const VERSION = pkg.version
const useColor = process.stdout.isTTY && !process.env.NO_COLOR
const paint = (code) => (text) => useColor ? `\u001b[${code}m${text}\u001b[0m` : String(text)
const green = paint('32')
const red = paint('31')
const dim = paint('2')
const bold = paint('1')

function help () {
  console.log(`DSH Pocket ${VERSION} — 手机本地运行 DeepSeek Harness

用法: dsh-mobile <命令> [选项]

  panel                 前台运行控制台（默认 127.0.0.1:7080）
  install [版本]        安装 DSH（默认 latest），安装后启动
  update [版本]         更新 DSH，失败自动回滚
  check                 检查最新版本
  start / stop / restart
  status [--json]       查看状态
  up / down             后台启动 / 停止控制台和引擎
  versions / use <版本> / rollback / remove <版本>
  logs [--follow]
  doctor                环境自检
  config [get|set]      查看或修改配置

选项:
  --port <端口>         引擎端口
  --panel-port <端口>   控制台端口
  --host <地址>         监听地址
  --channel <通道>      latest / next / alpha
  --json  --quiet  --force  --no-start
`)
}

function parseArgs (argv) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') { flags.help = true; continue }
    if (arg.startsWith('--')) {
      const [key, inline] = arg.slice(2).split('=')
      if (inline !== undefined) flags[key] = inline
      else if (['json', 'quiet', 'force', 'no-start', 'follow', 'foreground'].includes(key)) flags[key] = true
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) flags[key] = argv[++i]
      else flags[key] = true
      continue
    }
    positional.push(arg)
  }
  return { positional, flags }
}

async function context ({ node = true } = {}) {
  const home = resolveHome()
  const paths = await ensureLayout(home)
  const config = await loadConfig(home)
  if (node && !nodeVersionOk()) throw new Error(`Node.js ${process.versions.node} 太旧，需要 24.9.0+`)
  return { home, paths, config }
}

function engineConfig (config, flags) {
  return flags.port ? { ...config, engine: { ...config.engine, port: Number(flags.port) } } : config
}

async function cmdInstall (args) {
  const { paths, config } = await context()
  const current = await resolveCurrent(paths)
  if (current && !args.flags.force) {
    console.log(`已安装 ${bold(current)}；重装请加 --force`)
    return
  }
  const version = args.positional[0] || await resolveVersion({
    registry: effectiveRegistry(config, process.env),
    channel: args.flags.channel || config.channel
  })
  if (!isValidVersion(version)) throw new Error(`无效版本号: ${version}`)
  console.log(`安装 DSH ${bold(version)}（${effectiveRegistry(config, process.env)}）`)
  await installVersion({
    paths,
    version,
    config,
    onPhase: (_phase, message) => console.log(`→ ${message}`),
    log: (line) => { if (!args.flags.quiet) console.log(dim(`  ${line}`)) }
  })
  await switchCurrent(paths, version)
  await recordSwitch(paths, version)
  await cleanupVersions(paths, { current: version, keep: config.keepVersions })
  console.log(`${green('✓')} DSH ${version} 已安装`)
  if (!args.flags['no-start']) {
    await startEngine({ paths, config: engineConfig(config, args.flags), version, log: console.log })
  }
}

async function cmdUpdate (args) {
  const { paths, config } = await context()
  const before = await resolveCurrent(paths)
  if (!before) return cmdInstall(args)
  const target = args.positional[0] || await resolveVersion({
    registry: effectiveRegistry(config, process.env),
    channel: args.flags.channel || config.channel
  })
  if (!isValidVersion(target)) throw new Error(`无效版本号: ${target}`)
  if (target === before && !args.flags.force) {
    console.log(`已经是最新版本 ${bold(before)}`)
    return
  }
  const running = (await engineStatus(paths, config)).running
  await installVersion({ paths, version: target, config, onPhase: (_phase, message) => console.log(`→ ${message}`) })
  await switchCurrent(paths, target)
  await recordSwitch(paths, target)
  if (running) {
    try {
      await restartEngine({ paths, config, version: target, log: console.log })
    } catch (error) {
      console.error(red(`启动失败，回滚到 ${before}`))
      await switchCurrent(paths, before)
      await recordSwitch(paths, before, { previous: target })
      try { await startEngine({ paths, config, version: before }) } catch {}
      throw error
    }
  }
  await cleanupVersions(paths, { current: target, keep: config.keepVersions })
  console.log(`${green('✓')} 已更新到 ${target}`)
}

async function cmdCheck (args) {
  const { paths, config } = await context()
  const result = await checkForUpdate({
    registry: effectiveRegistry(config, process.env),
    channel: args.flags.channel || config.channel,
    current: await resolveCurrent(paths)
  })
  if (args.flags.json) console.log(JSON.stringify(result, null, 2))
  else {
    console.log(`当前 ${await resolveCurrent(paths) || '未安装'}`)
    console.log(`最新 ${bold(result.latest)}`)
    console.log(result.updateAvailable ? '有可用更新' : green('已是最新'))
  }
}

async function cmdStatus (args) {
  const { home, paths, config } = await context()
  const current = await resolveCurrent(paths)
  const engine = await engineStatus(paths, config)
  const state = await loadState(paths)
  const panel = await readJson(paths.panelState, null)
  const versions = await listInstalled(paths)
  const disk = await fsp.statfs(paths.home).then((stat) => Number(stat.bavail) * Number(stat.bsize)).catch(() => 0)
  const payload = {
    app: { version: VERSION, node: process.version },
    home,
    current,
    previous: state.previous,
    engine: engine.running ? { running: true, healthy: engine.healthy, port: engine.port, pid: engine.pid } : { running: false },
    panel: panel ? { running: true, port: panel.port, url: panel.url } : { running: false },
    versions: versions.map((item) => ({ version: item.version, size: item.size, installedAt: item.installedAt })),
    disk
  }
  if (args.flags.json) return console.log(JSON.stringify(payload, null, 2))
  console.log(`${bold('DSH Pocket')} ${VERSION}`)
  console.log(`运行目录  ${home}`)
  console.log(`当前版本  ${current || dim('未安装')}`)
  console.log(`引擎      ${engine.running ? `${green('运行中')} · 127.0.0.1:${engine.port} · ${formatDuration(Date.now() - new Date(engine.startedAt).getTime())}` : dim('已停止')}`)
  console.log(`控制台    ${panel ? `http://127.0.0.1:${panel.port}/` : dim('未运行')}`)
  console.log(`可用空间  ${formatBytes(disk)}`)
}

async function cmdVersions () {
  const { paths } = await context()
  const current = await resolveCurrent(paths)
  const versions = await listInstalled(paths)
  if (!versions.length) return console.log(dim('还没有安装 DSH'))
  for (const item of versions) {
    console.log(`${item.version === current ? green('●') : ' '} ${item.version.padEnd(16)} ${dim(formatBytes(item.size || 0))}`)
  }
}

async function cmdUse (version) {
  const { paths, config } = await context()
  if (!version) throw new Error('用法: dsh-mobile use <版本>')
  const before = await resolveCurrent(paths)
  if (version === before) return console.log(`已经在使用 ${version}`)
  if (!(await listInstalled(paths)).some((item) => item.version === version)) throw new Error('版本未安装')
  const running = (await engineStatus(paths, config)).running
  await switchCurrent(paths, version)
  await recordSwitch(paths, version)
  if (running) await restartEngine({ paths, config, version })
  console.log(`${green('✓')} 已切换到 ${version}`)
}

async function cmdRollback () {
  const { paths } = await context()
  const state = await loadState(paths)
  if (!state.previous) throw new Error('没有可回滚的版本')
  await cmdUse(state.previous)
}

async function cmdRemove (version) {
  const { paths, config } = await context()
  const engine = await engineStatus(paths, config)
  await removeVersion(paths, version, { current: await resolveCurrent(paths), running: engine.version })
  console.log(`${green('✓')} 已删除 ${version}`)
}

async function cmdPanel (args) {
  const { paths, config } = await context()
  const panel = await startPanel({
    paths,
    config,
    host: args.flags.host || config.panel.host,
    port: Number(args.flags['panel-port'] || config.panel.port),
    appVersion: VERSION,
    log: (line) => { if (!args.flags.quiet) console.log(line) }
  })
  console.log(`控制台: ${panel.url}`)
  const stop = async () => { await panel.close(); process.exit(0) }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  await new Promise(() => {})
}

async function panelHealth (host, port) {
  try {
    const response = await fetch(`http://${host}:${port}/api/health`, { signal: AbortSignal.timeout(1200) })
    return response.ok
  } catch {
    return false
  }
}

async function cmdUp (args) {
  const { paths, config } = await context()
  const host = args.flags.host || config.panel.host
  const port = Number(args.flags['panel-port'] || config.panel.port)
  if (!(await panelHealth(host, port))) {
    const fd = fs.openSync(paths.panelLog, 'a')
    spawn(process.execPath, [SELF, 'panel', '--quiet', '--host', host, '--panel-port', String(port)], {
      detached: true,
      stdio: ['ignore', fd, fd]
    }).unref()
    for (let i = 0; i < 60; i++) {
      if (await panelHealth(host, port)) break
      await sleep(300)
    }
  }
  await startEngine({ paths, config: engineConfig(config, args.flags), log: console.log })
  console.log(`控制台: http://${host}:${port}/`)
}

async function cmdDown () {
  const { paths } = await context()
  await stopEngine({ paths, log: console.log })
  const panel = await readJson(paths.panelState, null)
  if (panel?.pid) {
    try { process.kill(panel.pid, 'SIGTERM') } catch {}
    await sleep(400)
    try { process.kill(panel.pid, 'SIGKILL') } catch {}
  }
  await fsp.rm(paths.panelState, { force: true }).catch(() => {})
  console.log(green('✓ 已停止'))
}

async function cmdLogs (args) {
  const { paths } = await context()
  const lines = Math.max(20, Number(args.flags.lines) || 200)
  console.log((await tailLines(paths.engineLog, lines)).join('\n'))
  if (!args.flags.follow) return
  let offset = await fsp.stat(paths.engineLog).then((stat) => stat.size).catch(() => 0)
  for (;;) {
    await sleep(500)
    const stat = await fsp.stat(paths.engineLog).catch(() => null)
    if (stat && stat.size > offset) {
      const handle = await fsp.open(paths.engineLog, 'r')
      const buffer = Buffer.alloc(stat.size - offset)
      await handle.read(buffer, 0, buffer.length, offset)
      await handle.close()
      offset = stat.size
      process.stdout.write(buffer)
    }
  }
}

async function cmdDoctor (args) {
  const { home, paths, config } = await context({ node: false })
  const checks = []
  const add = (name, ok, detail) => checks.push({ name, ok, detail })
  add('Node.js', nodeVersionOk(), `${process.versions.node}（需要 ≥24.9）`)
  add('npm', Boolean(which('npm')), which('npm') || '找不到')
  add('运行目录', true, home)
  add('平台', true, `${process.platform}/${process.arch}${isTermux() ? ' · Termux' : ''}${isProot() ? ' · PRoot' : ''}`)
  const disk = await fsp.statfs(paths.home).then((stat) => Number(stat.bavail) * Number(stat.bsize)).catch(() => 0)
  add('可用空间', disk > 1.5 * 1024 ** 3, formatBytes(disk))
  const current = await resolveCurrent(paths)
  add('当前版本', Boolean(current), current || '未安装')
  const engine = await engineStatus(paths, config)
  add('引擎', engine.running && engine.healthy, engine.running ? `127.0.0.1:${engine.port}` : '未运行')
  try {
    const result = await checkForUpdate({
      registry: effectiveRegistry(config, process.env),
      channel: config.channel,
      current,
      timeoutMs: 10_000
    })
    add('npm registry', true, `${effectiveRegistry(config, process.env)} · 最新 ${result.latest}`)
  } catch (error) {
    add('npm registry', false, error.message)
  }
  if (args.flags.json) return console.log(JSON.stringify(checks, null, 2))
  for (const check of checks) console.log(`${check.ok ? green('✓') : red('✗')} ${check.name.padEnd(12)} ${check.detail}`)
  if (checks.some((check) => !check.ok)) process.exitCode = 1
}

async function cmdConfig (args) {
  const { home, config } = await context()
  const [action, key, ...rest] = args.positional
  if (!action || action === 'list') return console.log(JSON.stringify(config, null, 2))
  if (action === 'get') return console.log(JSON.stringify(key.split('.').reduce((value, part) => value?.[part], config), null, 2))
  if (action === 'set') {
    const next = structuredClone(config)
    const parts = key.split('.')
    let cursor = next
    for (let i = 0; i < parts.length - 1; i++) cursor = cursor[parts[i]] ||= {}
    const current = parts.reduce((value, part) => value?.[part], config)
    let value = rest.join(' ')
    if (typeof current === 'boolean') value = value === 'true' || value === '1'
    else if (typeof current === 'number') value = Number(value)
    cursor[parts[parts.length - 1]] = value
    await saveConfig(home, next)
    console.log(`${green('✓')} ${key} = ${JSON.stringify(value)}`)
    return
  }
  throw new Error('用法: dsh-mobile config [list|get <键>|set <键> <值>]')
}

async function main () {
  const argv = process.argv.slice(2)
  if (!argv.length || argv[0] === '--help' || argv[0] === '-h') return help()
  const [command, ...rest] = argv
  const args = parseArgs(rest)
  if (args.flags.help) return help()
  switch (command) {
    case 'panel': return cmdPanel(args)
    case 'install': return cmdInstall(args)
    case 'update': return cmdUpdate(args)
    case 'check': return cmdCheck(args)
    case 'status': return cmdStatus(args)
    case 'start': {
      const { paths, config } = await context()
      return startEngine({ paths, config: engineConfig(config, args.flags), foreground: Boolean(args.flags.foreground), log: console.log })
    }
    case 'stop': {
      const { paths } = await context()
      return stopEngine({ paths, log: console.log })
    }
    case 'restart': {
      const { paths, config } = await context()
      return restartEngine({ paths, config: engineConfig(config, args.flags), log: console.log })
    }
    case 'up': return cmdUp(args)
    case 'down': return cmdDown()
    case 'versions': return cmdVersions()
    case 'use': return cmdUse(args.positional[0])
    case 'rollback': return cmdRollback()
    case 'remove': return cmdRemove(args.positional[0])
    case 'logs': return cmdLogs(args)
    case 'doctor': return cmdDoctor(args)
    case 'config': return cmdConfig(args)
    default: throw new Error(`未知命令: ${command}`)
  }
}

main().catch((error) => {
  console.error(`${red('错误')} ${error.message}`)
  if (process.env.DSH_POCKET_DEBUG) console.error(error.stack)
  process.exitCode = 1
})
