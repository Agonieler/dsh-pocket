import path from 'node:path'
import os from 'node:os'
import { readJson, writeJsonAtomic } from './util.mjs'
import { isValidVersion } from './semver.mjs'

export const DEFAULT_CONFIG = Object.freeze({
  channel: 'latest',
  engine: {
    host: '127.0.0.1',
    port: 3080,
    autoPort: true
  },
  panel: {
    host: '127.0.0.1',
    port: 7080
  },
  keepVersions: 2,
  autoCheck: true,
  checkIntervalHours: 6,
  prune: true,
  registry: '',
  dshHome: '',
  npm: '',
  minFreeGb: 1.5
})

const CHANNELS = new Set(['latest', 'next', 'alpha'])

export function isPlainObject (value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function deepMerge (base, patch) {
  if (!isPlainObject(patch)) return base
  const result = Array.isArray(base) ? [...base] : { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(result[key])) result[key] = deepMerge(result[key], value)
    else if (value !== undefined) result[key] = value
  }
  return result
}

function normalizeHost (host, fallback) {
  if (typeof host !== 'string' || !host.trim()) return fallback
  const value = host.trim()
  if (value === 'localhost' || value === '::1' || /^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return value
  if (/^[a-zA-Z0-9.-]+$/.test(value)) return value
  throw new Error(`无效的监听地址: ${host}`)
}

function normalizePort (port, fallback, label) {
  const value = Number(port)
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${label} 必须是 1-65535 之间的整数`)
  }
  return value
}

export function normalizeConfig (input = {}) {
  const merged = deepMerge(structuredClone(DEFAULT_CONFIG), input)
  const channel = String(merged.channel || 'latest').trim()
  if (!CHANNELS.has(channel) && !isValidVersion(channel)) {
    throw new Error('channel 只能是 latest / next / alpha，或一个具体版本号')
  }
  const keepVersions = Number(merged.keepVersions)
  if (!Number.isInteger(keepVersions) || keepVersions < 1 || keepVersions > 10) {
    throw new Error('keepVersions 必须是 1-10 之间的整数')
  }
  const checkIntervalHours = Number(merged.checkIntervalHours)
  if (!Number.isFinite(checkIntervalHours) || checkIntervalHours < 0.5 || checkIntervalHours > 168) {
    throw new Error('checkIntervalHours 必须在 0.5-168 之间')
  }
  const minFreeGb = Number(merged.minFreeGb)
  if (!Number.isFinite(minFreeGb) || minFreeGb < 0.2 || minFreeGb > 50) {
    throw new Error('minFreeGb 必须在 0.2-50 之间')
  }
  const registry = String(merged.registry || '').trim().replace(/\/+$/, '')
  if (registry && !/^https?:\/\//.test(registry)) {
    throw new Error('registry 必须是 http(s) URL 或留空')
  }
  const dshHome = String(merged.dshHome || '').trim()
  const npm = String(merged.npm || '').trim()
  return {
    channel,
    engine: {
      host: normalizeHost(merged.engine?.host, '127.0.0.1'),
      port: normalizePort(merged.engine?.port, 3080, 'engine.port'),
      autoPort: merged.engine?.autoPort !== false
    },
    panel: {
      host: normalizeHost(merged.panel?.host, '127.0.0.1'),
      port: normalizePort(merged.panel?.port, 7080, 'panel.port')
    },
    keepVersions,
    autoCheck: merged.autoCheck !== false,
    checkIntervalHours,
    prune: merged.prune !== false,
    registry,
    dshHome,
    npm,
    minFreeGb
  }
}

export async function loadConfig (home) {
  const file = path.join(home, 'config.json')
  const stored = await readJson(file, {})
  return normalizeConfig(stored || {})
}

export async function saveConfig (home, config) {
  const normalized = normalizeConfig(config)
  await writeJsonAtomic(path.join(home, 'config.json'), normalized)
  return normalized
}

export function configValue (config, dotted) {
  const parts = String(dotted).split('.').filter(Boolean)
  let value = config
  for (const part of parts) {
    if (value === undefined || value === null) return undefined
    value = value[part]
  }
  return value
}

export function coerceValue (value, reference) {
  if (typeof reference === 'boolean') {
    if (typeof value === 'boolean') return value
    const normalized = String(value).toLowerCase()
    if (['1', 'true', 'yes', 'on'].includes(normalized)) return true
    if (['0', 'false', 'no', 'off'].includes(normalized)) return false
    throw new Error(`需要布尔值，收到 ${value}`)
  }
  if (typeof reference === 'number') {
    const number = Number(value)
    if (!Number.isFinite(number)) throw new Error(`需要数字，收到 ${value}`)
    return number
  }
  return String(value)
}

export function setConfigValue (config, dotted, rawValue) {
  const parts = String(dotted).split('.').filter(Boolean)
  if (!parts.length) throw new Error('缺少配置项')
  const current = configValue(config, dotted)
  const reference = current === undefined ? (typeof rawValue === 'string' ? rawValue : '') : current
  const value = coerceValue(rawValue, reference)
  const next = structuredClone(config)
  let cursor = next
  for (let index = 0; index < parts.length - 1; index++) {
    const part = parts[index]
    if (!isPlainObject(cursor[part])) cursor[part] = {}
    cursor = cursor[part]
  }
  cursor[parts[parts.length - 1]] = value
  return normalizeConfig(next)
}

export function defaultDshHome (config, env = process.env) {
  if (config.dshHome) return path.resolve(config.dshHome.replace(/^~(?=$|\/)/, os.homedir()))
  return path.join(os.homedir(), '.dsh')
}

export function effectiveRegistry (config, env = process.env) {
  if (env.DSH_POCKET_REGISTRY) return String(env.DSH_POCKET_REGISTRY).replace(/\/+$/, '')
  if (env.npm_config_registry) return String(env.npm_config_registry).replace(/\/+$/, '')
  if (config.registry) return config.registry
  return 'https://registry.npmjs.org'
}
