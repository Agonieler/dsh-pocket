import { nowIso, readJson, writeJsonAtomic } from './util.mjs'

export function emptyState () {
  return {
    current: null,
    previous: null,
    latest: null,
    lastCheck: null,
    lastSwitch: null,
    lastUpdate: null
  }
}

export async function loadState (paths) {
  const stored = await readJson(paths.state, null)
  return { ...emptyState(), ...(stored || {}) }
}

export async function saveState (paths, state) {
  await writeJsonAtomic(paths.state, state)
  return state
}

export async function recordSwitch (paths, version, { previous } = {}) {
  const state = await loadState(paths)
  const old = state.current
  if (old && old !== version) state.previous = previous || old
  else if (previous && previous !== version) state.previous = previous
  state.current = version
  state.lastSwitch = nowIso()
  return saveState(paths, state)
}

export async function recordCheck (paths, latest) {
  const state = await loadState(paths)
  state.latest = latest || state.latest
  state.lastCheck = nowIso()
  return saveState(paths, state)
}
