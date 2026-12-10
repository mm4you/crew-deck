import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { delimiter, isAbsolute, join, relative, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const providers = [
  { id: 'codex', label: 'Codex', command: 'codex' },
  { id: 'claude-code', label: 'Claude Code', command: 'claude' },
  { id: 'antigravity', label: 'Antigravity', command: 'agy' },
  { id: 'hermes', label: 'Hermes Agent' },
]
const textLimit = 24_000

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
  if (process.platform !== 'win32') {
    for (const directory of (process.env.PATH || '').split(delimiter).filter(isAbsolute)) {
      const path = join(directory, name)
      if (await access(path, constants.X_OK).then(() => true, () => false)) return path
    }
    return null
  }
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const result = await exec(`${systemRoot}\\System32\\where.exe`, [`${name}.exe`], { windowsHide: true, cwd: systemRoot }).catch(() => null)
  return result?.stdout.split(/\r?\n/).map(path => path.trim()).find(path => path && isAbsolute(path)) || null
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
      if (approval) chat.notice = 'Codex yêu cầu duyệt quyền bổ sung. CrewDeck giữ các quyền của workspace hiện tại.'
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

async function streamCliTurn(chat, text, command, spawnChild) {
  const claude = chat.provider === 'claude-code'
  const args = claude
    ? ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'default']
    : ['--input-format', 'stream-json', '--output-format', 'stream-json', '--sandbox', '--disable-slash-commands']
  if (chat.sessionId) args.push(claude ? '--resume' : '--conversation', chat.sessionId)
  const child = spawnChild(command, args, chat.cwd)
  chat.process = child
  return await new Promise((resolve, reject) => {
    let result = false
    const failed = () => reject(problem(`Phiên ${claude ? 'Claude Code' : 'Antigravity'} kết thúc mà chưa trả lời. Kiểm tra CLI và đăng nhập.`, 409))
    child.once('error', failed)
    child.once('close', code => {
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
  })
}

async function hermesTurn(chat, text, gateway, fetchLocal) {
  const response = await fetchLocal(`${gateway.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gateway.token}`, 'X-Hermes-Session-Id': chat.sessionId || chat.id },
    body: JSON.stringify({ model: 'hermes-agent', messages: [{ role: 'user', content: text }] }),
    redirect: 'error',
  })
  if (!response.ok) throw problem(`Hermes Gateway trả về HTTP ${response.status}. Kiểm tra kết nối và quyền của gateway.`, 409)
  const data = await response.json()
  const reply = data.choices?.[0]?.message?.content
  if (typeof reply !== 'string') throw problem('Hermes chưa trả về nội dung trò chuyện.', 409)
  chat.sessionId = response.headers.get('x-hermes-session-id') || chat.id
  append(chat, 'agent', reply)
  return 'completed'
}

export function createAgentChat({ resolveCommand = executable, spawnChild = startProcess, fetchLocal = fetch } = {}) {
  const chats = new Map()
  const commandCache = new Map()
  const port = Number(process.env.CREWDECK_HERMES_PORT || 8642)
  const gateway = { url: `http://127.0.0.1:${port}`, token: process.env.CREWDECK_HERMES_TOKEN }
  const hermesConfigured = Boolean(gateway.token) && Number.isInteger(port) && port > 0 && port <= 65535

  async function commandFor(provider) {
    const cached = commandCache.get(provider.id)
    if (cached && Date.now() < cached.expires) return cached.command
    const command = await resolveCommand(provider.command)
    commandCache.set(provider.id, { command, expires: Date.now() + 60000 })
    return command
  }

  function snapshot(chat) {
    const { id, provider, repoId, agentId, sessionId, observedThreadId, mode, status, notice, error, messages } = chat
    return { id, provider, repoId, agentId, sessionId, observedThreadId, mode, status, notice, error, messages,
      canSteer: Boolean(chat.steer), canStop: Boolean(chat.stop) }
  }

  function get(id) {
    const chat = chats.get(id)
    if (!chat) throw problem('Phiên trò chuyện đã đóng.', 404)
    return chat
  }

  return {
    async capabilities() {
      return await Promise.all(providers.map(async ({ id, label, command }) => ({
        id, label, available: command ? Boolean(await commandFor({ id, command })) : hermesConfigured,
        requirement: command ? `Cần cài ${command} và đăng nhập trong CLI.` : 'Cần Hermes Gateway cục bộ và CREWDECK_HERMES_TOKEN.',
      })))
    },
    async open({ provider, repoId, agentId, cwd, observedThreadId, mode }) {
      const adapter = providers.find(item => item.id === provider)
      if (!adapter || (mode === 'observed' && (provider !== 'codex' || !observedThreadId))) throw problem('Phiên này chưa có kênh điều khiển.')
      const protectedPath = process.platform === 'win32' ? relative('D:\\khang-qlcsvc', cwd) : '..'
      if (!protectedPath || (!isAbsolute(protectedPath) && protectedPath !== '..' && !protectedPath.startsWith(`..${sep}`))) {
        throw problem('Repo này chỉ dùng để theo dõi.', 403)
      }
      if (!(await stat(cwd).catch(() => null))?.isDirectory()) throw problem('Không tìm thấy thư mục của repo.', 404)
      const existing = [...chats.values()].find(chat => chat.provider === provider && chat.repoId === repoId && chat.agentId === agentId
        && chat.cwd === cwd && chat.mode === mode && (mode !== 'observed' || observedThreadId === chat.observedThreadId))
      if (existing) return snapshot(existing)
      const command = adapter.command ? await commandFor(adapter) : null
      if (adapter.command ? !command : !hermesConfigured) throw problem('Kênh trò chuyện chưa kết nối.', 409)
      if (chats.size >= 24) {
        const idle = [...chats.values()].find(chat => chat.status !== 'running')
        if (!idle) throw problem('Các phiên trò chuyện đều đang xử lý.', 409)
        chats.delete(idle.id)
      }
      const chat = { id: randomUUID(), provider, repoId, agentId, cwd, observedThreadId, mode, command, status: 'idle', messages: [] }
      if (mode === 'observed') {
        await codexTurn(chat, null, command, spawnChild)
        chat.process = null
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
      const operation = chat.provider === 'codex' ? codexTurn(chat, message, chat.command, spawnChild)
        : chat.provider === 'hermes' ? hermesTurn(chat, message, gateway, fetchLocal)
          : streamCliTurn(chat, message, chat.command, spawnChild)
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
      for (const chat of chats.values()) chat.process?.stdin.end()
    },
  }
}
