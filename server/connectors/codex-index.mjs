import { readdir } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'

const sqlite = import('node:sqlite').catch(() => null)

function latestDatabase(files, pattern) {
  return files.reduce((latest, file) => {
    const version = Number(file.match(pattern)?.[1])
    return version > (latest?.version || 0) ? { file, version } : latest
  }, null)?.file
}

export function codexPath(path) {
  if (process.platform !== 'win32' || typeof path !== 'string') return path
  if (path.startsWith('\\\\?\\UNC\\')) return '\\\\' + path.slice(8)
  return path.startsWith('\\\\?\\') ? path.slice(4) : path
}

function timeMilliseconds(value) {
  if (!Number.isFinite(value) || value <= 0) return 0
  return value < 1e11 ? value * 1000 : value
}

export async function readCodexIndex(root, sessionId) {
  if (basename(root).toLowerCase() !== 'sessions') return []
  const { DatabaseSync } = await sqlite ?? {}
  if (!DatabaseSync) return []
  const home = dirname(root)
  const files = await readdir(home).catch(() => [])
  const stateFile = latestDatabase(files, /^state_(\d+)\.sqlite$/)
  if (!stateFile) return []
  const historyFile = latestDatabase(files, /^thread_history_(\d+)\.sqlite$/)
  let state
  let history
  let latestTurn
  try {
    state = new DatabaseSync(join(home, stateFile), { readOnly: true })
    if (historyFile) {
      try {
        history = new DatabaseSync(join(home, historyFile), { readOnly: true })
        latestTurn = history.prepare(`
          SELECT status, started_at, completed_at FROM thread_turns
          WHERE thread_id = ? ORDER BY rollout_ordinal DESC LIMIT 1
        `)
      } catch {
        // Older Codex versions can still supply session metadata via the state database.
      }
    }

    const fields = 'id, rollout_path, cwd, title, model, updated_at_ms'
    const rows = sessionId
      ? state.prepare(`SELECT ${fields} FROM threads WHERE id = ?`).all(sessionId)
      : state.prepare(`SELECT ${fields} FROM threads WHERE archived = 0 ORDER BY updated_at_ms DESC LIMIT 15`).all()

    return rows.flatMap(row => {
      const filePath = codexPath(row.rollout_path)
      if (!filePath || !isAbsolute(filePath) || !/^rollout-.*\.jsonl$/i.test(basename(filePath))) return []
      const inside = relative(root, filePath)
      if (!inside || inside === '..' || inside.startsWith('../') || inside.startsWith('..\\') || isAbsolute(inside)) return []
      let turn
      try { turn = latestTurn?.get(row.id) } catch {}
      const lastAt = timeMilliseconds(row.updated_at_ms)
      return [{
        id: row.id,
        filePath,
        cwd: codexPath(row.cwd),
        title: row.title,
        model: row.model,
        lastAt,
        turnStatus: turn?.status,
        turnAt: timeMilliseconds(turn?.completed_at ?? turn?.started_at),
      }]
    })
  } catch {
    return []
  } finally {
    history?.close()
    state?.close()
  }
}
