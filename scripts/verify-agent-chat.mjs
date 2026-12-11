import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createInterface } from 'node:readline'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAgentChat } from '../server/agent-chat.mjs'
import { createCrewDeckServer } from '../server/app-server.mjs'
import { listOpenCodeSessions, readOpenCodeState, testOpenCodeConnection } from '../server/connectors/opencode.mjs'

const calls = []
let turnCounter = 0

function fakeProcess(command, args) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill() {
      child.stdout.end()
      child.stderr.end()
      setImmediate(() => child.emit('close', 1))
    },
  })
  const write = value => child.stdout.write(JSON.stringify(value) + '\n')

  if (command === 'codex' && args[0] === 'exec') {
    calls.push({ command, args })
    const resumed = args.includes('resume') ? args[args.indexOf('resume') + 2] : null
    write({ type: 'thread.started', thread_id: resumed || 'codex-cli-fixture' })
    write({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: resumed ? `Codex CLI tiếp phiên ${resumed}` : 'Phản hồi Codex CLI' } })
    child.stdin.on('finish', () => {
      child.stdout.end()
      child.stderr.end()
      setImmediate(() => child.emit('close', 0))
    })
    return child
  }

  if (command === 'opencode') {
    calls.push({ command, args })
    const sIdx = args.indexOf('--session')
    const sid = sIdx >= 0 ? args[sIdx + 1] : 'oc-fixture'
    const attached = args.includes('--attach') ? args[args.indexOf('--attach') + 1] : ''
    setImmediate(() => {
      write({ type: 'step_start', sessionID: sid })
      write({ type: 'text', sessionID: sid, part: { type: 'text', text: attached ? `Phản hồi OpenCode App (${attached})` : `Phản hồi OpenCode CLI (${sid})` } })
      write({ type: 'step_finish', sessionID: sid })
      child.stdout.end()
      child.stderr.end()
      child.emit('close', 0)
    })
    return child
  }

  if (command === 'hermes') {
    calls.push({ command, args })
    const sIdx = args.indexOf('--session')
    const sid = sIdx >= 0 ? args[sIdx + 1] : 'hermes-cli-fixture'
    setImmediate(() => {
      write({ session_id: sid, reply: `Phản hồi Hermes CLI (${sid})` })
      child.stdout.end()
      child.stderr.end()
      child.emit('close', 0)
    })
    return child
  }

  createInterface({ input: child.stdin }).on('line', line => {
    const request = JSON.parse(line)
    calls.push({ command, args, request })
    if (command === 'codex') {
      if (request.method === 'initialize') write({ id: request.id, result: {} })
      if (request.method === 'thread/loaded/list') write({ id: request.id, result: { data: ['active-codex'] } })
      if (request.method === 'thread/read') write({ id: request.id, result: { thread: { status: { type: 'active' } } } })
      if (request.method === 'thread/turns/list') write({ id: request.id, result: { data: [{ id: 'external-turn', status: 'inProgress' }] } })
      if (request.method === 'thread/start' || request.method === 'thread/resume') {
        write({ id: request.id, result: { thread: { id: request.params.threadId || 'codex-fixture' } } })
      }
      if (request.method === 'turn/start') {
        const { threadId } = request.params
        const id = 'turn-' + ++turnCounter
        write({ id: request.id, result: { turn: { id } } })
        write({ method: 'item/agentMessage/delta', params: { threadId, turnId: id, itemId: 'response-' + id, delta: 'Phản hồi' } })
      }
      if (request.method === 'turn/steer') {
        const { threadId, expectedTurnId: turnId } = request.params
        write({ id: request.id, result: { turnId } })
        write({ method: 'item/completed', params: { threadId, turnId, item: { id: 'response-' + turnId, type: 'agentMessage', text: 'Đã đổi hướng theo chỉ dẫn.' } } })
      }
      if (request.method === 'turn/interrupt') {
        const { threadId, turnId } = request.params
        write({ id: request.id, result: {} })
        write({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'interrupted' } } })
      }
    } else if (command === 'claude') {
      const sIdx = args.indexOf('--resume')
      const sid = sIdx >= 0 ? args[sIdx + 1] : 'claude-fixture'
      write({ type: 'result', session_id: sid, result: `Phản hồi Claude (${sid})` })
    } else if (command === 'agy') {
      const sIdx = args.indexOf('--conversation')
      const cid = sIdx >= 0 ? args[sIdx + 1] : 'agy-fixture'
      write({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: `Phản hồi Antigravity (${cid})` } })
    }
  })
  child.stdin.on('finish', () => {
    child.stdout.end()
    child.stderr.end()
    setImmediate(() => child.emit('close', 0))
  })
  return child
}

const fetchCalls = []
const agentChat = createAgentChat({
  resolveCommand: async name => name,
  spawnChild: fakeProcess,
  env: {
    CREWDECK_HERMES_TOKEN: 'fixture-local-token',
    CREWDECK_OPENCODE_URL: 'http://127.0.0.1:4096',
    ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:41234',
    ANTIGRAVITY_CSRF_TOKEN: 'fixture-agy-csrf',
  },
  fetchLocal: async (url, options) => {
    fetchCalls.push({ url, options })
    if (String(url).includes('ConversationService/CreateConversation')) {
      return new Response(JSON.stringify({ conversation: { id: 'agy-app-conv-1', state: { summary: 'Đã tạo trong app Antigravity' } } }))
    }
    if (String(url).includes('ConversationService/GetConversation')) {
      return new Response(JSON.stringify({ conversation: { id: 'observed-agy-1' } }))
    }
    const headerSid = options?.headers?.['X-Hermes-Session-Id']
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Phản hồi Hermes' } }] }), {
      headers: { 'X-Hermes-Session-Id': headerSid && headerSid.startsWith('observed-') ? headerSid : 'hermes-fixture' },
    })
  },
})

async function wait(id, condition) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const session = agentChat.read(id)
    if (condition(session)) return session
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('Agent fixture did not reach the expected state')
}

const caps = await agentChat.capabilities()
assert.equal(caps.length, 5)
assert.equal(caps.find(c => c.id === 'claude-code').transports.find(t => t.id === 'app-server').supported, false)
assert.equal(caps.find(c => c.id === 'opencode').transports.every(t => t.available), true)

const open = (provider, extra = {}) => agentChat.open({ provider, repoId: 'repo-fixture', cwd: process.cwd(), mode: 'managed', ...extra })

// 1. Codex App Server (managed + observed) + Codex CLI (managed + observed)
const codex = await open('codex', { transport: 'app-server' })
await agentChat.send(codex.id, 'Kiểm tra thay đổi')
await wait(codex.id, session => session.canSteer && session.messages.at(-1)?.text === 'Phản hồi')
await agentChat.send(codex.id, 'Xem lại diff trước khi sửa')
await wait(codex.id, session => session.messages.some(message => message.text === 'Đã đổi hướng theo chỉ dẫn.'))
await agentChat.stop(codex.id)
await wait(codex.id, session => session.status === 'interrupted')

const observed = await open('codex', { transport: 'app-server', mode: 'observed', agentId: 'agent-existing', observedThreadId: 'active-codex' })
await agentChat.send(observed.id, 'Dừng sửa và kiểm lại diff')
await wait(observed.id, session => session.canStop)
assert.ok(calls.some(({ request }) => request?.method === 'turn/steer' && request.params.threadId === 'active-codex' && request.params.expectedTurnId === 'external-turn'))
await agentChat.stop(observed.id)
await wait(observed.id, session => session.status === 'interrupted')

const startsBeforeFailedAttach = calls.filter(({ request }) => request?.method === 'turn/start').length
await assert.rejects(open('codex', { transport: 'app-server', mode: 'observed', agentId: 'agent-other', observedThreadId: 'unconnected-thread' }), /đúng phiên/)
assert.equal(calls.filter(({ request }) => request?.method === 'turn/start').length, startsBeforeFailedAttach)

const codexCli = await open('codex', { transport: 'cli' })
await agentChat.send(codexCli.id, 'Chạy via CLI')
await wait(codexCli.id, s => s.status === 'completed' && s.messages.at(-1)?.text.includes('Codex CLI'))
const codexCliObs = await open('codex', { transport: 'cli', mode: 'observed', agentId: 'a1', observedThreadId: 'observed-codex-1' })
await agentChat.send(codexCliObs.id, 'Tiếp tục thread đang theo dõi')
await wait(codexCliObs.id, s => s.status === 'completed' && s.messages.at(-1)?.text.includes('observed-codex-1'))
assert.ok(calls.some(({ command, args }) => command === 'codex' && args[0] === 'exec' && args[1] === 'resume' && args.includes('observed-codex-1')))

// 2. Claude Code (CLI managed + observed; App Server honestly rejected)
await assert.rejects(open('claude-code', { transport: 'app-server' }), /Claude Desktop/)
const claudeCli = await open('claude-code', { transport: 'cli' })
await agentChat.send(claudeCli.id, 'Lượt đầu')
await wait(claudeCli.id, s => s.status === 'completed')
await agentChat.send(claudeCli.id, 'Lượt tiếp theo')
await wait(claudeCli.id, s => s.status === 'completed' && s.messages.length === 4)
assert.ok(calls.some(({ command, args }) => command === 'claude' && args.includes('--resume') && args.includes('claude-fixture')))
const claudeObs = await open('claude-code', { transport: 'cli', mode: 'observed', agentId: 'c-obs', observedThreadId: 'observed-claude-1' })
await agentChat.send(claudeObs.id, 'Nối phiên')
await wait(claudeObs.id, s => s.status === 'completed' && s.messages.at(-1)?.text.includes('observed-claude-1'))

// 3. Antigravity (App Server ConversationService + CLI managed & observed)
const agyApp = await open('antigravity', { transport: 'app-server' })
await agentChat.send(agyApp.id, 'Tạo phiên trên app')
await wait(agyApp.id, s => s.status === 'completed' && s.sessionId === 'agy-app-conv-1')
const agyAppObs = await open('antigravity', { transport: 'app-server', mode: 'observed', agentId: 'a-app-obs', observedThreadId: 'observed-agy-1' })
assert.equal(agyAppObs.sessionId, 'observed-agy-1')
const agyCli = await open('antigravity', { transport: 'cli' })
await agentChat.send(agyCli.id, 'Lượt đầu CLI')
await wait(agyCli.id, s => s.status === 'completed')
await agentChat.send(agyCli.id, 'Lượt 2 CLI')
await wait(agyCli.id, s => s.status === 'completed' && s.messages.length === 4)
assert.ok(calls.some(({ command, args }) => command === 'agy' && args.includes('--conversation') && args.includes('agy-fixture')))

// 4. OpenCode (App Server serve attach + CLI managed & observed)
const ocApp = await open('opencode', { transport: 'app-server' })
await agentChat.send(ocApp.id, 'Lượt qua server')
await wait(ocApp.id, s => s.status === 'completed' && s.messages.at(-1)?.text.includes('4096'))
const ocCliObs = await open('opencode', { transport: 'cli', mode: 'observed', agentId: 'oc-obs', observedThreadId: 'observed-oc-1' })
await agentChat.send(ocCliObs.id, 'Lượt nối CLI')
await wait(ocCliObs.id, s => s.status === 'completed' && s.messages.at(-1)?.text.includes('observed-oc-1'))
assert.ok(calls.some(({ command, args }) => command === 'opencode' && args.includes('--attach') && args.includes('http://127.0.0.1:4096')))
assert.ok(calls.some(({ command, args }) => command === 'opencode' && args.includes('--session') && args.includes('observed-oc-1')))

// 5. Hermes Agent (Gateway HTTP + CLI managed & observed)
const hermesGw = await open('hermes', { transport: 'app-server' })
await agentChat.send(hermesGw.id, 'Lượt đầu')
await wait(hermesGw.id, s => s.status === 'completed')
await agentChat.send(hermesGw.id, 'Lượt tiếp theo')
await wait(hermesGw.id, s => s.status === 'completed' && s.messages.length === 4)
assert.equal(fetchCalls.filter(c => String(c.url).includes('8642'))[1].options.headers['X-Hermes-Session-Id'], 'hermes-fixture')
const hermesCli = await open('hermes', { transport: 'cli', mode: 'observed', agentId: 'h-cli', observedThreadId: 'observed-hermes-1' })
await agentChat.send(hermesCli.id, 'Hermes CLI')
await wait(hermesCli.id, s => s.status === 'completed' && s.messages.at(-1)?.text.includes('observed-hermes-1'))

// 6. OpenCode SQLite connector verification on synthetic DB (plus read-only sanity check on machine)
const ocDir = await mkdtemp(fileURLToPath(new URL('../test-install/opencode-connector-', import.meta.url)))
const db = new DatabaseSync(join(ocDir, 'opencode.db'))
db.exec(`
  CREATE TABLE session (id TEXT PRIMARY KEY, slug TEXT, directory TEXT, title TEXT, model TEXT, time_updated INTEGER, time_archived INTEGER);
  CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
  CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
`)
const now = Date.now()
db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, NULL)').run('ses_oc_1', 'fast-owl', ocDir, 'Sửa UI', JSON.stringify({ id: 'gpt-5', providerID: 'openai' }), now)
db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)').run('msg_1', 'ses_oc_1', now, now, JSON.stringify({
  role: 'assistant', modelID: 'claude-sonnet-5', providerID: 'anthropic', path: { cwd: ocDir }, time: { created: now, completed: now }, finish: 'stop',
}))
db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)').run('prt_1', 'msg_1', 'ses_oc_1', now, now, JSON.stringify({
  type: 'tool', tool: 'edit', state: { input: { filePath: join(ocDir, 'demo.js') } },
}))
db.close()

const ocConn = await testOpenCodeConnection({ rootPath: ocDir })
assert.equal(ocConn.ok, true)
assert.equal(ocConn.latestSessionId, 'ses_oc_1')
const ocList = await listOpenCodeSessions({ rootPath: ocDir })
assert.equal(ocList[0].model, 'anthropic/claude-sonnet-5')
const ocState = await readOpenCodeState({ rootPath: ocDir }, 'ses_oc_1')
assert.equal(ocState.ok, true)
assert.equal(ocState.editedFiles.length, 1)

// Real machine read-only test (if opencode.db exists on machine)
const localOc = await testOpenCodeConnection({})
assert.equal(typeof localOc.ok, 'boolean')

// 7. HTTP origin & chat server verification
const dataDir = await mkdtemp(fileURLToPath(new URL('../test-install/chat-http-verification-', import.meta.url)))
const server = await createCrewDeckServer({ port: 0, dataDir, chatService: agentChat })
try {
  const repo = server.store.createTarget({ kind: 'repo', name: 'Repo kiểm thử', config: { repoPath: process.cwd() } })
  const payload = { provider: 'codex', transport: 'app-server', repoId: repo.id, mode: 'managed' }
  async function post(path, body, origin) {
    return fetch(server.url + path, {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    })
  }
  assert.equal((await post('/api/chat/open', payload)).status, 403)
  assert.equal((await post('/api/chat/open', payload, 'https://example.test')).status, 403)
  const opened = await post('/api/chat/open', payload, server.url)
  assert.equal(opened.status, 200)
  const { session } = await opened.json()
  assert.equal(session.transport, 'app-server')
  assert.equal((await post(`/api/chat/${session.id}/send`, { text: 'Thử giao tiếp nội bộ' }, server.url)).status, 200)
  await wait(session.id, state => state.canStop)
  assert.equal((await post(`/api/chat/${session.id}/stop`, {}, server.url)).status, 200)
  await wait(session.id, state => state.status === 'interrupted')

  const observedRepoPath = await mkdtemp(join(dataDir, 'observed-repo-'))
  const observedLogPath = await mkdtemp(join(dataDir, 'observed-log-'))
  const observedRepo = server.store.createTarget({ kind: 'repo', name: 'Kho mã theo dõi', config: { repoPath: observedRepoPath } })
  const observedAgent = server.store.createTarget({ kind: 'agent', provider: 'codex', name: 'Phiên đã chọn',
    config: { rootPath: observedLogPath }, boundRepoId: observedRepo.id })
  await writeFile(join(observedLogPath, 'rollout-exact-session.jsonl'), JSON.stringify({
    type: 'session_meta', timestamp: new Date().toISOString(), payload: { id: 'active-codex', cwd: observedRepoPath },
  }) + '\n')
  const exact = { provider: 'codex', transport: 'cli', mode: 'observed', repoId: observedRepo.id, observedSessionId: 'active-codex' }
  const found = await post('/api/chat/open', exact, server.url)
  assert.equal(found.status, 200)
  assert.equal((await found.json()).session.observedThreadId, 'active-codex')
  assert.equal((await post('/api/chat/open', { ...exact, repoId: repo.id }, server.url)).status, 409)
  assert.equal((await post('/api/chat/open', { ...exact, agentId: observedAgent.id, observedSessionId: 'replaced-codex' }, server.url)).status, 409)
  assert.equal((await post('/api/chat/open', { ...exact, agentId: observedAgent.id, observedSessionId: '' }, server.url)).status, 409)
} finally {
  await server.close()
}

const result = {
  codex: { appServerSteer: true, appServerInterrupt: true, exactObservedTurn: true, noSilentFallback: true, cliReplyAndResume: true },
  claudeCode: { appServerHonestUnsupported: true, cliReplyAndResume: true, observedResume: true },
  antigravity: { appServerConversationService: true, cliReplyAndConversationResume: true },
  opencode: { appServerServeAttach: true, cliReplyAndResume: true, sqliteConnector: true, localMachineDbChecked: localOc.ok },
  hermes: { gatewayHttpAndSessionHeader: true, cliReplyAndSessionResume: true },
  transportFixtures: true,
  sameOriginSendAndStop: true,
}
await writeFile(new URL('../renders/verify-agent-chat.json', import.meta.url), JSON.stringify(result, null, 2) + '\n')
console.log(JSON.stringify(result))
