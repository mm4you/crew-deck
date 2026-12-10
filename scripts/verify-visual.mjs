import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'

const endpoint = 'http://127.0.0.1:9226'
const page = await fetch(endpoint + '/json/list').then(r => r.json()).then(tabs => tabs.find(t => t.type === 'page'))
if (!page) throw new Error('No CDP page found on 9226')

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
  if (data.method === 'Runtime.consoleAPICalled' && data.params.type === 'error') {
    issues.push(data.params.args.map(a => a.description ?? a.value).join(' '))
  }
})

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    id++
    requests.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function js(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'Eval error')
  return r.result.value
}
async function waitFor(expr, label = expr) {
  for (let i = 0; i < 90; i++) {
    if (await js(expr)) return
    await sleep(200)
  }
  throw new Error('Timed out: ' + label + ' issues=' + JSON.stringify(issues))
}
async function shot(name) {
  await sleep(500)
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, fromSurface: true })
  await writeFile(`E:/antigravity-monitor/renders/${name}.png`, Buffer.from(data, 'base64'))
}
async function clickSel(sel) {
  const pt = await js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; })()`)
  assert.ok(pt, `Missing element: ${sel}`)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y, buttons: 0 })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', buttons: 1, clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', buttons: 0, clickCount: 1 })
}
async function drag(dx, dy) {
  const startX = dx > 0 ? 300 : 1140
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: startX, y: 450, buttons: 0 })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: startX, y: 450, button: 'left', buttons: 1, clickCount: 1 })
  for (let i = 1; i <= 10; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: startX + (dx * i) / 10, y: 450 + (dy * i) / 10, buttons: 1 })
    await sleep(25)
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: startX + dx, y: 450 + dy, button: 'left', buttons: 0, clickCount: 1 })
}

try {
  await mkdir('E:/antigravity-monitor/renders', { recursive: true })
  await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: 'http://localhost:5186/' })

  await waitFor(`Boolean(document.querySelector('#office canvas')) && document.querySelector('#views')?.hidden === false`, '3D ready')
  if (await js(`document.querySelector('#onboarding-dialog')?.open`)) {
    await js(`document.querySelector('#onboarding-finish').click()`)
    await sleep(400)
  }

  // 1. Entrance view looking IN to open-plan office
  await clickSel('[data-view="entrance"]')
  await sleep(900)
  await shot('verify-entrance-in')

  // 2. Test Click-to-Walk forward onto floor + rotate 180 deg to inspect Elevator Lobby & Staircase!
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 720, y: 610, buttons: 0 })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 720, y: 610, button: 'left', buttons: 1, clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 720, y: 610, button: 'left', buttons: 0, clickCount: 1 })
  await sleep(1200)
  await drag(748, 30) // rotate 180 deg inside viewport to face South entrance doors, Elevator Lobby & Staircase!
  await sleep(800)
  await shot('verify-entrance-lobby')

  // 3. Agents open-plan floor view
  await clickSel('[data-view="agents"]')
  await sleep(900)
  await shot('verify-agents-floor')

  // 4. Director suite Day & Night (looking across desk, lounge, railing down to agents & river)
  await clickSel('[data-view="director"]')
  await sleep(900)
  await shot('verify-director-day')

  await clickSel('#daylight-toggle')
  await sleep(900)
  await shot('verify-director-night')

  // 5. Exterior Saigon Marina IFC / Ba Son Bridge / Thu Thiem / Sunflower Park / Landmark 81 (Night & Day)
  await clickSel('[data-view="river"]')
  await sleep(900)
  await shot('verify-exterior-night')

  await clickSel('#daylight-toggle')
  await sleep(900)
  await shot('verify-exterior-day')

  // 6. Desktop Dock + Activity Rail + Settings check
  await clickSel('[data-rail="agents"]')
  await sleep(500)
  await shot('verify-desktop-dock')

  await clickSel('#settings-open')
  await sleep(400)
  const settingsOverflow = await js(`(() => {
    const d = document.querySelector('#settings-dialog');
    return d.scrollWidth > d.clientWidth + 2;
  })()`)
  await shot('verify-settings')
  await clickSel('#close-settings')

  const perf = await js(`window.__crewdeckPerf()`)
  console.log('VERIFY_VISUAL_OK', JSON.stringify({ settingsOverflow, perf, issues }))
  assert.equal(settingsOverflow, false, 'Settings modal must not overflow horizontally')
  assert.equal(issues.length, 0, 'Zero console/runtime errors: ' + issues.join('; '))
} finally {
  socket.close()
}
