import fsp from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import {
  dirSize,
  ensureDir,
  exists,
  formatBytes,
  nowIso,
  removeDir,
  runCommand,
  which,
  writeJsonAtomic
} from './util.mjs'
import { PACKAGE, resolveVersion } from './registry.mjs'
import { effectiveRegistry } from './config.mjs'
import { pruneInstall } from './prune.mjs'
import { compareVersions, isValidVersion, sortVersionsDesc } from './semver.mjs'
import { versionDirectory } from './paths.mjs'
import { withLock } from './lock.mjs'

const META_FILE = '.dsh-pocket.json'
const MIN_NODE = '24.9.0'

export function packageBin (versionDir) {
  return path.join(versionDir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
}

export async function installedMetadata (versionDir) {
  const meta = await readJson(path.join(versionDir, META_FILE), null)
  const bin = packageBin(versionDir)
  if (!meta || !(await exists(bin))) return null
  return meta
}

export async function listInstalled (paths) {
  let entries = []
  try {
    entries = await fsp.readdir(paths.versions, { withFileTypes: true })
  } catch {
    return []
  }
  const versions = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    if (!isValidVersion(entry.name)) continue
    const dir = path.join(paths.versions, entry.name)
    const meta = await installedMetadata(dir)
    if (!meta) continue
    versions.push({ ...meta, version: entry.name, dir })
  }
  versions.sort((a, b) => compareVersions(b.version, a.version))
  return versions
}

export async function resolveCurrent (paths) {
  try {
    const target = await fsp.readlink(paths.current)
    const version = path.basename(target)
    if (isValidVersion(version) && (await installedMetadata(versionDirectory(paths, version)))) return version
  } catch {}
  try {
    const stat = await fsp.stat(paths.current)
    if (stat.isDirectory()) {
      const meta = await installedMetadata(paths.current)
      if (meta?.version) return meta.version
    }
  } catch {}
  return null
}

export async function switchCurrent (paths, version) {
  const dir = versionDirectory(paths, version)
  const meta = await installedMetadata(dir)
  if (!meta) throw new Error(`版本 ${version} 尚未安装或安装不完整`)
  const tmp = `${paths.current}.tmp-${process.pid}`
  await fsp.rm(tmp, { force: true, recursive: true }).catch(() => {})
  try {
    await fsp.symlink(path.join('versions', version), tmp, 'dir')
    await fsp.rename(tmp, paths.current)
  } catch (error) {
    await fsp.rm(tmp, { force: true, recursive: true }).catch(() => {})
    throw error
  }
  return meta
}

function npmInvocation (config, env) {
  const configured = config?.npm || env.DSH_POCKET_NPM
  if (configured) return { command: configured, prefixArgs: [] }
  const execPath = env.npm_execpath
  if (execPath && /\.(c?js)$/.test(execPath)) {
    return { command: process.execPath, prefixArgs: [execPath] }
  }
  const npm = which('npm', env)
  if (!npm) throw new Error('找不到 npm，请确认 Node.js 24.9+ 已正确安装')
  return { command: npm, prefixArgs: [] }
}

async function freeBytes (dir) {
  try {
    const stat = await fsp.statfs(dir)
    return Number(stat.bavail) * Number(stat.bsize)
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

function spawnNpm ({ command, prefixArgs, args, env, logLine }) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(command, [...prefixArgs, ...args], {
        env,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (error) {
      reject(error)
      return
    }
    let tail = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill('SIGKILL')
      reject(new Error('npm 安装超时（20 分钟），请检查网络后重试'))
    }, 20 * 60 * 1000)
    const onData = (chunk) => {
      const text = chunk.toString('utf8')
      tail = (tail + text).slice(-8000)
      for (const line of text.split('\n')) {
        const trimmed = line.trim()
        if (trimmed) logLine?.(trimmed)
      }
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(new Error(`npm 安装失败（退出码 ${code}）\n${tail.slice(-2000)}`))
    })
  })
}

async function chmodHelpers (versionDir) {
  const helpers = [
    path.join(versionDir, 'node_modules', 'node-pty', 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'),
    path.join(versionDir, 'node_modules', 'node-pty', 'build', 'Release', 'spawn-helper')
  ]
  for (const helper of helpers) {
    try {
      await fsp.chmod(helper, 0o755)
    } catch {}
  }
}

async function verifyInstall (versionDir, version, env) {
  const bin = packageBin(versionDir)
  if (!(await exists(bin))) throw new Error('安装完成后找不到 dsh 入口文件')
  const result = await runCommand(process.execPath, [bin, '--version'], {
    env: { ...env, NO_COLOR: '1' },
    timeoutMs: 120_000
  })
  if (result.code !== 0) {
    throw new Error(`dsh 自检失败：${(result.stderr || result.stdout).trim().slice(0, 800)}`)
  }
  const output = `${result.stdout}\n${result.stderr}`
  if (!output.includes(version)) {
    throw new Error(`dsh 自检版本不一致：期望 ${version}，实际输出 ${output.trim().slice(0, 200)}`)
  }
}

export async function installVersion ({
  paths,
  version,
  config,
  env = process.env,
  log = () => {},
  onPhase = () => {},
  force = false
} = {}) {
  if (!isValidVersion(version)) throw new Error(`无效的 DSH 版本号: ${version}`)
  const finalDir = versionDirectory(paths, version)
  if (!force) {
    const existing = await installedMetadata(finalDir)
    if (existing) {
      log(`版本 ${version} 已安装，直接复用`)
      return { version, dir: finalDir, reused: true, meta: existing }
    }
  }

  const release = await withLock(paths.installLock, async () => {
    const free = await freeBytes(paths.home)
    const need = Math.max(1, Number(config.minFreeGb) || 1.5) * 1024 ** 3
    if (free < need) {
      throw new Error(`存储空间不足：需要至少 ${formatBytes(need)}，当前可用 ${formatBytes(free)}`)
    }

    await ensureDir(paths.versions)
    await ensureDir(paths.tmp)
    for (const entry of await fsp.readdir(paths.versions).catch(() => [])) {
      if (entry.startsWith('.staging-')) {
        const stale = path.join(paths.versions, entry)
        const stat = await fsp.stat(stale).catch(() => null)
        if (stat && Date.now() - stat.mtimeMs > 60 * 60 * 1000) await removeDir(stale)
      }
    }

    const staging = path.join(paths.versions, `.staging-${version}-${process.pid}-${Date.now().toString(36)}`)
    await ensureDir(staging)
    const registry = effectiveRegistry(config, env)
    const npm = npmInvocation(config, env)
    const logFile = path.join(paths.logs, `install-${version}.log`)
    const writeLog = async (line) => {
      try {
        await fsp.appendFile(logFile, line + '\n')
      } catch {}
    }

    try {
      await writeJsonAtomic(path.join(staging, 'package.json'), {
        name: 'dsh-pocket-runtime',
        private: true,
        version: '0.0.0',
        dependencies: { [PACKAGE]: version }
      }, 0o644)

      onPhase('resolving', `正在从 ${new URL(registry).host} 下载 DSH ${version}`)
      log(`安装 DSH ${version} → ${staging}`)
      await writeLog(`# ${nowIso()} install ${version} from ${registry}`)

      const args = [
        'install',
        '--prefix', staging,
        '--omit=dev',
        '--no-audit',
        '--no-fund',
        '--ignore-scripts',
        '--loglevel=error',
        '--fetch-retries=3',
        '--fetch-timeout=120000',
        '--registry', registry,
        `${PACKAGE}@${version}`
      ]
      onPhase('installing', '正在下载并解压依赖（首次较慢，请保持屏幕常亮）')
      await spawnNpm({
        command: npm.command,
        prefixArgs: npm.prefixArgs,
        args,
        env: { ...env, npm_config_update_notifier: 'false', NO_COLOR: '1' },
        logLine: (line) => {
          log(line)
          void writeLog(line)
        }
      })

      onPhase('verifying', '正在校验安装')
      await chmodHelpers(staging)
      await verifyInstall(staging, version, env)

      let pruned = null
      if (config.prune !== false) {
        onPhase('pruning', '正在清理文档与跨平台文件')
        pruned = await pruneInstall(staging)
        log(`清理 ${pruned.files} 个文件，释放 ${formatBytes(pruned.bytes)}`)
      }

      const size = await dirSize(staging).catch(() => 0)
      const meta = {
        version,
        installedAt: nowIso(),
        node: process.version,
        registry,
        pruned: Boolean(pruned),
        prunedBytes: pruned?.bytes || 0,
        size
      }
      await writeJsonAtomic(path.join(staging, META_FILE), meta, 0o644)

      await removeDir(finalDir).catch(() => {})
      await fsp.rename(staging, finalDir)
      log(`DSH ${version} 安装完成（${formatBytes(size)}）`)
      onPhase('done', `DSH ${version} 已安装`)
      return { version, dir: finalDir, reused: false, meta }
    } catch (error) {
      await writeLog(`# ERROR ${error.message}`)
      await removeDir(staging).catch(() => {})
      throw error
    }
  }, { waitMs: 2_000 })

  return release
}

export async function removeVersion (paths, version, { current, running } = {}) {
  if (version === current) throw new Error('不能删除正在使用的版本')
  if (version === running) throw new Error('不能删除正在运行的版本')
  const dir = versionDirectory(paths, version)
  if (!(await exists(dir))) throw new Error(`版本 ${version} 不存在`)
  await removeDir(dir)
}

export async function cleanupVersions (paths, { current, keep = 2 } = {}) {
  const versions = await listInstalled(paths)
  const keepSet = new Set(versions.slice(0, Math.max(1, keep)).map((item) => item.version))
  if (current) keepSet.add(current)
  const removed = []
  for (const item of versions) {
    if (keepSet.has(item.version)) continue
    await removeDir(item.dir).catch(() => {})
    removed.push(item.version)
  }
  return removed
}

export function nodeVersionOk (version = process.versions.node) {
  try {
    return compareVersions(version, MIN_NODE) >= 0
  } catch {
    return false
  }
}

export async function resolveInstallTarget ({ config, env, version, log = () => {} }) {
  if (version) {
    if (!isValidVersion(version)) throw new Error(`无效的版本号: ${version}`)
    return version
  }
  const registry = effectiveRegistry(config, env)
  const resolved = await resolveVersion({ registry, channel: config.channel })
  log(`目标版本 ${resolved}（channel=${config.channel}）`)
  return resolved
}

export { sortVersionsDesc }
