import { randomUUID } from 'node:crypto'
import { watch } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { getProvider } from './connectors/index.mjs'
import { ignoredRepoFiles, isPrivatePath, normalizeRepoPath } from './git-service.mjs'

const gitStateFile = /^\.git(?:$|\/(?:HEAD|index|packed-refs|refs\/(?:heads|tags)\/.+)$)/i

export function createLiveWatch(onChange, dataDir) {
  const watchers = new Map()
  const dataRoot = normalizeRepoPath(dataDir)
  let closed = false

  async function flush(entry) {
    const paths = [...entry.paths]
    entry.paths.clear()
    entry.dirty = false
    let refresh = entry.refresh
    entry.refresh = false
    const events = []
    if (paths.length && entry.repoIds.length) {
      const ignored = await ignoredRepoFiles(entry.root, paths).catch(() => null)
      if (ignored) {
        const visiblePaths = paths.filter(path => !ignored.has(path))
        refresh ||= visiblePaths.length > 0
        const observed = await Promise.all(visiblePaths.map(async path => {
          try {
            const info = await lstat(resolve(entry.root, path))
            return info.isFile() ? { path, title: 'Tệp thay đổi trên máy', modifiedAt: info.mtime.toISOString() } : null
          } catch (err) {
            return err.code === 'ENOENT' ? { path, title: 'Đường dẫn không còn tồn tại' } : null
          }
        }))
        const at = new Date().toISOString()
        for (const item of observed.filter(Boolean)) {
          for (const targetId of entry.repoIds) {
            events.push({ id: randomUUID(), targetId, kind: 'files', title: item.title, detail: item.modifiedAt, filePath: item.path, attribution: 'filesystem', at })
          }
        }
      } else refresh = true
    }
    if (refresh && !closed && watchers.get(entry.key) === entry) onChange(events)
  }

  function schedule(entry, refresh = true) {
    entry.dirty = true
    entry.refresh ||= refresh
    if (entry.timer) return
    entry.timer = setTimeout(async () => {
      await flush(entry)
      entry.timer = null
      if (entry.dirty && !closed && watchers.get(entry.key) === entry) schedule(entry, false)
    }, 160)
    entry.timer.unref()
  }

  function stop(entry) {
    clearTimeout(entry.timer)
    entry.handle?.close()
    watchers.delete(entry.key)
  }

  function sync(targets) {
    if (closed) return
    const desired = new Map()
    function request(root) {
      const key = normalizeRepoPath(root)
      if (!desired.has(key)) desired.set(key, { key, root: resolve(root), repoIds: [], logPatterns: [] })
      return desired.get(key)
    }
    for (const target of targets) {
      if (target.paused) continue
      if (target.kind === 'repo') {
        if (target.config?.repoPath) request(target.config.repoPath).repoIds.push(target.id)
      } else {
        for (const source of getProvider(target.provider)?.watchSources(target.config?.rootPath) || []) {
          request(source.path).logPatterns.push(source.match)
        }
      }
    }

    for (const entry of watchers.values()) if (!desired.has(entry.key)) stop(entry)
    for (const options of desired.values()) {
      const existing = watchers.get(options.key)
      if (existing) {
        existing.repoIds = options.repoIds
        existing.logPatterns = options.logPatterns
        continue
      }
      const entry = { ...options, paths: new Set(), dirty: false, refresh: false, timer: null }
      try {
        entry.handle = watch(entry.root, { recursive: true, persistent: false }, (_, filename) => {
          if (!filename) return schedule(entry)
          const fullPath = resolve(entry.root, filename)
          const normalized = normalizeRepoPath(fullPath)
          if (normalized === dataRoot || normalized.startsWith(dataRoot + '/')) return
          const path = relative(entry.root, fullPath).replace(/\\/g, '/')
          if (!path || path === '..' || path.startsWith('../') || isAbsolute(path)) return
          if (entry.logPatterns.some(pattern => pattern.test(path))) schedule(entry)
          if (!entry.repoIds.length) return
          if (gitStateFile.test(path) || /(?:^|\/)\.gitignore$/i.test(path)) return schedule(entry)
          if (isPrivatePath(path)) return
          if (entry.paths.size >= 64) return schedule(entry)
          entry.paths.add(path)
          schedule(entry, false)
        })
        entry.handle.on('error', () => {
          stop(entry)
          if (!closed) onChange([])
        })
        watchers.set(entry.key, entry)
      } catch {
        // Keep the periodic state refresh when the path or platform cannot be watched.
      }
    }
  }

  return {
    sync,
    watchedRepoIds: () => [...new Set([...watchers.values()].flatMap(entry => entry.repoIds))],
    close() {
      closed = true
      for (const entry of watchers.values()) stop(entry)
    },
  }
}
