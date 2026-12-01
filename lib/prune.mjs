import fsp from 'node:fs/promises'
import path from 'node:path'
import { dirSize } from './util.mjs'

const TEST_DIRS = new Set(['test', 'tests', '__tests__'])
const KEEP_MARKDOWN = /^(license|licence|copying|notice)/i
const OTHER_PLATFORM = /^(darwin|win32|windows|freebsd|openbsd|sunos)-/i
const NON_ARM64_LINUX = /^linux-(x64|x86|ia32|arm|ppc64|s390x|riscv64|loong64)$/i
const NON_ARM64_IMAGES = /^sharp-(darwin|win32|linux-x64|linux-arm(?!64)|linux-ia32|linux-ppc64|linux-s390x|linux-riscv64)/i
const NON_ARM64_LIBVIPS = /^sharp-libvips-(darwin|win32|linux-x64|linux-arm(?!64)|linux-ppc64|linux-s390x|linux-riscv64)/i

function isOtherPlatformDirectory (name, parentName) {
  if (OTHER_PLATFORM.test(name)) return true
  if (parentName === 'prebuilds' && NON_ARM64_LINUX.test(name)) return true
  if (parentName === '@img' && (NON_ARM64_IMAGES.test(name) || NON_ARM64_LIBVIPS.test(name))) return true
  if (parentName === '@koromix' && /^koffi-(darwin|win32|linux-x64|linux-arm$|linux-ia32|linux-ppc64|linux-s390x)/i.test(name)) return true
  if (/^sherpa-onnx-(darwin|win32|windows|linux-x64|linux-arm$|linux-ia32)/i.test(name)) return true
  return false
}

async function removePath (target, stats) {
  let size = 0
  try {
    const stat = await fsp.lstat(target)
    if (stat.isDirectory()) size = await dirSize(target)
    else size = stat.size
    await fsp.rm(target, { recursive: true, force: true })
    stats.bytes += size
    stats.files += 1
  } catch {}
}

/**
 * Remove development-only files from an installed runtime. Every rule is
 * best-effort: a failure never aborts the install, it only leaves a file in
 * place. Source maps, tests and other platforms' prebuilt binaries are not
 * needed to boot the DSH web engine on Android/Linux arm64.
 */
export async function pruneInstall (root, { dryRun = false } = {}) {
  const stats = { files: 0, bytes: 0, skipped: 0 }
  if (!root) return stats

  async function walk (dir, parentName = '') {
    let entries
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (isOtherPlatformDirectory(entry.name, parentName) || TEST_DIRS.has(entry.name)) {
          if (dryRun) {
            stats.bytes += await dirSize(full)
            stats.files += 1
          } else {
            await removePath(full, stats)
          }
          continue
        }
        await walk(full, entry.name)
        continue
      }
      if (!entry.isFile()) continue
      const lower = entry.name.toLowerCase()
      const shouldRemove = lower.endsWith('.map') ||
        (lower.endsWith('.md') && !KEEP_MARKDOWN.test(entry.name))
      if (!shouldRemove) continue
      if (dryRun) {
        stats.files += 1
        stats.bytes += (await fsp.stat(full)).size
      } else {
        await removePath(full, stats)
      }
    }
  }

  await walk(path.join(root, 'node_modules'))
  return stats
}
