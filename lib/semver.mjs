const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

export function parseVersion (input) {
  if (typeof input !== 'string') return null
  const match = VERSION_RE.exec(input.trim())
  if (!match) return null
  const prerelease = match[4] ? match[4].split('.') : []
  if (prerelease.some((id) => id === '')) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
    raw: input.trim().replace(/^v/, '')
  }
}

export function isValidVersion (input) {
  return parseVersion(input) !== null
}

function compareIdentifiers (a, b) {
  const aNumeric = /^\d+$/.test(a)
  const bNumeric = /^\d+$/.test(b)
  if (aNumeric && bNumeric) {
    const diff = Number(a) - Number(b)
    return diff === 0 ? 0 : diff > 0 ? 1 : -1
  }
  if (aNumeric) return -1
  if (bNumeric) return 1
  return a === b ? 0 : a > b ? 1 : -1
}

export function compareVersions (left, right) {
  const a = typeof left === 'string' ? parseVersion(left) : left
  const b = typeof right === 'string' ? parseVersion(right) : right
  if (!a || !b) throw new TypeError(`invalid version: ${!a ? left : right}`)
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index++) {
    const ai = a.prerelease[index]
    const bi = b.prerelease[index]
    if (ai === undefined) return -1
    if (bi === undefined) return 1
    const diff = compareIdentifiers(ai, bi)
    if (diff !== 0) return diff
  }
  return 0
}

export function isPrerelease (input) {
  const parsed = typeof input === 'string' ? parseVersion(input) : input
  return Boolean(parsed && parsed.prerelease.length)
}

export function sortVersionsDesc (versions) {
  return [...versions].sort((a, b) => {
    try {
      return compareVersions(b, a)
    } catch {
      return 0
    }
  })
}

export function maxVersion (versions) {
  const valid = versions.filter(isValidVersion)
  if (!valid.length) return null
  return valid.sort((a, b) => compareVersions(b, a))[0]
}

export function versionAtLeast (actual, minimum) {
  try {
    return compareVersions(actual, minimum) >= 0
  } catch {
    return false
  }
}
