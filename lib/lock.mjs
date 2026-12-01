import fsp from 'node:fs/promises'
import path from 'node:path'
import { isAlive, nowIso, readJson, sleep } from './util.mjs'

const DEFAULT_STALE_MS = 30 * 60 * 1000

async function tryBreak (lockFile, staleMs) {
  let stat
  try {
    stat = await fsp.stat(lockFile)
  } catch {
    return false
  }
  const holder = await readJson(lockFile, null)
  const age = Date.now() - stat.mtimeMs
  const holderDead = holder?.pid ? !isAlive(holder.pid) : age > staleMs
  if (holderDead || age > staleMs) {
    try {
      await fsp.unlink(lockFile)
      return true
    } catch {}
  }
  return false
}

export async function acquireLock (lockFile, { staleMs = DEFAULT_STALE_MS, waitMs = 0 } = {}) {
  await fsp.mkdir(path.dirname(lockFile), { recursive: true })
  const deadline = Date.now() + waitMs
  for (;;) {
    try {
      const handle = await fsp.open(lockFile, 'wx', 0o600)
      await handle.writeFile(JSON.stringify({ pid: process.pid, at: nowIso() }) + '\n')
      await handle.close()
      let released = false
      return async function release () {
        if (released) return
        released = true
        try {
          const holder = await readJson(lockFile, null)
          if (holder?.pid === process.pid) await fsp.unlink(lockFile)
        } catch {}
      }
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (await tryBreak(lockFile, staleMs)) continue
      if (Date.now() >= deadline) {
        const holder = await readJson(lockFile, null)
        const detail = holder?.pid ? `（进程 ${holder.pid}）` : ''
        throw new Error(`另一个操作正在进行${detail}，请稍后再试`)
      }
      await sleep(250)
    }
  }
}

export async function withLock (lockFile, fn, options) {
  const release = await acquireLock(lockFile, options)
  try {
    return await fn()
  } finally {
    await release()
  }
}
