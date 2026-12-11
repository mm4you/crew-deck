import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { cleanPath, readHeadAndTail, shortFile, walkFiles } from './common.mjs'

export const CLAUDE_DEFAULT_ROOT = join(homedir(), '.claude')

function metaSignal(meta) {
  const time = meta?.updatedAt ? new Date(meta.updatedAt) : null
  const lastEventAt = time && Number.isFinite(time.getTime()) ? time.toISOString() : null
  if (meta?.status === 'running') return { status: 'working', statusText: 'Đang xử lý tác vụ', lastEventAt }
  if (meta?.status === 'idle') return { status: 'idle', statusText: 'Đang rảnh', lastEventAt }
  return lastEventAt
    ? { status: 'last_seen', statusText: 'Hoạt động gần nhất', lastEventAt }
    : { status: 'no_signal', statusText: 'Chưa có tín hiệu', lastEventAt: null }
}

export function describeClaudeCode() {
  return {
    provider: 'claude-code',
    label: 'Claude Code',
    source: 'Tệp phiên và nhật ký chính thức Claude Code (~/.claude/sessions/*.json & ~/.claude/projects/*/*.jsonl)',
    configRequired: 'Không cần API key. Chỉ cần thư mục cấu hình cục bộ (mặc định ~/.claude).',
    eventsTracked: [
      'Trạng thái phiên chạy / rảnh (sessions/*.json & stop_hook_summary)',
      'Tên mô hình (message.model / api-request.params.model)',
      'Thư mục làm việc (cwd) để tự ghép kho mã',
      'Thao tác công cụ Read / Edit / Write / Bash',
    ],
    supportsSessions: true,
    requiresApiKey: false,
  }
}

async function readSessionMetas(claudeRoot) {
  const dir = join(claudeRoot, 'sessions')
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const map = new Map()
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.json')) continue
    const metadataPath = join(dir, e.name)
    const raw = await readFile(metadataPath, 'utf8').catch(() => null)
    if (!raw) continue
    try {
      const obj = JSON.parse(raw)
      if (obj.sessionId) map.set(obj.sessionId, { ...obj, metadataPath })
    } catch {}
  }
  return map
}

function parseClaudeJsonl(filePath, parsed, sessionMeta = null) {
  const { headRows, tailRows, mtimeIso, mtimeMs } = parsed
  const scan = headRows.length && tailRows.length && headRows[0]?.uuid === tailRows[0]?.uuid
    ? tailRows
    : [...headRows, ...tailRows]

  let sessionId = sessionMeta?.sessionId || basename(filePath, '.jsonl')
  let cwd = cleanPath(sessionMeta?.cwd)
  let model = null
  let title = sessionMeta?.name || ''
  let lastEventAt = mtimeIso
  let sawStopHook = false
  const pendingTools = new Set()
  const events = []
  const editedFiles = []
  const seenToolIds = new Set()

  for (const row of scan) {
    if (row.timestamp) lastEventAt = row.timestamp
    if (row.sessionId) sessionId = row.sessionId
    if (row.attachment?.snapshot?.workingDirectory) {
      cwd = cleanPath(row.attachment.snapshot.workingDirectory)
    }
    if (row.type === 'api-request' && row.params?.model) {
      model = row.params.model
    }
    if (row.type === 'queue-operation' && typeof row.content === 'string' && !title) {
      title = row.content.replace(/\s+/g, ' ').trim().slice(0, 72)
    }
    if (row.type === 'user' && typeof row.message?.content === 'string' && !title) {
      title = row.message.content.replace(/\s+/g, ' ').trim().slice(0, 72)
    }
    if (row.type === 'user' && row.message?.role === 'user') {
      const blocks = Array.isArray(row.message.content) ? row.message.content : []
      if (typeof row.message.content === 'string' || blocks.some(block => block.type === 'text')) sawStopHook = false
      for (const block of blocks) {
        if (block.type === 'tool_result') pendingTools.delete(block.tool_use_id)
      }
    }
    if (row.type === 'system' && row.subtype === 'stop_hook_summary') {
      sawStopHook = true
      pendingTools.clear()
    }
    if (row.message?.role === 'assistant') {
      if (row.message.model) model = row.message.model
      const blocks = Array.isArray(row.message.content) ? row.message.content : []
      for (const block of blocks) {
        if (block?.type !== 'tool_use') continue
        sawStopHook = false
        const tid = block.id || `${row.uuid}:${block.name}`
        if (seenToolIds.has(tid)) continue
        seenToolIds.add(tid)
        pendingTools.add(tid)
        const name = block.name || 'tool'
        const input = block.input || {}
        const pArg = input.file_path || input.path || ''
        let kind = 'other'
        let eventTitle = name
        let detail = ''
        let filePath = null

        if (/^(Edit|Write|MultiEdit|NotebookEdit)$/i.test(name)) {
          kind = 'files'
          eventTitle = 'Sửa tệp'
          if (typeof pArg === 'string' && pArg) {
            filePath = pArg
            detail = shortFile(pArg)
            editedFiles.push({ path: pArg, at: row.timestamp || lastEventAt })
          }
        } else if (/^(Read|Glob|Grep|LS)$/i.test(name)) {
          kind = 'files'
          eventTitle = 'Đọc hoặc tìm tệp'
          if (typeof pArg === 'string' && pArg) {
            filePath = pArg
            detail = shortFile(pArg)
          }
        } else if (/^(Bash)$/i.test(name)) {
          kind = 'command'
          eventTitle = 'Chạy lệnh'
          detail = String(input.command || '').replace(/\s+/g, ' ').slice(0, 96)
        }

        events.push({
          id: `claude:${sessionId}:${tid}`,
          provider: 'claude-code',
          sessionId,
          model,
          kind,
          title: eventTitle,
          detail,
          filePath,
          attribution: 'agent',
          at: row.timestamp || lastEventAt,
        })
      }
    }
  }

  const ageMs = Date.now() - (Date.parse(lastEventAt) || mtimeMs)
  let status = 'last_seen'
  let statusText = 'Hoạt động gần nhất'
  if (sessionMeta?.status === 'running' || (pendingTools.size > 0 && ageMs < 60_000)) {
    status = 'working'
    statusText = 'Đang xử lý tác vụ'
  } else if (sessionMeta?.status === 'idle' || sawStopHook) {
    status = 'idle'
    statusText = 'Đang rảnh · đã xong lượt'
  }

  return {
    sessionId,
    title: title || `Phiên Claude ${sessionId.slice(0, 8)}`,
    filePath,
    metadataPath: sessionMeta?.metadataPath,
    cwd,
    model,
    status,
    statusText,
    lastEventAt,
    events: events.slice(-80).reverse(),
    editedFiles,
  }
}

export async function listClaudeSessions(config = {}) {
  const root = resolve(config.rootPath || CLAUDE_DEFAULT_ROOT)
  const metas = await readSessionMetas(root)
  const jsonls = await walkFiles(join(root, 'projects'), name => name.endsWith('.jsonl'), 3)
  jsonls.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const sessions = []
  const seen = new Set()

  for (const file of jsonls.slice(0, 15)) {
    const parsed = await readHeadAndTail(file.path)
    if (!parsed) continue
    const idGuess = basename(file.path, '.jsonl')
    const data = parseClaudeJsonl(file.path, parsed, metas.get(idGuess) || null)
    seen.add(data.sessionId)
    sessions.push({
      id: data.sessionId,
      provider: 'claude-code',
      title: data.title,
      cwd: data.cwd,
      model: data.model,
      status: data.status,
      lastEventAt: data.lastEventAt,
      filePath: file.path,
    })
  }
  for (const [sid, meta] of metas) {
    if (seen.has(sid)) continue
    sessions.push({
      id: sid,
      provider: 'claude-code',
      title: meta.name || `Phiên Claude ${sid.slice(0, 8)}`,
      cwd: cleanPath(meta.cwd),
      model: null,
      ...metaSignal(meta),
      filePath: null,
    })
  }
  sessions.sort((a, b) => String(b.lastEventAt || '').localeCompare(String(a.lastEventAt || '')))
  return sessions.slice(0, 15)
}

export async function testClaudeConnection(config = {}) {
  const root = resolve(config.rootPath || CLAUDE_DEFAULT_ROOT)
  const dirInfo = await stat(root).catch(() => null)
  if (!dirInfo?.isDirectory()) {
    return {
      ok: false,
      provider: 'claude-code',
      root,
      error: `Không tìm thấy thư mục Claude Code tại "${root}".`,
      hint: 'Mở Claude Code ít nhất 1 lần hoặc chỉ định đường dẫn thư mục chứa sessions/ và projects/.',
    }
  }
  const sessions = await listClaudeSessions(config)
  if (!sessions.length) {
    return {
      ok: false,
      provider: 'claude-code',
      root,
      error: 'Thư mục ~/.claude tồn tại nhưng chưa có phiên làm việc nào.',
      hint: 'Khởi chạy một phiên Claude Code để ghi nhật ký cục bộ.',
    }
  }
  const latest = sessions[0]
  return {
    ok: true,
    provider: 'claude-code',
    root,
    sessionCount: sessions.length,
    latestSessionId: latest.id,
    model: latest.model,
    lastEventAt: latest.lastEventAt,
    cwd: latest.cwd,
    message: `Kết nối thành công · Tìm thấy ${sessions.length} phiên gần đây.`,
  }
}

export async function readClaudeState(config = {}, sessionId = null) {
  const root = resolve(config.rootPath || CLAUDE_DEFAULT_ROOT)
  const metas = await readSessionMetas(root)
  const jsonls = await walkFiles(join(root, 'projects'), name => name.endsWith('.jsonl'), 3)
  jsonls.sort((a, b) => b.mtimeMs - a.mtimeMs)

  if (!jsonls.length && !metas.size) {
    return {
      ok: false,
      provider: 'claude-code',
      name: 'Claude Code',
      status: 'no_signal',
      statusText: 'Chưa có tín hiệu',
      model: null,
      cwd: null,
      sessionId: null,
      lastEventAt: null,
      events: [],
      editedFiles: [],
      error: `Chưa tìm thấy nhật ký Claude Code trong ${root}`,
    }
  }

  let chosenFile = null
  if (sessionId) {
    chosenFile = jsonls.find(f => basename(f.path, '.jsonl') === sessionId) || null
  } else {
    chosenFile = jsonls[0] || null
  }

  if (chosenFile) {
    const parsed = await readHeadAndTail(chosenFile.path)
    if (parsed) {
      const sid = basename(chosenFile.path, '.jsonl')
      const data = parseClaudeJsonl(chosenFile.path, parsed, metas.get(sid) || null)
      return {
        ok: true,
        provider: 'claude-code',
        name: 'Claude Code',
        ...data,
      }
    }
  }

  const fallbackMeta = sessionId ? metas.get(sessionId) : [...metas.values()][0]
  if (fallbackMeta) {
    return {
      ok: true,
      provider: 'claude-code',
      name: 'Claude Code',
      sessionId: fallbackMeta.sessionId,
      title: fallbackMeta.name || `Phiên Claude ${fallbackMeta.sessionId.slice(0, 8)}`,
      metadataPath: fallbackMeta.metadataPath,
      cwd: cleanPath(fallbackMeta.cwd),
      model: null,
      ...metaSignal(fallbackMeta),
      events: [],
      editedFiles: [],
    }
  }

  return {
    ok: false,
    provider: 'claude-code',
    name: 'Claude Code',
    status: 'no_signal',
    statusText: 'Chưa có tín hiệu',
    model: null,
    cwd: null,
    sessionId,
    lastEventAt: null,
    events: [],
    editedFiles: [],
    error: sessionId ? `Không tìm thấy phiên Claude Code ${sessionId}` : 'Không đọc được phiên Claude Code.',
  }
}
