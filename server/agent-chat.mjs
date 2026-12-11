import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, readdir, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, relative, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const textLimit = 24_000

const providers = [
  { id: 'codex', label: 'Codex', command: 'codex', appLabel: 'App Server', cliLabel: 'CLI' },
  { id: 'claude-code', label: 'Claude Code', command: 'claude', appLabel: 'App Server', cliLabel: 'CLI' },
  { id: 'antigravity', label: 'Antigravity', command: 'agy', appLabel: 'App Server', cliLabel: 'CLI' },
  { id: 'opencode', label: 'OpenCode', command: 'opencode', appLabel: 'App Server', cliLabel: 'CLI' },
  { id: 'hermes', label: 'Hermes Agent', command: 'hermes', appLabel: 'Gateway HTTP', cliLabel: 'CLI' },
]

function problem(message, status = 400) {
  return Object.assign(new Error(message), { status })
}

function append(chat, role, text) {
  const message = { id: randomUUID(), role, text: String(text).slice(0, textLimit) }
  chat.messages.push(message)
  if (chat.messages.length > 60) chat.messages.shift()
  return message
}

async function executable(name) {
  const override = process.env[`CREWDECK_${name.replace(/[^a-z0-9]/gi, '_').toUpperCase()}_BIN`]
  if (override && isAbsolute(override) && (await stat(override).catch(() => null))?.isFile()) return override
  if (process.platform !== 'win32') {
    for (const directory of (process.env.PATH || '').split(delimiter).filter(isAbsolute)) {
      const path = join(directory, name)
      if (await access(path, constants.X_OK).then(() => true, () => false)) return path
    }
    return null
  }
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const result = await exec(`${systemRoot}\\System32\\where.exe`, [`${name}.exe`], { windowsHide: true, cwd: systemRoot }).catch(() => null)
  const found = result?.stdout.split(/\r?\n/).map(path => path.trim()).find(path => path && isAbsolute(path))
  if (found) return found
  const home = homedir()
  const localApp = process.env.LOCALAPPDATA || join(home, 'AppData', 'Local')
  const fallbacks = [
    join(home, '.local', 'bin', `${name}.exe`),
    join(localApp, 'Programs', name, `${name}.exe`),
    join(localApp, 'Programs', 'antigravity', 'bin', `${name}.exe`),
    join(localApp, 'Programs', 'antigravity', 'resources', 'app', 'bin', `${name}.exe`),
  ]
  if (name === 'codex') {
    const progFiles = process.env.ProgramFiles || 'C:\\Program Files'
    const winApps = join(progFiles, 'WindowsApps')
    const codexApps = (await readdir(winApps).catch(() => []))
      .filter(dir => dir.startsWith('OpenAI.Codex_'))
      .sort()
      .reverse()
    for (const dir of codexApps) fallbacks.push(join(winApps, dir, 'app', 'resources', 'codex.exe'))
    const vsExts = join(home, '.vscode', 'extensions')
    const chatgptExts = (await readdir(vsExts).catch(() => []))
      .filter(dir => dir.startsWith('openai.chatgpt-'))
      .sort()
      .reverse()
    for (const dir of chatgptExts) fallbacks.push(join(vsExts, dir, 'bin', 'windows-x86_64', 'codex.exe'))
    fallbacks.push(
      join(home, '.codex', 'plugins', '.plugin-appserver', 'codex.exe'),
      join(home, '.codex', '.sandbox-bin', 'codex.exe'),
    )
  }
  for (const candidate of fallbacks) {
    const info = await stat(candidate).catch(() => null)
    if (info?.isFile()) return candidate
  }
  return null
}

function startProcess(command, args, cwd) {
  return spawn(command, args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
}

function input(child, value) {
  child.stdin.write(JSON.stringify(value) + '\n')
}

function readLines(child, onMessage) {
  child.stdin.on('error', () => {})
  child.stderr.resume()
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  lines.on('line', line => {
    let message
    try { message = JSON.parse(line) } catch { return }
    if (message && typeof message === 'object') onMessage(message)
  })
}

async function codexTurn(chat, text, command, spawnChild) {
  const external = Boolean(chat.observedThreadId && chat.mode === 'observed')
  const child = spawnChild(command, external ? ['app-server', 'proxy'] : ['app-server', '--listen', 'stdio://'], chat.cwd)
  chat.process = child
  let sequence = 0
  let finished = false
  let activeTurn = null
  let startingTurn = false
  const pending = new Map()
  const responses = new Map()
  let finishTurn
  let failTurn
  const completion = new Promise((resolve, reject) => { finishTurn = resolve; failTurn = reject })
  completion.catch(() => {})

  function rpc(method, params) {
    if (finished) return Promise.reject(problem('Mất kết nối Codex.', 409))
    return new Promise((resolve, reject) => {
      const id = ++sequence
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(problem('Codex chưa phản hồi yêu cầu.', 504))
      }, 15000)
      pending.set(id, { resolve, reject, timer })
      input(child, { id, method, params })
    })
  }

  function disconnect() {
    finished = true
    const error = problem(external ? 'Phiên đang theo dõi chưa có kênh điều khiển Codex.' : 'Mất kết nối App Server của Codex.', 409)
    for (const request of pending.values()) {
      clearTimeout(request.timer)
      request.reject(error)
    }
    pending.clear()
    failTurn(error)
  }
  child.once('error', disconnect)
  child.once('exit', disconnect)
  readLines(child, event => {
    if (event.method && event.id != null) {
      if (external) {
        chat.notice = 'Mở Codex để xử lý yêu cầu quyền trong phiên gốc.'
        return
      }
      const approval = ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(event.method)
      if (approval) chat.notice = 'Codex yêu cầu duyệt quyền bổ sung. CrewDeck giữ quyền truy cập hiện tại của thư mục làm việc.'
      const reply = approval ? { result: { decision: 'decline' } } : { error: { code: -32601, message: 'CrewDeck has no handler for this request' } }
      input(child, { id: event.id, ...reply })
      return
    }
    if (pending.has(event.id)) {
      const request = pending.get(event.id)
      pending.delete(event.id)
      clearTimeout(request.timer)
      if (event.error) request.reject(problem('Codex từ chối yêu cầu cho phiên này.', 409))
      else request.resolve(event.result)
      return
    }
    const params = event.params || {}
    if (!chat.sessionId || params.threadId !== chat.sessionId) return
    if (event.method === 'turn/started') activeTurn = params.turn.id
    const turnId = params.turnId || params.turn?.id
    if (!activeTurn && startingTurn && turnId) activeTurn = turnId
    if (!activeTurn || turnId !== activeTurn) return
    if (event.method === 'item/agentMessage/delta' || (event.method === 'item/completed' && params.item?.type === 'agentMessage')) {
      const id = params.itemId || params.item.id
      if (!responses.has(id)) responses.set(id, append(chat, 'agent', ''))
      const message = responses.get(id)
      message.text = String(params.item?.text ?? message.text + (params.delta || '')).slice(0, textLimit)
    }
    if (event.method === 'turn/completed') finishTurn(params.turn.status)
  })

  try {
    await rpc('initialize', { clientInfo: { name: 'crewdeck', title: 'CrewDeck', version: '0.1.0' } })
    input(child, { method: 'initialized' })
    if (external) {
      const loaded = await rpc('thread/loaded/list', {})
      if (!loaded?.data?.includes(chat.observedThreadId)) throw problem('Codex chưa mở quyền điều khiển cho đúng phiên đang theo dõi.', 409)
      chat.sessionId = chat.observedThreadId
      if (text == null) return 'connected'
      const state = await rpc('thread/read', { threadId: chat.sessionId, includeTurns: false })
      if (state.thread.status?.type === 'active') {
        const turns = await rpc('thread/turns/list', { threadId: chat.sessionId, limit: 1 })
        activeTurn = turns?.data?.[0]?.id
        if (!activeTurn || turns.data[0].status !== 'inProgress') throw problem('Không xác nhận được lượt Codex đang chạy.', 409)
      }
      await rpc('thread/resume', { threadId: chat.sessionId, excludeTurns: true })
    } else if (chat.sessionId) {
      await rpc('thread/resume', { threadId: chat.sessionId, cwd: chat.cwd, excludeTurns: true })
    } else {
      const result = await rpc('thread/start', { cwd: chat.cwd, sandbox: 'workspace-write', approvalPolicy: 'on-request' })
      chat.sessionId = result.thread.id
    }
    const message = value => [{ type: 'text', text: value }]
    if (activeTurn) {
      await rpc('turn/steer', { threadId: chat.sessionId, expectedTurnId: activeTurn, input: message(text) })
    } else {
      startingTurn = true
      const result = await rpc('turn/start', { threadId: chat.sessionId, input: message(text) })
      if (activeTurn && activeTurn !== result.turn.id) throw problem('Codex trả về một lượt khác.', 409)
      activeTurn = result.turn.id
      startingTurn = false
    }
    chat.steer = value => rpc('turn/steer', { threadId: chat.sessionId, expectedTurnId: activeTurn, input: message(value) })
    chat.stop = () => rpc('turn/interrupt', { threadId: chat.sessionId, turnId: activeTurn })
    const final = await completion
    if (final === 'failed') throw problem('Lượt Codex gặp lỗi. Kiểm tra đăng nhập và quyền của Codex.', 409)
    return final
  } finally {
    chat.steer = null
    chat.stop = null
    child.stdin.end()
  }
}

async function codexCliTurn(chat, text, command, spawnChild) {
  const args = chat.sessionId
    ? ['exec', 'resume', '--json', chat.sessionId, '-']
    : ['exec', '--json', '--sandbox', 'workspace-write', '-']
  const child = spawnChild(command, args, chat.cwd)
  chat.process = child
  let stopped = false
  chat.stop = () => {
    stopped = true
    child.kill?.()
  }
  return await new Promise((resolve, reject) => {
    let reply = ''
    let wrongSession = false
    const failed = () => reject(problem(stopped ? 'Đã dừng lượt Codex CLI.' : 'Phiên Codex CLI kết thúc mà chưa trả lời. Kiểm tra CLI và đăng nhập.', 409))
    child.once('error', failed)
    child.once('close', code => {
      chat.stop = null
      if (stopped) { resolve('interrupted'); return }
      if (!wrongSession && reply && code === 0) {
        append(chat, 'agent', reply)
        resolve('completed')
      } else if (!wrongSession) {
        failed()
      }
    })
    readLines(child, event => {
      const id = event.thread_id || event.session_id || event.thread?.id
      if (id) {
        if (chat.sessionId && chat.sessionId !== id) {
          wrongSession = true
          reject(problem('CLI trả về một phiên khác với phiên đã chọn.', 409))
          return
        }
        chat.sessionId = id
      }
      if (event.type === 'item.completed' && event.item?.type === 'agent_message' && typeof event.item.text === 'string') {
        reply = event.item.text
      } else if (typeof event.last_agent_message === 'string') {
        reply = event.last_agent_message
      }
    })
    child.stdin.end(String(text) + '\n')
  }).finally(() => { chat.stop = null })
}

async function streamCliTurn(chat, text, command, spawnChild) {
  const claude = chat.provider === 'claude-code'
  const args = claude
    ? ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'default']
    : ['--input-format', 'stream-json', '--output-format', 'stream-json', '--sandbox', '--disable-slash-commands']
  if (chat.sessionId) args.push(claude ? '--resume' : '--conversation', chat.sessionId)
  const child = spawnChild(command, args, chat.cwd)
  chat.process = child
  let stopped = false
  chat.stop = () => {
    stopped = true
    child.kill?.()
  }
  return await new Promise((resolve, reject) => {
    let result = false
    const failed = () => reject(problem(`Phiên ${claude ? 'Claude Code' : 'Antigravity'} kết thúc mà chưa trả lời. Kiểm tra CLI và đăng nhập.`, 409))
    child.once('error', failed)
    child.once('close', code => {
      chat.stop = null
      if (stopped) { resolve('interrupted'); return }
      if (result && code === 0) resolve('completed')
      else failed()
    })
    readLines(child, event => {
      const response = claude && event.type === 'result' ? event : !claude && event.event === 'result' ? event.result : null
      if (!response || result) return
      result = true
      if (response.is_error || response.status === 'ERROR') { failed(); return }
      const id = claude ? response.session_id : response.conversation_id
      if (!id || (chat.sessionId && chat.sessionId !== id)) {
        reject(problem('CLI trả về một phiên khác với phiên đã chọn.', 409))
        return
      }
      chat.sessionId = id
      append(chat, 'agent', claude ? response.result : response.response)
    })
    const payload = claude
      ? { type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null }
      : { event: 'user', message: { content: text } }
    child.stdin.end(JSON.stringify(payload) + '\n')
  }).finally(() => { chat.stop = null })
}

async function opencodeTurn(chat, text, command, spawnChild, attachUrl = null) {
  const args = ['run', '--format', 'json']
  if (attachUrl) args.push('--attach', attachUrl)
  if (chat.sessionId) args.push('--session', chat.sessionId)
  args.push(text)
  const child = spawnChild(command, args, chat.cwd)
  chat.process = child
  let stopped = false
  chat.stop = () => {
    stopped = true
    child.kill?.()
  }
  return await new Promise((resolve, reject) => {
    let reply = ''
    let wrongSession = false
    const failed = () => reject(problem('Phiên OpenCode kết thúc mà chưa trả lời. Kiểm tra CLI và đăng nhập.', 409))
    child.once('error', failed)
    child.once('close', code => {
      chat.stop = null
      if (stopped) { resolve('interrupted'); return }
      if (!wrongSession && reply && code === 0) {
        append(chat, 'agent', reply)
        resolve('completed')
      } else if (!wrongSession) {
        failed()
      }
    })
    readLines(child, event => {
      const id = event.sessionID || event.session_id || event.part?.sessionID
      if (id) {
        if (chat.sessionId && chat.sessionId !== id) {
          wrongSession = true
          reject(problem('OpenCode trả về một phiên khác với phiên đã chọn.', 409))
          return
        }
        chat.sessionId = id
      }
      const chunk = event.part?.type === 'text' ? event.part.text
        : event.type === 'text' ? (event.part?.text ?? event.text)
          : typeof event.response === 'string' ? event.response
            : null
      if (typeof chunk === 'string' && chunk) reply = event.part?.text && reply ? reply + chunk : chunk
    })
    child.stdin.end()
  }).finally(() => { chat.stop = null })
}

async function antigravityAppTurn(chat, text, service, fetchLocal) {
  if (!service.address || !service.csrf) {
    throw problem('Cần chạy bên trong phiên Antigravity có ANTIGRAVITY_LS_ADDRESS và ANTIGRAVITY_CSRF_TOKEN.', 409)
  }
  const headers = {
    'Content-Type': 'application/json',
    'Connect-Protocol-Version': '1',
    'x-antigravity-csrf-token': service.csrf,
  }
  if (text == null) {
    const res = await fetchLocal(`${service.address}/product.v1.ConversationService/GetConversation`, {
      method: 'POST', headers, body: JSON.stringify({ conversationId: chat.observedThreadId }), redirect: 'error',
    })
    if (!res.ok) throw problem(`Không kết nối được đúng phiên Antigravity (${res.status}).`, 409)
    const data = await res.json().catch(() => ({}))
    const convId = data.conversation?.id || data.id
    if (convId && convId !== chat.observedThreadId) throw problem('Antigravity trả về một phiên khác với phiên đã chọn.', 409)
    chat.sessionId = chat.observedThreadId
    chat.notice = 'Đã gắn phiên Antigravity (ConversationService). Chọn kênh CLI (agy) nếu cần gửi tin nhắn nối tiếp.'
    return 'connected'
  }
  if (chat.sessionId) {
    throw problem('App Antigravity (ConversationService) chỉ hỗ trợ tạo phiên mới và đọc trạng thái. Hãy chuyển sang kênh CLI (agy) để gửi tiếp vào đúng phiên.', 409)
  }
  const res = await fetchLocal(`${service.address}/product.v1.ConversationService/CreateConversation`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ title: 'CrewDeck', prompt: [{ text }] }),
    redirect: 'error',
  })
  if (!res.ok) throw problem(`ConversationService trả về HTTP ${res.status}.`, 409)
  const data = await res.json()
  const conv = data.conversation || data
  if (!conv?.id) throw problem('Antigravity không trả về mã phiên.', 409)
  chat.sessionId = conv.id
  chat.notice = 'Đã mở cuộc trò chuyện mới trong app Antigravity.'
  append(chat, 'agent', conv.state?.summary || `Đã gửi chỉ dẫn tới phiên Antigravity (${conv.id}). Theo dõi chi tiết trong cửa sổ Antigravity.`)
  return 'completed'
}

async function hermesTurn(chat, text, gateway, fetchLocal) {
  const response = await fetchLocal(`${gateway.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gateway.token}`, 'X-Hermes-Session-Id': chat.sessionId || chat.id },
    body: JSON.stringify({ model: 'hermes-agent', messages: [{ role: 'user', content: text }] }),
    redirect: 'error',
  })
  if (!response.ok) throw problem(`Hermes Gateway trả về HTTP ${response.status}. Kiểm tra kết nối và quyền truy cập cổng kết nối.`, 409)
  const data = await response.json()
  const reply = data.choices?.[0]?.message?.content
  if (typeof reply !== 'string') throw problem('Hermes chưa trả về nội dung trò chuyện.', 409)
  const returnedId = response.headers.get('x-hermes-session-id')
  if (chat.sessionId && returnedId && returnedId !== chat.sessionId) {
    throw problem('Hermes trả về một phiên khác với phiên đã chọn.', 409)
  }
  chat.sessionId = returnedId || chat.sessionId || chat.id
  append(chat, 'agent', reply)
  return 'completed'
}

async function hermesCliTurn(chat, text, command, spawnChild) {
  const args = ['chat', '--json']
  if (chat.sessionId) args.push('--session', chat.sessionId)
  args.push(text)
  const child = spawnChild(command, args, chat.cwd)
  chat.process = child
  let stopped = false
  chat.stop = () => {
    stopped = true
    child.kill?.()
  }
  return await new Promise((resolve, reject) => {
    let reply = ''
    let wrongSession = false
    const failed = () => reject(problem('Phiên Hermes CLI kết thúc mà chưa trả lời. Kiểm tra hermes CLI.', 409))
    child.once('error', failed)
    child.once('close', code => {
      chat.stop = null
      if (stopped) { resolve('interrupted'); return }
      if (!wrongSession && reply && code === 0) {
        append(chat, 'agent', reply)
        resolve('completed')
      } else if (!wrongSession) {
        failed()
      }
    })
    readLines(child, event => {
      const id = event.session_id || event.sessionId
      if (id) {
        if (chat.sessionId && chat.sessionId !== id) {
          wrongSession = true
          reject(problem('Hermes CLI trả về một phiên khác với phiên đã chọn.', 409))
          return
        }
        chat.sessionId = id
      }
      const textChunk = event.reply || event.response || event.content || event.result
      if (typeof textChunk === 'string' && textChunk) reply = textChunk
    })
    child.stdin.end()
  }).finally(() => { chat.stop = null })
}

export function createAgentChat({ resolveCommand = executable, spawnChild = startProcess, fetchLocal = fetch, env = process.env } = {}) {
  const chats = new Map()
  const commandCache = new Map()

  function runtimeConfig() {
    const hermesPort = Number(env.CREWDECK_HERMES_PORT || 8642)
    const hermesToken = env.CREWDECK_HERMES_TOKEN || ''
    const opencodeRaw = env.CREWDECK_OPENCODE_URL || (env.CREWDECK_OPENCODE_PORT ? `http://127.0.0.1:${env.CREWDECK_OPENCODE_PORT}` : '')
    const lsRaw = env.ANTIGRAVITY_LS_ADDRESS || ''
    const lsAddress = lsRaw ? (/^https?:\/\//i.test(lsRaw) ? lsRaw : `http://${lsRaw}`) : ''
    return {
      hermes: {
        url: `http://127.0.0.1:${hermesPort}`,
        token: hermesToken,
        configured: Boolean(hermesToken) && Number.isInteger(hermesPort) && hermesPort > 0 && hermesPort <= 65535,
      },
      opencodeServerUrl: opencodeRaw || null,
      antigravityService: {
        address: lsAddress,
        csrf: env.ANTIGRAVITY_CSRF_TOKEN || '',
        configured: Boolean(lsAddress && env.ANTIGRAVITY_CSRF_TOKEN),
      },
    }
  }

  async function commandFor(provider) {
    const cached = commandCache.get(provider.id)
    if (cached && Date.now() < cached.expires) return cached.command
    const command = await resolveCommand(provider.command)
    commandCache.set(provider.id, { command, expires: Date.now() + 60000 })
    return command
  }

  async function providerCapabilities(provider) {
    const cfg = runtimeConfig()
    const command = await commandFor(provider)
    let transports = []
    if (provider.id === 'codex') {
      transports = [
        { id: 'app-server', label: 'App Server', supported: true, available: Boolean(command), supportsObserved: true, supportsSteer: true, supportsStop: true, requirement: 'Cần cài codex và đăng nhập để chạy `codex app-server`.' },
        { id: 'cli', label: 'CLI', supported: true, available: Boolean(command), supportsObserved: true, supportsSteer: false, supportsStop: true, requirement: 'Cần cài codex và đăng nhập để chạy `codex exec`.' },
      ]
    } else if (provider.id === 'claude-code') {
      transports = [
        { id: 'app-server', label: 'App Server', supported: false, available: false, supportsObserved: false, supportsSteer: false, supportsStop: false, requirement: 'Claude Desktop chưa có App Server / RPC cục bộ chính thức. Dùng kênh CLI.' },
        { id: 'cli', label: 'CLI', supported: true, available: Boolean(command), supportsObserved: true, supportsSteer: false, supportsStop: true, requirement: 'Cần cài claude và đăng nhập trong CLI.' },
      ]
    } else if (provider.id === 'antigravity') {
      transports = [
        { id: 'app-server', label: 'App Server', supported: true, available: cfg.antigravityService.configured, supportsObserved: true, supportsSteer: false, supportsStop: false, requirement: 'Cần chạy trong môi trường Antigravity có ANTIGRAVITY_LS_ADDRESS và ANTIGRAVITY_CSRF_TOKEN (tạo/xem phiên ConversationService).' },
        { id: 'cli', label: 'CLI', supported: true, available: Boolean(command), supportsObserved: true, supportsSteer: false, supportsStop: true, requirement: 'Cần cài agy và đăng nhập trong CLI.' },
      ]
    } else if (provider.id === 'opencode') {
      transports = [
        { id: 'app-server', label: 'App Server', supported: true, available: Boolean(command && cfg.opencodeServerUrl), supportsObserved: true, supportsSteer: false, supportsStop: true, requirement: 'Cần cài opencode, chạy `opencode serve` và đặt CREWDECK_OPENCODE_URL hoặc CREWDECK_OPENCODE_PORT.' },
        { id: 'cli', label: 'CLI', supported: true, available: Boolean(command), supportsObserved: true, supportsSteer: false, supportsStop: true, requirement: 'Cần cài opencode và chọn nhà cung cấp và mô hình.' },
      ]
    } else if (provider.id === 'hermes') {
      transports = [
        { id: 'app-server', label: 'Gateway HTTP', supported: true, available: cfg.hermes.configured, supportsObserved: true, supportsSteer: false, supportsStop: false, requirement: 'Cần Hermes Gateway cục bộ và CREWDECK_HERMES_TOKEN.' },
        { id: 'cli', label: 'CLI', supported: true, available: Boolean(command), supportsObserved: true, supportsSteer: false, supportsStop: true, requirement: 'Cần cài hermes CLI trên máy.' },
      ]
    }
    const preferred = transports.find(t => t.available) || transports.find(t => t.supported) || transports[0]
    return {
      id: provider.id,
      label: provider.label,
      available: transports.some(t => t.available),
      requirement: preferred.requirement,
      transports,
    }
  }

  function snapshot(chat) {
    const { id, provider, transport, transportLabel, repoId, agentId, sessionId, observedThreadId, mode, status, notice, error, messages } = chat
    return { id, provider, transport, transportLabel, repoId, agentId, sessionId, observedThreadId, mode, status, notice, error, messages,
      canSteer: Boolean(chat.steer), canStop: Boolean(chat.stop) }
  }

  function get(id) {
    const chat = chats.get(id)
    if (!chat) throw problem('Phiên trò chuyện đã đóng.', 404)
    return chat
  }

  return {
    async capabilities() {
      return await Promise.all(providers.map(providerCapabilities))
    },
    async open({ provider, transport = null, repoId, agentId, cwd, observedThreadId, mode = 'managed' }) {
      const adapter = providers.find(item => item.id === provider)
      if (!adapter) throw problem('Nguồn trợ lý không hợp lệ.')
      const protectedPath = process.platform === 'win32' ? relative('D:\\khang-qlcsvc', cwd) : '..'
      if (!protectedPath || (!isAbsolute(protectedPath) && protectedPath !== '..' && !protectedPath.startsWith(`..${sep}`))) {
        throw problem('Kho mã này chỉ dùng để theo dõi.', 403)
      }
      if (!(await stat(cwd).catch(() => null))?.isDirectory()) throw problem('Không tìm thấy thư mục của kho mã.', 404)
      const cap = await providerCapabilities(adapter)
      const chosenTransport = transport
        ? cap.transports.find(item => item.id === transport)
        : (cap.transports.find(item => item.available) || cap.transports[0])
      if (!chosenTransport || !chosenTransport.supported || !chosenTransport.available) {
        throw problem(chosenTransport?.requirement || 'Kênh trò chuyện chưa sẵn sàng.', 409)
      }
      if (mode === 'observed' && (!observedThreadId || !chosenTransport.supportsObserved)) {
        throw problem('Phiên đang theo dõi chưa có mã phiên hoặc kênh này không hỗ trợ nối tiếp.', 409)
      }
      const existing = [...chats.values()].find(chat => chat.provider === provider && chat.transport === chosenTransport.id
        && chat.repoId === repoId && chat.agentId === agentId && chat.cwd === cwd && chat.mode === mode
        && (mode !== 'observed' || observedThreadId === chat.observedThreadId))
      if (existing) return snapshot(existing)
      const command = await commandFor(adapter)
      if (chats.size >= 24) {
        const idle = [...chats.values()].find(chat => chat.status !== 'running')
        if (!idle) throw problem('Các phiên trò chuyện đều đang xử lý.', 409)
        chats.delete(idle.id)
      }
      const initialSessionId = mode === 'observed' && !(provider === 'codex' && chosenTransport.id === 'app-server') ? observedThreadId : null
      const chat = {
        id: randomUUID(),
        provider,
        transport: chosenTransport.id,
        transportLabel: chosenTransport.label,
        repoId,
        agentId,
        cwd,
        observedThreadId,
        mode,
        command,
        sessionId: initialSessionId,
        status: 'idle',
        messages: [],
      }
      const cfg = runtimeConfig()
      if (mode === 'observed' && provider === 'codex' && chosenTransport.id === 'app-server') {
        await codexTurn(chat, null, command, spawnChild)
        chat.process = null
      } else if (mode === 'observed' && provider === 'antigravity' && chosenTransport.id === 'app-server') {
        await antigravityAppTurn(chat, null, cfg.antigravityService, fetchLocal)
      }
      chats.set(chat.id, chat)
      return snapshot(chat)
    },
    read(id) { return snapshot(get(id)) },
    async send(id, text) {
      const chat = get(id)
      const message = typeof text === 'string' ? text.trim() : ''
      if (!message || message.length > 8000) throw problem('Nhập tin nhắn từ 1 đến 8.000 ký tự.')
      if (chat.status === 'running') {
        if (!chat.steer) throw problem('Chờ lượt hiện tại kết thúc trước khi gửi thêm.', 409)
        await chat.steer(message)
        append(chat, 'user', message)
        return snapshot(chat)
      }
      chat.status = 'running'
      chat.error = ''
      chat.notice = ''
      append(chat, 'user', message)
      const cfg = runtimeConfig()
      let operation
      if (chat.provider === 'codex') {
        operation = chat.transport === 'cli'
          ? codexCliTurn(chat, message, chat.command, spawnChild)
          : codexTurn(chat, message, chat.command, spawnChild)
      } else if (chat.provider === 'hermes') {
        operation = chat.transport === 'cli'
          ? hermesCliTurn(chat, message, chat.command, spawnChild)
          : hermesTurn(chat, message, cfg.hermes, fetchLocal)
      } else if (chat.provider === 'opencode') {
        operation = opencodeTurn(chat, message, chat.command, spawnChild, chat.transport === 'app-server' ? cfg.opencodeServerUrl : null)
      } else if (chat.provider === 'antigravity' && chat.transport === 'app-server') {
        operation = antigravityAppTurn(chat, message, cfg.antigravityService, fetchLocal)
      } else {
        operation = streamCliTurn(chat, message, chat.command, spawnChild)
      }
      void operation.then(status => { chat.status = status })
        .catch(err => { chat.status = 'failed'; chat.error = err.message })
        .finally(() => { chat.process = null })
      return snapshot(chat)
    },
    async stop(id) {
      const chat = get(id)
      if (chat.status !== 'running' || !chat.stop) throw problem('Phiên này chưa có lượt có thể dừng.', 409)
      await chat.stop()
      return snapshot(chat)
    },
    close() {
      for (const chat of chats.values()) {
        chat.process?.stdin?.end?.()
        chat.process?.kill?.()
      }
    },
  }
}
