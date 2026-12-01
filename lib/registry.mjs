import { compareVersions, isValidVersion } from './semver.mjs'

export const PACKAGE = '@deepseek-ai/dsh'
export const PACKAGE_PATH = '@deepseek-ai%2Fdsh'
export const USER_AGENT = 'dsh-pocket/0.1.0'

export class RegistryError extends Error {
  constructor (message, options) {
    super(message)
    this.name = 'RegistryError'
    this.cause = options?.cause
  }
}

async function fetchJson (url, { fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  let response
  try {
    response = await fetchImpl(url, {
      headers: {
        accept: 'application/json',
        'user-agent': USER_AGENT
      },
      signal: AbortSignal.timeout(timeoutMs)
    })
  } catch (error) {
    throw new RegistryError(`无法连接 npm registry：${error.message}`, { cause: error })
  }
  if (!response.ok) {
    throw new RegistryError(`npm registry 返回 HTTP ${response.status}`)
  }
  try {
    return await response.json()
  } catch (error) {
    throw new RegistryError('npm registry 返回了无法解析的 JSON', { cause: error })
  }
}

export async function fetchDistTags ({ registry, fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  const base = String(registry || 'https://registry.npmjs.org').replace(/\/+$/, '')
  try {
    const tags = await fetchJson(`${base}/-/package/${PACKAGE_PATH}/dist-tags`, { fetchImpl, timeoutMs })
    if (tags && typeof tags === 'object' && tags.latest) return tags
  } catch (error) {
    if (error instanceof RegistryError && /HTTP 4\d\d/.test(error.message)) {
      // Fall through to the packument below.
    } else if (error instanceof RegistryError) {
      throw error
    }
  }
  const packument = await fetchJson(`${base}/${PACKAGE_PATH}`, { fetchImpl, timeoutMs })
  if (!packument?.['dist-tags']?.latest) throw new RegistryError('registry 没有返回 dist-tags')
  return packument['dist-tags']
}

export function selectChannelVersion (tags, channel) {
  if (!tags || typeof tags !== 'object') throw new RegistryError('registry 没有返回任何版本')
  if (channel && isValidVersion(channel)) return channel
  const name = channel || 'latest'
  const version = tags[name]
  if (!version || !isValidVersion(version)) {
    throw new RegistryError(`registry 上没有 ${name} 通道的版本`)
  }
  return version
}

export async function resolveVersion ({ registry, channel = 'latest', fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  if (isValidVersion(channel)) return channel
  const tags = await fetchDistTags({ registry, fetchImpl, timeoutMs })
  return selectChannelVersion(tags, channel)
}

export async function checkForUpdate ({ registry, channel = 'latest', current, fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  const tags = await fetchDistTags({ registry, fetchImpl, timeoutMs })
  const latest = selectChannelVersion(tags, channel)
  let updateAvailable = false
  if (!current) updateAvailable = true
  else if (isValidVersion(current)) updateAvailable = compareVersions(latest, current) > 0
  return { tags, latest, updateAvailable }
}

export function isNewer (candidate, current) {
  if (!isValidVersion(candidate)) return false
  if (!current || !isValidVersion(current)) return true
  return compareVersions(candidate, current) > 0
}
