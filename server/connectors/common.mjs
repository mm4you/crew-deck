import { open, readdir, stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'

const tailCache = new Map()

export async function readHeadAndTail(filePath, tailBytes = 1_500_000, headBytes = 16_384) {
  const info = await stat(filePath).catch(() => null)
  if (!info?.isFile()) return null
  const key = `${filePath}|${info.mtimeMs}|${info.size}|${tailBytes}|${headBytes}`
  const cached = tailCache.get(key)
  if (cached) return cached

  const handle = await open(filePath, 'r').catch(() => null)
  if (!handle) return null
  try {
    const headLen = Math.min(info.size, headBytes)
    const headBuf = Buffer.alloc(headLen)
    const { bytesRead: headRead } = await handle.read(headBuf, 0, headLen, 0)

    const tailStart = Math.max(0, info.size - tailBytes)
    const tailLen = info.size - tailStart
    const tailBuf = Buffer.alloc(tailLen)
    const { bytesRead: tailRead } = await handle.read(tailBuf, 0, tailLen, tailStart)

    const parseLines = (buf, dropFirstPartial = false) => {
      const text = buf.toString('utf8')
      const lines = text.split(/\r?\n/)
      if (dropFirstPartial && tailStart > 0) lines.shift()
      const out = []
      for (const line of lines) {
        if (!line.trim()) continue
        try {
          out.push(JSON.parse(line))
        } catch {}
      }
      return out
    }

    const result = {
      mtimeMs: info.mtimeMs,
      mtimeIso: info.mtime.toISOString(),
      size: info.size,
      headRows: parseLines(headBuf.subarray(0, headRead), false),
      tailRows: parseLines(tailBuf.subarray(0, tailRead), true),
    }
    if (!result.headRows.length && !result.tailRows.length) return null

    if (tailCache.size > 60) {
      const oldest = tailCache.keys().next().value
      tailCache.delete(oldest)
    }
    tailCache.set(key, result)
    return result
  } catch {
    return null
  } finally {
    await handle.close()
  }
}

export async function walkFiles(rootDir, matcher, maxDepth = 4, depth = 0) {
  if (depth > maxDepth) return []
  const entries = await readdir(rootDir, { withFileTypes: true }).catch(() => [])
  const out = []
  for (const entry of entries) {
    const full = join(rootDir, entry.name)
    if (entry.isDirectory()) {
      out.push(...(await walkFiles(full, matcher, maxDepth, depth + 1)))
    } else if (entry.isFile() && matcher(entry.name, full)) {
      const st = await stat(full).catch(() => null)
      if (st) out.push({ path: full, name: entry.name, mtimeMs: st.mtimeMs, size: st.size })
    }
  }
  return out
}

export function cleanPath(p) {
  if (!p || typeof p !== 'string') return null
  try {
    return resolve(p.trim())
  } catch {
    return null
  }
}

export function matchPathToRepos(fileOrCwd, repoTargets) {
  if (!fileOrCwd) return null
  const norm = resolve(fileOrCwd).replace(/\\/g, '/').toLowerCase()
  let best = null
  for (const repo of repoTargets) {
    const repoPath = repo.config?.repoPath
    if (!repoPath) continue
    const rNorm = resolve(repoPath).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    if (norm === rNorm || norm.startsWith(rNorm + '/')) {
      if (!best || rNorm.length > best.len) {
        best = { repo, len: rNorm.length, relPath: norm === rNorm ? '' : resolve(fileOrCwd).slice(resolve(repoPath).length + 1).replace(/\\/g, '/') }
      }
    }
  }
  return best
}

export function shortFile(p) {
  return p ? basename(p) : ''
}
