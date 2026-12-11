import { lstat, readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { cleanPath, readHeadAndTail, shortFile } from './common.mjs'

export const ANTIGRAVITY_DEFAULT_ROOTS = ['antigravity', 'antigravity-cli', 'antigravity-ide'].map(app =>
  join(homedir(), '.gemini', app, 'brain'),
)
const UUID_RE = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const ARTIFACTS = ['implementation_plan.md', 'task.md', 'walkthrough.md']

export function describeAntigravity() {
  return {
    provider: 'antigravity',
    label: 'Antigravity',
    source: 'Nhật ký hội thoại của Antigravity (~/.gemini/antigravity*/brain/<uuid>/.system_generated/logs/transcript.jsonl)',
    configRequired: 'Không cần API key. Có thể chỉ định thư mục brain của bản Antigravity đang dùng.',
    eventsTracked: [
      'Trạng thái xử lý (đang gọi công cụ, đã xong hoặc đang rảnh)',
      'Tên mô hình (row.model)',
      'Thao tác đọc, ghi và sửa tệp, lệnh dòng lệnh, trình duyệt và tệp kết quả',
      'Thư mục làm việc ghi trong nhật ký để tự ghép kho mã',
    ],
    supportsSessions: true,
    requiresApiKey: false,
  }
}

function getRoots(config = {}) {
  if (config.rootPath && typeof config.rootPath === 'string' && config.rootPath.trim()) {
    return [resolve(config.rootPath.trim())]
  }
  return ANTIGRAVITY_DEFAULT_ROOTS
}

async function discoverTranscripts(config = {}) {
  const roots = getRoots(config)
  const items = []
  for (const root of roots) {
    const dirs = await readdir(root, { withFileTypes: true }).catch(() => [])
    for (const dir of dirs) {
      if (!dir.isDirectory() || !UUID_RE.test(dir.name)) continue
      const brainDir = join(root, dir.name)
      const logPath = join(brainDir, '.system_generated', 'logs', 'transcript.jsonl')
      const st = await stat(logPath).catch(() => null)
      if (st?.isFile()) {
        items.push({ id: dir.name, brainDir, logPath, mtimeMs: st.mtimeMs, size: st.size })
      }
    }
  }
  items.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return items
}

function extractWorkspaceFromText(text) {
  if (typeof text !== 'string') return null
  const cmdMatch = text.match(/Command Working Directory:\s*([^\r\n<]+)/i)
  if (cmdMatch) return cleanPath(cmdMatch[1])
  const wsMatch = text.match(/Active Workspaces:\s*\r?\n-\s*([^\r\n<]+)/i)
  if (wsMatch) return cleanPath(wsMatch[1])
  return null
}

function parseAntigravityTranscript(item, parsed) {
  const { headRows, tailRows, mtimeIso, mtimeMs } = parsed
  const scan = headRows.length && tailRows.length && headRows[0]?.step_index === tailRows[0]?.step_index
    ? tailRows
    : [...headRows, ...tailRows]

  let title = ''
  let cwd = null
  let model = null
  let lastEventAt = mtimeIso
  const events = []
  const editedFiles = []
  const seenTool = new Set()

  for (const row of scan) {
    if (row.created_at) lastEventAt = row.created_at
    if (typeof row.model === 'string' && /^[\w. :/-]{1,80}$/.test(row.model)) {
      model = row.model
    }
    if (typeof row.content === 'string') {
      const ws = extractWorkspaceFromText(row.content)
      if (ws) cwd = ws
      if (row.source === 'USER_EXPLICIT' && !title) {
        const inner = row.content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i)?.[1] ?? row.content
        const clean = inner.replace(/\s+/g, ' ').trim()
        if (clean) title = clean.slice(0, 72)
      }
    }
    if (Array.isArray(row.tool_calls)) {
      for (let i = 0; i < row.tool_calls.length; i++) {
        const tool = row.tool_calls[i]
        const key = `${row.step_index}:${i}`
        if (seenTool.has(key)) continue
        seenTool.add(key)
        const name = typeof tool.name === 'string' ? tool.name : 'tool'
        const args = tool.args ?? {}
        const cmd = typeof args.CommandLine === 'string' ? args.CommandLine : ''
        const pArg = args.Path || args.TargetFile || args.AbsolutePath || ''

        let kind = 'other'
        let eventTitle = name
        let detail = ''
        let filePath = null

        if (/browser|chromium|playwright/i.test(name) || /playwright|chromium|test:ui/i.test(cmd)) {
          kind = 'browser'
          eventTitle = 'Thao tác trình duyệt'
        } else if (/^(write|edit|replace|multi_replace)/i.test(name)) {
          kind = 'files'
          eventTitle = 'Sửa tệp'
          if (typeof pArg === 'string' && pArg) {
            filePath = pArg
            detail = shortFile(pArg)
            editedFiles.push({ path: pArg, at: row.created_at || lastEventAt })
          }
        } else if (/^(read|list|view|grep|find|search)_?/i.test(name)) {
          kind = 'files'
          eventTitle = 'Đọc hoặc tìm tệp'
          if (typeof pArg === 'string' && pArg) {
            filePath = pArg
            detail = shortFile(pArg)
          }
        } else if (name === 'run_command') {
          kind = 'command'
          eventTitle = 'Chạy lệnh'
          detail = cmd.replace(/\s+/g, ' ').slice(0, 96)
        }

        events.push({
          id: `antigravity:${item.id}:${key}`,
          provider: 'antigravity',
          sessionId: item.id,
          model,
          kind,
          title: eventTitle,
          detail,
          filePath,
          attribution: 'agent',
          at: row.created_at || lastEventAt,
        })
      }
    }
  }

  const lastRow = tailRows.at(-1)
  const ageMs = Date.now() - (Date.parse(lastEventAt) || mtimeMs)
  let status = 'last_seen'
  let statusText = 'Hoạt động gần nhất'
  if (lastRow?.type === 'PLANNER_RESPONSE' && lastRow.status === 'DONE' && !lastRow.tool_calls?.length) {
    status = 'idle'
    statusText = 'Đang rảnh · đã xong lượt'
  } else if (lastRow?.tool_calls?.length && ageMs < 120_000) {
    status = 'working'
    statusText = 'Đang thực thi công cụ'
  }

  return {
    sessionId: item.id,
    title: title || `Phiên Antigravity ${item.id.slice(0, 8)}`,
    brainDir: item.brainDir,
    filePath: item.logPath,
    cwd,
    model,
    status,
    statusText,
    lastEventAt,
    events: events.slice(-80).reverse(),
    editedFiles,
    summaryRow: [...tailRows].reverse().find(r => r.type === 'PLANNER_RESPONSE' && !r.tool_calls?.length && typeof r.content === 'string' && r.content.trim()),
  }
}

export async function listAntigravitySessions(config = {}) {
  const transcripts = await discoverTranscripts(config)
  const sessions = []
  for (const item of transcripts.slice(0, 15)) {
    const parsed = await readHeadAndTail(item.logPath, 1_500_000, 48_000)
    if (!parsed) continue
    const data = parseAntigravityTranscript(item, parsed)
    sessions.push({
      id: data.sessionId,
      provider: 'antigravity',
      title: data.title,
      cwd: data.cwd,
      model: data.model,
      status: data.status,
      lastEventAt: data.lastEventAt,
      filePath: item.logPath,
    })
  }
  return sessions
}

export async function testAntigravityConnection(config = {}) {
  const roots = getRoots(config)
  const existingRoots = []
  for (const r of roots) {
    const st = await stat(r).catch(() => null)
    if (st?.isDirectory()) existingRoots.push(r)
  }
  if (!existingRoots.length) {
    return {
      ok: false,
      provider: 'antigravity',
      root: roots[0],
      error: `Không tìm thấy thư mục brain Antigravity tại "${roots[0]}".`,
      hint: 'Mở Antigravity hoặc chỉ định đúng đường dẫn thư mục chứa các phiên UUID (.system_generated/logs/transcript.jsonl).',
    }
  }
  const sessions = await listAntigravitySessions(config)
  if (!sessions.length) {
    return {
      ok: false,
      provider: 'antigravity',
      root: existingRoots[0],
      error: 'Thư mục tồn tại nhưng chưa có transcript.jsonl nào.',
      hint: 'Thực hiện ít nhất một cuộc trò chuyện trong Antigravity để tạo nhật ký phiên.',
    }
  }
  const latest = sessions[0]
  return {
    ok: true,
    provider: 'antigravity',
    root: existingRoots[0],
    sessionCount: sessions.length,
    latestSessionId: latest.id,
    model: latest.model,
    lastEventAt: latest.lastEventAt,
    cwd: latest.cwd,
    message: `Kết nối thành công · Tìm thấy ${sessions.length} phiên gần đây.`,
  }
}

export async function readAntigravityState(config = {}, sessionId = null) {
  const transcripts = await discoverTranscripts(config)
  if (!transcripts.length) {
    return {
      ok: false,
      provider: 'antigravity',
      name: 'Antigravity',
      status: 'no_signal',
      statusText: 'Chưa có tín hiệu',
      model: null,
      cwd: null,
      sessionId: null,
      lastEventAt: null,
      events: [],
      editedFiles: [],
      artifacts: [],
      summary: null,
      error: `Chưa tìm thấy nhật ký hội thoại Antigravity trong ${getRoots(config)[0]}`,
    }
  }

  const chosenItem = sessionId ? transcripts.find(t => t.id === sessionId) : transcripts[0]
  if (!chosenItem) {
    return {
      ok: false,
      provider: 'antigravity',
      name: 'Antigravity',
      status: 'no_signal',
      statusText: 'Chưa có tín hiệu',
      model: null,
      cwd: null,
      sessionId,
      lastEventAt: null,
      events: [],
      editedFiles: [],
      artifacts: [],
      summary: null,
      error: `Không tìm thấy phiên Antigravity ${sessionId}`,
    }
  }

  const parsed = await readHeadAndTail(chosenItem.logPath, 1_500_000, 48_000)
  if (!parsed) {
    return {
      ok: false,
      provider: 'antigravity',
      name: 'Antigravity',
      status: 'no_signal',
      statusText: 'Chưa có tín hiệu',
      model: null,
      cwd: null,
      sessionId: chosenItem.id,
      lastEventAt: null,
      events: [],
      editedFiles: [],
      artifacts: [],
      summary: null,
      error: 'Không đọc được tệp transcript.jsonl.',
    }
  }

  const data = parseAntigravityTranscript(chosenItem, parsed)
  const artifacts = (
    await Promise.all(
      ARTIFACTS.map(async name => {
        const file = join(chosenItem.brainDir, name)
        const item = await lstat(file).catch(() => null)
        if (!item?.isFile() || item.size > 64_000) return null
        return { name, text: (await readFile(file, 'utf8')).slice(0, 12_000) }
      }),
    )
  ).filter(Boolean)

  return {
    ok: true,
    provider: 'antigravity',
    name: 'Antigravity',
    ...data,
    artifacts,
    summary: data.summaryRow?.content?.trim().slice(0, 1600) ?? null,
  }
}
