import { mkdir, writeFile } from 'node:fs/promises'

const outPath = process.argv[2] ?? 'E:/antigravity-monitor/docs/perf-after.json'
const shotPrefix = process.argv[3] ?? ''
const endpoint = 'http://127.0.0.1:9226'
const page = await fetch(endpoint + '/json/list').then(r => r.json()).then(tabs => tabs.find(t => t.type === 'page'))
if (!page) throw new Error('No CDP page target found on 9226')

const socket = new WebSocket(page.webSocketDebuggerUrl)
await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }))

let id = 0
const requests = new Map()
const issues = []
socket.addEventListener('message', event => {
  const data = JSON.parse(event.data)
  if (data.id) {
    const req = requests.get(data.id)
    requests.delete(data.id)
    if (data.error) req.reject(new Error(data.error.message))
    else req.resolve(data.result)
  }
  if (data.method === 'Runtime.exceptionThrown') {
    issues.push(data.params.exceptionDetails.exception?.description ?? data.params.exceptionDetails.text)
  }
})

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    id++
    requests.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function js(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || 'Eval error')
  return result.result.value
}

async function waitFor(expression, label = expression) {
  for (let i = 0; i < 60; i++) {
    if (await js(expression)) return
    await sleep(250)
  }
  throw new Error('Timed out: ' + label)
}

async function clickCenter(selector) {
  const pt = await js(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`)
  if (!pt) throw new Error('Missing element: ' + selector)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y, buttons: 0 })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', buttons: 1, clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', buttons: 0, clickCount: 1 })
}

async function startFrameProbe() {
  await js(`(() => {
    window.__perfProbe = { frames: [], running: true };
    let last = performance.now();
    function tick(now) {
      if (!window.__perfProbe.running) return;
      window.__perfProbe.frames.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
    return true;
  })()`)
}

async function stopFrameProbe() {
  const frames = await js(`(() => {
    window.__perfProbe.running = false;
    return window.__perfProbe.frames.slice(1);
  })()`)
  if (!frames.length) return { count: 0, avgFps: 0, low1Fps: 0, avgMs: 0, p95Ms: 0, maxMs: 0 }
  const sorted = [...frames].sort((a, b) => a - b)
  const sum = frames.reduce((a, b) => a + b, 0)
  const avgMs = sum / frames.length
  const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
  const p99Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))]
  const maxMs = sorted[sorted.length - 1]
  return {
    count: frames.length,
    avgFps: Number((1000 / Math.max(avgMs, 0.01)).toFixed(1)),
    low1Fps: Number((1000 / Math.max(p99Ms, 0.01)).toFixed(1)),
    avgMs: Number(avgMs.toFixed(2)),
    p95Ms: Number(p95Ms.toFixed(2)),
    maxMs: Number(maxMs.toFixed(2)),
  }
}

async function shot(name) {
  if (!shotPrefix) return
  await sleep(400)
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, fromSurface: true })
  await writeFile(`E:/antigravity-monitor/renders/${shotPrefix}-${name}.png`, Buffer.from(data, 'base64'))
}

try {
  await mkdir('E:/antigravity-monitor/docs', { recursive: true })
  await mkdir('E:/antigravity-monitor/renders', { recursive: true })
  await send('Runtime.enable')
  await send('Performance.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: 'http://localhost:5186/' })

  await waitFor(`Boolean(document.querySelector('#office canvas')) && document.querySelector('#views')?.hidden === false`, '3D canvas ready')
  await sleep(600)

  if (await js(`Boolean(document.querySelector('#onboarding-dialog[open]'))`)) {
    await js(`document.querySelector('#onboarding-finish')?.click()`)
    await sleep(400)
  }

  // Ensure overview target is selected so repo files are available for diff test
  await js(`(() => {
    const sel = document.querySelector('#target-select');
    if (sel) { sel.value = 'overview'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
  })()`)
  await sleep(500)

  const gpuInfo = await js(`(() => {
    const c = document.querySelector('#office canvas');
    const gl = c?.getContext('webgl2') || c?.getContext('webgl');
    const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
    return {
      renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown',
      vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : 'unknown',
      dpr: window.devicePixelRatio,
      viewport: [window.innerWidth, window.innerHeight],
    };
  })()`)

  // 1. Walk scenario (WASD 3000ms)
  await startFrameProbe()
  await send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyW', key: 'w', windowsVirtualKeyCode: 87 })
  await sleep(1500)
  await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyW', key: 'w', windowsVirtualKeyCode: 87 })
  await send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyD', key: 'd', windowsVirtualKeyCode: 68 })
  await sleep(1500)
  await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyD', key: 'd', windowsVirtualKeyCode: 68 })
  const walkStats = await stopFrameProbe()

  // 2. Camera orbit drag scenario (2500ms)
  await startFrameProbe()
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 720, y: 450, buttons: 0 })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 720, y: 450, button: 'left', buttons: 1, clickCount: 1 })
  for (let step = 1; step <= 40; step++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 720 + Math.sin(step / 6) * 180, y: 450 + Math.cos(step / 6) * 40, buttons: 1 })
    await sleep(55)
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 720, y: 450, button: 'left', buttons: 0, clickCount: 1 })
  const cameraStats = await stopFrameProbe()

  // 3. Floor / view switch scenario
  const floorLatStart = Date.now()
  await startFrameProbe()
  await clickCenter('[data-view="director"]')
  await sleep(700)
  await shot('director-clean')
  await clickCenter('[data-view="river"]')
  await sleep(700)
  await clickCenter('[data-view="board"]')
  await sleep(700)
  await clickCenter('[data-view="agents"]')
  await sleep(500)
  const floorSwitchStats = await stopFrameProbe()
  const floorSwitchTotalMs = Date.now() - floorLatStart

  // 4. Multi-agent active / idle animation + Adaptive Power Saver check
  await startFrameProbe()
  await sleep(3200)
  const multiAgentStats = await stopFrameProbe()
  const idlePerf = await js(`window.__crewdeckPerf ? window.__crewdeckPerf() : null`)

  // 5. Open inspector + Git diff while /api/state polls in background
  const tOpen0 = Date.now()
  await clickCenter('[data-rail="git"]')
  await waitFor(`!document.querySelector('#inspector').hidden && !document.querySelector('#panel-git').hidden`, 'git panel visible')
  const inspectorOpenMs = Date.now() - tOpen0

  let diffLatencyMs = null
  await startFrameProbe()
  const hasDiffBtn = await js(`Boolean(document.querySelector('#files .file button'))`)
  if (hasDiffBtn) {
    const tDiff0 = await js(`performance.now()`)
    await js(`document.querySelector('#files .file button').click()`)
    await waitFor(`Boolean(document.querySelector('#diff[open]')) && !document.querySelector('#diff-output .skeleton-line')`, 'diff loaded')
    diffLatencyMs = Number(((await js(`performance.now()`)) - tDiff0).toFixed(1))
    await js(`document.querySelector('#close-diff')?.click()`)
  }
  await js(`document.querySelector('#refresh')?.click()`)
  await sleep(500)
  const diffAndPollStats = await stopFrameProbe()

  // Memory & CPU usage metrics from Chromium + Node
  const memMetrics = await send('Performance.getMetrics')
  const metricMap = Object.fromEntries(memMetrics.metrics.map(m => [m.name, m.value]))
  const rendererStats = await js(`window.__crewdeckPerf ? window.__crewdeckPerf() : null`)

  const result = {
    measuredAt: new Date().toISOString(),
    gpu: gpuInfo,
    rendererStats,
    idlePowerSaver: idlePerf,
    memory: {
      jsHeapUsedMB: metricMap.JSHeapUsedSize ? Number((metricMap.JSHeapUsedSize / 1048576).toFixed(1)) : null,
      jsHeapTotalMB: metricMap.JSHeapTotalSize ? Number((metricMap.JSHeapTotalSize / 1048576).toFixed(1)) : null,
      nodes: metricMap.Nodes ?? null,
    },
    scenarios: {
      walk: walkStats,
      cameraOrbit: cameraStats,
      floorSwitch: { ...floorSwitchStats, totalMs: floorSwitchTotalMs },
      multiAgentLoop: multiAgentStats,
      diffAndBackgroundPoll: { ...diffAndPollStats, inspectorOpenMs, diffLatencyMs },
    },
    issues,
  }

  await writeFile(outPath, JSON.stringify(result, null, 2) + '\n', 'utf8')
  console.log(JSON.stringify(result, null, 2))
} finally {
  socket.close()
}
