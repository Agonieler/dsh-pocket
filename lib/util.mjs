import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export const nowIso = () => new Date().toISOString()

export async function exists (file) {
  try {
    await fsp.access(file)
    return true
  } catch {
    return false
  }
}

export async function readJson (file, fallback = null) {
  try {
    const raw = await fsp.readFile(file, 'utf8')
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

export async function writeJsonAtomic (file, value, mode = 0o600) {
  await fsp.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`
  await fsp.writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { mode })
  await fsp.rename(tmp, file)
  try {
    await fsp.chmod(file, mode)
  } catch {}
}

export async function ensureDir (dir) {
  await fsp.mkdir(dir, { recursive: true })
}

export async function removeDir (dir) {
  await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3 })
}

export async function fileSize (file) {
  try {
    return (await fsp.stat(file)).size
  } catch {
    return 0
  }
}

export async function dirSize (dir) {
  let total = 0
  const stack = [dir]
  while (stack.length) {
    const current = stack.pop()
    let entries
    try {
      entries = await fsp.readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.isFile()) {
        try {
          total += (await fsp.stat(full)).size
        } catch {}
      }
    }
  }
  return total
}

export async function tailLines (file, count = 200, maxBytes = 512 * 1024) {
  let handle
  try {
    handle = await fsp.open(file, 'r')
    const stat = await handle.stat()
    const length = Math.min(stat.size, maxBytes)
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, stat.size - length)
    const text = buffer.toString('utf8')
    const lines = text.split('\n')
    if (lines.length && lines[lines.length - 1] === '') lines.pop()
    return lines.slice(-count)
  } catch {
    return []
  } finally {
    await handle?.close().catch(() => {})
  }
}

export function formatBytes (bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index++
  }
  return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`
}

export function formatDuration (ms) {
  if (!Number.isFinite(ms) || ms < 0) return '-'
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} 分 ${seconds % 60} 秒`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时 ${minutes % 60} 分`
  return `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`
}

export function isAlive (pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

export async function readCmdline (pid) {
  try {
    const raw = await fsp.readFile(`/proc/${pid}/cmdline`, 'utf8')
    return raw.split('\0').filter(Boolean).join(' ')
  } catch {
    return ''
  }
}

export async function readProcStart (pid) {
  try {
    const raw = await fsp.readFile(`/proc/${pid}/stat`, 'utf8')
    const close = raw.lastIndexOf(')')
    const fields = raw.slice(close + 2).split(' ')
    return fields[19] || ''
  } catch {
    return ''
  }
}

export function which (command, env = process.env) {
  if (!command) return null
  if (command.includes('/') || command.includes('\\')) {
    try {
      fs.accessSync(command, fs.constants.X_OK)
      return command
    } catch {
      return null
    }
  }
  const pathValue = env.PATH || ''
  const extensions = process.platform === 'win32' ? (env.PATHEXT || '.EXE').split(';') : ['']
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir) continue
    for (const extension of extensions) {
      const candidate = path.join(dir, command + extension)
      try {
        fs.accessSync(candidate, fs.constants.X_OK)
        return candidate
      } catch {}
    }
  }
  return null
}

export function runCommand (command, args, { cwd, env, timeoutMs = 60_000, input } = {}) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(command, args, { cwd, env: env || process.env, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ code: -1, signal: null, stdout: '', stderr: error.message, timedOut: false })
      return
    }
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const cap = 2 * 1024 * 1024
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      if (stdout.length < cap) stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk) => {
      if (stderr.length < cap) stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ code: -1, signal: null, stdout, stderr: error.message, timedOut })
    })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal, stdout, stderr, timedOut })
    })
    if (input !== undefined) child.stdin.end(input)
    else child.stdin.end()
  })
}

export function parseBoolean (value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value === 'boolean') return value
  const normalized = String(value).toLowerCase()
  if (['1', 'true', 'yes', 'on', 'y'].includes(normalized)) return true
  if (['0', 'false', 'no', 'off', 'n'].includes(normalized)) return false
  return fallback
}

export function pick (object, keys) {
  const result = {}
  for (const key of keys) if (object?.[key] !== undefined) result[key] = object[key]
  return result
}

export function shellQuote (value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

export function isTermux (env = process.env) {
  return Boolean(env.TERMUX_VERSION) || env.PREFIX?.includes('com.termux') || false
}

export function isProot (env = process.env) {
  if (env.DSH_POCKET_PROOT === '1') return true
  try {
    const cmdline = fs.readFileSync('/proc/1/cmdline', 'utf8')
    return cmdline.includes('proot') || cmdline.includes('termux')
  } catch {
    return false
  }
}

export function homeLabel (home) {
  const relative = path.relative(os.homedir(), home)
  if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) return `~/${relative}`
  return home
}
