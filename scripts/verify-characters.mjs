import { appendFile, mkdir, mkdtemp, readFile, unlink, utimes, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const output = new URL('../renders/', import.meta.url)
const prefix = process.argv[2] || 'final'
let devUrl = process.env.CREWDECK_VERIFY_URL || 'http://localhost:5186/'
let isolatedServer
const debugUrl = process.env.CREWDECK_CDP_URL || 'http://127.0.0.1:9226'
const page = await fetch(`${debugUrl}/json/list`).then(r => r.json()).then(tabs => tabs.find(t => t.type === 'page'))
if (!page) throw new Error(`No browser page at ${debugUrl}`)

const socket = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true })
  socket.addEventListener('error', reject, { once: true })
})
const requests = new Map()
let nextId = 0
socket.addEventListener('message', event => {
  const reply = JSON.parse(event.data)
  const request = requests.get(reply.id)
  if (!request) return
  requests.delete(reply.id)
  if (reply.error) request.reject(new Error(reply.error.message))
  else request.resolve(reply.result)
})
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId
    requests.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
}
async function evaluate(expression) {
  const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text)
  return reply.result.value
}

async function waitFor(expression, label) {
  for (let i = 0; i < 140; i++) {
    if (await evaluate(expression)) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`Timed out: ${label}`)
}

async function capture(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  await writeFile(new URL(name + '.png', output), Buffer.from(data, 'base64'))
  console.log(name + '.png')
  return data
}

async function simulateContextLoss(label) {
  async function brightness(suffix) {
    const data = await capture(label + suffix)
    return evaluate(`(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(data)}), c => c.charCodeAt(0))
      const image = await createImageBitmap(new Blob([bytes], {type:'image/png'}))
      const canvas = new OffscreenCanvas(320, 240)
      const ctx = canvas.getContext('2d')
      // Fixed crop of the ceiling and window frames, clear of notices and controls.
      ctx.drawImage(image, 240, 60, 480, 360, 0, 0, 320, 240)
      image.close()
      const pixels = ctx.getImageData(0, 0, 320, 240).data
      let sum = 0
      for (let i = 0; i < pixels.length; i += 4) sum += pixels[i] + pixels[i + 1] + pixels[i + 2]
      return sum / (320 * 240 * 3)
    })()`)
  }
  const sample = () => evaluate(`(() => {
    const { frameCounter, quality, water, shadowSize, cameraPosition, directorPosition, blinds,
      textures, geometries, programs, contextLosses, contextRecoveries } = window.__crewdeckPerf()
    return { frameCounter, quality, water, shadowSize, cameraPosition, directorPosition, blinds,
      textures, geometries, programs, contextLosses, contextRecoveries }
  })()`)
  const before = await sample()
  before.brightness = await brightness('-initial')
  await evaluate(`(() => {
    const canvas = document.querySelector('#office canvas')
    const gl = canvas.getContext('webgl2')
    const ext = gl.getExtension('WEBGL_lose_context')
    if (!ext) throw Error('WebGL context loss simulation unavailable')
    window.contextTest = { ext, lost: false, restored: false }
    canvas.addEventListener('webglcontextlost', () => window.contextTest.lost = true, {once:true})
    canvas.addEventListener('webglcontextrestored', () => window.contextTest.restored = true, {once:true})
    ext.loseContext()
  })()`)
  await waitFor('window.contextTest.lost', 'WebGL loss delivered')
  const paused = await sample()
  await new Promise(resolve => setTimeout(resolve, 450))
  const pausedEnd = await sample()
  await evaluate('window.contextTest.ext.restoreContext()')
  await waitFor('window.contextTest.restored', 'WebGL context restored')
  await waitFor(`window.__crewdeckPerf().frameCounter >= ${pausedEnd.frameCounter + 30}`, 'rendering resumed')
  const after = await sample()
  after.brightness = await brightness('-restored')
  const result = { before, pausedFrames: pausedEnd.frameCounter - paused.frameCounter, after }
  await writeFile(new URL('verify-' + label + '.json', output), JSON.stringify(result, null, 2) + '\n')
  if (!label.endsWith('before')) {
    if (before.brightness < 20 || Math.abs(before.brightness - after.brightness) > 3) throw Error('Environment lighting changed on restore')
    if (result.pausedFrames || after.contextLosses !== before.contextLosses + 1 ||
      after.contextRecoveries !== before.contextRecoveries + 1) throw Error('Context lifecycle failed')
    for (const key of ['cameraPosition', 'directorPosition', 'blinds', 'quality', 'water', 'shadowSize']) {
      if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) throw Error(key + ' changed on restoration')
    }
  }
}

async function measureBlindApp() {
  const recovery = prefix.startsWith('blind-recovery-')
  const pacing = prefix.startsWith('blind-pacing-')
  const preset = prefix.split('-')[2] === 'performance' ? 'performance' : prefix.includes('-balanced-') ? 'balanced' : 'high'
  const api = recovery || pacing ? isolatedServer.url : devUrl
  const previous = (await fetch(new URL('/api/state', api)).then(r => r.json())).settings
  const patch = async settings => {
    const res = await fetch(new URL('/api/settings', api), {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: new URL(api).origin },
      body: JSON.stringify(settings),
    })
    if (!res.ok) throw Error('Graphics test settings failed ' + res.status)
  }
  const settings = {
    qualityPreset: preset, graphicsFps: null, graphicsScale: null, graphicsReflections: null, graphicsShadows: null,
    nightMode: false, facadeBlindAuto: false, meetingBlindAuto: false,
    blinds: Object.fromEntries(Object.keys(previous.blinds).map(id => [id, 0])),
  }
  try {
    await patch(settings)
    await send('Emulation.setDeviceMetricsOverride', { width: 1120, height: 720, deviceScaleFactor: 1, mobile: false })
    await send('Page.navigate', { url: devUrl })
    await waitFor(`window.__crewdeckPerf?.().quality === "${preset}" && !document.querySelector("#office-blinds").disabled`, 'graphics preset in app')
    await evaluate(`document.querySelector('#inspect-close').click()
      window.__crewdeckFocusPose({pos:[-5.6,5.42,-1.62], target:[8.75,4.72,-4.63], fov:54})
      document.querySelector('#office-blinds').click()`)
    await waitFor('!document.querySelector("#blind-panel").hidden && window.__crewdeckPerf().frameCounter > 30', 'ready to pull')
    if (recovery) {
      await simulateContextLoss(prefix)
      if (prefix.endsWith('before')) return
    }
    const result = await evaluate(`(async () => {
      const read = window.__crewdeckPerf
      const { quality, water, shadowSize, renderPixelRatio, fpsLimit, reducedMotion, agentsCount } = read()
      const canvas = document.querySelector('#office canvas')
      const gl = canvas.getContext('webgl2')
      const debug = gl.getExtension('WEBGL_debug_renderer_info')
      const runs = []
      for (let turn = 0; turn < ${recovery ? 60 : pacing ? 16 : 6}; turn++) {
        const level = 1 - turn % 2
        const button = document.querySelector('[data-blind-scope="facade"][data-blind-level="' + level + '"]')
        if (!button || button.disabled || reducedMotion) throw Error('Cannot animate facade blinds')
        let frame = read().frameCounter
        const start = performance.now()
        let previous = start, moving = false, arrived = false
        const times = []
        const passes = []
        button.click()
        while (performance.now() - start < 6000) {
          await new Promise(resolve => requestAnimationFrame(resolve))
          const p = read()
          if (p.frameCounter === frame) continue
          frame = p.frameCounter
          const now = performance.now()
          times.push(now - previous)
          if (${pacing}) passes.push([window.renderMask, window.submitMs])
          previous = now
          const rows = Object.entries(p.blinds).filter(([id]) => id !== 'meeting')
          if (rows.some(([, b]) => b.travel > 0 && b.travel < 1)) moving = true
          if (rows.length === 10 && rows.every(([, b]) => b.travel === level) && !button.disabled) {
            arrived = true
            break
          }
        }
        if (!moving || !arrived || gl.isContextLost()) throw Error('Incomplete movement')
        runs.push({level, times, ...(${pacing} ? {passes} : {})})
      }
      return { quality, water, shadowSize, renderPixelRatio, fpsLimit, agentsCount, viewport:[canvas.width,canvas.height],
        gpu: debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL), runs }
    })()`)
    for (const [name, runs] of [['first', result.runs.slice(0, 1)], ['repeat', result.runs.slice(1)]]) {
      const times = runs.flatMap(run => run.times).sort((a,b) => a-b)
      result[name] = { frames: times.length, fps: 1000 * times.length / times.reduce((a,b) => a+b, 0),
        p95ms: times[Math.ceil(times.length * 0.95) - 1], maxMs: times.at(-1) }
    }
    if (pacing) {
      const samples = result.runs.slice(1).flatMap(run => run.passes.map(([mask, submit], i) => ({ mask, submit, interval: run.times[i] })))
      result.passes = {}
      for (const [mask, type] of ['main', 'shadow', 'reflection', 'both'].entries()) {
        const group = samples.filter(item => item.mask === mask)
        if (!group.length) continue
        const p95 = key => group.map(item => item[key]).sort((a,b) => a-b)[Math.ceil(group.length * 0.95) - 1]
        result.passes[type] = { count: group.length, p95Submit: p95('submit'), p95Interval: p95('interval') }
      }
      if (!samples.some(s => s.mask & 1) || !samples.some(s => s.mask & 2)) throw Error('Lighting measurements missing')
      console.log(result.passes)
    }
    await writeFile(new URL('verify-' + prefix + (recovery ? '-cycles' : '') + '.json', output), JSON.stringify(result, null, 2) + '\n')
    await capture(prefix + '-open')
    if (recovery) await simulateContextLoss(prefix + '-second')
    console.log(result.first, result.repeat)
  } finally {
    await patch(Object.fromEntries(Object.keys(settings).map(key => [key, previous[key]])))
    await send('Emulation.clearDeviceMetricsOverride')
  }
}

async function verifyRealtime() {
  const { createCrewDeckServer } = await import('../server/app-server.mjs')
  const dataDir = await mkdtemp(fileURLToPath(new URL('../test-install/realtime-verification-', import.meta.url)))
  const sandbox = join(dataDir, 'repo')
  const logDir = join(dataDir, 'codex')
  const note = 'work-note.txt'
  const baseText = 'Văn phòng CrewDeck\n'
  await Promise.all([mkdir(sandbox), mkdir(logDir)])
  const runGit = promisify(execFile)
  const git = (...args) => runGit('git', args, { cwd: sandbox, windowsHide: true })
  await git('init', '-b', 'main')
  await writeFile(join(sandbox, note), baseText)
  await writeFile(join(sandbox, '.gitignore'), 'ignored-*.txt\n')
  await git('add', '.')
  await git('-c', 'user.name=CrewDeck Test', '-c', 'user.email=crewdeck@example.test', 'commit', '-m', 'Fixture')

  const logPath = join(logDir, 'rollout-realtime.jsonl')
  const timestamp = new Date().toISOString()
  const rows = [
    { type: 'session_meta', timestamp, payload: { id: 'realtime-fixture', cwd: sandbox } },
    { type: 'turn_context', timestamp, payload: { model: 'model-kiểm-thử', cwd: sandbox } },
  ]
  await writeFile(logPath, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
  isolatedServer = await createCrewDeckServer({ port: 0, dataDir: join(dataDir, 'profile') })
  const store = isolatedServer.store
  const target = store.createTarget({ kind: 'repo', name: 'Repo kiểm thử lưu tệp', config: { repoPath: sandbox } })
  const agent = store.createTarget({ kind: 'agent', provider: 'codex', name: 'Codex kiểm thử', boundRepoId: target.id, config: { rootPath: logDir } })
  store.updateSettings({ activeTargetId: target.id, onboardingCompleted: true })

  await send('Page.navigate', { url: isolatedServer.url + '/' })
  await waitFor(`document.querySelector('#file-watch-status')?.textContent.includes('Theo dõi tệp trực tiếp') && document.querySelector('#views')?.hidden === false`, 'live watcher connected')
  await evaluate(`document.querySelector('[data-rail="activity"]').click()`)
  async function measure(label, write, expression) {
    const start = Date.now()
    await write()
    await waitFor(expression, label)
    const elapsedMs = Date.now() - start
    if (elapsedMs >= 3000) throw new Error(label + ' depended on periodic refresh: ' + elapsedMs + ' ms')
    return elapsedMs
  }
  const change = `Array.from(document.querySelectorAll('#events [data-attribution="filesystem"]')).find(row => row.textContent.includes(${JSON.stringify(note)}))`
  const saveMs = await measure('file saved in dock', () => writeFile(join(sandbox, note), baseText + 'Đã lưu\n'), `(${change})?.querySelector('button')`)
  const cleanMs = await measure('file restoration still recorded', () => writeFile(join(sandbox, note), baseText), `Boolean(${change}) && !(${change}).querySelector('button') && document.querySelector('#files').textContent.includes('Không có thay đổi')`)
  const readEvent = { type: 'response_item', timestamp: new Date().toISOString(), payload: { type: 'function_call', name: 'read_file', call_id: 'live-read', arguments: JSON.stringify({ path: 'van-ban-doc.txt' }) } }
  const agentMs = await measure('Codex log read event', () => appendFile(logPath, JSON.stringify(readEvent) + '\n'), `Array.from(document.querySelectorAll('#events [data-attribution="agent"]')).some(row => row.textContent.includes('Đọc tệp') && row.textContent.includes('van-ban-doc.txt') && !row.querySelector('button'))`)
  const deletionMs = await measure('file removal in dock', () => unlink(join(sandbox, note)), `Array.from(document.querySelectorAll('#events [data-attribution="filesystem"]')).some(row => row.textContent.includes('không còn tồn tại') && row.textContent.includes(${JSON.stringify(note)}))`)
  await Promise.all([
    writeFile(join(sandbox, 'ignored-draft.txt'), 'fixture'),
    writeFile(join(sandbox, 'fixture-secret.key'), 'fixture'),
    writeFile(join(sandbox, 'observed-check.txt'), 'fixture'),
  ])
  await waitFor(`document.querySelector('#events').textContent.includes('observed-check.txt')`, 'observer processed the file batch')
  await capture('final-realtime-activity')
  const history = await fetch(isolatedServer.url + `/api/history?targetId=${target.id}&attribution=filesystem`).then(response => response.json())
  if (history.items.some(item => /^(ignored-draft\.txt|fixture-secret\.key)$/.test(item.filePath))) throw new Error('Ignored or private file appeared in the file journal')
  if (history.items.some(item => item.filePath === note && item.diffFile)) throw new Error('A historical save linked to a later Git deletion')
  await evaluate(`document.querySelector('[data-source-filter="filesystem"]').click()`)
  await waitFor(`document.querySelectorAll('#events [data-attribution="filesystem"]').length >= 3 && !document.querySelector('#events [data-attribution="agent"]')`, 'file observation filter')
  await capture('final-realtime-files')
  await evaluate(`document.querySelector('[data-rail="git"]').click()`)
  await capture('final-realtime-git')
  await writeFile(new URL('verify-realtime.json', output), JSON.stringify({ agent: agent.provider, saveMs, cleanMs, agentMs, deletionMs, ignoredAndPrivateExcluded: true, attributionSeparated: true }, null, 2) + '\n')
}

async function verifyActivityDiff() {
  const { createCrewDeckServer } = await import('../server/app-server.mjs')
  const { readRepoDiff, readRepoState, validateGitRepo } = await import('../server/git-service.mjs')
  const dataDir = await mkdtemp(fileURLToPath(new URL('../test-install/diff-verification-', import.meta.url)))
  const sandbox = join(dataDir, 'sandbox')
  const agentRoot = join(dataDir, 'codex-log')
  await Promise.all([mkdir(sandbox), mkdir(agentRoot)])
  const runGit = promisify(execFile)
  const git = (...args) => runGit('git', args, { cwd: sandbox, windowsHide: true })
  await git('init', '-b', 'main')
  const tracked = 'crewdeck-board.txt'
  const large = 'large-diff.txt'
  const binary = 'floor-plan.bin'
  const officeRows = layout => Array.from({ length: 65 }, (_, index) => `Workstation ${index + 1}\n${layout}\n`).join('\n')
  const before = 'CrewDeck office\n-- layout version 1\n\n' + officeRows('Single display')
  const after = 'CrewDeck office\n++ layout version 2\n\n' + officeRows('Dual screens and adjustable stands')
  await Promise.all([
    writeFile(join(sandbox, tracked), before),
    writeFile(join(sandbox, large), 'small\n'),
    writeFile(join(sandbox, binary), Buffer.from([0, 1, 2])),
  ])
  const unborn = await validateGitRepo(sandbox)
  const initialState = await readRepoState(sandbox)
  if (!unborn.ok || unborn.branch !== 'main' || !initialState.ok || initialState.head || !initialState.files.some(file => file.path === tracked)) {
    throw new Error('Repository could not be monitored before its first commit')
  }
  await git('add', '.')
  const staged = await readRepoDiff(sandbox, tracked)
  if (!staged.ok || !staged.diff.includes('+CrewDeck office')) throw new Error('Could not preview a tracked file before the first commit')
  await git('-c', 'user.name=CrewDeck Test', '-c', 'user.email=crewdeck@example.test', 'commit', '-m', 'Fixture')
  await Promise.all([
    writeFile(join(sandbox, tracked), after),
    writeFile(join(sandbox, large), 'A long but ordinary text line\n'.repeat(95_000)),
    writeFile(join(sandbox, binary), Buffer.from([0, 2, 3, 4])),
    writeFile(join(sandbox, 'draft-100%.txt'), 'New draft\n'),
    writeFile(join(sandbox, 'draft-100X.txt'), 'Unrelated draft\n'),
    writeFile(join(sandbox, 'new-large-file.txt'), 'Large untracked text\n'.repeat(125_000)),
  ])

  const timestamp = new Date().toISOString()
  const event = (id, name, args) => ({ type: 'response_item', timestamp, payload: { type: 'function_call', call_id: id, name, arguments: JSON.stringify(args) } })
  const events = [
    { type: 'session_meta', timestamp, payload: { id: 'fixture-bound-agent', cwd: sandbox } },
    { type: 'turn_context', timestamp, payload: { cwd: sandbox, model: 'fixture-model' } },
    event('read', 'read_file', { path: tracked }),
    event('edit', 'edit_file', { path: tracked }),
    event('command', 'exec_command', { command: 'rg -n layout' }),
    event('browser', 'browser_navigate', { url: 'https://example.test/' }),
  ]
  await writeFile(join(agentRoot, 'rollout-fixture-bound-agent.jsonl'), events.map(item => JSON.stringify(item)).join('\n') + '\n')

  isolatedServer = await createCrewDeckServer({ port: 0, dataDir: join(dataDir, 'profile') })
  const store = isolatedServer.store
  const repo = store.createTarget({ kind: 'repo', name: 'Văn phòng mẫu', config: { repoPath: sandbox } })
  store.createTarget({ kind: 'agent', name: 'Codex thử nghiệm', provider: 'codex', config: { rootPath: agentRoot }, boundRepoId: repo.id })
  const other = store.createTarget({ kind: 'repo', name: 'Mục tiêu khác', config: { repoPath: join(dataDir, 'missing-repo') } })
  store.updateSettings({ onboardingCompleted: true, activeTargetId: repo.id })
  const untrackedPreview = await fetch(`${isolatedServer.url}/api/diff?${new URLSearchParams({ repoId: repo.id, path: 'new-large-file.txt' })}`).then(response => response.json())
  if (!untrackedPreview.untracked || !untrackedPreview.truncated || untrackedPreview.diff?.length > 40_000) throw new Error('Untracked diff exceeded the preview budget')
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: isolatedServer.url + '/' })
  await waitFor(`!document.querySelector('#views')?.hidden && document.querySelector('#target-select')?.value === ${JSON.stringify(repo.id)}`, 'scoped scene ready')

  async function click(selector) {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
  }
  async function search(query) {
    await evaluate(`(() => { const input = document.querySelector('#history-search'); input.value = ${JSON.stringify(query)}; input.dispatchEvent(new Event('input')); })()`)
  }
  async function readyDiff() {
    await waitFor(`document.querySelector('#diff[open][aria-busy="false"]') !== null`, 'diff response complete')
  }
  async function closeDiff() {
    await click('#close-diff')
    await waitFor(`!document.querySelector('#diff').open`, 'diff closed')
  }

  await click('[data-rail="activity"]')
  await click('[data-filter="command"]')
  await waitFor(`document.querySelector('#events').textContent.includes('rg -n layout') && !document.querySelector('#events').textContent.includes('Sửa tệp')`, 'command filter')
  await click('[data-filter="browser"]')
  await waitFor(`document.querySelector('#events').textContent.includes('Thao tác trình duyệt') && !document.querySelector('#events').textContent.includes('rg -n layout')`, 'browser filter')
  await click('[data-filter="files"]')
  await click('[data-source-filter="agent"]')
  await search('ĐỌC')
  await waitFor(`document.querySelector('#events').textContent.includes('Đọc tệp') && !document.querySelector('#events button')`, 'Unicode search and no diff on a read')
  await search(tracked)
  await waitFor(`document.querySelector('#events').textContent.includes('Đọc tệp') && document.querySelector('#events').textContent.includes('Sửa tệp') && document.querySelectorAll('#events button').length === 1`, 'repo search includes bound agent and links only edit')
  await capture('final-activity-filtered')

  const origin = await evaluate(`document.querySelector('#events button').closest('li').dataset.eventId`)
  const camera = await evaluate('window.__crewdeckPerf().cameraPosition')
  const online = { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }
  await send('Network.enable')
  await send('Network.emulateNetworkConditions', { ...online, latency: 700 })
  await click('#events button')
  await waitFor(`document.querySelector('#diff[open][aria-busy="true"]') && document.querySelector('#diff-status').textContent.includes('Đang đọc thay đổi từ Git')`, 'diff loading state')
  await capture('final-diff-loading')
  await readyDiff()
  await send('Network.emulateNetworkConditions', online)
  const meta = await evaluate(`document.querySelector('#diff-meta').textContent`)
  if (!meta.includes('Nhánh main') || !meta.includes('Trợ lý báo · Codex thử nghiệm')) throw new Error('Wrong repo or attribution in diff')
  if (!await evaluate(`document.querySelector('#diff-output .addition').textContent.includes('+++ layout version 2') && document.querySelector('#diff-output .deletion').textContent.includes('--- layout version 1')`)) {
    throw new Error('Content beginning with + or - lost its diff color')
  }
  await capture('final-diff')
  const refreshed = await evaluate(`document.querySelector('#updated').textContent`)
  await waitFor(`document.querySelector('#updated').textContent !== ${JSON.stringify(refreshed)}`, 'live refresh with open diff')
  const stable = await evaluate(`(() => { const before = ${JSON.stringify(camera)}; return window.__crewdeckPerf().cameraPosition.every((v, i) => Math.abs(v - before[i]) < 0.001); })()`)
  if (!stable) throw new Error('Camera moved while diff was open')
  if (!await evaluate(`(() => { const diff = document.querySelector('#diff-output'); diff.scrollTop = 400; return diff.scrollTop > 0; })()`)) throw new Error('Long diff does not scroll')
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await waitFor(`!document.querySelector('#diff').open && document.activeElement.closest('.event')?.dataset.eventId === ${JSON.stringify(origin)}`, 'Escape returns focus to the event')

  await evaluate(`(() => { const select = document.querySelector('#target-select'); select.value = ${JSON.stringify(other.id)}; select.dispatchEvent(new Event('change')); })()`)
  await waitFor(`document.querySelector('#inspector-scope-label').textContent === 'Mục tiêu khác' && document.querySelector('#events').textContent.includes('Không tìm thấy lịch sử')`, 'search reruns for the selected target')
  await evaluate(`(() => { const select = document.querySelector('#target-select'); select.value = ${JSON.stringify(repo.id)}; select.dispatchEvent(new Event('change')); })()`)
  await waitFor(`document.querySelector('#inspector-scope-label').textContent === 'Văn phòng mẫu' && document.querySelector('#events button')`, 'original scope restored')
  await click('[data-source-filter="git"]')
  await search('draft-100%')
  await waitFor(`document.querySelector('#events').textContent.includes('draft-100%.txt') && !document.querySelector('#events').textContent.includes('draft-100X.txt')`, 'literal search and Git source filter')

  await click('[data-view="board"]')
  await click('#inspect-close')
  await waitFor(`!document.querySelector('#interact-prompt').hidden && document.querySelector('#interact-label').textContent === 'Đọc bảng LED'`, 'director can interact from the board viewpoint')
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'e', code: 'KeyE', windowsVirtualKeyCode: 69 })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'e', code: 'KeyE', windowsVirtualKeyCode: 69 })
  await waitFor(`document.querySelector('[data-rail="git"][aria-pressed="true"]')`, 'E opens the LED panel')
  await waitFor(`document.querySelector('#led-branch').textContent === 'main' && !document.querySelector('#led-open-diff').hidden`, 'LED shares the selected repo')
  await waitFor(`Math.abs(window.__crewdeckPerf().cameraPosition[2] + 2.5) < 0.02`, 'camera settles on LED')
  await capture('final-led-scoped')
  await click('#led-open-diff')
  await readyDiff()
  if (!await evaluate(`document.querySelector('#diff-title').textContent === document.querySelector('#led-latest').textContent`)) {
    throw new Error('LED opened a diff for a different file')
  }
  await closeDiff()
  await click('#files [data-path="floor-plan.bin"]')
  await readyDiff()
  if (!await evaluate(`document.querySelector('#diff-status').textContent.includes('Tệp nhị phân') && document.querySelector('#diff-output').hidden`)) throw new Error('Binary state missing')
  await capture('final-diff-binary')
  await closeDiff()
  await click('#files [data-path="large-diff.txt"]')
  await readyDiff()
  if (!await evaluate(`document.querySelector('#diff-status').textContent.includes('40 KB') && !document.querySelector('#diff-output').hidden`)) throw new Error('Large diff did not yield a bounded preview')
  await capture('final-diff-truncated')
  await closeDiff()

  await evaluate(`window.savedFileButton = document.querySelector('#files [data-path="crewdeck-board.txt"]')`)
  await writeFile(join(sandbox, tracked), before)
  await evaluate('savedFileButton.click()')
  await readyDiff()
  if (!await evaluate(`document.querySelector('#diff-status').textContent.includes('không có chênh lệch')`)) throw new Error('No changes state missing')
  await capture('final-diff-empty')
  await closeDiff()

  await evaluate(`window.savedLargeFile = document.querySelector('#files [data-path="large-diff.txt"]')`)
  store.updateTarget(repo.id, { config: { repoPath: join(dataDir, 'missing-repo') } })
  await evaluate('savedLargeFile.click()')
  await readyDiff()
  if (!await evaluate(`document.querySelector('#diff-status').textContent.includes('Không tìm thấy thư mục kho mã')`)) throw new Error('Diff error recovery message missing')
  await capture('final-diff-error')
  await closeDiff()
  const port = isolatedServer.port
  store.updateTarget(repo.id, { config: { repoPath: sandbox } })
  await isolatedServer.close()
  isolatedServer = null
  await evaluate('savedLargeFile.click()')
  await readyDiff()
  if (!await evaluate(`document.querySelector('#diff-status').textContent.includes('Mất kết nối')`)) throw new Error('Diff connection loss state missing')
  await capture('final-diff-offline')
  isolatedServer = await createCrewDeckServer({ port, dataDir: join(dataDir, 'profile') })
  await waitFor(`document.querySelector('#diff[open] #diff-status[data-state="ready"]') && !document.querySelector('#diff-output').hidden`, 'diff resumes automatically after reconnecting')
  await writeFile(new URL('verify-activity-diff.json', output), JSON.stringify({ scope: true, unicodeQuery: true, literalQuery: true, kindAndSourceFilters: true, fileReadSeparated: true, attribution: true, preview: true, cameraStable: stable, scroll: true, focusRestored: true, binary: true, truncated: true, untrackedPreviewBounded: true, loading: true, empty: true, error: true, offline: true, reconnected: true }, null, 2) + '\n')
}

// Use the same furniture, lighting, and character rig as the app, with a fixed clip time and camera.
async function preparePreview(showAssets, verifySeatExit, riggedModels, workstationPreview = false, verifyAgentSeat = false, verifyAgentRoutes = false, verifyLeisure = false, verifyReturnToWork = false, verifySignage = false, verifyStairs = false, verifyChairs = false, roomPreview = '') {
  const T = await import('three')
  const { RoomEnvironment } = await import('three/addons/environments/RoomEnvironment.js')
  const { RectAreaLightUniformsLib } = await import('three/addons/lights/RectAreaLightUniformsLib.js')
  const { buildOfficeLayout, createSurfaces, loadOfficeAssets, OFFICE_BOUNDS } = await import('/office-layout.js')
  const { createCharacterRig, createDirectorController, createAgentManager } = await import('/office-characters.js')
  RectAreaLightUniformsLib.init()
  const renderer = new T.WebGLRenderer({ antialias: true })
  renderer.setSize(1120, 720)
  renderer.toneMapping = T.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.1
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFShadowMap
  const scene = new T.Scene()
  scene.background = new T.Color(0xc4d9e1)
  const env = new RoomEnvironment()
  const pmrem = new T.PMREMGenerator(renderer)
  scene.environment = pmrem.fromScene(env, 0.04).texture
  scene.environmentIntensity = 0.48
  env.dispose()
  pmrem.dispose()
  const assets = await loadOfficeAssets(4)
  const layout = buildOfficeLayout(scene, assets, createSurfaces(assets))
  if (roomPreview) {
    await document.fonts.ready
    const camera = new T.PerspectiveCamera(54, 1120 / 720, 0.05, 60)
    const shots = {}
    const renderStats = {}
    function capture(name, position, aim) {
      camera.position.set(...position)
      camera.lookAt(...aim)
      renderer.render(scene, camera)
      shots[name] = renderer.domElement.toDataURL('image/png').split(',')[1]
      renderStats[name] = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles }
    }
    if (roomPreview === 'meeting-sun') {
      const rig = createCharacterRig('director', assets.getAvatar)
      await rig.setModel()
      rig.applyPose('stand', 0, 0, true)
      rig.root.rotation.y = -Math.PI / 2
      scene.add(rig.root)
      const sample = document.createElement('canvas')
      sample.width = 1120
      sample.height = 720
      const ctx = sample.getContext('2d', { willReadFrequently: true })
      function meanBrightness(x, y, width, height) {
        const { data } = ctx.getImageData(x, y, width, height)
        let sum = 0
        for (let i = 0; i < data.length; i += 4) sum += data[i] + data[i + 1] + data[i + 2]
        return +(sum / (width * height * 3)).toFixed(2)
      }
      const view = [[-7.34, 1.82, -2.21], [-10.56, 1.04, -5.04]]
      camera.fov = 65
      camera.updateProjectionMatrix()
      for (const quality of ['high', 'performance']) {
        renderer.shadowMap.enabled = quality === 'high'
        layout.setGraphics(quality, renderer.shadowMap.enabled ? 1536 : 0)
        layout.setNight(false)
        rig.root.visible = false
        for (const [hour, minute, level] of [[7, 0, 0], [7, 0, 1], [12, 0, 0], [16, 0, 0]]) {
          layout.updateSun(Date.UTC(2026, 2, 21, hour - 7, minute))
          layout.setBlind('meeting', level)
          layout.updateBlinds(0, true)
          const name = `${quality}-${hour}-${level}`
          capture(name, ...view)
          ctx.drawImage(renderer.domElement, 0, 0, sample.width, sample.height)
          renderStats[name].table = meanBrightness(550, 423, 130, 35)
          renderStats[name].rug = meanBrightness(675, 552, 160, 100)
        }
        if (quality === 'high') {
          layout.updateSun(Date.UTC(2026, 2, 21, 0, 0))
          rig.root.visible = true
          for (const [label, z, level] of [['left', -4.3, 0], ['right', -5.3, 0], ['closed', -5.3, 1]]) {
            rig.root.position.set(-7.9, 0, z)
            layout.setBlind('meeting', level)
            layout.updateBlinds(0, true)
            const name = 'person-' + label
            const casters = []
            rig.root.traverse(node => { if (node.castShadow) casters.push(node) })
            for (const node of casters) node.castShadow = false
            camera.position.set(-12.96, 2.18, -2.25)
            camera.lookAt(-8.8, 1.02, -4.95)
            renderer.render(scene, camera)
            ctx.drawImage(renderer.domElement, 0, 0, sample.width, sample.height)
            const baseline = ctx.getImageData(0, 0, sample.width, sample.height).data
            for (const node of casters) node.castShadow = true
            capture(name, camera.position.toArray(), [-8.8, 1.02, -4.95])
            ctx.drawImage(renderer.domElement, 0, 0, sample.width, sample.height)
            const lit = ctx.getImageData(0, 0, sample.width, sample.height).data
            let pixels = 0, sumX = 0
            // Only count the foreground to exclude self-shadow on the avatar.
            for (let i = 4 * 475 * sample.width; i < lit.length; i += 4) {
              if (baseline[i] - lit[i] < 3) continue
              pixels++
              sumX += (i / 4) % sample.width
            }
            renderStats[name].shadow = { pixels, centerX: pixels ? Math.round(sumX / pixels) : null }
          }
        }
      }
      return { shots, results: renderStats }
    }
    if (roomPreview === 'meeting-fitout') {
      const corridor = [[-8.66, 1.62, 0.43], [-7.46, 1.63, -1.60]]
      const interior = [[-11.94, 1.80, -5.18], [-8.47, 1.58, -2.70]]
      if (layout.setMeetingBookings) layout.setMeetingBookings([])
      capture('corridor', ...corridor)
      capture('interior-open', ...interior)
      capture('clock', [-9.0, 1.82, -5.05], [-8.15, 1.92, -7.89])
      if (layout.updateMeetingDisplay) {
        capture('table-outlet', [-9.61, 1.52, -3.83], [-10.2, 0.769, -4.8])
        layout.root.updateMatrixWorld(true)
        const outlet = layout.root.getObjectByName('meeting-recessed-outlet')
        const table = layout.root.getObjectByName('meeting-table')
        const ray = new T.Raycaster(new T.Vector3(-10.2, 1, -4.8), new T.Vector3(0, -1, 0))
        if (!outlet || ray.intersectObject(table).length || new T.Box3().setFromObject(outlet).max.y >= new T.Box3().setFromObject(table).max.y) {
          throw new Error('Power outlet no longer sits inside the tabletop opening')
        }
        const startAt = Date.UTC(2026, 11, 12, 3, 0)
        layout.setMeetingBookings([{ title: 'Rà soát bố cục văn phòng', startAt, endAt: startAt + 3_600_000 }])
        const texture = layout.meetingBookingScreen.material.map.image
        layout.updateMeetingDisplay(startAt - 60_000)
        const upcoming = texture.toDataURL()
        capture('corridor-upcoming', ...corridor)
        layout.updateMeetingDisplay(startAt + 60_000)
        const clock = layout.root.getObjectByName('meeting-clock-dial').material.map.image
        const clockBefore = clock.toDataURL()
        const occupied = texture.toDataURL()
        capture('corridor-occupied', ...corridor)
        layout.updateMeetingDisplay(startAt + 3_600_000)
        if (clock.toDataURL() === clockBefore || occupied === upcoming || texture.toDataURL() === occupied) {
          throw new Error('Wall clock or meeting terminal failed to reflect the time')
        }
      }
      if (layout.setBlind) {
        layout.setBlind('meeting', 0.5)
        layout.updateBlinds(0, true)
        capture('interior-half', ...interior)
        layout.setBlind('meeting', 1)
        layout.updateBlinds(0, true)
        capture('interior-closed', ...interior)
        layout.setNight(true)
        capture('interior-night', ...interior)
      }
      return { shots, results: renderStats }
    }
    if (roomPreview === 'blind-perf') {
      const { buildSaigon } = await import('/saigon.js')
      const city = buildSaigon(scene, layout.sunlightDirection)
      const gl = renderer.getContext()
      const debug = gl.getExtension('WEBGL_debug_renderer_info')
      const results = { gpu: debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL), viewport: [1120, 720] }
      camera.far = 2200
      camera.updateProjectionMatrix()
      camera.position.set(-5.6, 5.42, -1.62)
      camera.lookAt(8.75, 4.72, -4.63)
      layout.setNight(false)
      layout.updateSun(Date.UTC(2026, 2, 21, 0))
      city.setNight(false)
      renderer.shadowMap.autoUpdate = false
      // Count the reflection pass as well as the main camera.
      renderer.info.autoReset = false
      const ids = Object.keys(layout.getBlindLevels()).filter(id => id !== 'meeting')
      if (ids.length !== 10) throw Error('Missing facade blinds')
      for (const [quality, size, water] of [['performance', 0, 'static'], ['balanced', 1024, 'waves'], ['high', 1536, 'reflections']]) {
        layout.setGraphics(quality, size)
        city.setWaterMode(water)
        renderer.shadowMap.enabled = Boolean(size)
        renderer.shadowMap.needsUpdate = true
        const intervals = [], submit = [], warmup = []
        let previous, calls = 0, triangles = 0
        // Exercise both hidden and visible fabric before timing repeated movements.
        for (let frame = -120; frame < 240; frame++) {
          await new Promise(resolve => requestAnimationFrame(resolve))
          if (gl.isContextLost()) throw Error('WebGL context lost during ' + quality)
          const now = performance.now()
          if (frame % 60 === 0) for (const id of ids) layout.setBlind(id, frame % 120 === 0 ? 1 : 0)
          if (layout.updateBlinds(1 / 60)) renderer.shadowMap.needsUpdate = true
          city.frame((frame + 120) / 60)
          renderer.info.reset()
          renderer.render(scene, camera)
          if (frame >= 0) {
            intervals.push(now - previous)
            submit.push(performance.now() - now)
            calls += renderer.info.render.calls
            triangles += renderer.info.render.triangles
          } else if (previous !== undefined) warmup.push(now - previous)
          previous = now
        }
        const mean = values => values.reduce((a, b) => a + b, 0) / values.length
        intervals.sort((a, b) => a - b)
        results[quality] = {
          frames: intervals.length, warmupMaxMs: Math.max(...warmup), fps: 1000 / mean(intervals), p95ms: intervals[Math.ceil(intervals.length * 0.95) - 1],
          maxMs: intervals.at(-1), meanSubmitMs: mean(submit), calls: calls / intervals.length, triangles: triangles / intervals.length,
        }
      }
      return { shots, results }
    }
    if (roomPreview === 'facade-blinds') {
      const { clampCameraPos, facadeClearance } = await import('/office.js')
      const { buildSaigon } = await import('/saigon.js')
      const city = buildSaigon(scene, layout.sunlightDirection)
      city.setWaterMode('waves')
      camera.far = 2200
      camera.updateProjectionMatrix()
      layout.updateSun(Date.UTC(2026, 2, 21, 1))
      layout.setNight(false)
      city.setNight(false)
      city.frame(1)
      const facade = Object.keys(layout.getBlindLevels()).filter(id => id !== 'meeting')
      for (const id of facade) layout.setBlind(id, 1)
      layout.updateBlinds(0, true)
      layout.root.updateMatrixWorld(true)
      const clearance = {}
      const intersections = []
      const testCamera = camera.clone()
      const closeOrigin = new T.Vector3(8.72, 1.56, 0)
      const short = clampCameraPos(closeOrigin, new T.Vector3(10, 1.56, 0.19),
        [{ floor: 0, minX: 8.5, maxX: 8.8, minZ: 0, maxZ: 0.2 }])
      if (short.distanceTo(closeOrigin) > 0.21) throw Error('Close obstacle pushed the camera beyond the requested position')
      if (facade.length !== 10) throw Error('Expected ten facade blinds')
      for (const id of facade) {
        const roller = layout.root.getObjectByName(id + '-roller')
        const cloth = roller.getObjectByName('roller-cloth')
        const bounds = new T.Box3().setFromObject(cloth)
        const east = id.startsWith('east-')
        const normal = new T.Vector3(east ? -1 : 0, 0, east ? 0 : 1)
        const center = bounds.getCenter(new T.Vector3())
        const origin = center.clone()
        if (east) origin.x = OFFICE_BOUNDS.right - 0.28
        else origin.z = OFFICE_BOUNDS.back + 0.28
        origin.y = 1.56
        let minimum = Infinity
        let samples = 0
        for (const aspect of [0.8, 16 / 9, 32 / 9]) {
          testCamera.aspect = aspect
          testCamera.fov = aspect < 0.85 ? 80 : 68
          testCamera.updateProjectionMatrix()
          for (const distance of [1.4, 4.8]) {
            for (let angle = -75; angle <= 75; angle += 5) {
              const offset = normal.clone().applyAxisAngle(new T.Vector3(0, 1, 0), T.MathUtils.degToRad(angle))
              const desired = origin.clone().addScaledVector(offset, -distance)
              const pos = clampCameraPos(origin, desired, layout.colliders, facadeClearance(testCamera))
              testCamera.position.copy(pos)
              testCamera.lookAt(pos.clone().add(offset))
              testCamera.updateMatrixWorld()
              for (const x of [-1, 1]) for (const y of [-1, 1]) {
                const corner = new T.Vector3(x, y, -1).unproject(testCamera)
                minimum = Math.min(minimum, corner.sub(center).dot(normal))
                samples++
              }
            }
          }
        }
        clearance[id] = { minimum, samples }
        const panels = layout.root.getObjectsByProperty('name', id + '-roller')
        if (panels.length !== 2) throw Error('Missing upper or lower blind in ' + id)
        for (const panel of panels) {
          const fabric = new T.Box3().setFromObject(panel.getObjectByName('roller-cloth'))
          layout.root.traverse(mesh => {
            if (!mesh.isMesh || mesh.parent === panel) return
            const geometry = mesh.geometry
            if (!geometry.boundingBox) geometry.computeBoundingBox()
            const matrix = new T.Matrix4()
            for (let i = 0; i < (mesh.isInstancedMesh ? mesh.count : 1); i++) {
              if (mesh.isInstancedMesh) mesh.getMatrixAt(i, matrix)
              const box = geometry.boundingBox.clone().applyMatrix4(matrix).applyMatrix4(mesh.matrixWorld)
              if (!box.intersectsBox(fabric)) continue
              intersections.push([id, mesh.name || mesh.parent.name, box.min.toArray(), box.max.toArray()])
            }
          })
        }
      }
      if (intersections.length || Object.values(clearance).some(item => !(item.minimum > 0.05))) {
        throw Error('Insufficient blind clearance: ' + JSON.stringify({ intersections, clearance }))
      }
      capture('corner', [7.28, 2.33, -6.23], [8.91, 2.54, -7.9])
      capture('led-edge', [2.29, 2.47, -5.73], [2.04, 2.7, -7.86])
      capture('director', [-5.6, 5.42, -1.62], [8.75, 4.72, -4.63])
      for (const id of facade) layout.setBlind(id, 0)
      layout.updateBlinds(0, true)
      const inside = [[4.2, 2.2, 0.05], [8.9, 2.25, -4.2]]
      const outside = [[12.5, 3.68, -8.0], [7.00, 2.76, -3.48]]
      capture('open', ...inside)
      layout.setBlind('east-2', 0.5)
      layout.updateBlinds(0.05)
      const midTravel = layout.getBlindLevels()['east-2'].travel
      if (!(midTravel > 0 && midTravel < 0.5)) throw new Error('Half closure did not animate')
      layout.updateBlinds(0, true)
      capture('half', ...inside)
      layout.setBlind('east-2', 1)
      layout.setBlind('east-3', 0.5)
      layout.updateBlinds(0, true)
      capture('closed', ...inside)
      capture('outside', ...outside)
      layout.setNight(true)
      scene.environmentIntensity = 0.14
      city.setNight(true)
      capture('night', ...inside)
      capture('outside-night', ...outside)
      layout.setGraphics('performance', 0)
      renderer.shadowMap.enabled = false
      capture('low', ...inside)
      return { shots, results: { clearance, intersections, midTravel, blinds: layout.getBlindLevels(), renders: renderStats } }
    }
    if (roomPreview === 'chair-types') {
      const types = [
        ['ergonomic-work-chair', 'work', [-0.95, 1.22, 1.55], 12],
        ['meeting-chair', 'meeting', [1.55, 1.19, -1.22], 6],
        ['pantry-stool', 'bar', [-0.99, 1.36, 1.18], 2],
        ['executive-guest-chair', 'guests', [-1.74, 1.28, -0.86], 2],
        ['executive-chair', 'executive', [1.19, 1.27, 0.71], 1],
      ]
      const counts = {}
      for (const [name, view, offset, expected] of types) {
        const seats = layout.root.getObjectsByProperty('name', name)
        if (seats.length !== expected) throw new Error(`${name}: expected ${expected}, found ${seats.length}`)
        const sample = seats[0]
        const center = sample.getWorldPosition(new T.Vector3())
        capture(view, center.clone().add(new T.Vector3(...offset)).toArray(), center.clone().add(new T.Vector3(0, 0.52, 0)).toArray())
        const height = new T.Box3().setFromObject(sample).getSize(new T.Vector3()).y
        counts[view] = { count: seats.length, height, casters: sample.userData.casters ?? 0, meshBack: sample.userData.meshBack ?? false }
      }
      if (!counts.work.meshBack || counts.work.casters !== 5 || counts.bar.height < 0.70 || counts.executive.height <= counts.work.height) {
        throw new Error(`Chair types no longer meet their intended proportions: ${JSON.stringify(counts)}`)
      }
      return { shots, results: counts }
    }
    if (roomPreview === 'palette') {
      const views = {
        lobby: [[2.82, 1.85, 10.93], [-0.95, 1.52, 13.89]],
        entrance: [[0.48, 2.01, 9.78], [0.42, 1.35, -2.8]],
        meeting: [[-7.5, 1.97, -2.43], [-10.4, 1.24, -5.56]],
        pantry: [[-8.90, 1.84, 7.46], [-12.43, 1.37, 7.13]],
        lounge: [[1.92, 1.91, 8.32], [5.50, 1.05, 8.53]],
        suite: [[-5.38, 5.77, -1.82], [-9.18, 4.83, -5.62]],
      }
      for (const [name, [position, aim]] of Object.entries(views)) capture(name, position, aim)
      layout.setNight(true)
      capture('night', ...views.entrance)
      layout.setGraphics('performance', 0)
      renderer.shadowMap.enabled = false
      layout.setNight(false)
      capture('low', ...views.entrance)
      const accents = layout.root.getObjectsByProperty('name', 'crewdeck-enamel-accent')
      return { shots, results: { ...renderStats, accents: accents.length, sharedEnamel: new Set(accents.map(accent => accent.material)).size } }
    }
    if (roomPreview === 'scale') {
      scene.updateMatrixWorld(true)
      const bounds = object => new T.Box3().setFromObject(object)
      const ySpan = object => bounds(object).getSize(new T.Vector3()).y
      function avatarHeight(rig) {
        const box = new T.Box3()
        const vertex = new T.Vector3()
        rig.root.updateMatrixWorld(true)
        rig.root.traverseVisible(mesh => {
          if (!mesh.isSkinnedMesh) return
          for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
            box.expandByPoint(mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld))
          }
        })
        return box.getSize(vertex).y
      }
      const heights = {
        doors: Object.fromEntries(layout.doors.map(door => [door.id, ySpan(door.pivot)])),
        headGaps: layout.doors.filter(door => door.id === 'meeting-door' || door.id === 'director-door')
          .flatMap(door => door.pivot.parent.children.filter(child => child.name === 'partition-door-header')
            .map(header => bounds(header).min.y - bounds(door.pivot).max.y)),
        worktops: layout.root.children.filter(object => /^workstation-[A-C][1-4]$/.test(object.name))
          .map(station => bounds(station.getObjectByName('workstation-desktop') || station.children[0]).max.y),
        directorDesk: bounds(layout.root.getObjectByName('executive-desktop')).max.y - OFFICE_BOUNDS.upperY,
        meetingTable: bounds(layout.root.getObjectByName('meeting-table')).max.y,
        workSeats: layout.stations.map(station => {
          const ray = new T.Raycaster(station.chair.getWorldPosition(new T.Vector3()).add(new T.Vector3(0, 0.57, 0)), new T.Vector3(0, -1, 0))
          return ray.intersectObject(station.chair, true)[0]?.point.y
        }),
        roomCeilings: layout.root.getObjectsByProperty('name', 'ceiling-luminaire-diffusers')
          .filter(mesh => mesh.parent.position.x < -3.2 && mesh.parent.position.z < 4.3)
          .map(mesh => bounds(mesh).min.y - (mesh.parent.position.y > OFFICE_BOUNDS.upperY ? OFFICE_BOUNDS.upperY : 0)),
        openPlanCeiling: OFFICE_BOUNDS.roofY,
        avatars: {},
      }
      const rig = createCharacterRig('director', assets.getAvatar)
      await rig.setModel()
      rig.applyPose('stand', 0, 0, true)
      scene.add(rig.root)
      heights.avatars.director = avatarHeight(rig)
      for (const role of ['codex', 'antigravity', 'claude-code', 'opencode', 'hermes', 'deepseek', 'openclaw']) {
        const avatar = createCharacterRig(role, assets.getAvatar)
        await avatar.setModel()
        avatar.applyPose('stand', 0, 0, true)
        heights.avatars[role] = avatarHeight(avatar)
        avatar.dispose()
      }
      const director = layout.doors.find(door => door.id === 'director-door')
      if (director.open) layout.toggleDoor(director)
      layout.updateDoors(0, true)
      rig.root.position.set(-4.6, OFFICE_BOUNDS.upperY, 2.18)
      capture('director-door', [-6.38, 5.33, 3.17], [-4.55, 5.07, 1.50])
      rig.root.position.set(-8.1, 0, -0.98)
      capture('meeting-door', [-6.68, 1.63, 0.51], [-8.32, 1.41, -1.60])
      rig.root.position.set(0.22, 0, 9.92)
      rig.root.rotation.y = Math.PI
      capture('entrance-door', [-2.09, 1.71, 8.45], [0.16, 1.45, 10.47])
      rig.root.position.set(3.18, 0, -1.86)
      capture('workstation', [1.76, 1.70, -1.03], [4.40, 0.91, -2.68])
      return { shots, results: heights }
    }
    if (roomPreview === 'board') {
      const board = layout.ledScreenMesh.getWorldPosition(new T.Vector3())
      const dataset = {
        gitReadState: 'ready', scopeTitle: 'Văn phòng mẫu', fileText: 'src/office/bo-tri-van-phong.js',
        fileSource: 'Git phát hiện · chưa xác định agent', branch: 'main', commitText: 'a1b2c3d',
        countText: '3 tệp thay đổi · 1 kho mã đang theo dõi',
      }
      layout.updateBoard(dataset)
      const front = [board.x, 1.69, board.z + 4]
      const oblique = [board.x + 1.82, 1.69, board.z + Math.sqrt(16 - 1.82 ** 2)]
      capture('front', front, board.toArray())
      capture('oblique', oblique, board.toArray())
      layout.updateBoard({ ...dataset, gitReadState: 'error', connectionLabel: 'Có kho mã chưa đọc được' })
      capture('error', front, board.toArray())
      layout.setNight(true)
      layout.updateBoard(dataset)
      capture('night', oblique, board.toArray())
      const canvas = layout.ledScreenMesh.material.map.image
      return { shots, results: { distance: 4, canvas: [canvas.width, canvas.height], renders: renderStats } }
    }
    if (roomPreview === 'blind-reach') {
      const director = createDirectorController(scene, layout, assets.getAvatar)
      await director.rig.setModel()
      let wrist
      director.rig.root.traverse(node => { if (node.isBone && /RightHand$/.test(node.name)) wrist = node })
      const results = {}
      for (const { blindId, pos, control } of layout.interactables.filter(item => item.type === 'blind')) {
        director.teleport(pos)
        let presses = 0
        const started = director.operateControl(control, () => presses++)
        let gap = null
        let pulled = false
        for (let frame = 0; frame < 200 && director.state.controlMotion; frame++) {
          director.step(1 / 60, 0, 0, 0, frame / 60, false)
          const time = director.state.controlMotion?.time
          if (time >= 0.76 && !pulled && blindId === 'east-3') {
            pulled = true
            capture('pull', [8.66, 1.43, 1.10], control.target.clone().add(new T.Vector3(-0.25, -0.22, 0)).toArray())
          }
          if (time >= 0.46 && gap === null) {
            gap = wrist.getWorldPosition(new T.Vector3()).distanceTo(control.target)
            if (['east-3', 'meeting', 'north-2'].includes(blindId)) {
              const cameraPos = new T.Vector3(-1.48, 0.22, 0.01).applyAxisAngle(new T.Vector3(0, 1, 0), control.yaw).add(control.target)
              capture(blindId, cameraPos.toArray(), control.target.clone().lerp(director.state.pos, 0.18).toArray())
            }
          }
        }
        results[blindId] = { started, presses, gap, finished: !director.state.controlMotion }
        if (!started || presses !== 1 || gap === null || gap > 0.06 || director.state.controlMotion) {
          throw new Error(`Failed to reach ${blindId}: ${JSON.stringify(results[blindId])}`)
        }
        if (blindId === 'east-3') capture('release', [8.66, 1.43, 1.10], control.target.clone().add(new T.Vector3(-0.25, -0.22, 0)).toArray())
        director.teleport(pos)
        director.operateControl(control, () => { throw new Error('Cancelled pull activated') })
        director.step(1 / 60, 1, 0, 0, 0, false)
        if (director.state.controlMotion) throw new Error('Walking did not cancel blind motion')
      }
      if (Object.keys(results).length !== 11) throw new Error('Expected ten window controls and one meeting room control')
      return { shots, results }
    }
    if (roomPreview === 'zone-sun') {
      const views = [
        ['executive', 'east-2', [-5.37, 5.86, -2.11], [-8.44, 4.20, -5.03]],
        ['agents', 'east-5', [8.35, 2.15, 4.75], [4.83, 0.42, 2.20]],
        ['pantry', 'east-6', [-7.25, 2.16, 5.2], [-11.52, 0.78, 7.13]],
      ]
      camera.fov = 65
      camera.updateProjectionMatrix()
      layout.setNight(false)
      layout.updateSun(Date.UTC(2026, 2, 21, -1, 35))
      const canvas = document.createElement('canvas')
      canvas.width = 1120
      canvas.height = 720
      const context = canvas.getContext('2d', { willReadFrequently: true })
      for (const [quality, size] of [['high', 1536], ['performance', 0]]) {
        renderer.shadowMap.enabled = Boolean(size)
        layout.setGraphics(quality, size)
        for (const [zone, blind, position, aim] of views) {
          let baseline
          for (const level of [0, 1]) {
            layout.setBlind(blind, level)
            layout.updateBlinds(0, true)
            for (const [id, state] of Object.entries(layout.getBlindLevels())) {
              if (state.travel !== (id === blind ? level : 0)) throw Error('Unexpected blind change in ' + zone + ': ' + id)
            }
            const name = quality + '-' + zone + '-' + level
            capture(name, position, aim)
            context.drawImage(renderer.domElement, 0, 0)
            const data = context.getImageData(0, 300, 1120, 420).data
            if (!level) baseline = data
            else {
              let shaded = 0
              for (let i = 0; i < data.length; i += 4) if (baseline[i] - data[i] >= 4) shaded++
              renderStats[name].shaded = shaded
              renderStats[name].blind = blind
            }
          }
          layout.setBlind(blind, 0)
          layout.updateBlinds(0, true)
        }
      }
      const mezzWash = layout.root.getObjectByName('shadowless-mezzanine-light')
      renderStats.mezzanine = { dawn: Boolean(mezzWash?.visible) }
      layout.setNight(true)
      renderStats.mezzanine.night = Boolean(mezzWash?.visible)
      layout.setNight(false)
      layout.updateSun(Date.UTC(2026, 2, 21, 5))
      renderStats.mezzanine.noon = Boolean(mezzWash?.visible)
      layout.updateSun(Date.UTC(2026, 2, 21, -1, 35))
      layout.setGraphics('balanced', 1024)
      renderStats.mezzanine.withShadows = Boolean(mezzWash?.visible)
      return { shots, results: renderStats }
    }
    if (roomPreview === 'meeting-view') {
      const { buildSaigon } = await import('/saigon.js')
      const city = buildSaigon(scene, layout.sunlightDirection)
      city.setWaterMode('reflections')
      layout.setGraphics('high', 1536)
      camera.far = 2200
      camera.fov = 51
      camera.updateProjectionMatrix()
      const rig = createCharacterRig('director', assets.getAvatar)
      await rig.setModel()
      scene.add(rig.root)
      rig.root.rotation.y = Math.PI
      layout.setNight(false)
      city.setNight(false)
      layout.updateSun(Date.UTC(2026, 2, 21, 0))
      for (let i = 0; i <= 30; i++) {
        const elapsed = i / 30
        rig.root.position.set(-7.72, 0, -4.08 - elapsed * 1.72)
        rig.applyPose('walk', elapsed, 1 / 30, false, 1.72)
        layout.updateAmbientScreens(elapsed, false, false)
        city.frame(elapsed)
        if (i % 10 === 0) capture('walk-' + i, [-12.80, 2.31, -2.20], [-8.89, 0.91, -4.94])
      }
      rig.root.visible = false
      layout.setNight(true)
      city.setNight(true)
      scene.environmentIntensity = 0.14
      camera.fov = 38
      camera.updateProjectionMatrix()
      for (const level of [0, 1]) {
        layout.setBlind('meeting', level)
        layout.updateBlinds(0, true)
        capture('night-' + level, [-8.58, 1.67, -6.78], [8.2, 1.52, -1.24])
        camera.fov = 58
        camera.updateProjectionMatrix()
        const view = [[-10.75, 2.96, -7.22], [-6.7, 1.42, -4.84]]
        capture('glass-' + level, ...view)
        const ctx = new OffscreenCanvas(1120, 720).getContext('2d', {willReadFrequently: true})
        const pixels = () => {
          ctx.drawImage(renderer.domElement, 0, 0)
          return ctx.getImageData(0, 0, 1120, 720).data
        }
        const actual = pixels()
        let water
        scene.traverse(node => { if (node.isWater) water = node })
        water.visible = false
        renderer.render(scene, camera)
        const dry = pixels()
        water.visible = true
        let visible = 0
        for (let i = 0; i < dry.length; i += 4) if (Math.abs(actual[i + 2] - dry[i + 2]) > 3) visible++
        renderStats['glass-' + level].waterPixels = visible
        camera.fov = 38
        camera.updateProjectionMatrix()
      }
      return { shots, results: renderStats }
    }
    if (roomPreview === 'meeting-city') {
      const { buildSaigon } = await import('/saigon.js')
      const city = buildSaigon(scene, layout.sunlightDirection)
      camera.far = 2200
      camera.fov = 60
      camera.updateProjectionMatrix()
      const view = [[-12.98, 1.6, -4.4], [-6.8, 1.25, -4.65]]
      for (const [quality, size] of [['high', 1536], ['balanced', 1024], ['performance', 0]]) {
        city.setWaterMode({ high: 'reflections', balanced: 'waves', performance: 'static' }[quality])
        renderer.shadowMap.enabled = Boolean(size)
        layout.setGraphics(quality, size)
        for (const hour of quality === 'high' ? [7, 12, 16, 20] : [7, 20]) {
          const night = hour === 20
          scene.environmentIntensity = night ? 0.14 : 0.48
          city.setNight(night)
          layout.setNight(night)
          layout.updateSun(Date.UTC(2026, 2, 21, hour - 7))
          city.frame(1)
          for (const level of [0, 1]) {
            layout.setBlind('meeting', level)
            layout.updateBlinds(0, true)
            layout.updateAmbientScreens(1, false, false)
            const name = quality + '-' + hour + '-' + level
            capture(name, ...view)
            const dust = layout.root.getObjectByName('meeting-sun-dust')
            renderStats[name].dust = dust?.visible ? dust.geometry.drawRange.count : 0
            if (quality === 'performance' && hour === 7 && level === 0) {
              layout.setGraphics('performance', 1024)
              if (dust?.visible) throw Error('Low graphics with shadows must still hide dust')
              layout.setGraphics('performance', 0)
            }
            if (night && level === 1 && quality === 'balanced') {
              layout.toggleCeiling()
              capture('night-off', ...view)
              layout.toggleCeiling()
            }
          }
        }
      }
      return { shots, results: renderStats }
    }
    if (roomPreview === 'river-light') {
      const { buildSaigon } = await import('/saigon.js')
      const city = buildSaigon(scene, layout.sunlightDirection)
      camera.far = 2200
      camera.fov = 68
      camera.updateProjectionMatrix()
      const view = [[10, 4, -2], [80, -3, -32]]
      const sky = scene.children.find(child => child.material?.uniforms?.sunDir)
      const water = []
      const directions = {}
      for (const mode of ['static', 'waves', 'reflections']) {
        city.setWaterMode(mode)
        city.setNight(false)
        layout.setNight(false)
        for (const hour of [7, 16]) {
          layout.updateSun(Date.UTC(2026, 5, 21, hour - 7))
          city.frame(1)
          capture(`${mode}-${hour}`, ...view)
          const direction = sky.material.uniforms.sunDir.value
          if (hour === 7 ? direction.x < 0.8 : direction.x > -0.7) throw new Error('Sky does not follow solar time')
          directions[hour] = direction.toArray()
        }
      }
      scene.traverse(child => { if (child.isWater) water.push(child) })
      if (water.length !== 1 || water[0].material.uniforms.sunDirection.value !== layout.sunlightDirection) throw new Error('River reflection lost sunlight direction')
      const reflections = {}
      const originalTarget = renderer.setRenderTarget
      let passes = 0
      renderer.setRenderTarget = function (target, ...args) {
        if (target?.texture === water[0].material.uniforms.mirrorSampler.value) passes++
        return originalTarget.call(this, target, ...args)
      }
      function checkMirror(name, time, expected, shadowRefresh = false) {
        const before = passes
        city.frame(time, shadowRefresh)
        renderer.render(scene, camera)
        if (!scene.matrixWorldAutoUpdate) throw Error('Scene updates were left disabled')
        reflections[name] = passes - before
        if (reflections[name] !== expected) throw Error(name + ': unexpected mirror pass count ' + reflections[name])
      }
      checkMirror('stationary', 1.01, 0)
      checkMirror('shadowRefresh', 1.048, 0, true)
      checkMirror('refresh', 1.05, 1)
      camera.rotation.y += 0.05
      checkMirror('rotate', 1.051, 1, true)
      camera.fov -= 3
      camera.updateProjectionMatrix()
      checkMirror('zoom', 1.052, 1)
      camera.position.x += 0.2
      checkMirror('move', 1.053, 1)
      layout.updateSun(Date.UTC(2026, 5, 21, 9, 1))
      checkMirror('sun', 1.054, 1)
      city.setWaterMode('static')
      city.setWaterMode('reflections')
      checkMirror('restore', 1.055, 1)
      city.setNight(true)
      layout.setNight(true)
      checkMirror('night', 1.056, 1)
      checkMirror('shadowDeadline', 1.125, 1, true)
      renderer.setRenderTarget = originalTarget
      camera.fov = 68
      camera.updateProjectionMatrix()
      capture('night', ...view)
      if (renderer.info.programs.some(program => program.diagnostics?.runnable === false)) throw new Error('River shader failed to compile')
      return { shots, results: { renderStats, directions, reflections } }
    }
    if (roomPreview === 'sunlight') {
      const view = [[-0.45, 2.21, 5.15], [5.89, 0.47, -2.09]]
      layout.setNight(false)
      for (const quality of ['high', 'performance']) {
        renderer.shadowMap.enabled = quality === 'high'
        layout.setGraphics(quality, renderer.shadowMap.enabled ? 1536 : 0)
        for (const [hour, level] of [[8, 0], [8, 0.5], [8, 1], [12, 0], [16, 0]]) {
          layout.updateSun(Date.UTC(2026, 5, 21, hour - 7))
          for (const id of Object.keys(layout.getBlindLevels())) layout.setBlind(id, level)
          layout.updateBlinds(0, true)
          capture(`${quality}-${hour}-${level}`, ...view)
        }
      }
      return { shots, results: renderStats }
    }
    if (roomPreview === 'twilight') {
      const { buildSaigon } = await import('/saigon.js')
      const city = buildSaigon(scene, layout.sunlightDirection)
      camera.far = 2200
      camera.fov = 60
      camera.updateProjectionMatrix()
      const view = [[-1.48, 2.28, 9.17], [4.20, 0.49, 5.72]]
      const floor = new OffscreenCanvas(1120, 720).getContext('2d', { willReadFrequently: true })
      function floorPixels() {
        floor.drawImage(renderer.domElement, 0, 0)
        return floor.getImageData(10, 450, 500, 260).data
      }
      for (const [quality, size] of [['high', 1536], ['performance', 0]]) {
        renderer.shadowMap.enabled = Boolean(size)
        layout.setGraphics(quality, size)
        city.setWaterMode(size ? 'reflections' : 'static')
        for (const [label, hour, mix] of [['morning', 6.6, 0], ['sun', 7.25, 0], ['noon', 12, 0], ['afternoon', 16, 0], ['dusk', 16, 0.5], ['night', 16, 1], ['return', 6.6, 0]]) {
          layout.updateSun(Date.UTC(2026, 2, 21, -7, Math.round(hour * 60)))
          layout.setNight(mix)
          city.setNight(mix)
          city.frame(1)
          scene.environmentIntensity = 0.48 * (1 - mix) + 0.14 * mix
          capture(quality + '-' + label, ...view)
          if (label === 'morning' || label === 'sun' || label === 'noon') {
            const open = floorPixels()
            const setEast = level => {
              for (let i = 1; i <= 7; i++) layout.setBlind('east-' + i, level)
              layout.updateBlinds(0, true)
            }
            setEast(1)
            capture(quality + '-' + label + '-closed', ...view)
            const closed = floorPixels()
            const delta = []
            for (let i = 0; i < open.length; i += 4) delta.push(open[i] - closed[i])
            delta.sort((a, b) => a - b)
            renderStats[quality + '-' + label].floorRed = {
              median: delta[65000], p90: delta[117000], lit: delta.filter(v => v >= 8).length,
            }
            setEast(0)
          }
        }
        if (shots[quality + '-morning'] !== shots[quality + '-return']) throw Error('Daylight was not restored for ' + quality)
      }
      return { shots, results: renderStats }
    }
    if (roomPreview === 'lighting') {
      const views = {
        riverDesks: [[-0.45, 2.21, 5.15], [5.89, 0.47, -2.09]],
        entrance: [[-1.48, 2.28, 9.17], [4.20, 0.49, 5.72]],
        executive: [[-5.37, 5.86, -2.11], [-8.44, 4.20, -5.03]],
        finishes: [[6.64, 1.64, 5.05], [8.28, 0.83, 7.98]],
      }
      const fallback = layout.root.getObjectByName('shadowless-window-light')
      layout.setGraphics('high', 1536)
      const highUsesWindowShadows = fallback?.visible === false
      for (const [name, [position, aim]] of Object.entries(views)) capture(`${name}-day`, position, aim)
      layout.setNight(true)
      for (const [name, [position, aim]] of Object.entries(views)) capture(`${name}-night`, position, aim)
      renderer.shadowMap.enabled = false
      layout.setGraphics('performance', 0)
      layout.setNight(false)
      capture('riverDesks-low', ...views.riverDesks)
      const lowUsesFallback = fallback?.visible === true
      layout.setNight(true)
      const nightDisablesFallback = fallback?.visible === false
      capture('riverDesks-low-night', ...views.riverDesks)
      renderStats.behavior = { highUsesWindowShadows, lowUsesFallback, nightDisablesFallback }
      return { shots, results: renderStats }
    }
    if (roomPreview === 'lobby') {
      const views = {
        elevators: [[-2.55, 1.72, 10.87], [-0.23, 1.54, 14.02]],
        threshold: [[-2.05, 1.73, 13.62], [0.27, 1.33, 9.94]],
        arrival: [[1.44, 1.68, 13.32], [0, 1.46, 9.55]],
        office: [[1.92, 1.65, 7.90], [0, 1.45, 10.82]],
      }
      for (const [name, [position, aim]] of Object.entries(views)) capture(name, position, aim)
      const door = layout.doors.find(item => item.id === 'office-entrance-door')
      if (door) {
        layout.toggleDoor(door)
        layout.updateDoors(0, true)
        capture('closed', ...views.arrival)
        layout.toggleDoor(door)
        layout.updateDoors(0, true)
        const lobbyFloor = layout.root.getObjectByName('elevator-lobby-floor')
        const floorBounds = new T.Box3().setFromObject(lobbyFloor)
        const leaves = layout.root.getObjectsByProperty('name', 'entrance-glass-leaf')
        renderStats.lobby = {
          flushAtThreshold: Math.abs(floorBounds.min.z - OFFICE_BOUNDS.front) < 0.001 && Math.abs(floorBounds.max.y) < 0.001,
          walkableFloor: layout.walkSurfaces.includes(lobbyFloor),
          pairedLeaves: leaves.length === 2 && Math.abs(leaves[0].rotation.y + leaves[1].rotation.y) < 0.001,
          elevatorSurrounds: layout.root.getObjectsByProperty('name', 'elevator-surround').length,
        }
      }
      layout.setNight(true)
      capture('night', ...views.elevators)
      return { shots, results: renderStats }
    }
    if (roomPreview === 'executive') {
      layout.updateDirectorName('Trần Nhật Duy')
      const views = {
        desk: [[-6.37, 5.51, -2.33], [-8.66, 4.38, -4.66]],
        chair: [[-7.03, 5.16, -5.70], [-8.46, 4.46, -4.65]],
        guests: [[-6.82, 5.43, -2.05], [-9.57, 4.38, 0.0]],
        'guest-wide': [[-8.53, 5.58, -3.00], [-8.68, 4.41, -0.21]],
        rail: [[-5.18, 5.35, -5.34], [3.00, 1.40, -4.83]],
        door: [[-5.40, 5.32, 3.42], [-4.21, 5.25, 1.48]],
      }
      for (const [name, [position, aim]] of Object.entries(views)) capture(name, position, aim)
      layout.setNight(true)
      capture('night', ...views.guests)
      const director = createDirectorController(scene, layout, assets.getAvatar)
      await director.rig.setModel()
      layout.setNight(false)
      const seating = {}
      for (const [id, view] of [['director-desk-chair', 'chair'], ['director-guest-sofa', 'guests']]) {
        const seat = layout.interactables.find(item => item.id === id)
        director.teleport(seat.standPos)
        if (!director.sitAt({ pos: seat.seatPos, rotY: seat.seatRotY, standPos: seat.standPos, pose: seat.seatPose, chair: seat.chair })) throw new Error(`Cannot approach ${id}`)
        for (let frame = 0; frame < 180; frame++) director.step(1 / 60, 0, 0, 0, frame / 60)
        seating[id] = Boolean(director.state.sitSpot && director.state.pos.equals(seat.seatPos))
        capture(`${view}-seated`, ...views[view])
        if (!director.standUp()) throw new Error(`Cannot stand up from ${id}`)
        for (let frame = 0; frame < 120; frame++) director.step(1 / 60, 0, 0, 0, frame / 60)
        if (director.state.sitSpot) throw new Error(`Standing motion did not finish at ${id}`)
      }
      renderStats.seating = seating
      return { shots, results: renderStats }
    }
    if (roomPreview === 'finishes') {
      const views = {
        entry: [[0.0, 1.95, 8.6], [-6.5, 1.12, 9.8]],
        agents: [[0.0, 2.5, 1.25], [5.4, 0.75, -1.5]],
        library: [[-8.35, 1.7, 2.05], [-12.88, 1.35, 1.3]],
        suite: [[-5.15, 5.52, -0.3], [-8.7, 4.74, -7.7]],
        lounge: [[6.7, 1.87, 9.65], [8.12, 0.86, 5.35]],
      }
      for (const [name, [position, aim]] of Object.entries(views)) capture(name, position, aim)
      renderer.shadowMap.enabled = false
      layout.setGraphics('performance', 0)
      capture('agents-low', ...views.agents)
      const count = name => layout.root.getObjectsByProperty('name', name).length
      const carpets = layout.root.getObjectsByProperty('name', 'workstation-carpet')
      const library = layout.root.getObjectByName('director-library')
      const finishes = {
        workCarpets: carpets.length,
        carpetsClearOfWalkMesh: carpets.every(carpet => !layout.walkSurfaces.includes(carpet) && carpet.position.y < 0.01),
        plants: count('floor-plant'),
        wallPrints: ['entry-river-print', 'west-material-print', 'director-river-print'].reduce((n, name) => n + count(name), 0),
        books: library?.children.reduce((n, child) => n + (child.isInstancedMesh ? child.count : 0), 0) ?? 0,
      }
      return { shots, results: { ...renderStats, finishes } }
    }
    if (roomPreview === 'ceiling') {
      const views = {
        entrance: [[0, 1.83, 9.27], [1.25, 5.40, 2.90]],
        agents: [[5.5, 1.78, 4.06], [3.45, 6.55, -2.87]],
        meeting: [[-7.30, 1.76, -2.17], [-10.0, 3.23, -5.16]],
        director: [[-5.21, 5.23, 0.97], [-8.90, 6.97, -3.46]],
      }
      const bays = layout.root.getObjectsByProperty('name', 'acoustic-ceiling-bay')
      const grilleDetail = layout.root.getObjectByName('ceiling-fine-details')
      const total = name => bays.flatMap(bay => bay.getObjectsByProperty('name', name)).reduce((sum, mesh) => sum + mesh.count, 0)
      const diffuser = bays[0]?.getObjectByName('ceiling-luminaire-diffusers')?.material
      const dayColor = diffuser?.color.getHexString()
      for (const [name, [position, aim]] of Object.entries(views)) capture(name, position, aim)
      layout.setNight(true)
      const nightColor = diffuser?.color.getHexString()
      capture('night', ...views.agents)
      renderer.shadowMap.enabled = false
      layout.setGraphics('performance', 0)
      capture('low', ...views.agents)
      return { shots, results: { ...renderStats, fixtures: { bays: bays.length, diffusers: total('ceiling-luminaire-diffusers'), grilles: grilleDetail?.children.length ?? 0, vanesHiddenOnLow: grilleDetail?.visible === false, dayColor, nightColor } } }
    }
    if (roomPreview === 'lounge') {
      layout.updateAmbientScreens(0, false, false)
      capture('approach', [1.8, 1.93, 8.48], [5.45, 0.98, 8.03])
      capture('sofa', [3.20, 1.81, 6.98], [5.45, 0.59, 9.00])
      capture('seat-side', [2.40, 1.47, 7.58], [3.54, 0.82, 9.38])
      capture('tv', [5.40, 1.55, 9.34], [5.10, 1.23, 6.32])
      capture('game', [6.28, 1.75, 7.06], [7.90, 0.91, 8.28])
      capture('game-detail', [7.25, 1.42, 9.48], [8.25, 0.90, 8.50])
      layout.setNight(true)
      capture('night', [1.8, 1.93, 8.48], [5.45, 0.98, 8.03])
      const features = ['lounge-console', 'lounge-controller', 'lounge-led', 'lounge-beanbag', 'gaming-headphones', 'gaming-chair']
      const results = Object.fromEntries(features.map(name => [name, Boolean(layout.root.getObjectByName(name))]))
      results.shoeClearance = {}
      const vertex = new T.Vector3()
      for (const role of ['director', 'codex', 'antigravity', 'claude-code']) {
        const rig = createCharacterRig(role, assets.getAvatar)
        await rig.setModel()
        rig.applyPose('sit_movie', 0, 0, true)
        rig.root.updateMatrixWorld(true)
        let sole = Infinity
        rig.root.traverseVisible(mesh => {
          if (!mesh.isSkinnedMesh) return
          for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
            mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld)
            sole = Math.min(sole, vertex.y)
          }
        })
        if (!Number.isFinite(sole)) throw new Error(`Could not measure seated avatar for ${role}`)
        results.shoeClearance[role] = sole
        rig.dispose()
      }
      return { shots, results }
    }
    if (roomPreview === 'pantry') {
      capture('approach', [-7.9, 1.68, 5.26], [-11.45, 1.22, 7.30])
      capture('counter', [-9.68, 1.71, 8.48], [-12.45, 1.29, 7.09])
      capture('bar', [-8.78, 1.81, 9.96], [-10.96, 0.88, 7.44])
      const details = ['pantry-sink', 'pantry-menu', 'pantry-bar', 'pantry-fridge', 'pantry-espresso', 'pantry-shelf']
      return { shots, results: Object.fromEntries(details.map(name => [name, Boolean(layout.root.getObjectByName(name))])) }
    }
    const door = layout.doors.find(item => item.id === 'meeting-door')
    capture('hallway', [-6.55, 1.65, 1.18], [-9.55, 1.42, -2.30])
    capture('table', [-7.10, 2.26, -2.14], [-10.25, 1.26, -5.25])
    capture('whiteboard', [-8.38, 1.64, -5.36], [-10.05, 1.69, -7.84])
    layout.toggleDoor(door)
    layout.updateDoors(0, true)
    capture('open', [-7.67, 1.62, 0.31], [-8.89, 1.45, -2.55])
    const chairs = layout.root.getObjectsByProperty('name', 'meeting-chair').length
    const screen = Boolean(layout.root.getObjectByName('meeting-display'))
    const board = Boolean(layout.root.getObjectByName('meeting-whiteboard'))
    return { shots, results: { chairs, screen, board, doorOpened: door.open && door.collider.disabled } }
  }
  if (verifyChairs) {
    const station = layout.stations[0]
    const director = createDirectorController(scene, layout, assets.getAvatar)
    await director.rig.setModel()
    director.rig.root.visible = false
    const camera = new T.PerspectiveCamera(38, 1120 / 720, 0.05, 70)
    const origin = station.seatPos.clone()
    const shots = {}
    function capture(name, x, y, z, aimHeight) {
      camera.position.copy(origin).add(new T.Vector3(x, y, z))
      camera.lookAt(origin.clone().add(new T.Vector3(0, aimHeight, 0)))
      renderer.render(scene, camera)
      shots[name] = renderer.domElement.toDataURL('image/png').split(',')[1]
    }
    capture('back', -0.80, 0.99, 1.36, 0.56)
    capture('front', 0.94, 1.27, -0.84, 0.58)
    capture('base', -0.80, 0.68, 1.18, 0.29)
    const item = layout.interactables.find(item => item.id === 'desk-chair-0')
    director.teleport(station.approachPos)
    director.rig.root.visible = true
    if (!director.sitAt({ pos: item.seatPos, rotY: item.seatRotY, standPos: station.approachPos, chair: item.chair, pose: 'sit_work' })) {
      throw new Error('Could not approach work chair')
    }
    for (let i = 0; i < 180; i++) director.step(1 / 60, 0, 0, 0, i / 60)
    if (!director.state.sitSpot) throw new Error('Could not sit on work chair')
    capture('seated', 1.60, 1.24, 0.38, 0.85)
    return { shots, results: layout.stations.map(item => ({ index: item.index, ...item.chair.userData })) }
  }
  if (verifyStairs) {
    const director = createDirectorController(scene, layout, assets.getAvatar)
    await director.rig.setModel()
    const base = new T.Vector3(-5.5, 0, 9.53)
    const inside = new T.Vector3(-4.75, OFFICE_BOUNDS.upperY, 0.57)
    const door = layout.doors.find(door => door.id === 'director-door')
    const camera = new T.PerspectiveCamera(45, 1120 / 720, 0.05, 60)
    const shots = {}
    const results = []
    let time = 0
    function capture(name, position, look) {
      camera.position.set(...position)
      camera.lookAt(...look)
      renderer.render(scene, camera)
      shots[name] = renderer.domElement.toDataURL('image/png').split(',')[1]
    }
    function moveUntil(label, predicate, forward = 0, strafe = 0) {
      let maxHeightStep = 0
      for (let i = 0; i < 1250; i++) {
        const y = director.state.pos.y
        time += 1 / 60
        director.step(1 / 60, forward, strafe, 0, time)
        maxHeightStep = Math.max(maxHeightStep, Math.abs(y - director.state.pos.y))
        if (predicate(director.state.pos)) {
          results.push({ label, pos: director.state.pos.toArray(), maxHeightStep })
          return
        }
      }
      throw new Error(`${label}: stopped at ${director.state.pos.toArray()}`)
    }
    for (const side of ['left', 'right']) {
      const glass = layout.root.getObjectByName(`stair-glass-${side}`)
      const bounds = new T.Box3().setFromObject(glass)
      if (bounds.max.x - bounds.min.x > 0.001) throw new Error('Railing glass tilts across the stair lane')
    }
    director.teleport(base)
    moveUntil('WASD climbs stairs', pos => pos.y > 1.65, 1)
    capture('glass-ascent', [-5.12, 3.0, 9.45], [-5.50, 3.04, 4.80])
    moveUntil('WASD reaches landing', pos => pos.z < 3.84 && Math.abs(pos.y - OFFICE_BOUNDS.upperY) < 0.01, 1)
    moveUntil('WASD lines up with the doorway', pos => pos.x > -4.77, 0, 1)
    layout.toggleDoor(door)
    layout.updateDoors(0, true)
    for (let i = 0; i < 210; i++) director.step(1 / 60, 1, 0, 0, time += 1 / 60)
    if (director.state.pos.z < 1.86 || director.state.pos.z > 2.02) throw new Error('Closed glass door does not block the doorway')
    layout.toggleDoor(door)
    layout.updateDoors(0, true)
    moveUntil('WASD enters through the opened door', pos => pos.z < 1.0, 1)
    capture('opened-door', [-5.08, 5.28, 3.50], [-4.48, 5.30, 1.38])
    director.teleport(new T.Vector3(-1.15, 0, 7.2))
    director.walkTo(inside)
    moveUntil('Click enters the executive room from the office entrance', pos => pos.distanceTo(inside) < 0.15)
    director.walkTo(base)
    moveUntil('Click returns downstairs', pos => pos.distanceTo(base) < 0.15)
    director.teleport(base)
    director.walkTo(new T.Vector3(-5.5, OFFICE_BOUNDS.upperY / 2, 6.75))
    moveUntil('Click stops on a stair tread', pos => !director.state.walkQueue.length && Math.abs(pos.z - 6.75) < 0.13 && Math.abs(pos.y - OFFICE_BOUNDS.upperY / 2) < 0.12)
    director.walkTo(inside)
    moveUntil('Click continues from the middle stair into the room', pos => pos.distanceTo(inside) < 0.15)
    if (results.some(result => result.maxHeightStep > 0.08)) throw new Error('Floor height jumps at the stair connection')
    return { results, shots }
  }
  if (verifySignage) {
    await document.fonts.load('700 16px Manrope')
    layout.updateDirectorName('Trần Nhật Duy')
    const camera = new T.PerspectiveCamera(42, 1120 / 720, 0.05, 60)
    const closeups = {
      entry: [[1.75, 1.73, 7.75], [2.72, 1.75, OFFICE_BOUNDS.front - 0.1]],
      'director-landing': [[-5.48, 5.35, 4.02], [-4.30, 5.42, 1.50]],
      'director-left': [[-6.75, 5.35, 3.57], [-4.87, 5.43, 1.52]],
      'director-inside': [[-6.10, 5.38, -0.73], [-4.29, 5.42, 1.50]],
    }
    const shots = {}
    for (const [name, [position, aim]] of Object.entries(closeups)) {
      camera.position.set(...position)
      camera.lookAt(...aim)
      for (const night of [false, true]) {
        layout.setNight(night)
        renderer.render(scene, camera)
        shots[`${name}-${night ? 'night' : 'day'}`] = renderer.domElement.toDataURL('image/png').split(',')[1]
      }
    }
    layout.setNight(false)
    const desk = layout.interactables.find(item => item.id === 'director-desk-chair')
    const surface = layout.root.getObjectByName('executive-desktop')
    if (surface) {
      const box = new T.Box3().setFromObject(surface)
      const size = box.getSize(new T.Vector3())
      const center = box.getCenter(new T.Vector3())
      const forward = new T.Vector3(Math.sin(desk.seatRotY), 0, Math.cos(desk.seatRotY))
      const toDesk = center.sub(desk.seatPos).setY(0)
      if (size.x < size.z * 1.8 || toDesk.clone().normalize().dot(forward) < 0.999 || desk.seatPos.z >= box.min.z) {
        throw new Error('Executive desktop and chair do not share a centered seating axis')
      }
    }
    const aim = desk.seatPos.clone().add(new T.Vector3(0, 0.72, 0.57))
    const deskViews = {
      'desk-front': [-1.65, 1.22, 2.45],
      'desk-side': [2.55, 1.16, 0.32],
    }
    for (const [name, offset] of Object.entries(deskViews)) {
      camera.position.copy(aim).add(new T.Vector3(...offset))
      camera.lookAt(aim)
      renderer.render(scene, camera)
      shots[name] = renderer.domElement.toDataURL('image/png').split(',')[1]
    }
    const director = createDirectorController(scene, layout, assets.getAvatar)
    await director.rig.setModel()
    director.teleport(desk.standPos)
    if (!director.sitAt({ pos: desk.seatPos, rotY: desk.seatRotY, standPos: desk.standPos, pose: desk.seatPose, chair: desk.chair })) throw new Error('Director cannot approach the desk')
    for (let i = 0; i < 200; i++) director.step(1 / 60, 0, 0, 0, i / 60)
    if (!director.state.sitSpot || !director.state.pos.equals(desk.seatPos)) throw new Error('Director did not reach the seat')
    renderer.render(scene, camera)
    shots['desk-occupied'] = renderer.domElement.toDataURL('image/png').split(',')[1]
    return { shots, results: [] }
  }
  if (verifyReturnToWork) {
    const manager = createAgentManager(scene, layout, assets.getAvatar)
    const station = layout.stations[0]
    const lamp = layout.root.getObjectByName('station-0-work-lamp')
    const monitor = layout.root.getObjectByName('station-0-screen')
    const parkedCup = layout.root.getObjectByName('coffee-cup-on-counter')
    const camera = new T.PerspectiveCamera(42, 1120 / 720, 0.05, 70)
    const shots = {}
    const results = []
    const cases = [
      ['coffee', 0.03, 'Đang pha cà phê tại quầy'],
      ['nap', 0.37, 'Đang ngủ gục trên ghế'],
      ['movie', 0.62, 'Đang xem phim ở khu thư giãn'],
      ['game', 0.96, 'Đang chơi ở góc trò chơi'],
      ['en-route', 0.62, 'Đang di chuyển trong văn phòng'],
    ]
    for (const [name, random, initialLabel] of cases) {
      const info = { id: 'b8', name: 'Codex thử B8', provider: 'codex', status: 'idle', statusText: 'Đang rảnh' }
      const working = { ...info, status: 'working', statusText: 'Đang làm việc' }
      const originalRandom = Math.random
      Math.random = () => random
      try {
        manager.syncAgents([info])
        await assets.getAvatar({ role: 'codex' })
        let time = 0
        function step() {
          time += 0.02
          const ambient = manager.step(0.02, time, false)
          layout.updateAmbientScreens(time, ambient.gameActive, ambient.coffeeActive)
          return manager.getAgentStates()[0]
        }
        function capture(key, pos, offset) {
          camera.position.copy(pos).add(new T.Vector3(...offset))
          camera.lookAt(pos.clone().add(new T.Vector3(0, 1.0, 0)))
          renderer.render(scene, camera)
          shots[key] = renderer.domElement.toDataURL('image/png').split(',')[1]
        }
        let state
        for (let frame = 0; frame < 1500; frame++) {
          state = step()
          if (state.sceneActivityLabel === initialLabel) break
        }
        if (state.sceneActivityLabel !== initialLabel) throw new Error(`${name}: activity never started`)
        for (let n = 0; n < 36; n++) state = step()
        const dimScreen = monitor.material.color.r
        const dimLamp = lamp.material.color.getHex()
        manager.syncAgents([working])
        let putDown = false
        let walked = false
        let stood = false
        let sat = false
        let maxStep = 0
        let previous = state.pos
        for (let frame = 0; frame < 1550; frame++) {
          if (frame % 12 === 4) manager.syncAgents([working])
          state = step()
          maxStep = Math.max(maxStep, state.pos.distanceTo(previous))
          previous = state.pos
          putDown ||= state.sceneActivityLabel === 'Đang đặt ly xuống'
          stood ||= state.sceneActivityLabel === 'Đang đứng dậy'
          sat ||= state.sceneActivityLabel === 'Đang ngồi xuống'
          if (name === 'coffee' && putDown && !parkedCup.visible && frame === 22) capture('cup-lowering', state.pos, [0.6, 1.65, -1.75])
          if (state.sceneActivityLabel === 'Đang di chuyển trong văn phòng' && !walked) {
            if (lamp.material.color.getHex() !== dimLamp || monitor.material.color.r !== dimScreen) throw new Error(`${name}: desk lit before arrival`)
            walked = true
            if (name === 'coffee') capture('cup-on-counter', layout.coffeeSpot.agentWaitPos, [0.7, 1.75, -1.75])
          }
          if (state.sceneActivityLabel === 'Đang làm việc tại bàn') break
        }
        const returned = state.sceneActivityLabel === 'Đang làm việc tại bàn' && state.pos.distanceTo(station.seatPos) < 0.035
        const deskLit = monitor.material.color.r === 1 && dimScreen < 1 && lamp.material.color.getHex() === 0x5be3bd
        const cupParked = parkedCup.visible && !scene.getObjectByName('held-coffee-cup')?.visible
        const validMotion = (name === 'nap' || (walked && sat)) && (!['movie', 'game'].includes(name) || stood)
        if (!returned || !deskLit || !validMotion || maxStep > 0.09 || (name === 'coffee' && (!putDown || !cupParked))) {
          throw new Error(JSON.stringify({ name, returned, deskLit, putDown, cupParked, walked, stood, sat, maxStep, label: state.sceneActivityLabel }))
        }
        if (name === 'coffee') {
          for (let n = 0; n < 30; n++) step()
          const hand = scene.getObjectByName('held-coffee-cup').parent
          const first = hand.getWorldPosition(new T.Vector3())
          let keyTravel = 0
          for (let n = 0; n < 22; n++) {
            step()
            keyTravel = Math.max(keyTravel, hand.getWorldPosition(new T.Vector3()).distanceTo(first))
          }
          if (keyTravel < 0.002) throw new Error('Hands did not animate at the keyboard')
          capture('back-at-desk', station.seatPos, [1.60, 1.58, -1.55])
        }
        results.push({ name, returned, deskLit, putDown, walked, stood, sat, maxStep })
        manager.syncAgents([])
        layout.coffeeSpot.setCupParked(false)
      } finally { Math.random = originalRandom }
    }
    return { results, shots }
  }
  if (verifyLeisure) {
    const manager = createAgentManager(scene, layout, assets.getAvatar)
    const names = {
      'Đang pha cà phê tại quầy': 'coffee', 'Đang ngủ gục trên ghế': 'nap',
      'Đang xem phim ở khu thư giãn': 'movie', 'Đang chơi ở góc trò chơi': 'game',
    }
    const offsets = { coffee: [2.35, 1.60, -1.50], nap: [-1.7, 1.65, 1.55], movie: [-2.1, 1.55, -2.0], game: [-1.28, 1.45, -2.15] }
    const camera = new T.PerspectiveCamera(42, 1120 / 720, 0.05, 70)
    const shots = {}
    const results = []
    for (const seed of [74519, 95507]) {
      let rng = seed
      const originalRandom = Math.random
      Math.random = () => (rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0) / 4294967296
      try {
        const agents = ['idle', 'idle', 'idle', 'idle', 'idle', 'idle', 'working', 'last_seen', 'no_signal']
          .map((status, i) => ({ id: `b7-${i}`, name: `Codex ${i + 1}`, provider: 'codex', status }))
        manager.syncAgents(agents)
        await assets.getAvatar({ role: 'codex' })
        const runs = new Map(agents.map(agent => [agent.id, []]))
        for (let frame = 0; frame < 7500; frame++) {
          const time = frame * 0.04
          const ambient = manager.step(0.04, time, false)
          const concurrent = { game: 0, movie: 0, coffee: 0 }
          const states = manager.getAgentStates()
          for (const agent of states) {
            const history = runs.get(agent.id)
            const previous = history.at(-1)
            const kind = names[agent.sceneActivityLabel]
            if (!kind) {
              if (previous && previous.end == null) previous.end = time
              continue
            }
            if (agent.status !== 'idle') throw new Error(`${agent.id}: leisure without idle status`)
            if (kind in concurrent) concurrent[kind]++
            if (!previous || previous.end != null || previous.kind !== kind) {
              if (previous && previous.end == null) previous.end = time
              history.push({ kind, start: time })
            } else if (!shots[kind] && time - previous.start >= 1.5) {
              if (kind !== 'movie' && states.some(other => other.id !== agent.id && other.pos.distanceTo(agent.pos) < 1.35)) continue
              const offset = new T.Vector3(...offsets[kind])
              if (kind === 'nap') offset.applyAxisAngle(new T.Vector3(0, 1, 0), agent.rotY)
              camera.position.copy(agent.pos).add(offset)
              camera.lookAt(agent.pos.clone().add(new T.Vector3(0, kind === 'coffee' ? 1.0 : 0.85, 0)))
              layout.updateAmbientScreens(time, ambient.gameActive, ambient.coffeeActive)
              renderer.render(scene, camera)
              shots[kind] = renderer.domElement.toDataURL('image/png').split(',')[1]
            }
          }
          if (concurrent.coffee > 1 || concurrent.game > 1 || concurrent.movie > 2) throw new Error(`Conflicting leisure reservations at ${time}`)
        }
        const idleRuns = agents.filter(agent => agent.status === 'idle').map(agent => runs.get(agent.id))
        const firstStarts = idleRuns.map(history => history[0]?.start)
        const durations = idleRuns.flatMap(history => history.filter(run => run.end != null).map(run => run.end - run.start))
        const kinds = [...new Set(idleRuns.flatMap(history => history.map(run => run.kind)))].sort()
        if (idleRuns.some(history => history.length < 3) || kinds.length !== 4 || new Set(firstStarts).size < 5
          || durations.some(duration => duration < 13.9 || duration > 24.1) || Math.max(...durations) - Math.min(...durations) < 5) {
          throw new Error(JSON.stringify({ seed, kinds, firstStarts, counts: idleRuns.map(runs => runs.length), durations }))
        }
        results.push({ seed, kinds, firstStarts, durations: { min: Math.min(...durations), max: Math.max(...durations) }, activityCounts: idleRuns.map(history => history.length) })
        manager.syncAgents([])
      } finally { Math.random = originalRandom }
    }
    return { results, shots }
  }
  if (verifyAgentRoutes) {
    const manager = createAgentManager(scene, layout, assets.getAvatar)
    const obstacles = [...layout.colliders, ...layout.agentFurniture].filter(box => !box.disabled && !box.floor)
    const results = []
    const shots = {}
    let seed = 87041
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
    const destinations = [
      { name: 'pantry', choice: 0, label: 'Đang pha cà phê tại quầy' },
      { name: 'sofa', choice: 0.6, label: 'Đang xem phim ở khu thư giãn' },
      { name: 'gaming', choice: 0.99, label: 'Đang chơi ở góc trò chơi' },
    ]
    const schedule = Array.from({ length: 24 }, (_, i) => ({
      desk: i % layout.stations.length,
      destination: destinations[(i + Math.floor(i / layout.stations.length)) % destinations.length],
    }))
    for (let i = schedule.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1))
      const other = schedule[j]
      schedule[j] = schedule[i]
      schedule[i] = other
    }
    const originals = Math.random
    try {
      for (const { desk, destination } of schedule) {
        const info = { id: 'b6', name: 'Codex', provider: 'codex', status: 'working' }
        const fillers = Array.from({ length: desk }, (_, i) => ({ ...info, id: `fixture-${i}` }))
        manager.syncAgents([...fillers, info])
        manager.syncAgents([{ ...info, status: 'idle' }])
        Math.random = () => destination.choice
        await assets.getAvatar({ role: 'codex' })
        let elapsed = 0
        const route = { desk, destination: destination.name, walkingFrames: 0, collisions: 0, shadowUpdates: 0 }
        function runUntil(label, outbound) {
          for (let frame = 0; frame < 1800; frame++) {
            elapsed += 0.02
            manager.step(0.02, elapsed, false)
            if (frame % 5 === 0 && manager.consumeShadowChange()) route.shadowUpdates++
            const { pos, speed, sceneActivityLabel } = manager.getAgentStates()[0]
            if (sceneActivityLabel === label) return true
            if (speed <= 0.05 || sceneActivityLabel !== 'Đang di chuyển trong văn phòng') continue
            route.walkingFrames++
            if (obstacles.some(box => pos.x > box.minX - 0.26 && pos.x < box.maxX + 0.26 && pos.z > box.minZ - 0.26 && pos.z < box.maxZ + 0.26)) route.collisions++
            if (outbound && !shots[destination.name] && route.walkingFrames === 165) {
              const camera = new T.PerspectiveCamera(50, 1120 / 720, 0.05, 70)
              camera.position.copy(pos).add(new T.Vector3(-2.7, 2.7, 2.5))
              camera.lookAt(pos.clone().add(new T.Vector3(0, 0.85, 0)))
              renderer.render(scene, camera)
              shots[destination.name] = renderer.domElement.toDataURL('image/png').split(',')[1]
            }
          }
          route.lastPos = manager.getAgentStates()[0].pos.toArray()
          return false
        }
        route.arrived = runUntil(destination.label, true)
        manager.syncAgents([info])
        route.returned = route.arrived && runUntil('Đang làm việc tại bàn', false)
          && manager.getAgentStates()[0].pos.distanceTo(layout.stations[desk].seatPos) < 0.035
        results.push(route)
        manager.consumeShadowChange()
        manager.syncAgents([])
        if (!manager.consumeShadowChange() || manager.consumeShadowChange() || route.shadowUpdates < 2) {
          throw Error('Agent movement or removal failed to invalidate shadows')
        }
      }
    } finally {
      Math.random = originals
    }
    return { results, shots }
  }
  if (verifyAgentSeat) {
    const manager = createAgentManager(scene, layout, assets.getAvatar)
    const station = layout.stations[0]
    const chairs = [station.chair, layout.gameSeat.chair]
    const chairPositions = chairs.map(chair => chair.position.clone())
    const shots = {}
    const results = []
    const camera = new T.PerspectiveCamera(40, 1120 / 720, 0.05, 70)
    const info = { id: 'b5', name: 'Codex', provider: 'codex', status: 'working' }
    manager.syncAgents([info])
    await assets.getAvatar({ role: 'codex' })
    let elapsed = 0
    function captureSeat(name, position, offset = new T.Vector3(-1.85, 1.42, -1.55)) {
      camera.position.copy(position).add(offset)
      camera.lookAt(position.clone().add(new T.Vector3(0, 0.83, 0)))
      renderer.render(scene, camera)
      shots[name] = renderer.domElement.toDataURL('image/png').split(',')[1]
    }
    function advanceUntil(position, label, capture, choice) {
      let previous = manager.getAgentStates()[0].pos
      let maxStep = 0
      let chairTravel = 0
      let stood = false
      let sat = false
      const originalRandom = Math.random
      try {
        Math.random = () => choice
        for (let frame = 0; frame < 2600; frame++) {
          elapsed += 0.02
          manager.step(0.02, elapsed, false)
          const { pos, sceneActivityLabel } = manager.getAgentStates()[0]
          maxStep = Math.max(maxStep, pos.distanceTo(previous))
          for (let i = 0; i < chairs.length; i++) chairTravel = Math.max(chairTravel, chairs[i].position.distanceTo(chairPositions[i]))
          if (capture === 'sofa' && !shots['desk-rise'] && chairTravel > 0.07) captureSeat('desk-rise', station.seatPos)
          if (capture === 'game' && !shots['game-lowering'] && chairs[1].position.distanceTo(chairPositions[1]) > 0.07) {
            captureSeat('game-lowering', layout.gameSeat.pos, new T.Vector3(-1.4, 1.34, -1.9))
          }
          previous = pos
          stood ||= sceneActivityLabel === 'Đang đứng dậy'
          sat ||= sceneActivityLabel === 'Đang ngồi xuống'
          if (sceneActivityLabel !== label || pos.distanceTo(position) > 0.035) continue
          if (!stood || !sat || maxStep > 0.09) throw new Error(`${capture}: ${JSON.stringify({ stood, sat, maxStep })}`)
          if (chairTravel < 0.07 || chairTravel > 0.076 || chairs.some((chair, i) => !chair.position.equals(chairPositions[i]))) throw new Error(`${capture}: chair travel ${chairTravel}`)
          for (let settle = 0; settle < 20; settle++) {
            elapsed += 0.02
            manager.step(0.02, elapsed, false)
          }
          captureSeat(capture, position)
          results.push({ capture, stood, sat, maxStep, chairTravel })
          return
        }
        throw new Error(`${capture}: never reached seat (${JSON.stringify(manager.getAgentStates()[0].pos.toArray())})`)
      } finally {
        Math.random = originalRandom
      }
    }
    manager.syncAgents([{ ...info, status: 'idle' }])
    advanceUntil(layout.movieSeats[0].pos, 'Đang xem phim ở khu thư giãn', 'sofa', 0.6)
    manager.syncAgents([info])
    advanceUntil(station.seatPos, 'Đang làm việc tại bàn', 'desk', 0.6)
    manager.syncAgents([{ ...info, status: 'idle' }])
    advanceUntil(layout.gameSeat.pos, 'Đang chơi ở góc trò chơi', 'game', 0.99)
    manager.syncAgents([info])
    advanceUntil(station.seatPos, 'Đang làm việc tại bàn', 'desk-after-game', 0.99)
    return { results, shots }
  }
  if (workstationPreview) {
    document.body.replaceChildren(renderer.domElement)
    const camera = new T.PerspectiveCamera(44, 1120 / 720, 0.05, 180)
    const up = new T.Vector3(0, 1, 0)
    for (const station of layout.stations) station.updateScreen(null)
    scene.updateMatrixWorld(true)
    const pillars = layout.root.getObjectsByProperty('name', 'structural-column').map(object => new T.Box3().setFromObject(object))
    layout.stations[0].updateScreen({ name: 'Agent kiểm thử', model: 'model-kiểm-thử', status: 'last_seen', statusText: 'Hoạt động gần nhất', repoName: 'Repo sandbox' })
    window.renderWorkstations = (index = null, quality = 'high', close = false) => {
      layout.setGraphics(quality, quality === 'performance' ? 0 : 1536)
      if (index == null) {
        camera.position.set(1.25, 2.65, 7.6)
        camera.lookAt(2.9, 0.9, -2.1)
      } else {
        const station = layout.stations[index]
        const origin = new T.Vector3(station.x, 0, station.z)
        const position = close ? new T.Vector3(index === 8 ? 0.68 : -0.68, 1.78, 1.38) : new T.Vector3(-0.9, 1.85, 2.05)
        camera.position.copy(position.applyAxisAngle(up, station.rotY).add(origin))
        camera.lookAt(new T.Vector3(0, 0.78, -0.08).applyAxisAngle(up, station.rotY).add(origin))
      }
      renderer.render(scene, camera)
      return { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, textures: renderer.info.memory.textures }
    }
    return {
      stations: layout.stations.length,
      desks: layout.stations.map(station => {
        const key = `${'ABC'[Math.floor(station.index / 4)]}${station.index % 4 + 1}`
        const desk = layout.root.getObjectByName(`workstation-${key}`)
        const names = ['task-lamp', 'notebook', 'cable-tray', 'desk-nameplate', 'drawer-unit', 'desk-bin', 'laptop', 'dock', 'keyboard', 'mouse', 'desk-plant', 'sticky-note', 'power-strip', 'monitor-cable']
        const details = ['dual-monitor-mount', 'desk-mug', 'insulated-bottle', 'headphones', 'miniature', 'document-rack', 'notebook-pen', 'drawer-casters', 'desk-divider', 'dock-cable']
        return {
          key, yaw: station.rotY,
          screens: [layout.root.getObjectByName(`station-${station.index}-screen`), layout.root.getObjectByName(`station-${station.index}-secondary-screen`)].filter(Boolean).length,
          missing: names.filter(name => !desk?.getObjectByName(name)),
          hasDrink: Boolean(desk?.getObjectByName('desk-mug') || desk?.getObjectByName('insulated-bottle')),
          accessories: ['headphones', 'miniature', 'document-rack'].filter(name => desk?.getObjectByName(name)),
          missingDetails: details.filter(name => !desk?.getObjectByName(name)),
          arrangement: desk?.getObjectByName('miniature')?.userData.arrangement ?? '',
          chairClearOfPillars: pillars.every(pillar => !pillar.intersectsBox(new T.Box3().setFromObject(station.chair))),
        }
      }),
    }
  }
  if (verifySeatExit) {
    const director = createDirectorController(scene, layout, assets.getAvatar)
    await director.rig.setModel()
    const results = []
    const shots = {}
    const camera = new T.PerspectiveCamera(40, 1120 / 720, 0.05, 50)
    const seatReference = layout.interactables.find(item => item.id === 'lounge-sofa').seatPos
    camera.position.copy(seatReference).add(new T.Vector3(-2.5, 1.65, -2.1))
    camera.lookAt(seatReference.clone().add(new T.Vector3(0, 0.8, -0.25)))
    function shot(name) {
      renderer.render(scene, camera)
      shots[name] = renderer.domElement.toDataURL('image/png').split(',')[1]
    }
    for (const id of ['lounge-sofa', 'director-guest-sofa']) {
      const sofa = layout.interactables.find(item => item.id === id)
      const seat = { pos: sofa.seatPos, rotY: sofa.seatRotY, standPos: sofa.standPos, pose: sofa.seatPose }
      const { x, y, z } = sofa.standPos
      const direction = id === 'lounge-sofa' ? -1 : 1
      const destination = new T.Vector3(x + direction * 0.36, y, z)
      function sit(capture = false) {
        director.teleport(sofa.standPos)
        if (!director.sitAt(seat)) throw new Error(`${id}: could not sit`)
        for (let frame = 0; frame < 110; frame++) {
          director.step(0.02, 0, 0, 0, frame * 0.02)
          if (capture && frame === 22) shot('lowering')
        }
        if (capture) shot('seated')
        if (!director.state.sitSpot || !director.state.pos.equals(sofa.seatPos)) throw new Error(`${id}: incorrect seat position`)
      }
      function assertExit(method) {
        const pos = director.state.pos
        const overlaps = layout.colliders.some(box => {
          return !box.disabled && box.floor === sofa.floor && pos.x > box.minX - 0.28 && pos.x < box.maxX + 0.28
            && pos.z > box.minZ - 0.28 && pos.z < box.maxZ + 0.28
        })
        if (director.state.sitSpot || overlaps || pos.distanceTo(sofa.seatPos) < 0.3) throw new Error(`${id}: stuck after ${method}`)
        results.push({ id, method, clear: true, position: pos.toArray() })
      }
      sit(id === 'lounge-sofa')
      director.standUp()
      for (let frame = 0; frame < 100; frame++) {
        director.step(0.02, 0, 0, 0, frame * 0.02)
        if (id === 'lounge-sofa' && frame === 23) shot('rising')
      }
      assertExit('E')
      sit()
      for (let frame = 0; frame < 80 && director.state.sitSpot; frame++) director.step(0.02, 0, direction, 0, frame * 0.02)
      for (let frame = 0; frame < 8; frame++) director.step(0.02, 0, direction, 0, frame * 0.02)
      if (director.state.pos.equals(sofa.standPos)) throw new Error(`${id}: keyboard did not move`)
      assertExit('WASD')
      sit()
      director.walkTo(destination)
      for (let frame = 0; frame < 100; frame++) director.step(0.02, 0, 0, 0, frame * 0.02)
      if (director.state.pos.distanceTo(destination) > 0.17) throw new Error(`${id}: floor click did not move`)
      assertExit('floor click')
    }
    for (const item of layout.interactables.filter(item => item.type === 'sit')) {
      const { id, seatPos: pos, seatRotY: rotY, standPos, seatPose: pose, chair, floor, radius } = item
      const seat = { pos, rotY, standPos, pose, chair }
      let attempts = 0
      let detours = 0
      const failures = []
      for (let heading = 0; heading < 8; heading++) {
        const angle = heading * Math.PI / 4
        const start = pos.clone().add(new T.Vector3(Math.sin(angle), 0, Math.cos(angle)).multiplyScalar(radius - 0.12))
        const { left, right, back, front, mezzRight, mezzFront } = OFFICE_BOUNDS
        if (start.x < left + 0.28 || start.x > (floor ? mezzRight : right) - 0.28 || start.z < back + 0.28 || start.z > (floor ? mezzFront : front) - 0.28) continue
        if (layout.colliders.some(box => !box.disabled && box.floor === floor && start.x > box.minX - 0.28 && start.x < box.maxX + 0.28 && start.z > box.minZ - 0.28 && start.z < box.maxZ + 0.28)) continue
        attempts++
        director.teleport(start)
        const accepted = director.sitAt(seat)
        if (director.state.walkQueue.length > 1) detours++
        let previous = start
        let largestStep = 0
        for (let frame = 0; accepted && frame < 490 && !director.state.sitSpot; frame++) {
          director.step(0.02, 0, 0, 0, frame * 0.02)
          largestStep = Math.max(largestStep, previous.distanceTo(director.state.pos))
          previous = director.state.pos.clone()
        }
        if (!director.state.sitSpot || largestStep > 0.09) failures.push({ heading, accepted, largestStep, end: director.state.pos.toArray() })
        else if (['desk-chair-0', 'game-chair', 'director-desk-chair', 'director-guest-sofa'].includes(id) && !shots[id]) {
          for (let frame = 0; frame < 30; frame++) director.step(0.02, 0, 0, 0, frame * 0.02)
          camera.position.copy(pos).add(new T.Vector3(-1.8, 1.55, 1.6))
          camera.lookAt(pos.clone().add(new T.Vector3(0, 0.85, 0)))
          shot(id)
          if (id === 'director-desk-chair') {
            camera.position.copy(pos).add(new T.Vector3(2.45, 1.37, 0.1))
            camera.lookAt(pos.clone().add(new T.Vector3(0, 0.72, 0.24)))
            shot('director-desk-side')
          }
        }
        if (!director.state.sitSpot) continue
        if (director.standUp()) {
          for (let frame = 0; frame < 150 && director.state.sitSpot; frame++) director.step(0.02, 0, 0, 0, frame * 0.02)
        }
        if (director.state.sitSpot || director.state.pos.distanceTo(pos) < 0.3) failures.push({ heading, reason: 'could not leave seat' })
      }
      results.push({ id, attempts, detours, failures })
    }
    return { results, shots }
  }
  const camera = new T.PerspectiveCamera(36, 1120 / 720, 0.05, 180)
  const up = new T.Vector3(0, 1, 0)
  const roles = new Map()
  const sourceModels = new Map()
  if (riggedModels.length) {
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js')
    const loader = new GLTFLoader()
    for (const [id, base64] of riggedModels) {
      const buffer = Uint8Array.from(atob(base64), char => char.charCodeAt(0)).buffer
      const { scene: model, animations } = await loader.parseAsync(buffer, '/')
      model.traverse(node => { if (/^col_/.test(node.name)) node.visible = false })
      sourceModels.set(id, { model, animations, mixer: new T.AnimationMixer(model) })
    }
  } else if (showAssets) {
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js')
    const loader = new GLTFLoader()
    await Promise.all(['director', 'codex', 'antigravity'].map(async role => {
      const { scene: source } = await loader.loadAsync(`/assets/${role}-avatar.glb`)
      const box = new T.Box3().setFromObject(source)
      const scale = 1.77 / (box.max.y - box.min.y)
      source.scale.setScalar(scale)
      source.position.y = -box.min.y * scale
      sourceModels.set(role, source)
    }))
  }
  const previewRoles = ['director', 'codex', 'antigravity', 'claude-code']
  for (const role of previewRoles) {
    const rig = createCharacterRig(role, assets.getAvatar)
    rig.root.visible = false
    scene.add(rig.root)
    roles.set(role, rig)
  }
  await Promise.all(previewRoles.map(role => assets.getAvatar({ role })))
  const desk = layout.stations[0]
  const cases = {
    work: ['codex', 'sit_work', desk.seatPos, desk.seatRotY, 0.8, -0.22],
    game: ['antigravity', 'sit_game', layout.gameSeat.pos, layout.gameSeat.rotY, 0.8, 0.52],
    nap: ['claude-code', 'sit_nap', desk.seatPos, desk.seatRotY, 0.8, -0.14],
    movie: ['claude-code', 'sit_movie', layout.movieSeats[0].pos, layout.movieSeats[0].rotY, 0.72, 0.5],
    coffee: ['codex', 'coffee', layout.coffeeSpot.agentWaitPos, layout.coffeeSpot.agentWaitRotY, 0.91, 0.5],
    walk: ['director', 'walk', new T.Vector3(0.5, 0, 5.7), 0, 0.92, 0.7],
  }

  // The app keeps its own canvas. Cover it in this inspection tab without changing app state.
  const preview = document.createElement('div')
  preview.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#16191e'
  preview.append(renderer.domElement)
  document.documentElement.append(preview)
  document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close())

  window.renderCharacterPreview = (name, side) => {
    if (riggedModels.length) {
      scene.clear()
      scene.add(new T.HemisphereLight(0xf1f6ff, 0xb9a584, 1.6))
      const key = new T.DirectionalLight(0xfff0d8, 2.1)
      key.position.set(2, 4, 3)
      scene.add(key)
      let x = -1.28
      for (const { model, animations, mixer } of sourceModels.values()) {
        mixer.stopAllAction()
        mixer.clipAction(animations.find(clip => clip.name === name)).play()
        mixer.setTime(side ? 0.55 : 0.25)
        model.rotation.y = side ? -0.92 : 0.15
        model.position.x = x
        x += 0.85
        scene.add(model)
      }
      camera.position.set(0, 1.05, 4.15)
      camera.lookAt(0, 0.83, 0)
      renderer.render(scene, camera)
      return
    }
    if (showAssets) {
      scene.clear()
      scene.add(new T.HemisphereLight(0xffffff, 0x6d615b, 2))
      const key = new T.DirectionalLight(0xfff0d8, 2.1)
      key.position.set(2, 4, 3)
      scene.add(key)
      let x = -0.9
      for (const role of ['director', 'codex', 'antigravity']) {
        const source = sourceModels.get(role)
        source.rotation.y = side ? Math.PI / 2 : 0
        source.position.x = x
        x += 0.9
        scene.add(source)
      }
      camera.position.set(0, 1.05, 3.5)
      camera.lookAt(0, 0.9, 0)
      renderer.render(scene, camera)
      return
    }
    const [role, pose, origin, yaw, height, front] = cases[name]
    for (const rig of roles.values()) rig.root.visible = false
    const rig = roles.get(role)
    rig.root.visible = true
    rig.root.position.copy(origin)
    rig.root.rotation.y = yaw
    for (let frame = 1; frame <= 120; frame++) rig.applyPose(pose, frame / 60, 1 / 60)
    const standing = name === 'walk' || name === 'coffee'
    const offset = name === 'game' && !side ? new T.Vector3(2.35, 0.61, 1.12)
      : name === 'coffee' && !side ? new T.Vector3(2.8, 0.42, 1.04)
        : new T.Vector3(side ? (standing ? 3.05 : 2.55) : (standing ? 2.15 : 1.85), standing ? 0.34 : 0.61, side ? front : 2.25)
    offset.applyAxisAngle(up, yaw)
    camera.position.copy(origin).add(offset)
    camera.position.y += height
    camera.lookAt(origin.x, origin.y + height, origin.z)
    renderer.render(scene, camera)
  }
}

async function run() {
try {
  await mkdir(output, { recursive: true })
  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1120, height: 720, deviceScaleFactor: 1, mobile: false })
  if (prefix === 'agent-status') {
    const { createCrewDeckServer } = await import('../server/app-server.mjs')
    const dataDir = await mkdtemp(fileURLToPath(new URL('../test-install/b9-agent-status-', import.meta.url)))
    const rootPath = join(dataDir, 'source')
    await mkdir(rootPath)
    isolatedServer = await createCrewDeckServer({ port: 0, dataDir })
    isolatedServer.store.updateSettings({ directorName: 'Minh', onboardingCompleted: true, activeTargetId: 'overview' })
    const name = 'Codex · Nguồn kiểm B9'
    const target = isolatedServer.store.createTarget({ kind: 'agent', name, provider: 'codex', config: { rootPath } })
    const log = join(rootPath, 'rollout-b9-status.jsonl')
    const timestamp = new Date().toISOString()
    const meta = { type: 'session_meta', timestamp, payload: { id: 'verified-b9', cwd: dataDir } }
    const event = (type, offset) => ({ type: 'event_msg', timestamp: new Date(Date.parse(timestamp) + offset).toISOString(), payload: { type } })
    const rows = [meta, event('task_started', 1), event('task_complete', 2), event('user_message', 3)]
    const cases = [
      ['no_signal', 'Chưa có tín hiệu', []],
      ['last_seen', 'Hoạt động gần nhất', rows.slice(0, 1)],
      ['working', 'Đang làm việc', rows.slice(0, 2)],
      ['idle', 'Đang rảnh', rows.slice(0, 3)],
      ['last_seen', 'Hoạt động gần nhất', rows],
      ['no_signal', 'Chưa có tín hiệu', []],
    ]
    const inspect = `(() => {
      const card = document.querySelector(${JSON.stringify(`.agent-card[data-target-id="${target.id}"]`)});
      const pin = document.querySelector(${JSON.stringify(`.agent-pin[data-agent-id="${target.id}"]`)});
      return { card: card?.querySelector('[data-field=status]').textContent, pin: pin?.querySelector('.agent-status').textContent, pinKind: pin?.dataset.status, visible: pin ? !pin.hidden : false };
    })()`
    const stateUrl = new URL('/api/state', devUrl).href
    const proxyState = async event => {
      const payload = JSON.parse(event.data)
      if (payload.method !== 'Fetch.requestPaused') return
      const { requestId, request } = payload.params
      try {
        const response = await fetch(isolatedServer.url + '/api/state' + new URL(request.url).search)
        await send('Fetch.fulfillRequest', {
          requestId, responseCode: response.status,
          responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
          body: Buffer.from(await response.arrayBuffer()).toString('base64'),
        })
      } catch { await send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {}) }
    }
    socket.addEventListener('message', proxyState)
    await send('Fetch.enable', { patterns: [{ urlPattern: `${stateUrl}*` }] })
    await send('Page.navigate', { url: devUrl })
    await waitFor(`typeof window.__crewdeckPerf === 'function' && !document.querySelector('#views').hidden`, 'office ready')
    await evaluate(`document.querySelector('[data-view="agents"]').click(); document.querySelector('[data-rail="agents"]').click()`)
    const results = []
    for (const [index, [status, cardText, logRows]] of cases.entries()) {
      await writeFile(log, logRows.map(row => JSON.stringify(row)).join('\n'))
      const state = await fetch(isolatedServer.url + '/api/state?force=1').then(response => response.json())
      const server = state.sceneAgents.find(agent => agent.id === target.id)
      if (server?.status !== status || (status === 'no_signal' && server.lastEventAt)) throw new Error(`Unexpected status at ${index}: ${JSON.stringify(server)}`)
      await evaluate(`document.querySelector('#refresh').click()`)
      await waitFor(`(() => { const observed = ${inspect}; return observed.card?.startsWith(${JSON.stringify(cardText)}) && observed.pinKind === ${JSON.stringify(status)}; })()`, `card and character label for ${status}`)
      const observed = await evaluate(inspect)
      if (status !== 'idle' && observed.pin !== server.statusText) throw new Error(JSON.stringify({ status, observed, server }))
      if (status === 'idle' && !observed.pin.startsWith('Đang rảnh')) throw new Error(JSON.stringify({ status, observed }))
      results.push({ status, observed, lastEventAt: server.lastEventAt })
      await capture(`b9-agent-status-${index}-${status}`)
    }
    await writeFile(new URL('verify-agent-status.json', output), JSON.stringify(results, null, 2) + '\n')
    await send('Fetch.disable')
    socket.removeEventListener('message', proxyState)
    return
  }
  if (prefix === 'b2-appearances') {
    const { createCrewDeckServer } = await import('../server/app-server.mjs')
    const dataDir = await mkdtemp(fileURLToPath(new URL('../test-install/b2-appearances-', import.meta.url)))
    isolatedServer = await createCrewDeckServer({ port: 0, dataDir })
    isolatedServer.store.updateSettings({ directorName: 'Minh', onboardingCompleted: true })
    const specAgents = [
      { kind: 'agent', name: 'Codex Alpha', provider: 'codex', config: { rootPath: join(dataDir, 'codex-1') } },
      { kind: 'agent', name: 'Antigravity', provider: 'antigravity', config: { rootPath: join(dataDir, 'agy') } },
      { kind: 'agent', name: 'Claude Code', provider: 'claude-code', config: { rootPath: join(dataDir, 'claude') } },
      { kind: 'agent', name: 'OpenCode', provider: 'opencode', config: { rootPath: join(dataDir, 'opencode') } },
      { kind: 'agent', name: 'Codex Beta', provider: 'codex', config: { rootPath: join(dataDir, 'codex-2') } },
    ]
    for (const item of specAgents) isolatedServer.store.createTarget(item)

    const url = isolatedServer.url + '/'
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await send('Page.navigate', { url })
    await waitFor(`(window.__crewdeckPerf?.()?.agents?.length || 0) === 5 && window.__crewdeckPerf().agents.every(a => a.appearance && a.accentColor)`, '5 distinct agent rigs loaded')
    await evaluate(`document.querySelector('[data-view="agents"]').click()`)
    await new Promise(r => setTimeout(r, 900))
    await capture('final-b2-agents-lineup')

    const readAgents = () => evaluate(`(() => {
      const perf = window.__crewdeckPerf();
      const pins = Object.fromEntries([...document.querySelectorAll('.agent-pin')].map(el => [
        el.dataset.agentId,
        { accent: el.style.getPropertyValue('--agent-accent').trim(), borderLeftColor: getComputedStyle(el).borderLeftColor },
      ]));
      const cards = Object.fromEntries([...document.querySelectorAll('.agent-card')].map(el => [
        el.dataset.targetId,
        { accent: el.style.getPropertyValue('--agent-accent').trim(), borderLeftColor: getComputedStyle(el).borderLeftColor },
      ]));
      return { agents: perf.agents, pins, cards };
    })()`)

    const firstPass = await readAgents()
    await evaluate(`document.querySelector('[data-rail="agents"]').click()`)
    await waitFor(`document.querySelectorAll('.agent-card').length === 5`, '5 agent cards rendered in dock')
    await new Promise(r => setTimeout(r, 350))
    const dockCheck = await readAgents()
    await capture('final-b2-dock')
    await evaluate(`document.querySelector('#inspect-close').click()`)

    const accents = new Set(firstPass.agents.map(a => a.accentColor))
    const combos = new Set(firstPass.agents.map(a => [a.appearance.skin, a.appearance.hair, a.appearance.accent, a.appearance.accessory].join(':')))
    if (accents.size !== 5) throw new Error(`Expected 5 unique agent accents, got ${accents.size}: ${JSON.stringify(firstPass.agents)}`)
    if (combos.size !== 5) throw new Error(`Expected 5 unique appearance combos, got ${combos.size}`)
    for (const agent of dockCheck.agents) {
      const pin = dockCheck.pins[agent.id]
      const card = dockCheck.cards[agent.id]
      if (!card || card.accent !== agent.accentColor) {
        throw new Error(`Dock card accent mismatch for ${agent.name}: expected ${agent.accentColor}, got ${JSON.stringify(card)}`)
      }
      if (pin && pin.accent !== agent.accentColor) {
        throw new Error(`3D pin accent mismatch for ${agent.name}: expected ${agent.accentColor}, got ${JSON.stringify(pin)}`)
      }
    }

    // Close-up shots framed at front-3/4 of every agent using rotY
    for (let i = 0; i < Math.min(dockCheck.agents.length, 5); i++) {
      const a = dockCheck.agents[i]
      const angle = (a.rotY ?? 0) + 0.35
      const camPos = [a.pos[0] + Math.sin(angle) * 1.15, 1.34, a.pos[2] + Math.cos(angle) * 1.15]
      const target = [a.pos[0], 1.18, a.pos[2]]
      await evaluate(`window.__crewdeckFocusPose(${JSON.stringify({ pos: camPos, target, fov: 38 })})`)
      await new Promise(r => setTimeout(r, 350))
      await capture(`final-b2-closeup-${i + 1}`)
    }

    // Reload page and confirm appearances persist 100% identically
    await send('Page.navigate', { url })
    await waitFor(`(window.__crewdeckPerf?.()?.agents?.length || 0) === 5 && window.__crewdeckPerf().agents.every(a => a.appearance && a.accentColor)`, '5 agent rigs reloaded')
    const afterReload = await readAgents()
    for (const agent of firstPass.agents) {
      const match = afterReload.agents.find(x => x.id === agent.id)
      if (!match || JSON.stringify(match.appearance) !== JSON.stringify(agent.appearance)) {
        throw new Error(`Appearance changed across reload for ${agent.name}: before=${JSON.stringify(agent.appearance)} after=${JSON.stringify(match?.appearance)}`)
      }
    }
    await writeFile(new URL('verify-b2-appearances.json', output), JSON.stringify({
      agents: dockCheck.agents,
      pins: dockCheck.pins,
      cards: dockCheck.cards,
      persistedIdentically: true,
    }, null, 2) + '\n')
    return
  }
  if (prefix === 'b3-walk') {
    const { createCrewDeckServer } = await import('../server/app-server.mjs')
    const dataDir = await mkdtemp(fileURLToPath(new URL('../test-install/b3-walk-', import.meta.url)))
    const now = new Date().toISOString()
    const idleDirs = []
    for (let i = 1; i <= 3; i++) {
      const d = join(dataDir, `codex-idle-${i}`)
      await mkdir(d, { recursive: true })
      await writeFile(
        join(d, `rollout-idle-${i}.jsonl`),
        [
          { type: 'session_meta', timestamp: now, payload: { id: `walk-idle-${i}`, cwd: d } },
          { type: 'turn_context', timestamp: now, payload: { model: 'gpt-6.2-sol' } },
          { type: 'event_msg', timestamp: now, payload: { type: 'task_complete' } },
        ].map(r => JSON.stringify(r)).join('\n') + '\n',
      )
      idleDirs.push(d)
    }

    isolatedServer = await createCrewDeckServer({ port: 0, dataDir })
    isolatedServer.store.updateSettings({ directorName: 'Minh', onboardingCompleted: true })
    for (let i = 0; i < idleDirs.length; i++) {
      isolatedServer.store.createTarget({
        kind: 'agent',
        name: `Codex Idle ${i + 1}`,
        provider: 'codex',
        config: { rootPath: idleDirs[i] },
      })
    }

    const url = isolatedServer.url + '/'
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await send('Page.navigate', { url })
    await waitFor(`(window.__crewdeckPerf?.()?.agents?.length || 0) === 3 && Boolean(document.querySelector('#office canvas'))`, 'scene ready for b3-walk')
    await evaluate(`document.querySelector('[data-view="entrance"]').click()`)
    await evaluate(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))))`)
    await new Promise(r => setTimeout(r, 900))
    await evaluate(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`)

    const key = (type, k, code) => send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0) })
    const nextFrameSample = () => evaluate(`new Promise(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const p = window.__crewdeckPerf();
        resolve({
          t: performance.now(),
          speed: p.directorSpeed,
          moving: p.directorMoving,
          yaw: p.directorYaw,
          walkScale: p.directorWalkScale,
          walkRefSpeed: p.directorWalkRefSpeed,
          pos: p.directorPosition,
        });
      }));
    })`)

    const accelSamples = []
    await key('keyDown', 'w', 'KeyW')
    for (let i = 0; i < 14; i++) accelSamples.push(await nextFrameSample())
    await capture('final-b3-walk-midstride')

    const turnSamples = []
    await key('keyUp', 'w', 'KeyW')
    await key('keyDown', 'd', 'KeyD')
    for (let i = 0; i < 12; i++) turnSamples.push(await nextFrameSample())
    await capture('final-b3-walk-turn')

    const stopSamples = []
    await key('keyUp', 'd', 'KeyD')
    for (let i = 0; i < 10; i++) stopSamples.push(await nextFrameSample())
    await capture('final-b3-walk-stop')

    const hasAccelCurve = accelSamples.some(s => s.speed > 0.15 && s.speed < 1.55) && Math.max(...accelSamples.map(s => s.speed)) >= 1.55
    const cruiseSamples = accelSamples.filter(s => s.speed >= 1.78)
    const maxCruiseStrideErr = cruiseSamples.length
      ? Math.max(...cruiseSamples.map(s => Math.abs(s.walkScale - s.speed / s.walkRefSpeed)))
      : Infinity
    const yawDiff = (a, b) => {
      let d = a - b
      while (d > Math.PI) d -= Math.PI * 2
      while (d < -Math.PI) d += Math.PI * 2
      return Math.abs(d)
    }
    let maxYawJump = 0
    for (let i = 1; i < turnSamples.length; i++) {
      maxYawJump = Math.max(maxYawJump, yawDiff(turnSamples[i].yaw, turnSamples[i - 1].yaw))
    }
    const turnTotalDelta = yawDiff(turnSamples[turnSamples.length - 1].yaw, accelSamples[accelSamples.length - 1].yaw)
    const finalStop = stopSamples[stopSamples.length - 1]
    const hasDecelCurve = stopSamples.some(s => s.speed > 0.10 && s.speed < 1.45)

    if (!hasAccelCurve) throw new Error(`Missing smooth acceleration curve: ${JSON.stringify(accelSamples.map(s => +s.speed.toFixed(2)))}`)
    if (!(maxCruiseStrideErr < 0.12)) throw new Error(`Director stride mismatch err=${maxCruiseStrideErr}: ${JSON.stringify(cruiseSamples)}`)
    if (!(turnTotalDelta > 0.7 && maxYawJump < 1.1)) throw new Error(`Turn failed smoothness check delta=${turnTotalDelta} maxJump=${maxYawJump}`)
    if (!hasDecelCurve || finalStop.speed > 0.05 || finalStop.moving) {
      throw new Error(`Stop failed smoothness check final=${JSON.stringify(finalStop)} speeds=${JSON.stringify(stopSamples.map(s => +s.speed.toFixed(2)))}`)
    }

    // Wait for an idle agent to walk naturally across the office floor
    let agentSample = null
    for (let i = 0; i < 65; i++) {
      await new Promise(r => setTimeout(r, 200))
      const found = await evaluate(`(() => {
        const a = window.__crewdeckPerf().agents.find(x => x.walking && x.speed > 0.65);
        return a ? { name: a.name, speed: a.speed, walkScale: a.walkScale, walkRefSpeed: a.walkRefSpeed, pos: a.pos, rotY: a.rotY } : null;
      })()`)
      if (found && Math.abs(found.walkScale - found.speed / found.walkRefSpeed) < 0.15) {
        agentSample = found
        break
      }
    }
    if (!agentSample) throw new Error('Timed out waiting for idle agent natural walk sample')
    const angle = (agentSample.rotY ?? 0) + 1.15
    await evaluate(`window.__crewdeckFocusPose(${JSON.stringify({
      pos: [agentSample.pos[0] + Math.sin(angle) * 2.45, 1.18, agentSample.pos[2] + Math.cos(angle) * 2.45],
      target: [agentSample.pos[0], 0.85, agentSample.pos[2]],
      fov: 44,
    })})`)
    await new Promise(r => setTimeout(r, 120))
    await capture('final-b3-agent-walk')

    await writeFile(new URL('verify-b3-walk.json', output), JSON.stringify({
      director: {
        accelSpeeds: accelSamples.map(s => +s.speed.toFixed(2)),
        maxCruiseStrideErr: +maxCruiseStrideErr.toFixed(3),
        turnTotalDeltaRad: +turnTotalDelta.toFixed(3),
        maxYawJumpRad: +maxYawJump.toFixed(3),
        decelSpeeds: stopSamples.map(s => +s.speed.toFixed(2)),
      },
      agentWalk: agentSample,
    }, null, 2) + '\n')
    return
  }
  if (prefix === 'realtime') {
    await verifyRealtime()
    return
  }
  if (prefix === 'activity-diff') {
    await verifyActivityDiff()
    return
  }
  if (prefix === 'states') {
    const { createCrewDeckServer } = await import('../server/app-server.mjs')
    const dataDir = await mkdtemp(fileURLToPath(new URL('../test-install/state-verification-', import.meta.url)))
    isolatedServer = await createCrewDeckServer({ port: 0, dataDir })
    isolatedServer.store.updateSettings({ onboardingCompleted: true })
    devUrl = isolatedServer.url + '/'
    const normal = { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }
    const panels = {
      overview: ['tổng quan theo dõi', '#overview-targets', 'Chọn Thêm mục tiêu'],
      agents: ['dữ liệu agent', '#agent-empty:not([hidden])', 'kết nối một agent'],
      git: ['dữ liệu Git cho bảng LED', '#files', 'Gắn kho mã'],
      activity: ['nhật ký hoạt động', '#events', 'Thêm mục tiêu'],
    }
    const matrix = {}
    const selectPanel = async panel => evaluate(`(() => {
      const button = document.querySelector('[data-rail="${panel}"]');
      if (button.getAttribute('aria-pressed') !== 'true') button.click();
    })()`)
    async function verifyPanels(phase) {
      for (const [panel, [subject, selector, hint]] of Object.entries(panels)) {
        await selectPanel(panel)
        if (phase === 'empty') {
          await waitFor(`document.querySelector(${JSON.stringify(selector)})?.textContent.includes(${JSON.stringify(hint)})`, `${panel} empty with next step`)
        } else {
          await waitFor(`document.querySelector('#notice:not([hidden])[data-state="${phase}"]')?.textContent.includes(${JSON.stringify(subject)})`, `${panel} ${phase}`)
        }
        await capture(`state-a9-${phase}-${panel}`)
      }
      matrix[phase] = Object.keys(panels)
    }

    await send('Network.enable')
    await send('Network.setCacheDisabled', { cacheDisabled: true })
    const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        const fetchOriginal = window.fetch.bind(window);
        const stateGate = new Promise(resolve => { window.releaseStateFixture = resolve });
        window.fetch = async (url, options) => {
          if (String(url).startsWith('/api/state?')) {
            await stateGate;
            if (window.failStateFixture) {
              return Response.json({ error: 'Hồ sơ theo dõi tạm thời không đọc được.' }, { status: 503 });
            }
          }
          return fetchOriginal(url, options);
        };
      })()`,
    })
    await send('Network.emulateNetworkConditions', { ...normal, latency: 400, downloadThroughput: 380_000, uploadThroughput: 380_000 })
    await send('Page.navigate', { url: devUrl })
    await waitFor(`typeof window.releaseStateFixture === 'function'`, 'initial state fixture installed')
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier })
    await waitFor(`!!document.querySelector('#scene-message:not([hidden])') && (document.querySelector('#scene-progress-bar')?.value ?? 0) > 0`, 'scene loading percentage')
    const loadingPercent = await evaluate(`document.querySelector('#scene-progress-bar').value`)
    await capture('final-state-loading')
    await send('Network.emulateNetworkConditions', normal)
    await verifyPanels('loading')
    await evaluate('window.releaseStateFixture()')
    await waitFor(`Boolean(document.querySelector('#office canvas')) && document.querySelector('#views')?.hidden === false`, '3D scene ready')
    if (!(await evaluate(`document.querySelector('#scene-progress-bar').value === 100`))) throw new Error('Loading did not complete at 100%')
    await verifyPanels('empty')
    await selectPanel('overview')
    await waitFor(`document.querySelector('#overview-targets')?.textContent.includes('Chưa có mục tiêu')`, 'empty target state')
    await capture('final-state-empty')

    await evaluate(`window.failStateFixture = true; document.querySelector('#refresh').click()`)
    await waitFor(`document.querySelector('#notice[data-state="error"]')?.textContent.includes('Hồ sơ theo dõi tạm thời không đọc được') && document.querySelector('#notice').textContent.includes('Làm mới dữ liệu')`, 'state API error and recovery instructions')
    await verifyPanels('error')
    await evaluate('window.failStateFixture = false')
    const target = isolatedServer.store.createTarget({ kind: 'repo', name: 'Repo kiểm tra lỗi', config: { repoPath: dataDir + '/missing-repo' } })
    isolatedServer.store.updateSettings({ activeTargetId: target.id })
    await selectPanel('git')
    await evaluate(`document.querySelector('#refresh').click()`)
    await waitFor(`document.querySelector('#files')?.textContent.includes('Chưa đọc được thay đổi Git')`, 'repository error state')
    if (!await evaluate(`document.querySelector('#led-summary-card').textContent.includes('Chưa đọc được Git') && !document.querySelector('#file-count').textContent`)) {
      throw new Error('Git summary implies a successful read when the repository failed')
    }
    await capture('final-state-error')

    const port = isolatedServer.port
    await isolatedServer.close()
    isolatedServer = null
    await evaluate(`document.querySelector('#refresh').click()`)
    await waitFor(`document.querySelector('#updated')?.textContent === 'Mất kết nối'`, 'offline state')
    await verifyPanels('offline')
    await selectPanel('git')
    await capture('final-state-offline')
    isolatedServer = await createCrewDeckServer({ port, dataDir })
    await waitFor(`document.querySelector('#updated')?.textContent.startsWith('Cập nhật')`, 'automatic reconnect')
    await writeFile(new URL('verify-app-states.json', output), JSON.stringify({ loadingPercent, completedPercent: 100, panels: matrix, repoError: true, offline: true, recovered: true }, null, 2) + '\n')

    const rootPath = dataDir + '/codex-fixture'
    const pinnedId = 'd648af43-1804-49bf-bc81-37075a1782b3'
    const pinnedPath = `${rootPath}/rollout-verified-${pinnedId}.jsonl`
    await mkdir(rootPath)
    const timestamp = new Date().toISOString()
    const sessionRows = (id, model, task) => [
      { type: 'session_meta', timestamp, payload: { id, cwd: dataDir } },
      { type: 'turn_context', timestamp, payload: { model, cwd: dataDir } },
      { type: 'event_msg', timestamp, payload: { type: task } },
    ].map(row => JSON.stringify(row)).join('\n') + '\n'
    await writeFile(pinnedPath, sessionRows(pinnedId, 'model-cua-phien-da-chon', 'task_started'))
    await utimes(pinnedPath, 946684800, 946684800)
    await Promise.all(Array.from({ length: 16 }, (_, index) => {
      const id = `recent-${index}`
      return writeFile(`${rootPath}/rollout-${id}.jsonl`, sessionRows(id, 'model-cua-phien-moi', 'task_started'))
    }))
    const unavailable = await fetch(isolatedServer.url + '/api/test-connection', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'codex', rootPath, sessionId: 'nonexistent-pinned-session' }),
    }).then(response => response.json())
    if (unavailable.ok !== false) throw new Error('Connection test used another session when the pinned one was missing')
    isolatedServer.store.createTarget({ kind: 'session', name: 'Codex · phiên đã chọn', provider: 'codex', config: { rootPath, sessionId: pinnedId } })
    isolatedServer.store.createTarget({ kind: 'agent', name: 'Codex · phiên tự động', provider: 'codex', config: { rootPath } })
    isolatedServer.store.updateSettings({ activeTargetId: 'overview' })
    await evaluate(`document.querySelector('[data-rail="agents"]').click(); document.querySelector('#refresh').click()`)
    await waitFor(`document.querySelector('#agent-cards').children.length === 2`, 'agent rows loaded')
    await evaluate(`(() => {
      window.verifiedAgentRow = [...document.querySelectorAll('.agent-card')].find(row => row.querySelector('[data-field="sessionId"]').textContent === ${JSON.stringify(pinnedId)});
      if (!verifiedAgentRow || verifiedAgentRow.querySelector('[data-field="model"]').textContent !== 'model-cua-phien-da-chon') throw new Error('Wrong model for pinned session');
      const details = verifiedAgentRow.querySelector('details');
      if (!details.querySelector('[data-field="filePath"]').textContent.endsWith(${JSON.stringify(`rollout-verified-${pinnedId}.jsonl`)})) throw new Error('Wrong source log');
      details.open = true;
      verifiedAgentRow.querySelector('.agent-test').click();
      details.querySelector('summary').focus();
    })()`)
    await waitFor(`verifiedAgentRow.querySelector('.agent-test-output.ok')?.textContent.includes('model-cua-phien-da-chon')`, 'connection test reads selected session')
    await writeFile(pinnedPath, sessionRows(pinnedId, 'model-cua-phien-da-chon', 'task_complete'))
    await waitFor(`verifiedAgentRow.querySelector('[data-field="status"]').textContent === 'Đang rảnh'`, 'agent updates in place on automatic refresh')
    if (!await evaluate(`verifiedAgentRow.isConnected && verifiedAgentRow.querySelector('details').open && document.activeElement === verifiedAgentRow.querySelector('summary') && !verifiedAgentRow.querySelector('.agent-test-output').hidden`)) {
      throw new Error('Automatic refresh interrupted the open source details, focus, or result')
    }
    await capture('final-agent-source-verified')
    await isolatedServer.close()
    isolatedServer = null
    await evaluate(`document.querySelector('#refresh').click()`)
    await waitFor(`verifiedAgentRow.querySelector('[data-field="status"]').textContent === 'Mất kết nối'`, 'agent marks prior state offline')
    await capture('final-agent-source-offline')
    isolatedServer = await createCrewDeckServer({ port, dataDir })
    await waitFor(`verifiedAgentRow.querySelector('[data-field="status"]').textContent === 'Đang rảnh'`, 'agent resumes after automatic reconnect')
    await writeFile(new URL('verify-agent-panel.json', output), JSON.stringify({ pinnedSession: true, missingPinnedSessionRejected: true, exactModelAndSource: true, automaticUpdate: true, detailsAndFocusPreserved: true, resultPreserved: true, offline: true, recovered: true }, null, 2) + '\n')
    return
  }
  if (prefix === 'onboarding') {
    const { createCrewDeckServer } = await import('../server/app-server.mjs')
    const dataDir = await mkdtemp(fileURLToPath(new URL('../test-install/onboarding-verify-', import.meta.url)))
    const sandbox = join(dataDir, 'sample-repo')
    const codexLogDir = join(dataDir, 'codex-log')
    await Promise.all([mkdir(sandbox), mkdir(codexLogDir)])
    const runGit = promisify(execFile)
    await runGit('git', ['init', '-b', 'main'], { cwd: sandbox, windowsHide: true })
    const now = new Date().toISOString()
    await writeFile(
      join(codexLogDir, 'rollout-onboarding-test.jsonl'),
      [
        { type: 'session_meta', timestamp: now, payload: { id: 'onboarding-codex-1', cwd: join(dataDir, 'unattached') } },
        { type: 'turn_context', timestamp: now, payload: { model: 'gpt-6.2-sol' } },
        { type: 'event_msg', timestamp: now, payload: { type: 'task_complete' } },
      ].map(r => JSON.stringify(r)).join('\n') + '\n',
    )
    let pickerCalls = 0
    isolatedServer = await createCrewDeckServer({
      port: 0,
      dataDir,
      pickFolderHandler: async () => {
        pickerCalls++
        return { path: sandbox, canceled: false }
      },
    })
    const url = isolatedServer.url + '/'
    await send('Page.navigate', { url })
    await waitFor(`Boolean(document.querySelector('#onboarding-dialog[open]')) && document.querySelectorAll('#onboarding-target-form .choice-tab').length === 3`, 'clean profile onboarding ready')
    const layoutCheck = await evaluate(`(() => {
      const dlg = document.querySelector('#onboarding-dialog');
      const dlgRect = dlg.getBoundingClientRect();
      const input = document.querySelector('#onboarding-director-name').getBoundingClientRect();
      const plate = document.querySelector('#nameplate-preview').getBoundingClientRect();
      const finish = document.querySelector('#onboarding-finish').getBoundingClientRect();
      return {
        kickers: dlg.querySelectorAll('.modal-kicker').length,
        previewBelowInput: plate.top >= input.bottom - 1,
        addedHiddenInitially: document.querySelector('#onboarding-added-list').hidden,
        footVisible: finish.bottom <= dlgRect.bottom + 1 && finish.bottom <= window.innerHeight + 1,
        tabs: [...dlg.querySelectorAll('.choice-tab strong')].map(n => n.textContent),
        overflowX: dlg.scrollWidth > dlg.clientWidth + 1,
      };
    })()`)
    if (layoutCheck.kickers !== 0) throw new Error(`Found eyebrow kicker in onboarding: ${layoutCheck.kickers}`)
    if (!layoutCheck.previewBelowInput) throw new Error('Nameplate preview still sits beside input instead of grounded strip')
    if (!layoutCheck.footVisible) throw new Error('Onboarding footer finish button is clipped below dialog')
    if (layoutCheck.overflowX) throw new Error('Onboarding overflows horizontally')
    await capture('final-onboarding')

    await evaluate(`(() => {
      const input = document.querySelector('#onboarding-director-name');
      input.value = 'Minh';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    const livePreview = await evaluate(`({ tag: document.querySelector('#director-tag-preview').textContent, plate: document.querySelector('#nameplate-preview').textContent })`)
    if (livePreview.tag !== 'Giám đốc · Minh' || livePreview.plate !== 'Phòng Minh') throw new Error(`Bad live preview: ${JSON.stringify(livePreview)}`)

    await evaluate(`document.querySelector('#onboarding-target-form .inline-row button').click()`)
    await waitFor(`document.querySelector('#wizard-repo-path')?.value === ${JSON.stringify(sandbox)}`, 'OS folder picker populated path')

    await evaluate(`document.querySelectorAll('#onboarding-target-form .choice-tab')[1].click()`)
    await waitFor(`document.querySelectorAll('#onboarding-target-form .provider-pills button').length === 4`, '4 providers visible incl. OpenCode')
    await evaluate(`(() => {
      const rootInput = document.querySelector('#onboarding-target-form input[type="text"]');
      rootInput.value = ${JSON.stringify(codexLogDir)};
      document.querySelector('#onboarding-target-form .card-actions button.secondary').click();
    })()`)
    await waitFor(`document.querySelector('#onboarding-target-form .test-result.ok')?.hidden === false`, 'connection test passed inside onboarding')
    const agentTabCheck = await evaluate(`(() => {
      const dlg = document.querySelector('#onboarding-dialog').getBoundingClientRect();
      const foot = document.querySelector('.onboarding-foot').getBoundingClientRect();
      const finish = document.querySelector('#onboarding-finish').getBoundingClientRect();
      const addBtn = document.querySelector('#onboarding-target-form .card-actions button.primary');
      addBtn.scrollIntoView({ block: 'nearest' });
      const addRect = addBtn.getBoundingClientRect();
      return {
        footVisible: finish.bottom <= dlg.bottom + 1 && finish.bottom <= window.innerHeight + 1,
        agentAddVisible: addRect.top >= dlg.top - 1 && addRect.bottom <= foot.top + 1,
      };
    })()`)
    await capture('final-onboarding-agent')
    if (!agentTabCheck.footVisible || !agentTabCheck.agentAddVisible) {
      throw new Error(`Onboarding Agent tab buttons clipped: ${JSON.stringify(agentTabCheck)}`)
    }
    await evaluate(`document.querySelector('#onboarding-target-form .card-actions button.primary').click()`)
    await waitFor(`document.querySelector('#onboarding-added-list').hidden === false && document.querySelector('#onboarding-added-list').textContent.includes('Agent:')`, 'agent added without repo')
    await evaluate(`document.querySelector('#onboarding-finish').click()`)
    await waitFor(`!document.querySelector('#onboarding-dialog').open`, 'onboarding completed and closed')

    await send('Page.navigate', { url })
    await waitFor(`document.querySelector('#views')?.hidden === false && document.querySelector('#director-tag strong')?.textContent === 'Minh'`, 'reloaded after onboarding with persisted director name')
    const afterReload = await evaluate(`({ onboardingOpen: document.querySelector('#onboarding-dialog').open, name: document.querySelector('#director-tag strong').textContent })`)
    if (afterReload.onboardingOpen) throw new Error('Onboarding reopened after completion')
    const stateJson = await fetch(isolatedServer.url + '/api/state').then(r => r.json())
    const repoCount = stateJson.targets.filter(t => t.kind === 'repo').length
    const agentCount = stateJson.targets.filter(t => t.kind === 'agent').length
    if (repoCount !== 0 || agentCount !== 1) throw new Error(`Expected 0 repos and 1 agent, got repos=${repoCount} agents=${agentCount}`)
    await writeFile(new URL('verify-onboarding.json', output), JSON.stringify({ layoutCheck, agentTabCheck, livePreview, pickerCalls, afterReload, repoCount, agentCount }, null, 2) + '\n')
    return
  }
  let tauriDocHook = null
  if (prefix === 'titlebar') {
    await send('Page.enable')
    const hook = await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        const state = { maximized: false, min: 0, max: 0, close: 0 };
        window.__tauriMockState = state;
        window.__TAURI__ = {
          window: {
            getCurrentWindow: () => ({
              isMaximized: async () => state.maximized,
              minimize: async () => { state.min++ },
              toggleMaximize: async () => { state.max++; state.maximized = !state.maximized },
              close: async () => { state.close++ },
            }),
          },
        };
      })()`,
    })
    tauriDocHook = hook.identifier
  }
  if (/^blind-(perf|pacing|recovery|app(?:-performance|-balanced)?)-(before|after)$/.test(prefix)) {
    const fullApp = !prefix.startsWith('blind-perf-')
    const recovery = prefix.startsWith('blind-recovery-')
    const pacing = prefix.startsWith('blind-pacing-')
    if (recovery || pacing) {
      const { createCrewDeckServer } = await import('../server/app-server.mjs')
      const dataDir = await mkdtemp(fileURLToPath(new URL('../test-install/blind-recovery-', import.meta.url)))
      isolatedServer = await createCrewDeckServer({ port: 0, dataDir })
      isolatedServer.store.updateSettings({ onboardingCompleted: true, activeTargetId: 'overview' })
    }
    const revision = pacing ? '3e88b8a' : recovery ? '5b4fe0e' : '685ba19'
    const baseline = prefix.endsWith('-before')
    const sources = new Map()
    const files = ['office-layout.js', 'saigon.js']
    if (recovery || pacing) files.push('office.js')
    for (const file of files) {
      let source = baseline
        ? (await promisify(execFile)('git', ['show', revision + ':' + file], { maxBuffer: 1024 * 1024 })).stdout
        : await readFile(new URL('../' + file, import.meta.url), 'utf8')
      if (pacing && file === 'office.js') source = source.replace('renderer.render(scene, camera)', `
        window.renderMask = renderer.shadowMap.needsUpdate ? 1 : 0
        const submitStart = performance.now()
        renderer.render(scene, camera)
        window.submitMs = performance.now() - submitStart`)
      if (pacing && file === 'saigon.js') source = source.replace('reflect.call(this,', 'window.renderMask |= 2; reflect.call(this,')
      sources.set('/' + file, source)
    }
    if (!fullApp) sources.set('/app.js', 'window.benchmarkOnly = true')
    const served = new Set()
    const intercept = async event => {
      const { method, params } = JSON.parse(event.data)
      if (method !== 'Fetch.requestPaused') return
      const url = new URL(params.request.url)
      const path = url.pathname
      if ((recovery || pacing) && (path === '/api/settings' || path === '/api/state')) {
        const { request, requestId } = params
        try {
          const res = await fetch(isolatedServer.url + path + url.search, {
            method: request.method, body: request.postData,
            headers: { 'Content-Type': 'application/json', Origin: isolatedServer.url },
          })
          await send('Fetch.fulfillRequest', {
            requestId, responseCode: res.status, body: Buffer.from(await res.arrayBuffer()).toString('base64'),
            responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
          })
        } catch { await send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {}) }
        return
      }
      served.add(path)
      await send('Fetch.fulfillRequest', {
        requestId: params.requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }],
        body: Buffer.from(sources.get(path)).toString('base64'),
      })
    }
    socket.addEventListener('message', intercept)
    await send('Network.setCacheDisabled', { cacheDisabled: true })
    const paths = [...sources.keys()]
    const patterns = paths.map(path => ({ urlPattern: new URL(path, devUrl).href }))
    if (recovery || pacing) for (const path of ['/api/state', '/api/settings']) patterns.push({ urlPattern: new URL(path, devUrl).href + '*' })
    await send('Fetch.enable', { patterns })
    try {
      if (fullApp) {
        await measureBlindApp()
        if (served.size !== paths.length) throw Error('Missing app layout')
        return
      }
      await send('Page.navigate', { url: devUrl })
      await waitFor('window.benchmarkOnly && document.readyState === "complete"', 'isolated renderer')
      const { results } = await evaluate(`(${preparePreview})(false,false,[],false,false,false,false,false,false,false,false,'blind-perf')`)
      if (served.size !== paths.length) throw Error('Missing benchmark module')
      results.source = baseline ? '685ba19' : 'workspace'
      await writeFile(new URL('verify-' + prefix + '.json', output), JSON.stringify(results, null, 2) + '\n')
    } finally {
      await send('Fetch.disable')
      socket.removeEventListener('message', intercept)
      await send('Network.setCacheDisabled', { cacheDisabled: false })
      await send('Page.reload', { ignoreCache: true })
    }
    return
  }
  await send('Page.navigate', { url: devUrl })
  if (tauriDocHook) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: tauriDocHook })
  for (let i = 0; i < 100; i++) {
    const ready = await evaluate(`location.href === ${JSON.stringify(devUrl)} && document.readyState === 'complete'`)
    if (ready) break
    if (i === 99) throw new Error(`Page did not load: ${devUrl}`)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  if (prefix === 'titlebar') {
    await waitFor(`document.querySelector('#views')?.hidden === false && document.querySelector('#win-controls')?.hidden === false`, 'titlebar with Tauri window controls ready')
    const metrics = await evaluate(`(() => {
      const tb = document.querySelector('.titlebar').getBoundingClientRect();
      const drag = document.querySelector('.titlebar-drag').getBoundingClientRect();
      const btns = ['#win-min', '#win-max', '#win-close'].map(s => {
        const r = document.querySelector(s).getBoundingClientRect();
        return { id: s, width: r.width, height: r.height };
      });
      return {
        height: tb.height,
        pillsInTitlebar: document.querySelectorAll('.titlebar .pill').length,
        dragRegions: document.querySelectorAll('.titlebar [data-tauri-drag-region]').length,
        dragWidth: drag.width,
        btns,
      };
    })()`)
    if (Math.abs(metrics.height - 36) > 1) throw new Error(`Titlebar height unexpected: ${metrics.height}`)
    if (metrics.pillsInTitlebar !== 0) throw new Error(`Web pills found in titlebar: ${metrics.pillsInTitlebar}`)
    if (metrics.dragRegions < 2 || metrics.dragWidth < 200) throw new Error(`Titlebar drag region too small: ${JSON.stringify(metrics)}`)
    if (metrics.btns.some(b => Math.abs(b.width - 46) > 1 || b.height < 34)) throw new Error(`Caption button size unexpected: ${JSON.stringify(metrics.btns)}`)
    await capture('final-titlebar-desktop')
    await evaluate(`document.querySelector('#win-max').click()`)
    await waitFor(`document.querySelector('#win-max').getAttribute('aria-label') === 'Khôi phục' && document.querySelector('#win-max .icon-max').hidden === true && document.querySelector('#win-max .icon-restore').hidden === false`, 'titlebar switched to restore icon')
    await capture('final-titlebar-maximized')
    await evaluate(`document.querySelector('#win-min').click(); document.querySelector('#win-close').click()`)
    const calls = await evaluate(`window.__tauriMockState`)
    if (calls.min !== 1 || calls.max !== 1 || calls.close !== 1) throw new Error(`Caption handlers did not fire as expected: ${JSON.stringify(calls)}`)
    await writeFile(new URL('verify-titlebar.json', output), JSON.stringify({ ...metrics, calls, restoreIconVerified: true }, null, 2) + '\n')
    return
  }
  if (prefix === 'shadow-motion') {
    await waitFor('window.__crewdeckPerf && !document.querySelector("#views")?.hidden', 'office ready')
    const sample = () => evaluate(`(() => {
      const { directorPosition, characterShadowUpdates, shadowSize, quality, agentsCount } = window.__crewdeckPerf()
      return { directorPosition, characterShadowUpdates, shadowSize, quality, agentsCount, time: performance.now() }
    })()`)
    const key = type => send('Input.dispatchKeyEvent', { type, key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87 })
    await evaluate('document.querySelector("#inspect-close").click(); document.activeElement.blur()')
    await new Promise(r => setTimeout(r, 800))
    const start = await sample()
    try {
      await key('keyDown')
      await new Promise(r => setTimeout(r, 850))
    } finally {
      await key('keyUp')
    }
    await new Promise(r => setTimeout(r, 900))
    const stop = await sample()
    await new Promise(r => setTimeout(r, 800))
    const idle = await sample()
    const result = { start, stop, idle }
    await writeFile(new URL('verify-shadow-motion.json', output), JSON.stringify(result, null, 2) + '\n')
    if (!start.shadowSize || !(stop.characterShadowUpdates > start.characterShadowUpdates + 1)
      || idle.characterShadowUpdates !== stop.characterShadowUpdates
      || Math.hypot(...stop.directorPosition.map((v, i) => v - start.directorPosition[i])) < 0.1) throw Error(JSON.stringify(result))
    return
  }
  if (prefix === 'lighting-app') {
    const fades = []
    await waitFor(`window.__crewdeckFocusPose && !document.querySelector('#views')?.hidden`, 'lighting scene ready')
    const gpu = await evaluate(`(() => {
      const gl = document.querySelector('#office canvas').getContext('webgl2')
      const debug = gl.getExtension('WEBGL_debug_renderer_info')
      return debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
    })()`)
    const { nightMode: originalNight, quality } = await evaluate(`window.__crewdeckPerf()`)
    const pose = { pos: [-0.45, 2.21, 5.15], target: [5.89, 0.47, -2.09], fov: 54 }
    await evaluate(`document.querySelector('#inspect-close').click(); window.__crewdeckFocusPose(${JSON.stringify(pose)})`)
    await waitFor(`Math.abs(window.__crewdeckPerf().cameraPosition[2] - 5.15) < 0.02`, 'lighting camera matches preview')
    async function selectNight(enabled) {
      const samples = await evaluate(`(async () => {
        const perf = window.__crewdeckPerf
        if (perf().nightMode === ${enabled}) return []
        const start = performance.now()
        const frames = []
        document.querySelector('#daylight-toggle').click()
        do {
          await new Promise(requestAnimationFrame)
          const { nightProgress, reducedMotion } = perf()
          if (nightProgress !== frames.at(-1)?.progress) frames.push({ ms: performance.now() - start, progress: nightProgress, reducedMotion })
          if (nightProgress === ${Number(enabled)}) return frames
        } while (performance.now() - start < 5000)
        throw Error('Lighting did not settle')
      })()`)
      if (samples.length) {
        if (!samples[0].reducedMotion && samples.length < 5) throw Error('Lighting switched abruptly')
        if (samples.some((s, i) => i && (enabled ? 1 : -1) * (s.progress - samples[i-1].progress) <= 0)) throw Error('Non-monotonic lighting')
        fades.push(samples)
      }
      await waitFor(`window.__crewdeckPerf().nightMode === ${enabled} && document.querySelector('#daylight-toggle').getAttribute('aria-pressed') === '${enabled}'`, `daylight selects ${enabled ? 'night' : 'day'}`)
      await waitFor(`fetch('/api/state').then(r => r.json()).then(s => s.settings?.nightMode === ${enabled})`, 'lighting setting saved')
      await waitFor(`window.__crewdeckPerf().nightProgress === ${Number(enabled)}`, 'lighting settled')
      await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
    }
    try {
      await selectNight(false)
      await capture('final-lighting-day')
      await selectNight(true)
      await capture('final-night')
      await selectNight(false)
      await send('Emulation.setEmulatedMedia', { features: [{name: 'prefers-reduced-motion', value: 'reduce'}] })
      await waitFor('window.__crewdeckPerf().reducedMotion', 'reduced motion enabled')
      await selectNight(true)
      await selectNight(false)
      if (fades.slice(-2).some(samples => samples.length !== 1)) throw Error('Reduced motion should switch immediately')
    } finally {
      await send('Emulation.setEmulatedMedia', { features: [] })
      await selectNight(originalNight)
    }
    await writeFile(new URL('verify-lighting-app.json', output), JSON.stringify({ dayAndNightToggle: true, gpu, fades, quality, viewport: [1120, 720], restoredNight: originalNight }, null, 2) + '\n')
    return
  }
  if (prefix === 'executive-app') {
    await waitFor(`window.__crewdeckFocusPose && !document.querySelector('#views')?.hidden`, 'office ready')
    await evaluate(`document.querySelector('#inspect-close').click(); document.querySelector('[data-view="director"]').click()`)
    await waitFor(`window.__crewdeckPerf().directorFloor === 1`, 'director view on the mezzanine')
    async function executiveShot(name, pos, target, fov) {
      await evaluate(`window.__crewdeckFocusPose(${JSON.stringify({ pos, target, fov })})`)
      await waitFor(`window.__crewdeckPerf().cameraPosition.every((v, i) => Math.abs(v - ${JSON.stringify(pos)}[i]) < 0.02)`, name)
      await capture(name)
    }
    await executiveShot('final-director', [-5.75, 5.70, -3.97], [-9.12, 4.60, -4.98], 56)
    await executiveShot('final-director-down', [-4.30, 5.48, -5.51], [4.02, 0.98, -4.60], 54)
    await evaluate(`document.querySelector('[data-view="river"]').click()`)
    await waitFor(`Math.abs(window.__crewdeckPerf().cameraPosition[0] + 3.6) < 0.07`, 'river viewpoint settles')
    await capture('final-balcony-river')
    return
  }
  if (prefix === 'lounge-playback') {
    await waitFor(`window.__crewdeckFocusPose && !document.querySelector('#views')?.hidden`, 'office ready')
    const video = `document.querySelector('#tv-video')`
    if (await evaluate(`${video}.hasAttribute('src')`)) throw new Error('The TV preloaded a source before it was opened')
    await evaluate(`document.querySelector('#inspect-close').click(); window.__crewdeckFocusPose({pos:[1.85,2.05,8.82],target:[5.45,1.03,8.04],fov:58})`)
    await waitFor(`Math.abs(window.__crewdeckPerf().cameraPosition[0] - 1.85) < 0.02`, 'lounge overview camera')
    await capture('final-lounge')
    await evaluate(`document.querySelector('#office-tv').click()`)
    await waitFor(`document.querySelector('#tv-dialog').open`, 'TV controls opened')
    const { root } = await send('DOM.getDocument')
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#tv-file' })
    const file = fileURLToPath(new URL('../test-install/c18-tv-tone.mp4', import.meta.url))
    await send('DOM.setFileInputFiles', { nodeId, files: [file] })
    await waitFor(`${video}.readyState >= 2`, 'local MP4 is ready')
    const play = await send('Runtime.evaluate', { expression: `${video}.play()`, userGesture: true, awaitPromise: true })
    if (play.exceptionDetails) throw new Error(play.exceptionDetails.exception?.description || 'Could not start the local TV video')
    await waitFor(`${video}.videoWidth > 0 && ${video}.webkitAudioDecodedByteCount > 0 && !${video}.paused`, 'local MP4 decodes sound and picture')
    await evaluate(`document.querySelector('#tv-close').click(); window.__crewdeckFocusPose({pos:[5.4,1.57,9.33],target:[5.1,1.23,6.322],fov:44})`)
    const card = `document.querySelector('.media-mini[data-kind="tv"]')`
    const clock = await evaluate(`${video}.currentTime`)
    await waitFor(`!document.querySelector('#tv-dialog').open && !${card}.hidden && !document.querySelector('#office-tv-stop').hidden && ${video}.currentTime > ${clock + 0.3}`, 'video continues on the TV with the compact controls visible')
    const playback = await evaluate(`({ time: ${video}.currentTime, width: ${video}.videoWidth, audioBytes: ${video}.webkitAudioDecodedByteCount, volume: ${video}.volume, muted: ${video}.muted })`)
    if (playback.muted || !playback.volume) throw new Error('TV unexpectedly muted')
    await capture('lounge-tv-playing')
    const toggle = `${card}.querySelector('[data-media="toggle"]')`
    await evaluate(`${toggle}.click()`)
    await waitFor(`${video}.paused`, 'compact playback pauses the TV')
    await evaluate(`${toggle}.click()`)
    await waitFor(`!${video}.paused`, 'compact playback resumes the TV')
    await evaluate(`document.querySelector('#office-tv-stop').click()`)
    await waitFor(`${video}.paused && !${video}.hasAttribute('src') && ${card}.hidden`, 'TV powers off and releases the video')
    await capture('lounge-tv-standby')
    const screenPoint = await evaluate(`(() => { const r = document.querySelector('.office-input').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`)
    await send('Input.dispatchMouseEvent', { ...screenPoint, type: 'mousePressed', button: 'left', clickCount: 1 })
    await send('Input.dispatchMouseEvent', { ...screenPoint, type: 'mouseReleased', button: 'left', clickCount: 1 })
    await waitFor(`document.querySelector('#tv-dialog').open`, 'the TV opens when clicked in the 3D room')
    await evaluate(`document.querySelector('#tv-close').click()`)
    await writeFile(new URL('verify-lounge-playback.json', output), JSON.stringify({ playback, collapsed: true, pausedAndResumed: true, poweredOff: true, clickedScreen: true }, null, 2) + '\n')
    return
  }
  if (prefix === 'meeting-camera') {
    await waitFor('window.__crewdeckPerf && !document.querySelector("#office-blinds").disabled', 'office ready')
    const state = await evaluate("fetch('/api/state').then(r => r.json()).then(s => s.settings)")
    const { blinds, meetingBlindAuto, facadeBlindAuto, nightMode } = state
    try {
      await evaluate(`document.querySelector('#inspect-close').click(); document.querySelector('[data-view="meeting"]').click()`)
      await waitFor('Math.abs(window.__crewdeckPerf().cameraPosition[0]+10.75)<0.01', 'meeting viewpoint')
      await evaluate(`if (!window.__crewdeckPerf().nightMode) document.querySelector('#daylight-toggle').click()`)
      await waitFor('window.__crewdeckPerf().nightProgress === 1', 'night lighting')
      for (const [scope, level] of [['east', 0], ['meeting', 0], ['meeting', 0.5], ['meeting', 1]]) {
        const control = `document.querySelector('[data-blind-scope="${scope}"][data-blind-level="${level}"]')`
        await waitFor(`${control} && !${control}.disabled`, 'blind control ' + scope)
        await evaluate(`${control}.click()`)
        await waitFor(`!${control}.disabled && Object.entries(window.__crewdeckPerf().blinds).filter(([id]) => id.startsWith('${scope}')).every(([,b]) => b.travel === ${level})`, 'blind travel')
        if (scope === 'meeting') await capture('meeting-camera-' + level)
      }
      const result = await evaluate(`(() => {
        const { cameraPosition, directorPosition } = window.__crewdeckPerf()
        const tab = document.querySelector('[data-view="meeting"]')
        return { cameraPosition, directorPosition, selected: tab.getAttribute('aria-pressed'), clipped: tab.scrollWidth > tab.clientWidth }
      })()`)
      if (result.selected !== 'true' || result.clipped) throw Error(JSON.stringify(result))
      await writeFile(new URL('verify-meeting-camera.json', output), JSON.stringify(result, null, 2))
    } finally {
      await evaluate(`fetch('/api/settings',{ method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(${JSON.stringify({blinds, meetingBlindAuto, facadeBlindAuto, nightMode})}) }).then(r=>r.ok)`)
      await send('Page.reload', { ignoreCache: true })
    }
    return
  }
  if (prefix === 'meeting-auto') {
    const settings = "fetch('/api/state').then(r => r.json()).then(s => s.settings)"
    const previous = await evaluate(settings)
    const checkbox = "document.querySelector('#meeting-blind-auto')"
    const trigger = "document.querySelector('#office-blinds')"
    const travel = 'window.__crewdeckPerf().blinds.meeting.travel'
    const request = (path, method, body) => evaluate(`fetch('${path}', {method:'${method}', headers:{'content-type':'application/json'},body:${JSON.stringify(JSON.stringify(body))}}).then(async r => {
      if (!r.ok) throw new Error(await r.text())
      return r.json()
    })`)
    async function reloadPanel() {
      await send('Page.reload', { ignoreCache: true })
      await waitFor(`window.__crewdeckFocusPose && ${trigger} && !${trigger}.disabled`, 'scene ready')
      await evaluate(`document.querySelector('#inspect-close').click(); ${trigger}.click()
        window.__crewdeckFocusPose({pos:[-11.94,1.80,-5.18],target:[-8.47,1.58,-2.70],fov:64})`)
      await waitFor('Math.abs(window.__crewdeckPerf().cameraPosition[0] + 11.94) < 0.02', 'camera inside meeting room')
    }
    let booking
    try {
      await request('/api/settings', 'POST', { blinds: { meeting: 0.5 }, meetingBlindAuto: false })
      await reloadPanel()
      await waitFor(`${travel} === 0.5`, 'manual half position')
      await evaluate(`${checkbox}.click()`)
      await waitFor(`${checkbox}.checked && ${travel} === 0`, 'empty room opens')
      const startAt = Date.now() + 9000
      const endAt = startAt + 6500
      const result = await request('/api/meeting-bookings', 'POST', { title: 'Kiểm thử rèm Ba Son', startAt, endAt })
      booking = result.booking
      await reloadPanel()
      await waitFor(`${checkbox}.checked && ${travel} === 0`, 'auto mode persists')
      if (Date.now() >= startAt) throw new Error('Missed start boundary')
      await capture('c16-auto-before')
      await waitFor(`${travel} === 1`, 'scheduled close')
      const closedAt = Date.now()
      if (closedAt < startAt || closedAt >= endAt) throw new Error('Closed outside scheduled time')
      await capture('c16-auto-during')
      await waitFor(`${travel} === 0`, 'scheduled open')
      const openedAt = Date.now()
      if (openedAt < endAt) throw new Error('Opened before meeting ended')
      await evaluate(`document.querySelector('[data-blind-scope="meeting"][data-blind-level="0.5"]').click()`)
      await waitFor(`!${checkbox}.checked && ${travel} === 0.5`, 'manual adjustment disables automation')
      const after = await evaluate(settings)
      if (after.meetingBlindAuto || after.blinds.meeting !== 0.5) throw new Error('Manual override lost')
      await writeFile(new URL('verify-meeting-auto.json', output), JSON.stringify({ startAt, closedAt, endAt, openedAt, manualOverride: true, reload: true }, null, 2) + '\n')
    } finally {
      if (booking) await request('/api/meeting-bookings/' + booking.id, 'DELETE')
      await request('/api/settings', 'POST', { blinds: { meeting: previous.blinds.meeting ?? 0 }, meetingBlindAuto: previous.meetingBlindAuto })
    }
    return
  }
  if (prefix === 'blind-panel') {
    const panel = `document.querySelector('#blind-panel')`
    const trigger = `document.querySelector('#office-blinds')`
    const button = (scope, level) => `document.querySelector('[data-blind-scope="${scope}"][data-blind-level="${level}"]')`
    const saved = `fetch('/api/state').then(r => r.json()).then(s => s.settings.blinds)`
    const east = Array.from({ length: 7 }, (_, i) => `east-${i + 1}`)
    const north = Array.from({ length: 3 }, (_, i) => `north-${i + 1}`)
    const facade = [...east, ...north]
    const previous = await evaluate(saved)
    const { meetingBlindAuto, facadeBlindAuto, nightMode } = await evaluate("fetch('/api/state').then(r => r.json()).then(s => s.settings)")
    const refresh = async () => {
      await send('Page.reload', { ignoreCache: true })
      await waitFor(`window.__crewdeckFocusPose && ${trigger} && !${trigger}.disabled`, 'rèm văn phòng sẵn sàng')
      await evaluate(`document.querySelector('#inspect-close').click()`)
    }
    async function checkLevels(expected) {
      const entries = JSON.stringify(Object.entries(expected))
      await waitFor(`(${saved}).then(saved => ${entries}.every(([id, level]) => (saved[id] ?? 0) === level && window.__crewdeckPerf().blinds[id].travel === level))`, `rèm lưu và dừng ở ${entries}`)
    }
    async function select(scope, level) {
      await evaluate(`${button(scope, level)}.click()`)
      await waitFor(`${button(scope, level)}.getAttribute('aria-pressed') === 'true'`, `${scope} được lưu ở ${level}`)
    }
    const levels = (ids, level) => Object.fromEntries(ids.map(id => [id, level]))
    try {
      await send('Emulation.setDeviceMetricsOverride', { width: 1120, height: 720, deviceScaleFactor: 1, mobile: false })
      await refresh()
      await evaluate(`${trigger}.click()`)
      await waitFor(`!${panel}.hidden`, 'mở bảng rèm')
      await select('facade', 0)
      await checkLevels({ ...levels(facade, 0), meeting: previous.meeting ?? 0 })
      await select('facade', 1)
      await checkLevels({ ...levels(facade, 1), meeting: previous.meeting ?? 0 })
      await select('meeting', 0.5)
      await checkLevels({ ...levels(facade, 1), meeting: 0.5 })
      await evaluate(`${panel}.querySelectorAll('summary')[1].click()`)
      await select('north', 0.5)
      await checkLevels({ ...levels(east, 1), ...levels(north, 0.5), meeting: 0.5 })
      await select('north', 1)
      await evaluate(`${panel}.querySelectorAll('summary')[1].click(); ${panel}.querySelector('summary').click()`)
      await select('east', 0.5)
      await checkLevels({ ...levels(east, 0.5), ...levels(north, 1), meeting: 0.5 })
      await select('east-3', 0)
      const expected = { ...levels(east, 0.5), ...levels(north, 1), 'east-3': 0, meeting: 0.5 }
      await checkLevels(expected)
      await refresh()
      await checkLevels(expected)
      await evaluate(`${trigger}.click(); ${panel}.querySelector('summary').click()`)
      await waitFor(`${button('east-3', 0)}.getAttribute('aria-pressed') === 'true' && Array.from(${panel}.querySelectorAll('[data-blind-scope="east"]')).every(button => button.getAttribute('aria-pressed') === 'false')`, 'bảng hiển thị dãy có nhiều mức rèm sau khi tải lại')
      await evaluate(`window.__crewdeckFocusPose({pos:[4.4,2.15,-0.3],target:[8.90,2.10,-1.8],fov:56})`)
      await waitFor(`Math.abs(window.__crewdeckPerf().cameraPosition[0] - 4.4) < 0.02`, 'đưa các ô kính hướng sông vào khung hình')
      await capture('c16-blind-panel-workstations')
      await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 680, deviceScaleFactor: 1, mobile: false })
      await evaluate(`${panel}.querySelectorAll('summary')[1].click()`)
      const compactLayout = await evaluate(`(() => {
        const body = ${panel}.querySelector('.blind-panel-body');
        body.scrollTop = body.scrollHeight;
        const frame = ${panel}.getBoundingClientRect();
        return { width: innerWidth, height: innerHeight, scrolls: body.scrollTop > 0,
          fits: frame.top >= 0 && frame.right <= innerWidth && frame.bottom < ${trigger}.getBoundingClientRect().top };
      })()`)
      if (!compactLayout.scrolls || !compactLayout.fits) throw new Error(`Blind panel clipped: ${JSON.stringify(compactLayout)}`)
      await capture('c16-blind-panel-compact')
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await waitFor(`${panel}.hidden && document.activeElement === ${trigger}`, 'Escape đóng bảng và trả tiêu điểm về nút rèm')
      const desktop = await evaluate(`Boolean(window.__TAURI__)`)
      const auto = "document.querySelector('#facade-blind-auto')"
      const atHour = async hour => {
        await evaluate(`Date.now = () => ${Date.UTC(2026, 5, 21, hour - 7)}
          if (!${panel}.hidden) ${trigger}.click()
          ${trigger}.click()`)
      }
      async function verifySun(eastLevel, northLevel) {
        const targets = { ...levels(east, eastLevel), ...levels(north, northLevel), meeting: 0.5 }
        await waitFor(`${auto}.checked && Object.entries(${JSON.stringify(targets)}).every(([id, level]) => window.__crewdeckPerf().blinds[id].travel === level)`, 'solar position and independent meeting blinds')
      }
      if (nightMode) await evaluate("document.querySelector('#daylight-toggle').click()")
      await atHour(8)
      await evaluate(`${auto}.click()`)
      await verifySun(0.5, 0.5)
      await refresh()
      await atHour(8)
      await verifySun(0.5, 0.5)
      await evaluate('window.__crewdeckFocusPose({pos:[4.4,2.15,-0.3],target:[8.90,2.10,-1.8],fov:56})')
      await waitFor('Math.abs(window.__crewdeckPerf().cameraPosition[0] - 4.4) < 0.02', 'show morning blinds')
      await capture('c16-solar-morning')
      await atHour(12)
      await verifySun(0, 0.5)
      await atHour(16)
      await verifySun(0, 0.5)
      await capture('c16-solar-afternoon')
      await atHour(20)
      await verifySun(0, 0)
      await atHour(8)
      await verifySun(0.5, 0.5)
      await evaluate(`document.querySelector('[data-view="river"]').click()`)
      await verifySun(0, 0)
      await evaluate(`document.querySelector('[data-view="agents"]').click()`)
      await verifySun(0.5, 0.5)
      await evaluate(`${panel}.querySelector('summary').click()`)
      await select('east-3', 1)
      await checkLevels({ ...levels(facade, 0.5), 'east-3': 1, meeting: 0.5 })
      if (await evaluate(`${auto}.checked`)) throw new Error('Manual override failed')
      const solar = { localHours: [8, 12, 16, 20], riverOpens: true, manualOverride: true }
      await writeFile(new URL('verify-blind-panel.json', output), JSON.stringify({ desktop, facade: facade.length, expected, reloadRestored: true, compactLayout, escapeRestoresFocus: true, solar }, null, 2) + '\n')
    } finally {
      const restore = Object.fromEntries([...facade, 'meeting'].map(id => [id, previous[id] ?? 0]))
      const status = await evaluate(`fetch('/api/settings', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(${JSON.stringify({ blinds: restore, meetingBlindAuto, facadeBlindAuto, nightMode })})}).then(r => r.status)`)
      await send('Emulation.clearDeviceMetricsOverride')
      if (status !== 200) throw new Error('Could not restore blind settings')
      await refresh()
    }
    return
  }
  if (['meeting-door', 'director-door', 'pantry-coffee', 'lobby-door', 'board-route', 'blind-controls', 'meeting-booking-app', 'ceiling-switch'].includes(prefix)) {
    await waitFor(`window.__crewdeckFocusPose && !document.querySelector('#views')?.hidden`, 'office ready')
    await evaluate(`document.querySelector('#inspect-close').click()`)
    async function clickFloor(x, z, y = 0) {
      const byEntrance = prefix === 'lobby-door' || prefix === 'ceiling-switch'
      const camZ = byEntrance ? z + (z > 10.5 && z < 12.25 ? 1.7 : -1.7) : z + 2.1
      await evaluate(`window.__crewdeckFocusPose({ pos: [${x + 0.4}, ${y + 2.3}, ${camZ}], target: [${x}, ${y}, ${z}], fov: 48 })`)
      await waitFor(`Math.abs(window.__crewdeckPerf().cameraPosition[2] - (${camZ})) < 0.02`, 'camera aimed at floor')
      const point = await evaluate(`(() => { const r = document.querySelector('.office-input').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`)
      await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 })
      await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 })
    }
    const position = 'window.__crewdeckPerf().directorPosition'
    const prompt = label => `!document.querySelector('#interact-prompt').hidden && document.querySelector('#interact-label').textContent === ${JSON.stringify(label)}`
    async function interact() {
      for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'e', code: 'KeyE', windowsVirtualKeyCode: 69 })
    }
    if (prefix === 'director-door') {
      await evaluate("document.querySelector('[data-view=director]').click()")
      await waitFor('window.__crewdeckPerf().directorFloor === 1', 'reach mezzanine')
      const open = prompt('Mở cửa phòng giám đốc')
      const close = prompt('Đóng cửa phòng giám đốc')
      await clickFloor(-4.75, 0.54, 3.7)
      await waitFor(close, 'open director door offers close')
      await evaluate('window.__crewdeckFocusPose({pos:[-6.8,5.22,-0.55],target:[-4.75,4.97,1.03],fov:62})')
      await waitFor('Math.abs(window.__crewdeckPerf().cameraPosition[0] + 6.8) < 0.02', 'gesture view')
      await interact()
      await waitFor(open, 'close door from suite')
      await capture('c16-director-door-gesture')
      await clickFloor(-4.75, 3.07, 3.7)
      await new Promise(resolve => setTimeout(resolve, 1000))
      const blocked = await evaluate(position)
      if (blocked[2] >= 1.5) throw new Error('Walked through closed director door')
      await interact()
      await waitFor(close, 'open door from suite')
      await clickFloor(-4.75, 3.07, 3.7)
      await waitFor(`${position}[2] > 2.85`, 'step onto landing')
      await interact()
      await waitFor(open, 'close door from landing')
      await capture('c16-director-door-landing')
      await new Promise(resolve => setTimeout(resolve, 800))
      await interact()
      await waitFor(close, 'open door from landing')
      await clickFloor(-4.75, 0.54, 3.7)
      await waitFor(`${position}[2] < 0.78`, 'return to suite')
      await writeFile(new URL('verify-director-door.json', output), JSON.stringify({ blocked, returned: await evaluate(position), bothSides: true }, null, 2) + '\n')
      return
    }
    if (prefix === 'ceiling-switch') {
      const originalNight = await evaluate('window.__crewdeckPerf().nightMode')
      async function night(enabled) {
        await evaluate(`if (window.__crewdeckPerf().nightMode !== ${enabled}) document.querySelector('#daylight-toggle').click()`)
        await waitFor(`window.__crewdeckPerf().nightMode === ${enabled} && fetch('/api/state').then(r => r.json()).then(s => s.settings.nightMode === ${enabled})`, 'night selection')
      }
      async function aim(pos, target) {
        await evaluate(`window.__crewdeckFocusPose(${JSON.stringify({ pos, target, fov: 61 })})`)
        await waitFor(`Math.abs(window.__crewdeckPerf().cameraPosition[0] - (${pos[0]})) < 0.01`, 'switch camera')
      }
      const room = () => aim([-1.1, 1.54, 8.5], [4.0, 3.1, -2])
      try {
        await night(true)
        await clickFloor(-2.31, 9.73)
        await waitFor(prompt('Tắt đèn trần'), 'reach the light switch')
        await room()
        await capture('c16-ceiling-on')
        const switchView = () => aim([-1.92, 1.3, 10.12], [-2.44, 1.21, 10.29])
        await switchView()
        await interact()
        await waitFor(prompt('Bật đèn trần'), 'E turns off ceiling lights')
        await capture('c16-ceiling-press')
        await room()
        await capture('c16-ceiling-off')
        await night(false)
        await waitFor(prompt('Bật đèn trần'), 'daylight preserves switch')
        await capture('c16-ceiling-day-off')
        await switchView()
        await evaluate("document.querySelector('#interact-prompt').click()")
        await waitFor(prompt('Tắt đèn trần'), 'mouse restores lights')
        await capture('c16-ceiling-press-day')
        await room()
        await capture('c16-ceiling-day-on')
        await writeFile(new URL('verify-ceiling-switch.json', output), JSON.stringify({ keyboard: true, mouse: true, independentOfNight: true, position: await evaluate(position) }, null, 2) + '\n')
      } finally {
        await night(originalNight)
      }
      return
    }
    if (prefix === 'meeting-booking-app') {
      const bookings = `fetch('/api/state').then(r => r.json()).then(s => s.settings.meetingBookings)`
      const previous = await evaluate(bookings)
      if (!Array.isArray(previous)) throw new Error('Meeting schedule setting is missing')
      const title = `Kiểm thử lịch Ba Son ${Date.now()}`
      let startAt = Math.ceil((Date.now() + 86_400_000) / 60_000) * 60_000
      while (previous.some(item => startAt < item.endAt && startAt + 30 * 60_000 > item.startAt)) startAt += 30 * 60_000
      const endAt = startAt + 30 * 60_000
      const dialog = `document.querySelector('#meeting-booking')`
      const hasBooking = `(${bookings}).then(items => items.find(item => item.title === ${JSON.stringify(title)}))`
      const submit = (name, start, end) => evaluate(`(() => {
        const dateInput = ms => new Date(ms + 7 * 60 * 60_000).toISOString().slice(0,16);
        document.querySelector('#meeting-booking-name').value = ${JSON.stringify(name)};
        document.querySelector('#meeting-booking-start').value = dateInput(${start});
        document.querySelector('#meeting-booking-end').value = dateInput(${end});
        document.querySelector('#meeting-booking-form').requestSubmit();
      })()`)
      async function openFromTerminal() {
        const position = [-7.05, 1.45, -0.20]
        await evaluate(`window.__crewdeckFocusPose({pos:${JSON.stringify(position)},target:[-7.18,1.308,-1.520],fov:58})`)
        await waitFor(`Math.abs(window.__crewdeckPerf().cameraPosition[2] + 0.20) < 0.02`, 'camera is in front of meeting terminal')
        const point = await evaluate(`(() => { const r = document.querySelector('.office-input').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`)
        await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 })
        await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 })
        await waitFor(`${dialog}.open`, 'terminal opens the booking dialog')
      }
      try {
        await clickFloor(-7.06, -0.84)
        await waitFor(prompt('Đặt phòng Ba Son'), 'walk to meeting terminal')
        await interact()
        await waitFor(`${dialog}.open`, 'E opens booking dialog')
        await submit(title, startAt, startAt)
        await waitFor(`document.querySelector('#meeting-booking-message').textContent.includes('giờ kết thúc')`, 'invalid duration rejected')
        await submit(title, startAt, endAt)
        await waitFor(hasBooking, 'booking persisted')
        await waitFor(`document.querySelector('#meeting-booking-list').textContent.includes(${JSON.stringify(title)})`, 'saved booking visible')
        await capture('meeting-booking-dialog')
        await submit(`${title} trùng`, startAt + 60_000, endAt)
        await waitFor(`document.querySelector('#meeting-booking-message').textContent.includes('đã có lịch')`, 'overlap rejected')
        await send('Page.reload', { ignoreCache: true })
        await waitFor(`window.__crewdeckFocusPose && !document.querySelector('#views')?.hidden`, 'office reloaded')
        await openFromTerminal()
        await waitFor(`document.querySelector('#meeting-booking-list').textContent.includes(${JSON.stringify(title)})`, 'schedule restored after reload')
        await evaluate(`Array.from(document.querySelectorAll('#meeting-booking-list button')).find(b => b.getAttribute('aria-label') === ${JSON.stringify(`Hủy lịch ${title}`)}).click()`)
        await waitFor(`(${hasBooking}).then(item => !item)`, 'booking removed')
        await waitFor(`document.querySelector('#meeting-booking-message').textContent.includes('Đã hủy lịch')`, 'cancellation visible')
        await writeFile(new URL('verify-meeting-booking-app.json', output), JSON.stringify({ keyboard: true, mouse: true, invalidDurationRejected: true, overlapRejected: true, survivesReload: true, cancelled: true }, null, 2) + '\n')
      } finally {
        const fixtures = (await evaluate(bookings)).filter(item => item.title === title || item.title === `${title} trùng`)
        for (const item of fixtures) await evaluate(`fetch('/api/meeting-bookings/${item.id}', {method:'DELETE'})`)
      }
      return
    }
    if (prefix === 'blind-controls') {
      const saved = `fetch('/api/state').then(r => r.json()).then(s => s.settings.blinds)`
      const previous = await evaluate(saved)
      if (!previous || Array.isArray(previous)) throw new Error('Blind settings are missing')
      const { meetingBlindAuto, facadeBlindAuto } = await evaluate("fetch('/api/state').then(r => r.json()).then(s => s.settings)")
      const post = (patch, modes) => evaluate(`fetch('/api/settings', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(${JSON.stringify({ blinds: patch, ...modes })})}).then(r => r.status)`)
      const blinds = 'window.__crewdeckPerf().blinds'
      async function settle(id, level) {
        await waitFor(`${blinds}?.[${JSON.stringify(id)}]?.travel === ${level} && (${saved}).then(b => b[${JSON.stringify(id)}] === ${level})`, `${id} animates and saves ${level}`)
      }
      try {
        if (await post({ 'east-3': 0.75 }) !== 400) throw new Error('Invalid blind level accepted')
        if (await post({ 'north-0': 1 }) !== 400) throw new Error('Unknown blind accepted')
        if (await post({ meeting: 0, 'east-3': 0, 'east-4': 0 }) !== 200) throw new Error('Could not initialize test blinds')
        await send('Page.reload', { ignoreCache: true })
        await waitFor(`window.__crewdeckFocusPose && !document.querySelector('#views')?.hidden`, 'office reloaded for blind controls')
        await evaluate(`document.querySelector('#inspect-close').click()`)
        await clickFloor(8.25, -1.37)
        await waitFor(prompt('Hạ nửa rèm kính sông 3'), 'reach east 3 blind from the main aisle')
        await interact()
        await settle('east-3', 0.5)
        await interact()
        await settle('east-3', 1)
        await evaluate(`window.__crewdeckFocusPose({pos:[4.4,2.15,-0.3],target:[8.90,2.10,-1.8],fov:56})`)
        await waitFor(`Math.abs(window.__crewdeckPerf().cameraPosition[0] - 4.4) < 0.02`, 'show work-area blinds')
        await capture('facade-blinds-in-app')
        if (await evaluate(`${blinds}['east-4'].travel`) !== 0) throw new Error('Individual blind changed a neighboring bay')
        const rowHint = "document.querySelector('#blind-row-hint')"
        if (await evaluate(`${rowHint}.hidden`)) throw new Error('Missing row shortcut')
        for (const level of [0, 0.5, 1]) {
          if (level === 0.5) await evaluate(`${rowHint}.click()`)
          else {
            for (const type of ['keyDown', 'keyUp']) {
              await send('Input.dispatchKeyEvent', { type, key: 'E', code: 'KeyE', modifiers: 8, windowsVirtualKeyCode: 69 })
            }
          }
          await settle('east-3', level)
          const current = await evaluate(saved)
          for (let i = 1; i <= 7; i++) {
            if (current['east-' + i] !== level) throw new Error('Incomplete row update')
          }
          for (let i = 1; i <= 3; i++) {
            const id = 'north-' + i
            if (current[id] !== previous[id]) throw new Error('North row changed')
          }
          if (current.meeting !== 0) throw new Error('Meeting blinds changed')
          if (level === 0.5) await capture('c16-blind-row-half')
        }
        await send('Page.reload', { ignoreCache: true })
        await waitFor(`window.__crewdeckFocusPose && !document.querySelector('#views')?.hidden`, 'office restored saved blind')
        await settle('east-3', 1)
        await evaluate(`document.querySelector('#inspect-close').click()`)
        await clickFloor(-8.29, -0.82)
        await waitFor(prompt('Mở cửa phòng họp kính'), 'reach the meeting door')
        await interact()
        await waitFor(prompt('Đóng cửa phòng họp kính'), 'open meeting door')
        await clickFloor(-7.60, -3.09)
        await waitFor(prompt('Hạ nửa rèm phòng họp'), 'reach the meeting blind control')
        if (!await evaluate(`${rowHint}.hidden`)) throw new Error('Unexpected row shortcut in meeting room')
        await interact()
        await settle('meeting', 0.5)
        await interact()
        await settle('meeting', 1)
        await interact()
        await settle('meeting', 0)
        await writeFile(new URL('verify-blind-controls.json', output), JSON.stringify({ officeBay: 'east-3', neighborUnchanged: true, eastRowCycle: [0, 0.5, 1], northUnchanged: true, reloadRestored: true, meetingCycle: [0.5, 1, 0], invalidRejected: true }, null, 2) + '\n')
      } finally {
        const restore = { meeting: previous.meeting ?? 0 }
        for (let i = 1; i <= 7; i++) restore['east-' + i] = previous['east-' + i] ?? 0
        if (await post(restore, { meetingBlindAuto, facadeBlindAuto }) !== 200) {
          throw new Error('Could not restore blind settings')
        }
      }
      return
    }
    if (prefix === 'board-route') {
      const canRead = prompt('Đọc bảng LED')
      const panelOpen = `!document.querySelector('#inspector').hidden && document.querySelector('[data-rail="git"]').getAttribute('aria-pressed') === 'true'`
      await clickFloor(-0.65, -3.62)
      await waitFor(`Math.abs(${position}[2] + 3.62) < 0.25`, 'director crosses the central aisle from the entrance')
      const fromFourMeters = await evaluate(position)
      if (await evaluate(canRead)) throw new Error('LED prompt appears before the director enters the interaction range')
      await clickFloor(-0.45, -5.61)
      await waitFor(`Math.abs(${position}[2] + 5.61) < 0.25 && (${canRead})`, 'walking past the LED board shows the E prompt')
      const inRange = await evaluate(position)
      await evaluate(`window.__crewdeckFocusPose({pos:[1.22,1.75,-3.95],target:[-0.6,2.15,-7.612],fov:54})`)
      await waitFor(`Math.abs(window.__crewdeckPerf().cameraPosition[0] - 1.22) < 0.02`, 'show the LED and interaction prompt')
      await capture('board-route-prompt')
      await interact()
      await waitFor(panelOpen, 'E opens the Git panel from the central aisle')
      await capture('board-route-panel')
      await writeFile(new URL('verify-board-route.json', output), JSON.stringify({ fromFourMeters, inRange, keyboardOpensGitPanel: true }, null, 2) + '\n')
      return
    }
    if (prefix === 'lobby-door') {
      const open = prompt('Mở cửa kính văn phòng')
      const close = prompt('Đóng cửa kính văn phòng')
      await clickFloor(0.01, 9.47)
      await waitFor(`Math.abs(${position}[0]) < 0.2 && Math.abs(${position}[2] - 9.47) < 0.20`, 'director approaches the front door')
      await waitFor(close, 'open door offers the close action')
      await evaluate('window.__crewdeckFocusPose({pos:[-2.42,1.59,8.05],target:[0,1.22,9.68],fov:64})')
      await waitFor('Math.abs(window.__crewdeckPerf().cameraPosition[0] + 2.42) < 0.02', 'entrance camera')
      await interact()
      await waitFor(open, 'E closes both entrance leaves')
      await capture('c16-lobby-door-gesture')
      await clickFloor(0, 11.74)
      await new Promise(resolve => setTimeout(resolve, 650))
      const blockedFromOffice = await evaluate(position)
      if (blockedFromOffice[2] >= 10.5) throw new Error('Closed entrance allowed walking into the lobby')
      await interact()
      await waitFor(close, 'E opens the entrance from the office')
      await clickFloor(0, 11.58)
      await waitFor(`${position}[2] > 11.25 && window.__crewdeckPerf().cameraPosition[2] > 10.55`, 'director and follow camera reach the lobby')
      const enteredLobby = await evaluate(position)
      await capture('lobby-door-entered')
      await clickFloor(0, 13.60)
      await waitFor(`${position}[2] > 13.25 && window.__crewdeckPerf().directorSpeed === 0`, 'director stops in the elevator hall')
      const reachedElevators = await evaluate(position)
      await clickFloor(0, 11.55)
      await waitFor(`Math.abs(${position}[2] - 11.55) < 0.22`, 'director returns to the entrance from the elevators')
      await waitFor(close, 'door can be reached again from the hall')
      await interact()
      await waitFor(open, 'E closes the entrance from the lobby')
      await clickFloor(0, 9.43)
      await new Promise(resolve => setTimeout(resolve, 650))
      const blockedFromLobby = await evaluate(position)
      if (blockedFromLobby[2] <= 10.5) throw new Error('Closed entrance allowed walking back into the office')
      await interact()
      await waitFor(close, 'E opens the entrance from the lobby')
      await clickFloor(0, 9.43)
      await waitFor(`${position}[2] < 9.62`, 'director crosses back into the office')
      const enteredOffice = await evaluate(position)
      await writeFile(new URL('verify-lobby-door.json', output), JSON.stringify({ blockedFromOffice, enteredLobby, reachedElevators, blockedFromLobby, enteredOffice }, null, 2) + '\n')
      return
    }
    if (prefix === 'pantry-coffee') {
      await clickFloor(-10.88, 6.70)
      await waitFor(`Math.abs(${position}[0] + 10.88) < 0.2 && Math.abs(${position}[2] - 6.7) < 0.2`, 'director walks to the espresso counter')
      await waitFor(prompt('Pha một ly cà phê espresso'), 'espresso prompt')
      const before = await evaluate(position)
      await interact()
      await waitFor(`document.querySelector('#floor-label').textContent.includes('Đang pha một ly espresso') && Math.abs(${position}[0] + 11.05) < 0.025`, 'E starts brewing at the counter')
      const brewing = await evaluate(position)
      await capture('pantry-coffee-in-app')
      await clickFloor(-10.76, 8.43)
      await waitFor(`Math.abs(${position}[0] + 10.76) < 0.2 && Math.abs(${position}[2] - 8.43) < 0.2`, 'director can walk from the coffee counter to the bar')
      await writeFile(new URL('verify-pantry-coffee.json', output), JSON.stringify({ before, brewing, atBar: await evaluate(position) }, null, 2) + '\n')
      return
    }
    await clickFloor(-8.29, -0.82)
    await waitFor(`Math.abs(${position}[0] + 8.29) < 0.2 && Math.abs(${position}[2] + 0.82) < 0.2`, 'director approaches meeting door')
    await waitFor(prompt('Mở cửa phòng họp kính'), 'open prompt at closed door')
    await evaluate('window.__crewdeckFocusPose({pos:[-6.16,1.52,1.13],target:[-8.35,1.19,-0.85],fov:60})')
    await waitFor('Math.abs(window.__crewdeckPerf().cameraPosition[0] + 6.16) < 0.02', 'meeting door camera')
    await interact()
    await waitFor(prompt('Đóng cửa phòng họp kính'), 'E opens meeting door')
    await capture('c16-meeting-door-gesture')
    await clickFloor(-8.20, -2.85)
    await waitFor(`${position}[2] < -2.65`, 'director walks through the open door')
    await interact()
    await waitFor(prompt('Mở cửa phòng họp kính'), 'E closes meeting door from inside')
    const closedFrom = await evaluate(position)
    await clickFloor(-8.29, -0.82)
    await new Promise(resolve => setTimeout(resolve, 1700))
    const blocked = await evaluate(position)
    if (blocked[2] >= -1.60) throw new Error('Clicked route passed through the closed meeting door')
    await interact()
    await waitFor(prompt('Đóng cửa phòng họp kính'), 'E reopens meeting door')
    await clickFloor(-8.29, -0.82)
    await waitFor(`${position}[2] > -1.02`, 'director exits through meeting door')
    await writeFile(new URL('verify-meeting-door.json', output), JSON.stringify({ openedWithE: true, entered: closedFrom, closedWithE: true, blocked, exited: await evaluate(position) }, null, 2) + '\n')
    return
  }
  if (/^(workstations|desk-details)-(before|after)$/.test(prefix)) {
    const preview = await evaluate(`(${preparePreview})(false, false, [], true)`)
    const views = {}
    if (prefix.startsWith('desk-details-')) {
      views.overview = await evaluate(`window.renderWorkstations()`)
      await capture(`${prefix}-overview`)
      for (const [index, desk] of preview.desks.entries()) {
        views[desk.key] = await evaluate(`window.renderWorkstations(${index}, 'high', true)`)
        await capture(`${prefix}-${desk.key}`)
      }
      views.overviewLow = await evaluate(`window.renderWorkstations(null, 'performance')`)
      await capture(`${prefix}-low`)
      if (prefix.endsWith('-after') && (preview.desks.length !== 12 || preview.desks.some(desk => desk.screens !== 2 || desk.missing.length || desk.missingDetails.length || !desk.arrangement || !desk.chairClearOfPillars)
        || new Set(preview.desks.map(desk => JSON.stringify(desk.arrangement))).size !== 12)) {
        throw new Error(`Desk details are incomplete: ${JSON.stringify(preview.desks)}`)
      }
      await writeFile(new URL(`${prefix}.json`, output), JSON.stringify({ ...preview, views }, null, 2) + '\n')
      return
    }
    for (const [name, index] of [['overview', null], ['river', 0], ['collaboration', 4], ['studio', 10]]) {
      views[name] = await evaluate(`window.renderWorkstations(${index})`)
      await capture(`${prefix}-${name}`)
    }
    if (prefix === 'workstations-after') {
      if (preview.desks.length !== 12 || preview.desks.some(desk => desk.screens !== 2 || desk.missing.length || !desk.hasDrink)) throw new Error('Missing workstation equipment')
      if (new Set(preview.desks.map(desk => desk.yaw)).size < 3 || new Set(preview.desks.flatMap(desk => desk.accessories)).size !== 3) throw new Error('Desk orientations or accessory variants are missing')
      views.overviewLow = await evaluate('window.renderWorkstations(null, "performance")')
      await capture('workstations-after-overview-low')
    }
    await writeFile(new URL(`${prefix}.json`, output), JSON.stringify({ ...preview, views }, null, 2) + '\n')
    return
  }
  if (prefix === 'sample-office') {
    await waitFor(`!document.querySelector('#views')?.hidden && document.querySelector('#target-select')?.selectedOptions[0]?.textContent.includes('Văn phòng mẫu')`, 'sample office ready')
    await evaluate(`document.querySelector('[data-rail="activity"]').click()`)
    await waitFor(`document.querySelector('#events').textContent.includes('Đọc tệp') && document.querySelector('#events button')`, 'sample activity ready')
    await capture('sample-office-activity')
    await evaluate(`document.querySelector('#events button[aria-label="Xem thay đổi sample.js"]').click()`)
    await waitFor(`document.querySelector('#diff-output').textContent.includes('+export const soManHinh = 2')`, 'sample Git diff ready')
    await capture('sample-office-diff')
    return
  }
  if (prefix === 'chat-ui') {
    await waitFor(`document.querySelector('#updated')?.textContent.startsWith('Cập nhật') && document.querySelector('#views')?.hidden === false`, 'chat workspace ready')
    await evaluate(`document.querySelector('[data-rail="agents"]').click(); document.querySelector('#chat-open').click()`)
    await waitFor(`document.querySelector('#agent-chat').open && document.querySelector('#chat-provider').options.length === 5 && document.querySelector('#chat-transport').options.length === 2 && !document.querySelector('#chat-connect').disabled`, 'chat provider and transport selection ready')
    await capture('final-agent-chat-providers')
    await evaluate(`document.querySelector('#chat-connect').click()`)
    await waitFor(`!document.querySelector('#chat-compose').hidden && document.querySelector('#chat-session-meta').textContent.includes('Phiên mới trong CrewDeck')`, 'chat bound to workspace')
    await capture('final-agent-chat-compose')
    return
  }
  if (prefix === 'chat-devices') {
    await waitFor(`document.querySelector('#updated')?.textContent.startsWith('Cập nhật') && document.querySelector('#views')?.hidden === false`, 'office controls ready')
    const key = (type, key, code) => send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) })
    if (!await evaluate(`document.querySelector('#office-computer').hidden`)) throw new Error('Desk computer is accessible from the ground floor')
    await key('keyDown', 'p', 'KeyP')
    await key('keyUp', 'p', 'KeyP')
    await waitFor(`document.querySelector('#agent-chat[open][data-device="phone"][data-device-app="home"]')`, 'phone home through keyboard')
    await evaluate(`document.querySelector('#phone-messages-open').click()`)
    await waitFor(`!document.querySelector('#chat-connect').disabled`, 'message app is ready')
    await evaluate(`document.querySelector('#chat-connect').click()`)
    const measureDevice = () => evaluate(`(() => {
      const r = sel => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height };
      };
      return {
        device: document.querySelector('#agent-chat')?.dataset.device,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        chassis: r('.device-chassis'),
        screen: r('.device-screen'),
        phoneStatus: r('.phone-status'),
        phoneHome: r('.phone-home-bar'),
        monitorChin: r('.monitor-chin'),
        monitorNeck: r('.monitor-neck'),
        monitorBase: r('.monitor-base'),
        monitorStand: r('.monitor-stand'),
        messages: r('#chat-messages'),
        compose: r('#chat-compose'),
        switchHidden: document.querySelector('#chat-switch-device')?.hidden,
        sessionMeta: document.querySelector('#chat-session-meta')?.textContent,
      };
    })()`)
    const inside = (inner, outer, label) => {
      if (!inner || !outer) throw new Error(`Missing box for ${label}`)
      if (inner.left < outer.left - 1 || inner.top < outer.top - 1 || inner.right > outer.right + 1 || inner.bottom > outer.bottom + 1) {
        throw new Error(`${label} overflows container: inner=${JSON.stringify(inner)} outer=${JSON.stringify(outer)}`)
      }
    }
    const insetFrom = (screen, chassis, label) => {
      inside(screen, chassis, label)
      if (screen.left - chassis.left < 4 || chassis.right - screen.right < 4 || screen.top - chassis.top < 4 || chassis.bottom - screen.bottom < 4) {
        throw new Error(`${label} lacks visible bezel around screen`)
      }
    }

    await waitFor(`!document.querySelector('#chat-compose').hidden`, 'phone opens chat')
    const session = await evaluate(`document.querySelector('#chat-session-meta').textContent`)
    const phoneBox = await measureDevice()
    if (!(phoneBox.chassis.height > phoneBox.chassis.width * 1.4)) throw new Error(`Phone chassis is not portrait: ${JSON.stringify(phoneBox.chassis)}`)
    if (!(phoneBox.phoneStatus.height > 0 && phoneBox.phoneHome.height > 0)) throw new Error('Phone status or home bar missing')
    if (phoneBox.monitorStand.height !== 0) throw new Error('Monitor stand visible in phone mode')
    insetFrom(phoneBox.screen, phoneBox.chassis, 'phone screen')
    inside(phoneBox.messages, phoneBox.screen, 'phone messages')
    inside(phoneBox.compose, phoneBox.screen, 'phone compose')
    await capture('final-chat-phone')
    await evaluate(`document.querySelector('#phone-home').click(); document.querySelector('#phone-messages-open').click()`)
    await waitFor(`!document.querySelector('#chat-compose').hidden && !document.querySelector('#chat-send').disabled`, 'phone home preserves chat')
    if (await evaluate(`document.querySelector('#chat-session-meta').textContent`) !== session) throw new Error('Returning home lost the chat session')
    await evaluate(`document.querySelector('#chat-close').click(); document.querySelector('[data-view="director"]').click()`)
    await key('keyDown', 'a', 'KeyA')
    try {
      await waitFor(`window.__crewdeckPerf().directorPosition[2] < -5.7`, 'director follows the aisle behind the desk')
    } finally {
      await key('keyUp', 'a', 'KeyA')
    }
    await key('keyDown', 's', 'KeyS')
    try {
      await waitFor(`document.querySelector('#office-computer').hidden === false && window.__crewdeckPerf().directorPosition[0] < -7.2`, 'director walks within reach of the computer')
    } finally {
      await key('keyUp', 's', 'KeyS')
    }
    await capture('final-chat-desk-entry')
    await key('keyDown', 'm', 'KeyM')
    await key('keyUp', 'm', 'KeyM')
    await waitFor(`document.querySelector('#agent-chat[open][data-device="computer"]') && !document.querySelector('#chat-send').disabled`, 'computer resumes chat')
    const computerBox = await measureDevice()
    if (computerBox.sessionMeta !== session) throw new Error('Devices did not keep the same chat')
    if (!(computerBox.chassis.width > computerBox.chassis.height * 1.3)) throw new Error(`Monitor chassis is not landscape: ${JSON.stringify(computerBox.chassis)}`)
    if (!(computerBox.monitorChin.height > 0 && computerBox.monitorNeck.height > 0 && computerBox.monitorBase.height > 0)) throw new Error('Monitor chin or stand missing')
    if (computerBox.monitorBase.bottom > computerBox.viewport.height + 1) throw new Error(`Monitor stand clips viewport: ${JSON.stringify(computerBox.monitorBase)}`)
    insetFrom(computerBox.screen, computerBox.chassis, 'computer screen')
    inside(computerBox.messages, computerBox.screen, 'computer messages')
    inside(computerBox.compose, computerBox.screen, 'computer compose')
    if (computerBox.switchHidden) throw new Error('Device switch button hidden while near desk computer')
    await capture('final-chat-computer')
    await evaluate(`document.querySelector('#computer-music-open').click()`)
    await waitFor(`document.querySelector('#agent-chat[data-device-app="music"]') && !document.querySelector('#device-music-form button').disabled`, 'computer music opens')
    await capture('final-computer-music')
    await evaluate(`document.querySelector('#computer-messages-open').click()`)
    await waitFor(`document.querySelector('#agent-chat[data-device-app="messages"]') && !document.querySelector('#chat-send').disabled`, 'computer returns to messages')
    if (await evaluate(`document.querySelector('#chat-session-meta').textContent`) !== session) throw new Error('Computer music lost the chat session')

    await evaluate(`document.querySelector('#chat-switch-device').click()`)
    await waitFor(`document.querySelector('#agent-chat[open][data-device="phone"]')`, 'in-place switch back to phone')
    if (await evaluate(`document.querySelector('#chat-session-meta').textContent`) !== session) throw new Error('Switch to phone lost chat session')
    await evaluate(`document.activeElement?.blur?.()`)
    await key('keyDown', 'm', 'KeyM')
    await key('keyUp', 'm', 'KeyM')
    await waitFor(`document.querySelector('#agent-chat[open][data-device="computer"]')`, 'M key switches back to computer')
    if (await evaluate(`document.querySelector('#chat-session-meta').textContent`) !== session) throw new Error('Switch to computer via M lost chat session')
    return
  }
  const showAssets = prefix === 'source'
  const verifySeatExit = prefix === 'seat-exit'
  const verifyAgentSeat = prefix === 'agent-seat'
  const verifyAgentRoutes = prefix === 'agent-routes'
  const verifyLeisure = prefix === 'agent-leisure'
  const verifyReturnToWork = prefix === 'agent-return-to-work'
  const verifySignage = /^office-signage-(?:logo-)?(before|after)$/.test(prefix)
  const verifyStairs = prefix === 'office-stairs'
  const verifyChairs = /^work-chairs-(before|after)$/.test(prefix)
  const roomPreview = /^(meeting|pantry|lounge|ceiling|finishes|executive|lobby|lighting|twilight|sunlight|river-light|blind-reach|board|scale|palette|chair-types|meeting-fitout|meeting-sun|meeting-city|meeting-view|zone-sun|facade-blinds)-(before|after)$/.exec(prefix)?.[1] || ''
  const officeViews = prefix === 'office'
  const verifyNavigation = prefix === 'navigation'
  const riggedModels = prefix === 'rigged-source' ? await Promise.all(['office-manager', 'it-tech', 'it-tech-f', 'office-clerk'].map(async id => {
    const file = await readFile(new URL(`../test-install/avatar-assets/${id}.glb`, import.meta.url))
    return [id, file.toString('base64')]
  })) : []
  if (officeViews || verifyNavigation) {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(`Boolean(document.querySelector('#office canvas')) && !document.querySelector('#views')?.hidden`)) break
      if (i === 99) throw new Error('Office canvas did not load')
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  if (verifyNavigation) {
    await waitFor(`document.querySelector('#updated')?.textContent.startsWith('Cập nhật')`, 'monitor data ready')
    const report = []
    for (const [width, height] of [[1280, 720], [1920, 1080]]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
      const result = await evaluate(`(() => {
        document.querySelectorAll('dialog[open]').forEach(item => item.close());
        const rail = [...document.querySelectorAll('[data-rail]')];
        const scene = document.querySelector('.scene');
        const inspector = document.querySelector('#inspector');
        const body = document.querySelector('#inspector-body');
        const fullSceneWidth = scene.clientWidth;
        if (!inspector.hidden || fullSceneWidth < innerWidth - 50) throw new Error('The office should open without a panel');
        for (const item of rail) {
          item.click();
          const active = [...document.querySelectorAll('.inspector-section:not([hidden])')];
          if (active.length !== 1 || active[0].id !== 'panel-' + item.dataset.rail) throw new Error('Wrong panel: ' + item.dataset.rail);
          if (document.querySelector('#inspector-title').textContent !== item.getAttribute('aria-label')) throw new Error('Wrong pane heading');
          if (body.scrollWidth > body.clientWidth + 1) throw new Error('Panel overflows horizontally: ' + item.dataset.rail);
        }
        document.querySelector('[data-rail="overview"]').click();
        const camera = document.querySelector('#views');
        if (document.querySelector('.panel-nav, .titlebar #views, .titlebar #daylight-toggle, #inspect-toggle') || camera.getBoundingClientRect().top < scene.getBoundingClientRect().bottom) {
          throw new Error('Duplicate navigation or camera controls covering the viewport');
        }
        const headingTop = document.querySelector('.inspector-status').getBoundingClientRect().top;
        body.scrollTop = 120;
        if (document.querySelector('.inspector-status').getBoundingClientRect().top !== headingTop) throw new Error('Status scrolled out of the dock header');
        body.scrollTop = 0;
        const first = camera.querySelector('button');
        first.focus();
        return { width: innerWidth, height: innerHeight, fullSceneWidth, sceneWidth: scene.clientWidth, rail: rail.length, camera: camera.children.length };
      })()`)
      const order = [await evaluate('document.activeElement.dataset.view')]
      for (let i = 1; i < result.camera; i++) {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
        order.push(await evaluate('document.activeElement.dataset.view'))
      }
      if (order.join(',') !== 'entrance,agents,director,board,river') throw new Error(`Unexpected tab order: ${order}`)
      report.push({ ...result, order })
      const { data } = await send('Page.captureScreenshot', { format: 'png' })
      const filename = width === 1280 ? 'final-dock-overview.png' : 'final-dock-overview-wide.png'
      await writeFile(new URL(filename, output), Buffer.from(data, 'base64'))
      if (width === 1280) {
        for (const [panel, suffix] of [['agents', 'agents'], ['git', 'led'], ['activity', 'log']]) {
          await evaluate(`document.querySelector('[data-rail="${panel}"]').click()`)
          await capture(`final-dock-${suffix}`)
        }
      }
      await evaluate(`document.querySelector('#inspect-close').click()`)
      if (width === 1280) await capture('final-desktop-workspace')
    }
    await evaluate(`document.querySelector('#settings-open').click()`)
    const settingsPages = await evaluate(`(() => {
      const buttons = [...document.querySelectorAll('[data-settings-section]')];
      for (const button of buttons) {
        button.click();
        const visible = [...document.querySelectorAll('.settings-page:not([hidden])')];
        if (visible.length !== 1 || visible[0].id !== button.getAttribute('aria-controls')) throw new Error('Wrong settings page');
      }
      buttons.find(button => button.dataset.settingsSection === 'controls').click();
      return buttons.map(button => button.dataset.settingsSection);
    })()`)
    await capture('final-settings')
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await waitFor(`!document.querySelector('#settings-dialog').open`, 'Escape closes settings')
    await writeFile(new URL('verify-desktop-navigation.json', output), JSON.stringify({ workspace: report, settingsPages }, null, 2) + '\n')
  }
  if (officeViews) {
    for (const view of ['entrance', 'agents', 'director', 'river']) {
      await evaluate(`document.querySelector('[data-view="${view}"]').click()`)
      await new Promise(resolve => setTimeout(resolve, 1350))
      const { data } = await send('Page.captureScreenshot', { format: 'png' })
      const filename = `verify-office-${view}.png`
      await writeFile(new URL(filename, output), Buffer.from(data, 'base64'))
      console.log(filename)
    }
  }
  const preview = officeViews || verifyNavigation ? null : await evaluate(`(${preparePreview})(${showAssets}, ${verifySeatExit}, ${JSON.stringify(riggedModels)}, false, ${verifyAgentSeat}, ${verifyAgentRoutes}, ${verifyLeisure}, ${verifyReturnToWork}, ${verifySignage}, ${verifyStairs}, ${verifyChairs}, ${JSON.stringify(roomPreview)})`)
  if (verifyChairs || roomPreview) {
    if (prefix === 'lounge-after' && Object.values(preview.results.shoeClearance).some(sole => Math.abs(sole - 0.018) > 0.010)) {
      throw new Error(`A seated avatar's sole misses the lounge rug: ${JSON.stringify(preview.results.shoeClearance)}`)
    }
    if (prefix === 'ceiling-after') {
      const { bays, diffusers, grilles, vanesHiddenOnLow, dayColor, nightColor } = preview.results.fixtures
      if (!bays || diffusers !== bays * 2 || grilles !== bays || !vanesHiddenOnLow || dayColor === nightColor) {
        throw new Error(`Ceiling fixtures failed: ${JSON.stringify(preview.results.fixtures)}`)
      }
    }
    if (prefix === 'finishes-after') {
      const { workCarpets, carpetsClearOfWalkMesh, plants, wallPrints, books } = preview.results.finishes
      if (workCarpets !== 4 || !carpetsClearOfWalkMesh || plants !== 5 || wallPrints !== 3 || books !== 30) {
        throw new Error(`Office finishes are incomplete: ${JSON.stringify(preview.results.finishes)}`)
      }
    }
    if (prefix === 'executive-after' && Object.values(preview.results.seating).some(reached => !reached)) {
      throw new Error(`Executive seat pose did not reach its anchor: ${JSON.stringify(preview.results.seating)}`)
    }
    if (prefix === 'lobby-after') {
      const lobby = preview.results.lobby
      if (!lobby?.flushAtThreshold || !lobby.walkableFloor || !lobby.pairedLeaves || lobby.elevatorSurrounds !== 2) throw new Error(`Lobby setup is incomplete: ${JSON.stringify(lobby)}`)
    }
    if (prefix === 'facade-blinds-after') {
      for (const [label, shot] of Object.entries({ 'facade-open': 'open', 'facade-half': 'half', 'facade-closed': 'closed', night: 'night', 'from-outside': 'outside' })) {
        await writeFile(new URL('final-curtain-' + label + '.png', output), Buffer.from(preview.shots[shot], 'base64'))
      }
    }
    if (prefix === 'twilight-after') {
      for (const quality of ['high', 'performance']) {
        const floor = label => preview.results[quality + '-' + label].floorRed
        if (floor('morning').median < 8 || floor('sun').median < 8 || floor('noon').p90 > 1) {
          throw Error('Entrance light must reach the floor in the morning and clear it at noon on ' + quality)
        }
      }
    }
    if (prefix === 'zone-sun-after') {
      const { dawn, night, noon, withShadows } = preview.results.mezzanine
      if (!dawn || night || noon || withShadows) throw Error('Upper floor light persisted outside morning fallback mode')
      for (const quality of ['high', 'performance']) {
        for (const zone of ['agents', 'executive', 'pantry']) {
          if (!(preview.results[quality + '-' + zone + '-1'].shaded > 1000)) throw Error('Missing shadow in ' + zone + ' on ' + quality)
        }
      }
    }
    if (prefix === 'meeting-city-after') {
      for (const [name, stats] of Object.entries(preview.results)) {
        const lit = name === 'high-7-0' || name === 'balanced-7-0'
        if ((stats.dust > 0) !== lit) throw Error('Unexpected sun dust in ' + name)
      }
      if (preview.shots['night-off'] === preview.shots['balanced-20-1']) throw Error('Ceiling switch did not affect the room')
      for (const [label, shot] of [['curtain-open', 'high-7-0'], ['curtain-closed', 'high-7-1'], ['sunbeam', 'balanced-7-0']]) {
        await writeFile(new URL('final-meeting-' + label + '.png', output), Buffer.from(preview.shots[shot], 'base64'))
      }
    }
    if (prefix === 'meeting-sun-after') {
      const stats = preview.results
      const [left, right, closed] = ['person-left', 'person-right', 'person-closed'].map(name => stats[name].shadow)
      if (Math.min(left.pixels, right.pixels) < 100 || Math.abs(left.centerX - right.centerX) < 20 || closed.pixels >= right.pixels) {
        throw Error('Meeting room shadow failed to follow the director or respond to the blind')
      }
      for (const quality of ['high', 'performance']) {
        for (const surface of ['table', 'rug']) {
          if (!(stats[quality + '-7-0'][surface] > stats[quality + '-7-1'][surface])) throw Error(quality + ' blind did not shade ' + surface)
        }
      }
    }
    if (prefix === 'lighting-after' && !Object.values(preview.results.behavior).every(Boolean)) {
      throw new Error(`Window light mode did not follow the scene: ${JSON.stringify(preview.results.behavior)}`)
    }
    if (prefix === 'scale-after') {
      const size = preview.results
      const inRange = (values, min, max) => values.length > 0 && values.every(value => Number.isFinite(value) && value >= min && value <= max)
      if (!inRange(Object.values(size.doors), 2.10, 2.25) || !inRange([...size.worktops, size.directorDesk, size.meetingTable], 0.72, 0.79)
        || size.headGaps.length !== 2 || !inRange(size.headGaps, 0.006, 0.02)
        || size.worktops.length !== 12 || size.workSeats.length !== 12 || !inRange(size.workSeats, 0.43, 0.47)
        || !inRange(size.roomCeilings, 3.0, 3.32) || !inRange(Object.values(size.avatars), 1.68, 1.80)) {
        throw new Error(`Office dimensions are outside the intended ranges: ${JSON.stringify(size)}`)
      }
    }
    if (prefix === 'palette-after' && (preview.results.accents !== 9 || preview.results.sharedEnamel !== 1)) {
      throw new Error('The office enamel accents no longer share one finish')
    }
    for (const [name, data] of Object.entries(preview.shots)) await writeFile(new URL(`${prefix}-${name}.png`, output), Buffer.from(data, 'base64'))
    await writeFile(new URL(`verify-${prefix}.json`, output), JSON.stringify(preview.results, null, 2) + '\n')
    return
  }
  if (verifyStairs) {
    for (const [name, data] of Object.entries(preview.shots)) await writeFile(new URL(`${prefix}-${name}.png`, output), Buffer.from(data, 'base64'))
    await writeFile(new URL('verify-office-stairs.json', output), JSON.stringify(preview.results, null, 2) + '\n')
    console.log(preview.results)
    return
  }
  if (verifySignage) {
    for (const [name, data] of Object.entries(preview.shots)) await writeFile(new URL(`${prefix}-${name}.png`, output), Buffer.from(data, 'base64'))
    return
  }
  if (verifySeatExit || verifyAgentSeat || verifyAgentRoutes || verifyLeisure || verifyReturnToWork) {
    const report = JSON.stringify(preview.results, null, 2) + '\n'
    for (const [name, data] of Object.entries(preview.shots)) {
      const imagePrefix = verifyReturnToWork ? 'b8-work' : verifyLeisure ? 'b7-leisure' : verifyAgentRoutes ? 'b6-route' : verifyAgentSeat ? 'b5-agent' : 'b5-seat'
      await writeFile(new URL(`${imagePrefix}-${name}.png`, output), Buffer.from(data, 'base64'))
    }
    await writeFile(new URL(`verify-${prefix}.json`, output), report)
    console.log(report)
    if (preview.results.some(item => item.failures?.length)) throw new Error('One or more seat approaches failed')
    if (verifyAgentRoutes && preview.results.some(item => !item.arrived || !item.returned || item.collisions)) throw new Error('One or more agent routes failed')
    return
  }
  const poses = verifySeatExit || verifyAgentSeat || officeViews || verifyNavigation ? [] : riggedModels.length ? ['idle', 'walk', 'sit_desk'] : showAssets ? ['walk'] : ['work', 'game', 'nap', 'movie', 'coffee', 'walk']
  for (const name of poses) {
    for (const side of [false, true]) {
      await evaluate(`renderCharacterPreview(${JSON.stringify(name)}, ${side})`)
      const { data } = await send('Page.captureScreenshot', { format: 'png' })
      const file = `${prefix}-${name === 'walk' ? name : `pose-${name}`}${side ? '-side' : ''}.png`
      await writeFile(new URL(file, output), Buffer.from(data, 'base64'))
      console.log(file)
    }
  }
} finally {
  socket.close()
  await isolatedServer?.close()
}
}

await run()
