import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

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
  await sleep(450)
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

try {
  await mkdir('E:/antigravity-monitor/renders', { recursive: true })
  await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: 'http://localhost:5186/' })

  await waitFor(`Boolean(document.querySelector('#office canvas')) && document.querySelector('#views')?.hidden === false`, '3D canvas & controls ready')
  await waitFor(`document.querySelector('#onboarding-dialog')?.open === true`, 'Onboarding dialog visible on fresh state')
  await shot('after-onboarding')

  // Fill director name "Khang"
  await js(`(() => {
    const inp = document.querySelector('#onboarding-director-name');
    inp.value = 'Khang';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  assert.equal(await js(`document.querySelector('#nameplate-preview').textContent`), 'Phòng Khang')

  // Step 2: Connect Antigravity BEFORE adding any repo
  await js(`document.querySelectorAll('#onboarding-target-form .choice-tab')[1].click()`)
  await sleep(150)
  await js(`Array.from(document.querySelectorAll('#onboarding-target-form .provider-pills button')).find(b => b.textContent === 'Antigravity').click()`)
  await sleep(150)
  await js(`Array.from(document.querySelectorAll('#onboarding-target-form button')).find(b => b.textContent === 'Theo dõi trợ lý').click()`)
  await waitFor(`document.querySelectorAll('#onboarding-added-list .pill').length >= 1`, 'Antigravity added before repos')

  // Also add Codex & Claude Code
  await js(`Array.from(document.querySelectorAll('#onboarding-target-form .provider-pills button')).find(b => b.textContent === 'Codex').click()`)
  await sleep(100)
  await js(`Array.from(document.querySelectorAll('#onboarding-target-form button')).find(b => b.textContent === 'Theo dõi trợ lý').click()`)
  await waitFor(`document.querySelectorAll('#onboarding-added-list .pill').length >= 2`, 'Codex added')

  await js(`Array.from(document.querySelectorAll('#onboarding-target-form .provider-pills button')).find(b => b.textContent.includes('Claude')).click()`)
  await sleep(100)
  await js(`Array.from(document.querySelectorAll('#onboarding-target-form button')).find(b => b.textContent === 'Theo dõi trợ lý').click()`)
  await waitFor(`document.querySelectorAll('#onboarding-added-list .pill').length >= 3`, 'Claude Code added')

  // Add 2 local repos: D:\khang-qlcsvc and E:\antigravity-monitor\test-repos\sandbox-repo
  await js(`document.querySelectorAll('#onboarding-target-form .choice-tab')[0].click()`)
  await sleep(150)
  await js(`document.querySelector('#wizard-repo-path').value = 'D:/khang-qlcsvc'`)
  await js(`Array.from(document.querySelectorAll('#onboarding-target-form button')).find(b => b.textContent === 'Kiểm tra và thêm kho Git').click()`)
  await waitFor(`document.querySelectorAll('#onboarding-added-list .pill').length >= 4`, 'Repo 1 added')

  await js(`document.querySelector('#wizard-repo-path').value = 'E:/antigravity-monitor/test-repos/sandbox-repo'`)
  await js(`Array.from(document.querySelectorAll('#onboarding-target-form button')).find(b => b.textContent === 'Kiểm tra và thêm kho Git').click()`)
  await waitFor(`document.querySelectorAll('#onboarding-added-list .pill').length >= 5`, 'Repo 2 added')

  // Finish onboarding
  await clickSel('#onboarding-finish')
  await waitFor(`!document.querySelector('#onboarding-dialog').open`, 'Onboarding closed')
  await sleep(800)

  // Verify Director tag & button show Khang
  assert.equal(await js(`document.querySelector('#director-tag strong').textContent`), 'Khang')
  assert.equal(await js(`document.querySelector('#view-director-btn').textContent`), 'Phòng Khang')

  // Capture 3D views
  await shot('after-entrance')
  await clickSel('[data-view="agents"]')
  await sleep(900)
  await shot('after-agents-floor')

  await clickSel('[data-view="director"]')
  await sleep(1000)
  await shot('after-director')

  await clickSel('[data-view="board"]')
  await sleep(900)
  await shot('after-board')

  await clickSel('[data-view="river"]')
  await clickSel('#daylight-toggle')
  await sleep(900)
  await shot('after-night')
  await clickSel('#daylight-toggle')

  // Walk / inspect Glass Meeting Room & Pantry, then Lounge Sofa & Gaming Corner by positioning via WASD / mouse drag from entrance
  await clickSel('[data-view="entrance"]')
  await sleep(600)
  // Turn left toward Pantry / Meeting room
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 720, y: 450, buttons: 0 })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 720, y: 450, button: 'left', buttons: 1, clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 960, y: 465, buttons: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 960, y: 465, button: 'left', buttons: 0, clickCount: 1 })
  await sleep(600)
  await shot('after-meeting-pantry')

  // Turn right toward Lounge Sofa & Gaming Corner
  await clickSel('[data-view="entrance"]')
  await sleep(500)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 720, y: 450, buttons: 0 })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 720, y: 450, button: 'left', buttons: 1, clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 520, y: 465, buttons: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 520, y: 465, button: 'left', buttons: 0, clickCount: 1 })
  await sleep(600)
  await shot('after-lounge')

  // Open Inspector -> Agent tab & test connection
  await clickSel('[data-rail="overview"]')
  await sleep(300)
  await clickSel('[data-panel="agents"]')
  await sleep(500)
  await js(`document.querySelector('#agent-cards .agent-card button')?.click()`)
  await waitFor(`Boolean(document.querySelector('#agent-cards .test-result:not([hidden])'))`, 'Agent connection test rendered')
  await shot('after-agents-panel')

  // Modify a test file in sandbox-repo & verify LED/Diff attribution ("Git phát hiện · chưa rõ agent")
  const origSample = await readFile('E:/antigravity-monitor/test-repos/sandbox-repo/sample.js', 'utf8')
  await writeFile('E:/antigravity-monitor/test-repos/sandbox-repo/sample.js', origSample + "\nexport const status = 'updated-for-test'\n", 'utf8')

  // Select sandbox-repo in top target switcher
  await js(`(() => {
    const sel = document.querySelector('#target-select');
    const opt = Array.from(sel.options).find(o => o.textContent.includes('sandbox-repo'));
    if (!opt) throw new Error('Missing sandbox-repo option');
    sel.value = opt.value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await sleep(700)
  await clickSel('[data-panel="git"]')
  await waitFor(`Boolean(document.querySelector('#files [data-path="sample.js"]'))`, 'sample.js detected in sandbox-repo')

  const attrText = await js(`document.querySelector('#files .file .attr-badge')?.textContent || ''`)
  assert.ok(attrText.includes('Git phát hiện'), `Expected Git attribution label, got: ${attrText}`)

  await clickSel('#files [data-path="sample.js"]')
  await waitFor(`document.querySelector('#diff')?.open && document.querySelector('#diff-output')?.textContent.includes('updated-for-test')`, 'Diff modal shows real file edit')
  await shot('after-diff')
  await clickSel('#close-diff')

  // Restore sandbox-repo sample.js back to clean state
  await writeFile('E:/antigravity-monitor/test-repos/sandbox-repo/sample.js', origSample, 'utf8')

  // Open Settings, verify director rename & target pause
  await clickSel('#inspect-close')
  await clickSel('#settings-open')
  await waitFor(`document.querySelector('#settings-dialog')?.open`, 'Settings dialog opened')
  await shot('after-settings')
  await clickSel('#close-settings')

  // Check perf stats
  const perfStats = await js(`window.__crewdeckPerf()`)
  console.log('VERIFY_ALL_OK', JSON.stringify({ perfStats, attrText, issues }))
  assert.equal(issues.length, 0, 'Zero runtime/console errors expected: ' + issues.join('; '))
} finally {
  socket.close()
}
