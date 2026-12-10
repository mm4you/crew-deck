import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { cleanPath, readHeadAndTail, shortFile, walkFiles } from './common.mjs'

export const CODEX_DEFAULT_ROOT = join(homedir(), '.codex', 'sessions')

export function describeCodex() {
  return {
    provider: 'codex',
    label: 'Codex',
    source: 'Tệp nhật ký phiên chính thức Codex (~/.codex/sessions/**/rollout-*.jsonl)',
    configRequired: 'Không cần API key. Chỉ cần thư mục phiên cục bộ (mặc định ~/.codex/sessions).',
    eventsTracked: [
      'Trạng thái lượt chạy (task_started / task_complete)',
      'Tên model thực tế (turn_context / token_usage_record)',
      'Thư mục làm việc (cwd) để tự ghép repo',
      'Thao tác công cụ, lệnh shell và tệp chỉnh sửa',
    ],
    supportsSessions: true,
    requiresApiKey: false,
  }
}

function extractPatchFiles(text) {
  if (typeof text !== 'string') return []
  const files = []
  for (const match of text.matchAll(/^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/gm)) {
    files.push(match[1].trim())
  }
  return files
}

function parseCodexFile(filePath, parsed) {
  const { headRows, tailRows, mtimeIso, mtimeMs } = parsed
  const meta = headRows.find(r => r.type === 'session_meta')?.payload || {}
  const sessionId = meta.session_id || meta.id || basename(filePath, '.jsonl')
  let cwd = cleanPath(meta.cwd)
  let model = null
  let title = ''
  let lastTaskState = null
  let lastEventAt = mtimeIso
  const events = []
  const editedFiles = []

  const scan = headRows.length && tailRows.length && headRows[0]?.ordinal === tailRows[0]?.ordinal
    ? tailRows
    : [...headRows, ...tailRows]

  const seenEventIds = new Set()
  for (const row of scan) {
    if (row.timestamp) lastEventAt = row.timestamp
    if (row.type === 'turn_context' && row.payload) {
      if (row.payload.cwd) cwd = cleanPath(row.payload.cwd)
      if (row.payload.model) model = row.payload.model
    }
    if (row.type === 'token_usage_record' && row.payload?.model) {
      model = row.payload.model
    }
    if (row.type === 'event_msg' && row.payload) {
      const p = row.payload
      if (p.type === 'thread_settings_applied' && p.thread_settings?.model) {
        model = p.thread_settings.model
      }
      if (p.type === 'task_started') {
        lastTaskState = 'started'
      } else if (p.type === 'task_complete') {
        lastTaskState = 'complete'
      } else if (p.type === 'item_completed' && p.item?.type === 'UserMessage' && !title) {
        const text = p.item.content?.find(c => typeof c.text === 'string')?.text?.trim()
        if (text) title = text.replace(/\s+/g, ' ').slice(0, 72)
      }
    }
    if (row.type === 'response_item' && row.payload) {
      const p = row.payload
      if (p.type === 'custom_tool_call' || p.type === 'function_call') {
        const id = p.id || p.call_id || `cx-${row.ordinal ?? row.timestamp}`
        if (seenEventIds.has(id)) continue
        seenEventIds.add(id)
        const name = typeof p.name === 'string' ? p.name : 'tool'
        const action = name.split(/__|[.:]/).at(-1)
        const rawInput = typeof p.input === 'string' ? p.input : typeof p.arguments === 'string' ? p.arguments : JSON.stringify(p.arguments ?? '')
        let parsedArgs = null
        try { parsedArgs = JSON.parse(rawInput) } catch {}
        let kind = 'other'
        let eventTitle = name
        let detail = ''
        let filePath = null

        const patchFiles = action === 'apply_patch' ? extractPatchFiles(parsedArgs?.patch || rawInput) : []
        if (patchFiles.length) {
          kind = 'files'
          eventTitle = 'Sửa tệp'
          filePath = patchFiles[0]
          detail = patchFiles.map(shortFile).join(', ')
          for (const pf of patchFiles) editedFiles.push({ path: pf, at: row.timestamp || lastEventAt })
        } else if (/^(?:write_?file|edit_?file|replace_file(?:_content)?|multi_replace_file_content|apply_patch)$/i.test(action)) {
          kind = 'files'
          eventTitle = 'Sửa tệp'
          const pArg = parsedArgs?.path || parsedArgs?.file_path || parsedArgs?.Path
          if (typeof pArg === 'string') {
            filePath = pArg
            detail = shortFile(pArg)
            editedFiles.push({ path: pArg, at: row.timestamp || lastEventAt })
          }
        } else if (/^(?:read_?file|view_file|view_image)$/i.test(action) || /^(?:grep|glob|find|search|list)(?:_files?|_dir)?$/i.test(action)) {
          kind = 'files'
          eventTitle = /^(?:read|view)/i.test(action) ? 'Đọc tệp' : 'Tìm tệp'
          const pArg = parsedArgs?.path || parsedArgs?.file_path || parsedArgs?.Path
          if (typeof pArg === 'string') {
            filePath = pArg
            detail = shortFile(pArg)
          }
        } else if (/exec|shell|bash|command/i.test(name)) {
          kind = 'command'
          eventTitle = name === 'exec' ? 'Thực thi script Codex' : 'Chạy lệnh'
          const command = typeof parsedArgs?.command === 'string' ? parsedArgs.command : rawInput
          detail = command.replace(/\s+/g, ' ').slice(0, 96)
        } else if (/browser|playwright|puppeteer/i.test(name)) {
          kind = 'browser'
          eventTitle = 'Thao tác trình duyệt'
        }

        events.push({
          id: `codex:${sessionId}:${id}`,
          provider: 'codex',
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
  if (lastTaskState === 'started' && ageMs < 90_000) {
    status = 'working'
    statusText = 'Đang xử lý tác vụ'
  } else if (lastTaskState === 'complete') {
    status = 'idle'
    statusText = 'Đang rảnh · đã xong lượt'
  }

  return {
    sessionId,
    title: title || `Phiên Codex ${sessionId.slice(0, 8)}`,
    filePath,
    cwd,
    model,
    status,
    statusText,
    lastEventAt,
    events: events.slice(-80).reverse(),
    editedFiles,
  }
}

export async function listCodexSessions(config = {}) {
  const root = resolve(config.rootPath || CODEX_DEFAULT_ROOT)
  const files = await walkFiles(root, name => name.startsWith('rollout-') && name.endsWith('.jsonl'), 4)
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const sessions = []
  for (const file of files.slice(0, 15)) {
    const parsed = await readHeadAndTail(file.path)
    if (!parsed) continue
    const summary = parseCodexFile(file.path, parsed)
    sessions.push({
      id: summary.sessionId,
      provider: 'codex',
      title: summary.title,
      cwd: summary.cwd,
      model: summary.model,
      status: summary.status,
      lastEventAt: summary.lastEventAt,
      filePath: file.path,
    })
  }
  return sessions
}

export async function testCodexConnection(config = {}) {
  const root = resolve(config.rootPath || CODEX_DEFAULT_ROOT)
  const dirInfo = await stat(root).catch(() => null)
  if (!dirInfo?.isDirectory()) {
    return {
      ok: false,
      provider: 'codex',
      root,
      error: `Không tìm thấy thư mục phiên Codex tại "${root}".`,
      hint: 'Mở Codex Desktop hoặc CLI ít nhất 1 lần, hoặc chỉ định đúng đường dẫn chứa thư mục ~/.codex/sessions.',
    }
  }
  const sessions = await listCodexSessions(config)
  if (!sessions.length) {
    return {
      ok: false,
      provider: 'codex',
      root,
      error: 'Thư mục tồn tại nhưng chưa có tệp rollout-*.jsonl nào.',
      hint: 'Chạy một phiên làm việc trong Codex để tạo nhật ký phiên cục bộ.',
    }
  }
  const latest = sessions[0]
  return {
    ok: true,
    provider: 'codex',
    root,
    sessionCount: sessions.length,
    latestSessionId: latest.id,
    model: latest.model,
    lastEventAt: latest.lastEventAt,
    cwd: latest.cwd,
    message: `Kết nối thành công · Tìm thấy ${sessions.length} phiên gần đây.`,
  }
}

export async function readCodexState(config = {}, sessionId = null) {
  const root = resolve(config.rootPath || CODEX_DEFAULT_ROOT)
  const files = await walkFiles(root, name => name.startsWith('rollout-') && name.endsWith('.jsonl'), 4)
  if (!files.length) {
    return {
      ok: false,
      provider: 'codex',
      name: 'Codex',
      status: 'no_signal',
      statusText: 'Chưa có tín hiệu',
      model: null,
      cwd: null,
      sessionId: null,
      lastEventAt: null,
      events: [],
      editedFiles: [],
      error: `Chưa tìm thấy nhật ký Codex trong ${root}`,
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)
  let chosen = null
  const matchingName = sessionId && files.find(file => file.name.endsWith(`-${sessionId}.jsonl`))
  const recentFiles = files.slice(0, 15)
  const candidates = matchingName ? [matchingName, ...recentFiles.filter(file => file !== matchingName)] : recentFiles
  for (const file of candidates) {
    const parsed = await readHeadAndTail(file.path)
    if (!parsed) continue
    const data = parseCodexFile(file.path, parsed)
    if (!sessionId || data.sessionId === sessionId) {
      chosen = data
      break
    }
  }
  if (!chosen) {
    return {
      ok: false,
      provider: 'codex',
      name: 'Codex',
      status: 'no_signal',
      statusText: 'Chưa có tín hiệu',
      model: null,
      cwd: null,
      sessionId,
      lastEventAt: null,
      events: [],
      editedFiles: [],
      error: sessionId ? `Không tìm thấy phiên Codex ${sessionId}` : 'Không đọc được phiên Codex.',
    }
  }
  return {
    ok: true,
    provider: 'codex',
    name: 'Codex',
    ...chosen,
  }
}
