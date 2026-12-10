import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createInterface } from 'node:readline'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createAgentChat } from '../server/agent-chat.mjs'
import { createCrewDeckServer } from '../server/app-server.mjs'

const calls = []
let turnCounter = 0
function fakeProcess(command, args) {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() })
  const write = value => child.stdout.write(JSON.stringify(value) + '\n')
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
      write({ type: 'result', session_id: 'claude-fixture', result: 'Phản hồi Claude' })
    } else if (command === 'agy') {
      write({ event: 'result', result: { conversation_id: 'agy-fixture', status: 'SUCCESS', response: 'Phản hồi Antigravity' } })
    }
  })
  child.stdin.on('finish', () => {
    child.stdout.end()
    child.stderr.end()
    setImmediate(() => child.emit('close', 0))
  })
  return child
}

process.env.CREWDECK_HERMES_TOKEN = 'fixture-local-token'
const gatewayCalls = []
const agentChat = createAgentChat({
  resolveCommand: async name => name,
  spawnChild: fakeProcess,
  fetchLocal: async (url, options) => {
    gatewayCalls.push({ url, options })
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Phản hồi Hermes' } }] }), { headers: { 'X-Hermes-Session-Id': 'hermes-fixture' } })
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

const open = (provider, extra = {}) => agentChat.open({ provider, repoId: 'repo-fixture', cwd: process.cwd(), mode: 'managed', ...extra })
const codex = await open('codex')
await agentChat.send(codex.id, 'Kiểm tra thay đổi')
await wait(codex.id, session => session.canSteer && session.messages.at(-1)?.text === 'Phản hồi')
await agentChat.send(codex.id, 'Xem lại diff trước khi sửa')
await wait(codex.id, session => session.messages.some(message => message.text === 'Đã đổi hướng theo chỉ dẫn.'))
await agentChat.stop(codex.id)
await wait(codex.id, session => session.status === 'interrupted')

const observed = await open('codex', { mode: 'observed', agentId: 'agent-existing', observedThreadId: 'active-codex' })
await agentChat.send(observed.id, 'Dừng sửa và kiểm lại diff')
await wait(observed.id, session => session.canStop)
assert.ok(calls.some(({ request }) => request.method === 'turn/steer' && request.params.threadId === 'active-codex' && request.params.expectedTurnId === 'external-turn'))
await agentChat.stop(observed.id)
await wait(observed.id, session => session.status === 'interrupted')

const startsBeforeFailedAttach = calls.filter(({ request }) => request.method === 'turn/start').length
await assert.rejects(open('codex', { mode: 'observed', agentId: 'agent-other', observedThreadId: 'unconnected-thread' }), /đúng phiên/)
assert.equal(calls.filter(({ request }) => request.method === 'turn/start').length, startsBeforeFailedAttach)

for (const provider of ['claude-code', 'antigravity', 'hermes']) {
  const session = await open(provider)
  await agentChat.send(session.id, 'Lượt đầu')
  await wait(session.id, state => state.status === 'completed' && state.messages.at(-1)?.role === 'agent')
  await agentChat.send(session.id, 'Lượt tiếp theo')
  await wait(session.id, state => state.status === 'completed' && state.messages.length === 4)
}
assert.ok(calls.some(({ command, args }) => command === 'claude' && args.includes('--resume') && args.includes('claude-fixture')))
assert.ok(calls.some(({ command, args }) => command === 'agy' && args.includes('--conversation') && args.includes('agy-fixture')))
assert.equal(gatewayCalls[1].url, 'http://127.0.0.1:8642/v1/chat/completions')
assert.equal(gatewayCalls[1].options.headers['X-Hermes-Session-Id'], 'hermes-fixture')

const dataDir = await mkdtemp(fileURLToPath(new URL('../test-install/chat-http-verification-', import.meta.url)))
const server = await createCrewDeckServer({ port: 0, dataDir, chatService: agentChat })
try {
  const repo = server.store.createTarget({ kind: 'repo', name: 'Repo kiểm thử', config: { repoPath: process.cwd() } })
  const payload = { provider: 'codex', repoId: repo.id, mode: 'managed' }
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
  assert.equal((await post(`/api/chat/${session.id}/send`, { text: 'Thử giao tiếp nội bộ' }, server.url)).status, 200)
  await wait(session.id, state => state.canStop)
  assert.equal((await post(`/api/chat/${session.id}/stop`, {}, server.url)).status, 200)
  await wait(session.id, state => state.status === 'interrupted')
} finally {
  await server.close()
}

const result = { codex: { steer: true, interrupt: true, exactObservedTurn: true, noSilentFallback: true }, claudeCode: { reply: true, resume: true }, antigravity: { reply: true, resume: true }, hermes: { reply: true, sessionHeader: true }, transportFixtures: true, sameOriginSendAndStop: true }
await writeFile(new URL('../renders/verify-agent-chat.json', import.meta.url), JSON.stringify(result, null, 2) + '\n')
console.log(JSON.stringify(result))
