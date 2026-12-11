import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { cleanPath, shortFile } from './common.mjs'

export const OPENCODE_DEFAULT_ROOT = join(homedir(), '.local', 'share', 'opencode')

function toIso(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return null
  const ms = num < 1e12 ? num * 1000 : num
  const date = new Date(ms)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

function parseJson(raw) {
  if (typeof raw !== 'string' || !raw) return null
  try { return JSON.parse(raw) } catch { return null }
}

function modelLabel(data, sessionModelRaw) {
  const parsed = parseJson(sessionModelRaw)
  const id = data?.modelID || parsed?.id || null
  const providerId = data?.providerID || parsed?.providerID || null
  if (id && providerId && !id.includes('/')) return `${providerId}/${id}`
  return id || null
}

async function resolveOpenCodeDb(config = {}) {
  const configured = config.rootPath ? resolve(config.rootPath) : null
  const candidates = configured
    ? (configured.toLowerCase().endsWith('.db') ? [configured] : [join(configured, 'opencode.db')])
    : [
        join(OPENCODE_DEFAULT_ROOT, 'opencode.db'),
        ...(process.env.APPDATA ? [join(process.env.APPDATA, 'opencode', 'opencode.db')] : []),
      ]
  for (const candidate of candidates) {
    const info = await stat(candidate).catch(() => null)
    if (info?.isFile()) return candidate
  }
  return null
}

function openReadOnlyDb(dbPath) {
  return new DatabaseSync(dbPath, { readOnly: true })
}

function inferStatus(latestMessage, sessionUpdatedAt) {
  const updatedMs = Number(latestMessage?.time_updated || sessionUpdatedAt || 0)
  const lastEventAt = toIso(updatedMs)
  const data = parseJson(latestMessage?.data)
  if (data) {
    if (data.role === 'assistant') {
      if (data.time?.completed || data.finish) {
        return { status: 'idle', statusText: 'Đang rảnh · đã xong lượt', lastEventAt }
      }
      if (updatedMs && Date.now() - updatedMs < 180_000) {
        return { status: 'working', statusText: 'Đang xử lý tác vụ', lastEventAt }
      }
      return { status: 'last_seen', statusText: 'Hoạt động gần nhất', lastEventAt }
    }
    if (data.role === 'user') {
      if (updatedMs && Date.now() - updatedMs < 120_000) {
        return { status: 'working', statusText: 'Đang xử lý tác vụ', lastEventAt }
      }
      return { status: 'last_seen', statusText: 'Hoạt động gần nhất', lastEventAt }
    }
  }
  return lastEventAt
    ? { status: 'last_seen', statusText: 'Hoạt động gần nhất', lastEventAt }
    : { status: 'no_signal', statusText: 'Chưa có tín hiệu', lastEventAt: null }
}

function formatSessionSummary(db, row, dbPath) {
  const latestMsg = db.prepare('SELECT time_created, time_updated, data FROM message WHERE session_id = ? ORDER BY time_updated DESC LIMIT 1').get(row.id)
  const msgData = parseJson(latestMsg?.data)
  const cwd = cleanPath(msgData?.path?.cwd || row.directory || '')
  const model = modelLabel(msgData, row.model)
  const signal = inferStatus(latestMsg, row.time_updated)
  return {
    id: row.id,
    provider: 'opencode',
    title: row.title || row.slug || `Phiên OpenCode ${String(row.id).slice(0, 8)}`,
    cwd,
    model,
    status: signal.status,
    statusText: signal.statusText,
    lastEventAt: signal.lastEventAt,
    filePath: dbPath,
  }
}

export function describeOpenCode() {
  return {
    provider: 'opencode',
    label: 'OpenCode',
    source: 'Cơ sở dữ liệu phiên chính thức OpenCode (~/.local/share/opencode/opencode.db)',
    configRequired: 'Không cần API key. Chỉ cần thư mục dữ liệu OpenCode cục bộ (mặc định ~/.local/share/opencode).',
    eventsTracked: [
      'Trạng thái phiên chạy / rảnh (message.time.completed / finish)',
      'Tên mô hình (message.modelID / session.model)',
      'Thư mục làm việc (session.directory) để tự ghép kho mã',
      'Thao tác công cụ từ bảng part (edit / write / bash / read)',
    ],
    supportsSessions: true,
    requiresApiKey: false,
  }
}

export async function listOpenCodeSessions(config = {}) {
  const dbPath = await resolveOpenCodeDb(config)
  if (!dbPath) return []
  let db
  try {
    db = openReadOnlyDb(dbPath)
    const rows = db.prepare(
      'SELECT id, slug, directory, title, model, time_updated FROM session WHERE time_archived IS NULL ORDER BY time_updated DESC LIMIT 15',
    ).all()
    return rows.map(row => formatSessionSummary(db, row, dbPath))
  } catch {
    return []
  } finally {
    db?.close()
  }
}

export async function testOpenCodeConnection(config = {}) {
  const root = resolve(config.rootPath || OPENCODE_DEFAULT_ROOT)
  const dbPath = await resolveOpenCodeDb(config)
  if (!dbPath) {
    return {
      ok: false,
      provider: 'opencode',
      root,
      error: `Không tìm thấy opencode.db trong "${root}".`,
      hint: 'Mở OpenCode hoặc chạy `opencode run` ít nhất 1 lần, hoặc chỉ định thư mục chứa opencode.db.',
    }
  }
  const sessions = await listOpenCodeSessions(config)
  if (!sessions.length) {
    return {
      ok: false,
      provider: 'opencode',
      root: dbPath,
      error: 'Cơ sở dữ liệu opencode.db tồn tại nhưng chưa có phiên làm việc nào.',
      hint: 'Khởi chạy một phiên OpenCode trong kho mã để ghi dữ liệu cục bộ.',
    }
  }
  const latest = config.sessionId ? sessions.find(s => s.id === config.sessionId) : sessions[0]
  if (config.sessionId && !latest) {
    return {
      ok: false,
      provider: 'opencode',
      root: dbPath,
      error: `Không tìm thấy phiên OpenCode ${config.sessionId}.`,
      hint: 'Chọn lại phiên đang tồn tại hoặc bỏ ghim phiên để theo dõi phiên mới nhất.',
    }
  }
  return {
    ok: true,
    provider: 'opencode',
    root: dbPath,
    sessionCount: sessions.length,
    latestSessionId: latest.id,
    model: latest.model,
    lastEventAt: latest.lastEventAt,
    cwd: latest.cwd,
    message: `Kết nối thành công · Tìm thấy ${sessions.length} phiên gần đây.`,
  }
}

export async function readOpenCodeState(config = {}, sessionId = null) {
  const root = resolve(config.rootPath || OPENCODE_DEFAULT_ROOT)
  const dbPath = await resolveOpenCodeDb(config)
  if (!dbPath) {
    return {
      ok: false,
      provider: 'opencode',
      name: 'OpenCode',
      status: 'no_signal',
      statusText: 'Chưa có tín hiệu',
      model: null,
      cwd: null,
      sessionId,
      lastEventAt: null,
      events: [],
      editedFiles: [],
      error: `Chưa tìm thấy cơ sở dữ liệu OpenCode trong ${root}`,
    }
  }
  let db
  try {
    db = openReadOnlyDb(dbPath)
    const row = sessionId
      ? db.prepare('SELECT id, slug, directory, title, model, time_updated FROM session WHERE id = ?').get(sessionId)
      : db.prepare('SELECT id, slug, directory, title, model, time_updated FROM session WHERE time_archived IS NULL ORDER BY time_updated DESC LIMIT 1').get()
    if (!row) {
      return {
        ok: false,
        provider: 'opencode',
        name: 'OpenCode',
        status: 'no_signal',
        statusText: 'Chưa có tín hiệu',
        model: null,
        cwd: null,
        sessionId,
        lastEventAt: null,
        events: [],
        editedFiles: [],
        error: sessionId ? `Không tìm thấy phiên OpenCode ${sessionId}` : 'Chưa có phiên OpenCode nào.',
      }
    }
    const summary = formatSessionSummary(db, row, dbPath)
    const parts = db.prepare('SELECT id, time_created, data FROM part WHERE session_id = ? ORDER BY time_created DESC LIMIT 60').all(row.id)
    const events = []
    const editedFiles = []
    for (const part of parts) {
      const data = parseJson(part.data)
      if (!data) continue
      const at = toIso(part.time_created) || summary.lastEventAt
      if (data.type === 'tool') {
        const name = String(data.tool || 'tool')
        const input = data.state?.input || data.input || {}
        const pArg = input.filePath || input.file_path || input.path || ''
        let kind = 'other'
        let eventTitle = name
        let detail = ''
        let filePath = null
        if (/^(edit|write|patch|multiedit)$/i.test(name)) {
          kind = 'files'
          eventTitle = 'Sửa tệp'
          if (typeof pArg === 'string' && pArg) {
            filePath = pArg
            detail = shortFile(pArg)
            editedFiles.push({ path: pArg, at })
          }
        } else if (/^(read|glob|grep|list|ls)$/i.test(name)) {
          kind = 'files'
          eventTitle = 'Đọc hoặc tìm tệp'
          if (typeof pArg === 'string' && pArg) {
            filePath = pArg
            detail = shortFile(pArg)
          }
        } else if (/^(bash|shell|exec)$/i.test(name)) {
          kind = 'command'
          eventTitle = 'Chạy lệnh'
          detail = String(input.command || '').replace(/\s+/g, ' ').slice(0, 96)
        }
        events.push({
          id: `opencode:${row.id}:${part.id}`,
          provider: 'opencode',
          sessionId: row.id,
          model: summary.model,
          kind,
          title: eventTitle,
          detail,
          filePath,
          attribution: 'agent',
          at,
        })
      }
    }
    return {
      ok: true,
      provider: 'opencode',
      name: 'OpenCode',
      sessionId: summary.id,
      title: summary.title,
      filePath: dbPath,
      cwd: summary.cwd,
      model: summary.model,
      status: summary.status,
      statusText: summary.statusText,
      lastEventAt: summary.lastEventAt,
      events,
      editedFiles,
    }
  } catch (err) {
    return {
      ok: false,
      provider: 'opencode',
      name: 'OpenCode',
      status: 'no_signal',
      statusText: 'Chưa có tín hiệu',
      model: null,
      cwd: null,
      sessionId,
      lastEventAt: null,
      events: [],
      editedFiles: [],
      error: `Không đọc được cơ sở dữ liệu OpenCode: ${err.message}`,
    }
  } finally {
    db?.close()
  }
}
