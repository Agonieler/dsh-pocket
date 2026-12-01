import os from 'node:os'
import path from 'node:path'
import { ensureDir } from './util.mjs'

export function resolveHome (env = process.env) {
  const configured = env.DSH_POCKET_HOME
  if (configured && configured.trim()) return path.resolve(configured.trim())
  return path.join(os.homedir(), '.dsh-pocket')
}

export function layout (home = resolveHome()) {
  const root = path.resolve(home)
  return {
    home: root,
    config: path.join(root, 'config.json'),
    state: path.join(root, 'state.json'),
    versions: path.join(root, 'versions'),
    current: path.join(root, 'current'),
    logs: path.join(root, 'logs'),
    run: path.join(root, 'run'),
    cache: path.join(root, 'cache'),
    tmp: path.join(root, 'tmp'),
    engineLog: path.join(root, 'logs', 'engine.log'),
    panelLog: path.join(root, 'logs', 'panel.log'),
    engineState: path.join(root, 'run', 'engine.json'),
    panelState: path.join(root, 'run', 'panel.json'),
    registryCache: path.join(root, 'cache', 'registry.json'),
    installLock: path.join(root, 'run', 'install.lock'),
    panelLock: path.join(root, 'run', 'panel.lock'),
    operationState: path.join(root, 'run', 'operation.json')
  }
}

export async function ensureLayout (home) {
  const paths = layout(home)
  await Promise.all([
    ensureDir(paths.home),
    ensureDir(paths.versions),
    ensureDir(paths.logs),
    ensureDir(paths.run),
    ensureDir(paths.cache),
    ensureDir(paths.tmp)
  ])
  return paths
}

export function versionDirectory (paths, version) {
  return path.join(paths.versions, version)
}

export function currentTarget (paths) {
  return path.join(paths.current, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
}
