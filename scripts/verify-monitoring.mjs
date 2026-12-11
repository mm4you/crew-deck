import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, unlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { createCrewDeckServer } from '../server/app-server.mjs'
import { getProvider } from '../server/connectors/index.mjs'

const project = fileURLToPath(new URL('../', import.meta.url))
const testDir = join(project, 'test-install')
await mkdir(testDir, { recursive: true })
const fixtures = await mkdtemp(join(testDir, 'monitor-verification-'))
const sandbox = join(project, 'test-repos', 'sandbox-repo')
const verificationFile = `crewdeck-verification-${process.pid}-${Date.now()}.js`
const statusEvidence = []
const timestamp = new Date().toISOString()

async function fixture(providerId, rootPath, logPath, variants) {
  const provider = getProvider(providerId)
  const read = config => provider.readState(config)
  const missing = await read({ rootPath: join(fixtures, 'missing-log-directory') })
  assert.equal(missing.status, 'no_signal', `${providerId}: missing source`)
  statusEvidence.push({ providerId, status: missing.status })
  for (const [status, rows] of variants) {
    await writeFile(logPath, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
    const state = await read({ rootPath })
    assert.equal(state.status, status, `${providerId}: ${JSON.stringify(rows.at(-1))}`)
    assert.equal(state.filePath, logPath, `${providerId}: actual source log`)
    statusEvidence.push({ providerId, status: state.status })
  }
}

const codexRoot = join(fixtures, 'codex')
await mkdir(codexRoot)
const codexMeta = { type: 'session_meta', timestamp, payload: { id: 'verified-codex-session', cwd: sandbox } }
const codexModel = { type: 'turn_context', timestamp, payload: { cwd: sandbox, model: 'fixture-codex-model' } }
const codexEvent = type => ({ type: 'event_msg', timestamp, payload: { type } })
const codexLog = join(codexRoot, 'rollout-monitor-verification.jsonl')
await fixture('codex', codexRoot, codexLog, [
  ['last_seen', [codexMeta, codexModel]],
  ['working', [codexMeta, codexModel, codexEvent('task_started')]],
  ['idle', [codexMeta, codexModel, codexEvent('task_started'), codexEvent('task_complete')]],
])

const indexedHome = join(fixtures, 'codex-desktop')
const indexedRoot = join(indexedHome, 'sessions')
await mkdir(indexedRoot, { recursive: true })
const activeId = 'indexed-active'
const idleId = 'indexed-idle'
const activeLog = join(indexedRoot, 'rollout-active.jsonl')
const idleLog = join(indexedRoot, 'rollout-idle.jsonl')
const now = Date.parse(timestamp)
const old = new Date(now - 3_600_000)
await writeFile(activeLog, JSON.stringify({ ...codexModel, timestamp }) + '\n')
await utimes(activeLog, old, old)
await writeFile(idleLog, [
  { ...codexMeta, payload: { ...codexMeta.payload, id: idleId } },
  codexEvent('task_complete'),
].map(row => JSON.stringify(row)).join('\n') + '\n')
const stateIndex = new DatabaseSync(join(indexedHome, 'state_5.sqlite'))
stateIndex.exec('CREATE TABLE threads(id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, model TEXT, updated_at_ms INT, archived INT)')
const insertThread = stateIndex.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, 0)')
insertThread.run(activeId, activeLog, sandbox, 'Phiên Desktop đang chạy', 'fixture-codex-model', now - 1000)
insertThread.run(idleId, idleLog, sandbox, 'Phiên Desktop đã xong', 'fixture-codex-model', now)
stateIndex.close()
const turnIndex = new DatabaseSync(join(indexedHome, 'thread_history_1.sqlite'))
turnIndex.exec('CREATE TABLE thread_turns(thread_id TEXT, status TEXT, rollout_ordinal INT, started_at INT, completed_at INT)')
const insertTurn = turnIndex.prepare('INSERT INTO thread_turns VALUES (?, ?, 1, ?, ?)')
insertTurn.run(activeId, 'inProgress', Math.floor(now / 1000) - 10, null)
insertTurn.run(idleId, 'completed', Math.floor(now / 1000) - 10, Math.floor(now / 1000))
turnIndex.close()
const codex = getProvider('codex')
const indexed = await codex.readState({ rootPath: indexedRoot })
assert.equal(indexed.sessionId, activeId)
assert.equal(indexed.status, 'working')
assert.equal((await codex.testConnection({ rootPath: indexedRoot })).latestSessionId, activeId)
assert.equal((await codex.readState({ rootPath: indexedRoot }, idleId)).status, 'idle')

const antigravityRoot = join(fixtures, 'antigravity')
const antigravityLogs = join(antigravityRoot, '3d9f50c9-291a-4e2a-99f6-c9ca5d75a08d', '.system_generated', 'logs')
await mkdir(antigravityLogs, { recursive: true })
const antigravityBase = { created_at: timestamp, step_index: 1, type: 'PLANNER_RESPONSE', model: 'fixture-antigravity-model' }
await fixture('antigravity', antigravityRoot, join(antigravityLogs, 'transcript.jsonl'), [
  ['last_seen', [antigravityBase]],
  ['working', [{ ...antigravityBase, tool_calls: [{ name: 'read_file', args: { Path: 'sample.js' } }] }]],
  ['idle', [{ ...antigravityBase, status: 'DONE' }]],
])

const claudeRoot = join(fixtures, 'claude')
const claudeProject = join(claudeRoot, 'projects', 'sandbox')
await mkdir(claudeProject, { recursive: true })
const claudeMessage = { timestamp, type: 'assistant', sessionId: 'verified-claude-session', uuid: 'message-1' }
const claudeAssistant = content => ({ ...claudeMessage, message: { role: 'assistant', model: 'fixture-claude-model', content } })
await fixture('claude-code', claudeRoot, join(claudeProject, 'verified-claude-session.jsonl'), [
  ['last_seen', [claudeAssistant([{ type: 'text', text: 'Verification fixture' }])]],
  ['working', [claudeAssistant([{ type: 'tool_use', id: 'test-read', name: 'Read', input: { path: 'sample.js' } }])]],
  ['idle', [claudeAssistant([{ type: 'text', text: 'Verification fixture' }]), { type: 'system', subtype: 'stop_hook_summary', timestamp, uuid: 'end-1' }]],
])
const metaDir = join(claudeRoot, 'sessions')
const metaPath = join(metaDir, 'verified-meta-only.json')
await mkdir(metaDir)
await writeFile(metaPath, JSON.stringify({ sessionId: 'metadata-only', cwd: sandbox, updatedAt: Date.parse(timestamp) }))
const metadataOnly = await getProvider('claude-code').readState({ rootPath: claudeRoot }, 'metadata-only')
assert.equal(metadataOnly.status, 'last_seen')
assert.equal(metadataOnly.metadataPath, metaPath)
assert.equal(metadataOnly.model, null)

const app = await createCrewDeckServer({ port: 0, dataDir: join(fixtures, 'data') })
async function api(path, body) {
  const response = await fetch(app.url + path, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  } : undefined)
  return { status: response.status, payload: await response.json() }
}

let created = false
try {
  const liveSources = await Promise.all(['codex', 'antigravity', 'claude-code'].map(async provider => {
    const { status, payload } = await api('/api/test-connection', { provider })
    assert.equal(status, 200)
    return { provider, connected: payload.ok, model: payload.model ?? null, hasSession: Boolean(payload.latestSessionId) }
  }))
  const { payload: { target } } = await api('/api/targets', { kind: 'repo', repoPath: sandbox })
  await writeFile(join(sandbox, verificationFile), 'export const crewDeckVerification = true\n', { flag: 'wx' })
  created = true
  const { payload: state } = await api(`/api/state?force=1&targetId=${encodeURIComponent(target.id)}`)
  const file = state.filtered.files.find(item => item.path === verificationFile)
  assert.equal(file?.attribution, 'git')
  assert.equal(file.attributedAgent, null)
  assert.ok(state.filtered.events.some(item => item.attribution === 'git' && item.filePath === verificationFile))
  const diffPath = `/api/diff?repoId=${encodeURIComponent(target.id)}&path=`
  const diff = await api(diffPath + encodeURIComponent(verificationFile))
  assert.equal(diff.status, 200)
  assert.match(diff.payload.diff, /\+export const crewDeckVerification = true/)
  assert.equal((await api(diffPath + '.env')).status, 403)
  const { payload: { target: localAgent } } = await api('/api/targets', {
    kind: 'agent', provider: 'codex', rootPath: codexRoot, boundRepoId: target.id, name: 'Verification fixture',
  })
  async function assertAttribution(at, expected) {
    const patchEvent = {
      type: 'response_item', timestamp: at,
      payload: { type: 'custom_tool_call', call_id: 'verify-write', name: 'apply_patch', input: `*** Update File: ${verificationFile}\n` },
    }
    const readEvent = {
      type: 'response_item', timestamp,
      payload: { type: 'function_call', call_id: 'verify-read', name: 'mcp__filesystem__read_file', arguments: JSON.stringify({ path: verificationFile }) },
    }
    const commandWithWriteKeyword = {
      type: 'response_item', timestamp,
      payload: { type: 'function_call', call_id: 'verify-command', name: 'exec_command', arguments: JSON.stringify({ command: `rg writeFile ${verificationFile}` }) },
    }
    const rows = [codexMeta, codexModel, patchEvent, readEvent, commandWithWriteKeyword]
    await writeFile(codexLog, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
    const { payload: latest } = await api(`/api/state?force=1&targetId=${encodeURIComponent(target.id)}`)
    const entry = latest.filtered.files.find(item => item.path === verificationFile)
    assert.equal(entry?.attribution, expected)
    assert.equal(entry.attributedAgent?.targetId ?? null, expected === 'agent' ? localAgent.id : null)
    const events = latest.filtered.events
    const read = events.find(event => event.id.endsWith(':verify-read'))
    assert.equal(read?.title, 'Đọc tệp')
    assert.equal(read.filePath, verificationFile)
    assert.equal(read.diffFile, null)
    const command = events.find(event => event.id.endsWith(':verify-command'))
    assert.equal(command?.kind, 'command')
    assert.equal(command.filePath, null)
    assert.equal(events.find(event => event.id.endsWith(':verify-write'))?.title, 'Sửa tệp')
  }
  await assertAttribution(timestamp, 'agent')
  await assertAttribution(new Date(Date.now() - 3_600_000).toISOString(), 'git')
  app.store.createTarget({ kind: 'agent', name: 'Nguồn Codex', provider: 'codex', config: { rootPath: indexedRoot } })
  const pinned = app.store.createTarget({
    kind: 'session', name: 'Phiên Codex', provider: 'codex', config: { rootPath: indexedRoot, sessionId: activeId },
  })
  const { payload: sameSession } = await api(`/api/state?force=1&targetId=${pinned.id}`)
  const avatars = sameSession.sceneAgents.filter(agent => agent.sessionId === activeId)
  assert.deepEqual(avatars.map(avatar => avatar.id), [pinned.id])
  await appendFile(activeLog, JSON.stringify(codexEvent('task_complete')) + '\n')
  assert.equal((await codex.readState({ rootPath: indexedRoot }, activeId)).status, 'idle')
  const report = {
    fixtureStatuses: statusEvidence,
    actualLogPaths: true,
    claudeMetadataOnly: true,
    codexDesktopIndex: { activeDespiteOldFileTimestamp: true, pinnedSession: true, newerCompletion: true, uniqueAvatar: true },
    liveSources,
    fileActions: { read: true, edit: true, commandContainingWriteKeyword: true },
    git: { detected: true, attribution: file.attribution, untrackedDiff: true, protectedFileBlocked: true, currentAgentReportMatched: true, staleReportExcluded: true },
  }
  const log = JSON.stringify(report, null, 2) + '\n'
  await writeFile(join(project, 'renders', 'verify-monitoring.json'), log)
  console.log(log)
} finally {
  if (created) await unlink(join(sandbox, verificationFile))
  await app.close()
}
