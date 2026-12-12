import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'

const here = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(here, '..')

export function resolveDataDir() {
  return resolve(process.env.CREWDECK_DATA_DIR || join(rootDir, '.crewdeck-data'))
}

const DEFAULT_SETTINGS = {
  directorName: '',
  onboardingCompleted: false,
  activeTargetId: 'overview',
  nightMode: false,
  blinds: {},
  meetingBlindAuto: false,
  facadeBlindAuto: false,
  meetingBookings: [],
  qualityPreset: 'auto',
  graphicsFps: null,
  graphicsShadows: null,
  graphicsReflections: null,
  graphicsScale: null,
}

function historyMatches(query, title, detail, filePath) {
  return [title, detail, filePath].some(value => String(value ?? '').toLowerCase().includes(query))
}

let sqliteModule = null
try {
  sqliteModule = await import('node:sqlite')
} catch {
  sqliteModule = null
}

class SqliteStore {
  constructor(dataDir) {
    this.dataDir = dataDir
    mkdirSync(dataDir, { recursive: true })
    this.dbPath = join(dataDir, 'crewdeck.sqlite')
    this.db = new sqliteModule.DatabaseSync(this.dbPath)
    this.db.function('crewdeck_history_matches', { deterministic: true }, (query, title, detail, filePath) =>
      Number(historyMatches(query, title, detail, filePath)))
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS targets (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        provider TEXT,
        config_json TEXT NOT NULL DEFAULT '{}',
        paused INTEGER NOT NULL DEFAULT 0,
        bound_repo_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS activity_history (
        id TEXT PRIMARY KEY,
        target_id TEXT NOT NULL,
        provider TEXT,
        session_id TEXT,
        model TEXT,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT,
        file_path TEXT,
        attribution TEXT NOT NULL DEFAULT 'agent',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_history_target_time
        ON activity_history(target_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_history_time
        ON activity_history(created_at DESC);
    `)
    this.stmts = {
      getAllSettings: this.db.prepare('SELECT key, value FROM settings'),
      upsertSetting: this.db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
      listTargets: this.db.prepare('SELECT * FROM targets ORDER BY created_at ASC'),
      getTarget: this.db.prepare('SELECT * FROM targets WHERE id = ?'),
      insertTarget: this.db.prepare(`
        INSERT INTO targets(id, kind, name, provider, config_json, paused, bound_repo_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      updateTarget: this.db.prepare(`
        UPDATE targets
        SET name = ?, config_json = ?, paused = ?, bound_repo_id = ?, updated_at = ?
        WHERE id = ?
      `),
      deleteTarget: this.db.prepare('DELETE FROM targets WHERE id = ?'),
      deleteTargetHistory: this.db.prepare('DELETE FROM activity_history WHERE target_id = ?'),
      insertHistory: this.db.prepare(`
        INSERT OR IGNORE INTO activity_history(id, target_id, provider, session_id, model, kind, title, detail, file_path, attribution, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
    }
  }

  getSettings() {
    const rows = this.stmts.getAllSettings.all()
    const out = { ...DEFAULT_SETTINGS }
    for (const row of rows) {
      try {
        out[row.key] = JSON.parse(row.value)
      } catch {
        out[row.key] = row.value
      }
    }
    return out
  }

  updateSettings(patch) {
    const changes = Object.entries(patch).filter(([key]) => Object.hasOwn(DEFAULT_SETTINGS, key))
    if (changes.length) {
      this.db.exec('BEGIN')
      try {
        for (const [key, value] of changes) this.stmts.upsertSetting.run(key, JSON.stringify(value))
        this.db.exec('COMMIT')
      } catch (err) {
        this.db.exec('ROLLBACK')
        throw err
      }
    }
    return this.getSettings()
  }

  mapTarget(row) {
    if (!row) return null
    let config = {}
    try { config = JSON.parse(row.config_json) } catch {}
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      provider: row.provider || null,
      config,
      paused: Boolean(row.paused),
      boundRepoId: row.bound_repo_id || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  listTargets() {
    return this.stmts.listTargets.all().map(r => this.mapTarget(r))
  }

  getTarget(id) {
    return this.mapTarget(this.stmts.getTarget.get(id))
  }

  createTarget({ kind, name, provider = null, config = {}, paused = false, boundRepoId = null }) {
    const now = new Date().toISOString()
    const id = `${kind}-${randomUUID().slice(0, 8)}`
    this.stmts.insertTarget.run(
      id,
      kind,
      name,
      provider,
      JSON.stringify(config),
      paused ? 1 : 0,
      boundRepoId,
      now,
      now,
    )
    return this.getTarget(id)
  }

  updateTarget(id, patch) {
    const existing = this.getTarget(id)
    if (!existing) return null
    const next = {
      name: patch.name !== undefined ? patch.name : existing.name,
      config: patch.config !== undefined ? { ...existing.config, ...patch.config } : existing.config,
      paused: patch.paused !== undefined ? Boolean(patch.paused) : existing.paused,
      boundRepoId: patch.boundRepoId !== undefined ? patch.boundRepoId : existing.boundRepoId,
    }
    const now = new Date().toISOString()
    this.stmts.updateTarget.run(
      next.name,
      JSON.stringify(next.config),
      next.paused ? 1 : 0,
      next.boundRepoId,
      now,
      id,
    )
    return this.getTarget(id)
  }

  deleteTarget(id) {
    this.stmts.deleteTarget.run(id)
    this.stmts.deleteTargetHistory.run(id)
    const settings = this.getSettings()
    if (settings.activeTargetId === id) {
      this.updateSettings({ activeTargetId: 'overview' })
    }
  }

  recordHistory(entries) {
    if (!entries?.length) return
    this.db.exec('BEGIN')
    try {
      for (const e of entries) {
        this.stmts.insertHistory.run(
          e.id,
          e.targetId,
          e.provider || null,
          e.sessionId || null,
          e.model || null,
          e.kind || 'other',
          e.title || 'Hoạt động',
          e.detail || '',
          e.filePath || null,
          e.attribution || 'agent',
          e.at || new Date().toISOString(),
        )
      }
      this.db.exec('COMMIT')
      this.db.exec(`
        DELETE FROM activity_history
        WHERE id NOT IN (SELECT id FROM activity_history ORDER BY created_at DESC LIMIT 10000)
      `)
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  queryHistory({ targetIds = null, query = '', kind = 'all', attribution = 'all', limit = 120 } = {}) {
    const clauses = []
    const params = []
    if (targetIds) {
      if (!targetIds.length) return []
      clauses.push('target_id IN (SELECT value FROM json_each(?))')
      params.push(JSON.stringify(targetIds))
    }
    if (kind && kind !== 'all') {
      clauses.push('kind = ?')
      params.push(kind)
    }
    if (attribution && attribution !== 'all') {
      clauses.push('attribution = ?')
      params.push(attribution)
    }
    if (query && query.trim()) {
      const q = query.trim().toLowerCase()
      clauses.push('crewdeck_history_matches(?, title, detail, file_path)')
      params.push(q)
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const sql = `SELECT * FROM activity_history ${where} ORDER BY created_at DESC LIMIT ?`
    params.push(Math.min(Math.max(Number(limit) || 100, 1), 500))
    return this.db.prepare(sql).all(...params).map(r => ({
      id: r.id,
      targetId: r.target_id,
      provider: r.provider,
      sessionId: r.session_id,
      model: r.model,
      kind: r.kind,
      title: r.title,
      detail: r.detail,
      filePath: r.file_path,
      attribution: r.attribution,
      at: r.created_at,
    }))
  }

  close() {
    this.db.close()
  }
}

class JsonFallbackStore {
  constructor(dataDir) {
    this.dataDir = dataDir
    mkdirSync(dataDir, { recursive: true })
    this.filePath = join(dataDir, 'crewdeck-store.json')
    try {
      this.data = JSON.parse(readFileSync(this.filePath, 'utf8'))
    } catch {
      this.data = { settings: { ...DEFAULT_SETTINGS }, targets: [], history: [] }
    }
  }
  save() {
    writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8')
  }
  getSettings() { return { ...DEFAULT_SETTINGS, ...this.data.settings } }
  updateSettings(patch) {
    this.data.settings = { ...this.getSettings(), ...patch }
    this.save()
    return this.data.settings
  }
  listTargets() { return [...this.data.targets] }
  getTarget(id) { return this.data.targets.find(t => t.id === id) || null }
  createTarget({ kind, name, provider = null, config = {}, paused = false, boundRepoId = null }) {
    const now = new Date().toISOString()
    const item = { id: `${kind}-${randomUUID().slice(0, 8)}`, kind, name, provider, config, paused, boundRepoId, createdAt: now, updatedAt: now }
    this.data.targets.push(item)
    this.save()
    return item
  }
  updateTarget(id, patch) {
    const idx = this.data.targets.findIndex(t => t.id === id)
    if (idx < 0) return null
    const cur = this.data.targets[idx]
    const next = {
      ...cur,
      name: patch.name ?? cur.name,
      config: patch.config ? { ...cur.config, ...patch.config } : cur.config,
      paused: patch.paused !== undefined ? Boolean(patch.paused) : cur.paused,
      boundRepoId: patch.boundRepoId !== undefined ? patch.boundRepoId : cur.boundRepoId,
      updatedAt: new Date().toISOString(),
    }
    this.data.targets[idx] = next
    this.save()
    return next
  }
  deleteTarget(id) {
    this.data.targets = this.data.targets.filter(t => t.id !== id)
    this.data.history = this.data.history.filter(h => h.targetId !== id)
    if (this.data.settings.activeTargetId === id) this.data.settings.activeTargetId = 'overview'
    this.save()
  }
  recordHistory(entries) {
    const seen = new Set(this.data.history.map(h => h.id))
    let added = false
    for (const e of entries) {
      if (seen.has(e.id)) continue
      seen.add(e.id)
      this.data.history.push(e)
      added = true
    }
    if (added) {
      this.data.history.sort((a, b) => String(b.at).localeCompare(String(a.at)))
      if (this.data.history.length > 2000) this.data.history.length = 2000
      this.save()
    }
  }
  queryHistory({ targetIds = null, query = '', kind = 'all', attribution = 'all', limit = 120 } = {}) {
    const q = query.trim().toLowerCase()
    const ids = targetIds && new Set(targetIds)
    return this.data.history
      .filter(h => !ids || ids.has(h.targetId))
      .filter(h => kind === 'all' || h.kind === kind)
      .filter(h => attribution === 'all' || h.attribution === attribution)
      .filter(h => !q || historyMatches(q, h.title, h.detail, h.filePath))
      .slice(0, Math.min(Math.max(Number(limit) || 100, 1), 500))
  }
  close() {}
}

export function createStore(dataDir = resolveDataDir()) {
  if (sqliteModule?.DatabaseSync) {
    return { engine: 'sqlite', ...wrapStore(new SqliteStore(dataDir)) }
  }
  return { engine: 'json', ...wrapStore(new JsonFallbackStore(dataDir)) }
}

function wrapStore(instance) {
  return {
    dataDir: instance.dataDir,
    dbPath: instance.dbPath || instance.filePath,
    getSettings: () => instance.getSettings(),
    updateSettings: patch => instance.updateSettings(patch),
    listTargets: () => instance.listTargets(),
    getTarget: id => instance.getTarget(id),
    createTarget: payload => instance.createTarget(payload),
    updateTarget: (id, patch) => instance.updateTarget(id, patch),
    deleteTarget: id => instance.deleteTarget(id),
    recordHistory: entries => instance.recordHistory(entries),
    queryHistory: opts => instance.queryHistory(opts),
    close: () => instance.close(),
  }
}
