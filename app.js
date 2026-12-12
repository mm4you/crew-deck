import { qualityLabels, resolveGraphics } from './graphics-settings.mjs'
import { officeSun } from './office-sun.mjs'
import { resolveAgentAppearances } from './agent-appearance.mjs'
import { createMediaFrame, createMediaQueue, mountPhoneMusic, parseMusicLink } from './device-media.mjs'

const $ = id => document.getElementById(id)
const timeFmt = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  timeZone: 'Asia/Ho_Chi_Minh',
})
const dateTimeFmt = new Intl.DateTimeFormat('vi-VN', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Ho_Chi_Minh',
})

const fmtTime = at => (at && Number.isFinite(Date.parse(at)) ? timeFmt.format(new Date(at)) : 'Chưa có tín hiệu')
const fmtDateTime = at => (at && Number.isFinite(Date.parse(at)) ? dateTimeFmt.format(new Date(at)) : 'Chưa có tín hiệu')

let state = null
let office = null
let pendingFetch = false
let refreshGeneration = 0
let liveStreamOpen = false
let liveRefreshQueued = false
let lastRefreshStartedAt = 0
let liveRefreshTimer = null
let activePanel = 'overview'
let kindFilter = 'all'
let sourceFilter = 'all'
let searchQuery = ''
let historySearch = null
let historyRequest = null
let diffRequest = null
let currentView = 'entrance'
let nightMode = false
let onboardingOpenedOnce = false
let returnFocusEl = null
let settingsOpener = null
let settingsTargetsKey = ''
let graphicsDraft = null
let graphicsSave = Promise.resolve()
let monitorStatus = { phase: 'loading' }
let latestBoardFile = null
let targetOptionsKey = ''

const monitoredPanels = {
  overview: 'tổng quan theo dõi',
  agents: 'dữ liệu trợ lý',
  git: 'dữ liệu Git cho bảng LED',
  activity: 'nhật ký hoạt động',
  checklist: 'danh sách kiểm tra',
}

function el(tag, text = '', className = '') {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  if (className) node.className = className
  return node
}

async function apiJson(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const error = new Error(data.error || `Lỗi HTTP ${res.status}`)
    error.status = res.status
    throw error
  }
  return data
}

function renderMonitorNotice() {
  const notice = $('notice')
  const { phase, reason } = monitorStatus
  const subject = monitoredPanels[activePanel]
  let title = ''
  let detail = ''
  let tone = phase
  if (phase === 'loading') {
    title = `Đang tải ${subject}…`
  } else if (phase === 'offline' || phase === 'error') {
    title = phase === 'offline' ? 'Mất tín hiệu' : `Không tải được ${subject}`
    const prior = state?.at ? ` Dữ liệu hiện có được cập nhật lúc ${fmtTime(state.at)}.` : ''
    const failure = phase === 'offline'
      ? `Không tải được ${subject}. CrewDeck đang tự kết nối lại với máy chủ cục bộ.`
      : `${reason} Bấm Làm mới dữ liệu để thử lại.`
    detail = failure + prior
  } else if (activePanel !== 'checklist') {
    const { repos, agents } = state.filtered
    const targets = activePanel === 'overview' ? state.targets
      : activePanel === 'agents' ? agents
      : activePanel === 'git' ? repos : [...repos, ...agents]
    const failures = targets.filter(target => !target.paused && target.live?.error)
    if (failures.length) {
      const failuresByType = [...new Set(failures.map(target => target.kind === 'repo' ? 'Git' : 'agent'))]
      const details = failures.length === 1 ? failures[0].live.error : `${failures.length} nguồn chưa đọc được.`
      title = `Chưa đọc được dữ liệu ${failuresByType.join(' và ')}`
      detail = `${details} Kiểm tra nguồn trong Cài đặt → Mục tiêu rồi làm mới.`
      tone = 'source-error'
    }
  }
  if ($('notice-title').textContent !== title) $('notice-title').textContent = title
  if ($('notice-detail').textContent !== detail) $('notice-detail').textContent = detail
  $('notice-detail').hidden = !detail
  notice.dataset.state = tone
  notice.hidden = !title
}

function statusPillInfo(target) {
  if (target.paused) return { cls: 'warn', text: 'Đang tạm dừng' }
  if (target.kind === 'repo') {
    if (!target.live?.ok) return { cls: 'err', text: 'Lỗi đọc Git' }
    const n = target.live.files?.length || 0
    return n > 0 ? { cls: 'live', text: `${n} thay đổi` } : { cls: '', text: 'Worktree sạch' }
  }
  const st = target.live?.status || 'no_signal'
  if (st === 'working') return { cls: 'live', text: 'Đang làm việc' }
  if (st === 'idle') return { cls: 'warn', text: 'Đang rảnh' }
  if (st === 'last_seen') return { cls: '', text: `Hoạt động gần nhất ${fmtTime(target.live?.lastEventAt)}` }
  return { cls: 'err', text: 'Chưa có tín hiệu' }
}

function updateDirectorDisplays(name) {
  const clean = (name || '').trim() || 'Giám đốc'
  const roomLabel = name?.trim() ? `Phòng ${clean}` : 'Phòng giám đốc'
  $('view-director-btn').textContent = roomLabel
  $('view-director-btn').title = roomLabel
  $('director-tag').querySelector('strong').textContent = clean
  office?.setDirectorName(clean)
  if (currentView === 'director') $('title').textContent = roomLabel
}

function syncTargetSwitcher(next) {
  const select = $('target-select')
  const prev = next.activeTargetId || 'overview'
  const key = JSON.stringify(next.targets.map(t => [t.id, t.kind, t.name, t.paused]))
  if (key === targetOptionsKey) {
    if (select.value !== prev) select.value = prev
    return
  }
  targetOptionsKey = key
  const opts = [new Option('Tổng quan mục tiêu', 'overview')]
  for (const t of next.targets) {
    const kindPrefix = t.kind === 'repo' ? 'Kho mã' : t.kind === 'session' ? 'Phiên' : 'Trợ lý'
    const suffix = t.paused ? ' (tạm dừng)' : ''
    opts.push(new Option(`${kindPrefix}: ${t.name}${suffix}`, t.id))
  }
  select.replaceChildren(...opts)
  select.value = prev
}

function renderOverview(next) {
  const wrap = $('overview-targets')
  const focusedTargetId = wrap.contains(document.activeElement) ? document.activeElement.dataset.targetId : null
  $('overview-metric-targets').textContent = String(next.targets.length)
  $('overview-metric-agents').textContent = String(next.sceneAgents.filter(agent => agent.status === 'working').length)
  $('overview-metric-files').textContent = String(next.targets.reduce((count, target) =>
    count + (target.kind === 'repo' && !target.paused ? target.live?.files?.length ?? 0 : 0), 0))
  if (!next.targets.length) {
    const empty = el('div', '', 'target-card')
    empty.append(
      el('strong', 'Chưa có mục tiêu theo dõi nào'),
      el('span', 'Chọn Thêm mục tiêu trên thanh tiêu đề để theo dõi kho mã, trợ lý hoặc phiên làm việc.', 'muted-meta'),
    )
    wrap.replaceChildren(empty)
  } else {
    wrap.replaceChildren(
      ...next.targets.map(t => {
        const card = el('button', '', `target-card${next.activeTargetId === t.id ? ' active' : ''}`)
        card.type = 'button'
        card.dataset.targetId = t.id
        card.setAttribute('aria-pressed', String(next.activeTargetId === t.id))
        const top = el('div', '', 'card-top')
        const pill = statusPillInfo(t)
        top.append(el('strong', t.name), el('span', pill.text, `pill ${pill.cls}`))

        const sub =
          t.kind === 'repo'
            ? `Kho mã · ${t.live?.branch || '—'} · ${t.config?.repoPath || ''}`
            : `${t.kind === 'session' ? 'Phiên' : 'Trợ lý'} · ${t.live?.model || 'Chưa rõ mô hình'} · ${t.resolvedBoundRepoName || 'Chưa gắn kho mã'}`
        card.append(top, el('span', sub, 'muted-meta'))
        card.addEventListener('click', () => selectTarget(t.id))
        return card
      }),
    )
  }
  if (focusedTargetId) {
    const sameCard = [...wrap.querySelectorAll('button')].find(button => button.dataset.targetId === focusedTargetId)
    const focusTarget = sameCard || $('inspect-close')
    focusTarget.focus({ preventScroll: true })
  }

  const recent = (next.filtered?.events || []).slice(0, 12)
  $('overview-activity-count').textContent = recent.length ? `${recent.length} gần đây` : ''
  renderEventList('overview-events', recent, 'Chưa có hoạt động nào được ghi nhận ở mục tiêu đang chọn.')
}

const agentCards = new Map()

function createAgentCard(targetId) {
  const root = $('agent-card-template').content.firstElementChild.cloneNode(true)
  root.dataset.targetId = targetId
  const fields = Object.fromEntries([...root.querySelectorAll('[data-field]')].map(node => [node.dataset.field, node]))
  const repoSelect = root.querySelector('.agent-repo-select')
  const testButton = root.querySelector('.agent-test')
  const testOutput = root.querySelector('.agent-test-output')
  const bindingError = root.querySelector('.agent-binding-error')
  const card = { root, fields, repoSelect, testOutput, bindingPending: false }
  root.querySelector('.agent-chat-open').addEventListener('click', () => openAgentChat(targetId))

  repoSelect.addEventListener('change', async () => {
    card.bindingPending = true
    repoSelect.disabled = true
    bindingError.hidden = true
    try {
      await apiJson(`/api/targets/${encodeURIComponent(targetId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ boundRepoId: repoSelect.value || null }),
      })
      await refresh(true)
    } catch (err) {
      bindingError.textContent = `Không lưu được kho mã. ${err.message}`
      bindingError.hidden = false
    } finally {
      card.bindingPending = false
      repoSelect.disabled = false
      repoSelect.value = state?.targets.find(target => target.id === targetId)?.boundRepoId || ''
    }
  })

  testButton.addEventListener('click', async () => {
    const target = state?.targets.find(item => item.id === targetId)
    if (!target) return
    const sourceKey = card.sourceKey
    testButton.disabled = true
    testOutput.className = 'test-result agent-test-output'
    testOutput.textContent = 'Đang kiểm tra kết nối…'
    testOutput.hidden = false
    try {
      const result = await apiJson('/api/test-connection', {
        method: 'POST',
        body: JSON.stringify({
          provider: target.provider,
          rootPath: target.config?.rootPath || '',
          sessionId: target.kind === 'session' ? target.config?.sessionId : undefined,
        }),
      })
      if (card.sourceKey !== sourceKey) return
      testOutput.classList.add(result.ok ? 'ok' : 'fail')
      const sessionId = result.sessionId || result.latestSessionId
      testOutput.textContent = result.ok
        ? `Kiểm tra lúc ${fmtTime(new Date().toISOString())}. ${result.message}${sessionId ? ` Phiên ${sessionId}.` : ''} Mô hình ${result.model || 'chưa rõ'} · Sự kiện cuối ${fmtDateTime(result.lastEventAt)}`
        : [result.error, result.hint].filter(Boolean).join(' ')
    } catch (err) {
      if (card.sourceKey !== sourceKey) return
      testOutput.classList.add('fail')
      testOutput.textContent = err.message
    } finally {
      testButton.disabled = false
    }
  })
  return card
}

function renderAgentCards(next, connectionError = '') {
  const list = next.filtered?.agents ?? next.targets.filter(t => t.kind === 'agent' || t.kind === 'session')
  const appearances = resolveAgentAppearances(next.targets.filter(t => (t.kind === 'agent' || t.kind === 'session') && !t.paused))
  const repos = next.targets.filter(t => t.kind === 'repo').map(repo => [repo.id, repo.name])
  const providers = new Map((next.providers || []).map(provider => [provider.provider, provider]))
  const container = $('agent-cards')
  $('agent-summary-count').textContent = list.length ? `${list.length} nguồn đã thêm` : 'Chưa có nguồn trợ lý trong mục tiêu này'
  $('agent-empty').hidden = list.length > 0

  const ids = new Set(list.map(target => target.id))
  for (const [id, card] of agentCards) {
    if (ids.has(id)) continue
    card.root.remove()
    agentCards.delete(id)
  }

  const optionsKey = JSON.stringify(repos)
  for (const [index, target] of list.entries()) {
    let card = agentCards.get(target.id)
    if (!card) {
      card = createAgentCard(target.id)
      agentCards.set(target.id, card)
    }
    const accentColor = target.paused ? '' : (appearances.get(target.id)?.accent?.hex || '')
    card.root.style.setProperty('--agent-accent', accentColor)
    if (container.children[index] !== card.root) container.insertBefore(card.root, container.children[index] ?? null)

    const live = target.live || {}
    const doc = providers.get(target.provider)
    const providerLabel = doc?.label || target.provider
    const sessionId = live.sessionId || target.config?.sessionId
    const files = [...new Set([live.filePath, live.metadataPath].filter(Boolean))]
    const sourceKey = JSON.stringify([target.provider, target.config?.rootPath, target.config?.sessionId])
    if (sourceKey !== card.sourceKey) {
      card.sourceKey = sourceKey
      card.testOutput.hidden = true
      card.root.querySelector('.tracked-events').replaceChildren(...(doc?.eventsTracked || []).map(event => el('li', event)))
    }

    const pill = connectionError && !target.paused ? { cls: 'err', text: connectionError } : statusPillInfo(target)
    card.fields.status.className = `pill ${pill.cls}`
    card.testOutput.classList.toggle('stale', Boolean(connectionError))
    const values = {
      name: target.name,
      status: pill.text,
      source: [providerLabel === target.name ? '' : providerLabel, target.paused ? 'Tạm dừng đọc' : files.length ? 'Nhật ký trên máy' : 'Chưa xác nhận tệp nhật ký'].filter(Boolean).join(' · '),
      model: live.model || 'Chưa rõ',
      session: live.title || (sessionId ? 'Phiên đã chọn' : 'Chưa có phiên'),
      lastEvent: fmtDateTime(live.lastEventAt),
      repo: target.resolvedBoundRepoName
        ? `${target.resolvedBoundRepoName} ${target.bindingMode === 'auto' ? '(tự ghép)' : '(gắn thủ công)'}`
        : 'Chưa gắn kho mã',
      error: live.error || '',
      sessionId: sessionId || '—',
      filePath: files.join('\n') || '—',
      rootPath: target.config?.rootPath || doc?.defaultRoots?.join('\n') || doc?.defaultRoot || '—',
      cwd: live.cwd || '—',
      config: doc?.configRequired || '',
    }
    for (const [key, value] of Object.entries(values)) {
      if (card.fields[key].textContent !== value) card.fields[key].textContent = value
    }
    card.fields.session.title = values.session
    card.fields.error.hidden = !values.error

    const select = card.repoSelect
    select.setAttribute('aria-label', `Gắn kho mã cho ${target.name}`)
    if (card.optionsKey !== optionsKey) {
      select.replaceChildren(new Option('Tự ghép theo thư mục', ''), ...repos.map(([id, name]) => new Option(name, id)))
      card.optionsKey = optionsKey
    }
    if (!card.bindingPending && select.value !== (target.boundRepoId || '')) select.value = target.boundRepoId || ''
  }
}

function renderGitPanel(next) {
  const b = next.board || {}
  const repos = next.filtered?.repos || []
  const files = next.filtered?.files || []
  const commits = next.filtered?.commits || []

  latestBoardFile = files[0]?.repoId && !files[0].protected ? files[0] : null
  const latest = $('led-latest')
  latest.textContent = b.fileText || 'Chưa có thay đổi'
  latest.classList.toggle('led-path', Boolean(files.length))
  const source = $('led-source')
  source.textContent = b.fileSource || ''
  source.className = `attr-badge ${b.fileAttribution === 'agent' ? 'agent' : 'git'}`
  source.hidden = !b.fileSource
  $('led-branch').textContent = repos.length ? b.branch || '—' : '—'
  $('led-commit').textContent = b.commitText || '—'
  $('led-open-diff').hidden = !latestBoardFile
  $('led-summary-card').hidden = false

  const readCount = repos.filter(repo => !repo.paused && repo.live?.ok).length
  const failedRepos = repos.filter(repo => !repo.paused && !repo.live?.ok)
  $('file-count').textContent = readCount ? `${files.length} tệp trong ${readCount} kho mã đã đọc` : ''
  $('workspace').textContent = repos.length
    ? repos.map(r => `${r.name} (${r.live?.branch || '?'}) · ${r.config?.repoPath || ''}`).join(' | ')
    : 'Mục tiêu hiện tại chưa gắn thư mục Git nào.'
  $('led-workspace').hidden = !repos.length
  $('led-commits').hidden = !repos.length
  renderFileWatchStatus(next)

  const activeFile = $('files').contains(document.activeElement) ? document.activeElement.dataset.path : ''
  const fileItems = files.map(f => {
    const row = el('li', '', 'file')
    row.append(el('span', f.status))
    if (!f.protected && f.repoId) {
      const btn = el('button')
      btn.type = 'button'
      btn.dataset.path = f.path
      btn.setAttribute('aria-label', `Xem thay đổi ${f.path}`)
      btn.append(el('span', f.path), el('span', 'Xem thay đổi', 'file-action'))
      btn.addEventListener('click', () => openDiffModal(f, btn))
      row.append(btn)
    } else {
      row.append(el('span', `${f.path} (được bảo vệ)`, 'file-name'))
    }
    const badge = el(
      'span',
      f.attribution === 'agent' ? `Trợ lý báo · ${f.attributedAgent?.name || 'Trợ lý'}` : 'Git phát hiện · chưa xác định agent',
      `attr-badge ${f.attribution === 'agent' ? 'agent' : 'git'}`,
    )
    row.append(badge)
    return row
  })

  if (failedRepos.length) {
    fileItems.unshift(el('li', `Chưa đọc được thay đổi Git ở ${failedRepos.map(repo => repo.name).join(', ')}. Kiểm tra đường dẫn kho mã trong Cài đặt rồi làm mới.`, 'empty'))
  }
  if (!fileItems.length) {
    const message = readCount ? 'Không có thay đổi chưa được ghi vào Git ở các kho mã đã đọc.'
      : repos.length ? 'Các kho mã đang tạm dừng.' : 'Gắn kho mã cho mục tiêu này để xem thay đổi trong tệp.'
    fileItems.push(el('li', message, 'empty'))
  }
  $('files').replaceChildren(...fileItems)
  if (activeFile) [...$('files').querySelectorAll('button')].find(button => button.dataset.path === activeFile)?.focus({ preventScroll: true })

  const commitItems = commits.map(c => {
    const li = el('li')
    li.append(el('code', c.hash), el('span', `${c.title}`), el('time', fmtTime(c.at)))
    return li
  })
  $('commits').replaceChildren(...(commitItems.length ? commitItems
    : [el('li', failedRepos.length ? 'Chưa xác nhận được lịch sử ghi thay đổi.' : 'Chưa có lịch sử ghi thay đổi cho mục tiêu này.', 'empty')]))
}

$('led-open-diff').addEventListener('click', e => {
  if (latestBoardFile) openDiffModal(latestBoardFile, e.currentTarget)
})

function renderFileWatchStatus(next) {
  const status = $('file-watch-status')
  const repos = next?.filtered?.repos?.filter(repo => !repo.paused) || []
  const subscribed = liveStreamOpen && repos.filter(repo => next.watchedRepoIds?.includes(repo.id)).length
  status.hidden = !repos.length
  status.textContent = subscribed ? `Theo dõi tệp trực tiếp · ${subscribed}/${repos.length} kho mã` : 'Kiểm tra Git định kỳ'
}

function renderEventList(containerId, items, emptyMessage) {
  const ul = $(containerId)
  const focusId = ul.contains(document.activeElement) ? document.activeElement.closest('.event')?.dataset.eventId : ''
  if (!items.length) {
    ul.replaceChildren(el('li', emptyMessage, 'empty'))
    return
  }
  ul.replaceChildren(
    ...items.map(ev => {
      const li = el('li', '', 'event')
      li.dataset.eventId = ev.id
      li.dataset.attribution = ev.attribution || 'agent'
      const marker = el('i')
      marker.setAttribute('aria-hidden', 'true')
      const body = el('div')
      body.append(el('strong', ev.title || 'Sự kiện'))
      if (ev.filePath || ev.detail) body.append(el('small', ev.filePath || ev.detail))
      const meta = el('div', '', 'ev-meta')
      const attribution = ev.attribution || 'agent'
      const sourceLabel = attribution === 'filesystem' ? 'Hệ thống tệp · chưa xác định tác nhân'
        : attribution === 'git' ? 'Git phát hiện · chưa xác định agent'
          : `Trợ lý báo · ${ev.targetName || ev.provider || 'Trợ lý'}`
      meta.append(
        el('span', sourceLabel, `attr-badge ${attribution}`),
      )
      if (ev.model) meta.append(el('span', ev.model, 'pill'))
      if (ev.diffFile) {
        const diffBtn = el('button', 'Xem thay đổi', 'secondary small-btn')
        diffBtn.type = 'button'
        diffBtn.setAttribute('aria-label', `Xem thay đổi ${ev.diffFile.path}`)
        diffBtn.addEventListener('click', () => openDiffModal(ev.diffFile, diffBtn))
        meta.append(diffBtn)
      }
      body.append(meta)
      li.append(el('time', fmtTime(ev.at)), marker, body)
      return li
    }),
  )
  if (focusId) [...ul.children].find(row => row.dataset.eventId === focusId)?.querySelector('button')?.focus({ preventScroll: true })
}

function renderLogsPanel(next) {
  const key = historyKey(next)
  const result = key && historySearch?.key === key ? historySearch : null
  const status = $('log-status')
  const pending = key && !result
  status.textContent = pending ? 'Đang tìm trong nhật ký…' : result?.error || ''
  status.hidden = !status.textContent
  if (!status.hidden) {
    $('event-count').textContent = ''
    $('events').replaceChildren()
    return
  }

  const base = result?.items || next.filtered?.events || []
  const filtered = base
    .filter(ev => kindFilter === 'all' || ev.kind === kindFilter)
    .filter(ev => sourceFilter === 'all' || (ev.attribution || 'agent') === sourceFilter)

  $('event-count').textContent = `${filtered.length} sự kiện`
  renderEventList(
    'events',
    filtered,
    searchQuery.trim()
      ? 'Không tìm thấy lịch sử khớp từ khóa. Thử từ khóa khác hoặc xóa tìm kiếm.'
      : kindFilter !== 'all' || sourceFilter !== 'all'
        ? 'Chưa có sự kiện khớp. Chọn Tất cả và Mọi nguồn để bỏ bộ lọc.'
        : 'Chưa có sự kiện. Thêm mục tiêu để theo dõi thao tác của trợ lý và thay đổi Git.',
  )
}

function renderChecklist(next) {
  const items = next.checklist || []
  const doneCount = items.filter(i => i.done).length
  $('office-progress').textContent = items.length ? `${doneCount}/${items.length} hoàn thành` : 'Chưa có dữ liệu'
  $('office-checklist-items').replaceChildren(
    ...(items.length
      ? items.map(item => {
          const li = el('li')
          li.dataset.done = String(Boolean(item.done))
          const text = el('p')
          for (const part of item.label.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)) {
            if (part.startsWith('**') && part.endsWith('**')) text.append(el('strong', part.slice(2, -2)))
            else if (part.startsWith('`') && part.endsWith('`')) text.append(el('code', part.slice(1, -1)))
            else text.append(part)
          }
          li.append(el('span', item.done ? 'Đã đạt' : 'Chưa đạt'), text)
          return li
        })
      : [el('li', 'Không tìm thấy CHECKLIST.md.', 'empty')]),
  )
}

function setSettingsStatus(id, message, error = false) {
  const status = $(id)
  status.textContent = message
  status.dataset.tone = error ? 'error' : ''
}

function renderGraphicsSettings(settings) {
  const form = $('settings-graphics-form')
  for (const input of form.querySelectorAll('select')) {
    const value = String(settings[input.name] ?? (input.name === 'qualityPreset' ? 'auto' : null))
    if (input.value !== value) input.value = value
  }
  const { quality, fps, water, shadowSize } = resolveGraphics(settings, navigator)
  const prefix = $('settings-quality').value === 'auto' ? `Đã chọn mức ${qualityLabels[quality]} theo cấu hình máy. ` : ''
  const shadows = shadowSize ? 'Có bóng đổ.' : 'Tắt bóng đổ.'
  const waterLabel = { static: 'Nước tĩnh', waves: 'Sóng nước', reflections: 'Phản chiếu mặt nước' }[water]
  $('settings-quality-description').textContent = `${prefix}${fps} FPS tối đa · ${waterLabel}. ${shadows}`
}

function renderSettingsTargets(targets) {
  const repos = targets.filter(t => t.kind === 'repo')
  const list = $('settings-targets-list')
  const key = JSON.stringify(targets.map(t => [
    t.id, t.name, t.kind, t.provider, t.paused, t.boundRepoId, t.resolvedBoundRepoName, t.config?.repoPath, statusPillInfo(t),
  ]))
  if (key === settingsTargetsKey) return
  settingsTargetsKey = key
  const previous = list.contains(document.activeElement) ? document.activeElement.dataset.action : null
  const targetId = previous ? document.activeElement.closest('[data-target-id]').dataset.targetId : null
  if (!targets.length) {
    list.replaceChildren(el('p', 'Chưa có mục tiêu theo dõi nào.', 'empty'))
  } else {
    list.replaceChildren(
      ...targets.map(t => {
        const row = el('div', '', 'settings-target-row')
        row.dataset.targetId = t.id
        const top = el('div', '', 'card-top')
        const pill = statusPillInfo(t)
        top.append(el('strong', `${t.name} (${t.kind === 'repo' ? 'Kho mã' : t.kind === 'session' ? 'Phiên' : 'Trợ lý'})`), el('span', pill.text, `pill ${pill.cls}`))

        const sub =
          t.kind === 'repo'
            ? t.config?.repoPath || ''
            : `${state?.providers?.find(provider => provider.id === t.provider)?.label || t.provider} · ${t.resolvedBoundRepoName || 'Chưa gắn kho mã'}`
        row.append(top, el('p', sub, 'muted-meta'))

        const actions = el('div', '', 'card-actions settings-actions')
        const status = $('settings-targets-status')
        const runAction = async (control, action) => {
          if (row.getAttribute('aria-busy') === 'true') return
          row.setAttribute('aria-busy', 'true')
          status.hidden = true
          try {
            await action()
          } catch (err) {
            if (control.tagName === 'SELECT') control.value = t.boundRepoId || ''
            status.hidden = false
            setSettingsStatus(status.id, `Không cập nhật được mục tiêu. ${err.status ? err.message : 'Kiểm tra kết nối và thử lại.'}`, true)
          } finally {
            row.removeAttribute('aria-busy')
          }
        }
        const focusBtn = el('button', 'Mở xem', 'secondary small-btn')
        focusBtn.type = 'button'
        focusBtn.dataset.action = 'open'
        focusBtn.addEventListener('click', () => runAction(focusBtn, async () => {
          await selectTarget(t.id)
          $('settings-dialog').close()
          showInspector(true, t.kind === 'repo' ? 'git' : 'agents')
        }))

        const pauseBtn = el('button', t.paused ? 'Tiếp tục' : 'Tạm dừng', 'secondary small-btn')
        pauseBtn.type = 'button'
        pauseBtn.dataset.action = 'pause'
        pauseBtn.addEventListener('click', () => runAction(pauseBtn, async () => {
          await apiJson(`/api/targets/${encodeURIComponent(t.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ paused: !t.paused }),
          })
          await refresh(true)
        }))

        actions.append(focusBtn, pauseBtn)

        if (t.kind !== 'repo') {
          const bindSel = el('select')
          bindSel.dataset.action = 'bind'
          bindSel.setAttribute('aria-label', `Gắn kho mã cho ${t.name}`)
          bindSel.append(new Option('Chưa gắn kho mã', ''))
          for (const r of repos) bindSel.append(new Option(`Kho mã: ${r.name}`, r.id))
          bindSel.value = t.boundRepoId || ''
          bindSel.addEventListener('change', () => runAction(bindSel, async () => {
            await apiJson(`/api/targets/${encodeURIComponent(t.id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ boundRepoId: bindSel.value || null }),
            })
            await refresh(true)
          }))
          actions.append(bindSel)
        }

        const delBtn = el('button', 'Bỏ theo dõi', 'secondary small-btn danger-btn')
        delBtn.type = 'button'
        delBtn.dataset.action = 'delete'
        delBtn.addEventListener('click', () => runAction(delBtn, async () => {
          await apiJson(`/api/targets/${encodeURIComponent(t.id)}`, { method: 'DELETE' })
          await refresh(true)
        }))
        actions.append(delBtn)
        row.append(actions)
        return row
      }),
    )
  }
  if (previous) {
    const replacement = list.querySelector(`[data-target-id="${CSS.escape(targetId)}"] [data-action="${previous}"]`)
    const focusTarget = replacement || $('settings-add-target')
    focusTarget.focus({ preventScroll: true })
  }
}

function renderSettingsModal(next) {
  if (!$('settings-dialog').open) return
  const name = $('settings-director-name')
  const nameEdited = name.value !== name.defaultValue
  const draft = name.value
  name.defaultValue = next.settings?.directorName || ''
  const value = nameEdited ? draft : name.defaultValue
  if (name.value !== value) name.value = value
  renderGraphicsSettings(graphicsDraft ?? next.settings ?? {})
  $('settings-db-path').textContent = next.dbPath ? `Lưu trữ cục bộ (${next.storageEngine}): ${next.dbPath}` : ''
  renderSettingsTargets(next.targets)
  $('capabilities-tbody').replaceChildren(
    ...(next.providers || []).map(p => {
      const tr = el('tr')
      const events = el('ul')
      events.append(...p.eventsTracked.map(event => el('li', event)))
      const tracked = el('td')
      tracked.append(events)
      const provider = el('th', p.label)
      provider.scope = 'row'
      tr.append(
        provider,
        el('td', p.source),
        tracked,
      )
      return tr
    }),
  )
}

function render(next) {
  state = next
  $('lamp').classList.remove('err')
  $('lamp').classList.add('live')
  $('updated').textContent = `Cập nhật ${fmtTime(next.at)}`

  const scopeTarget = next.targets.find(t => t.id === next.activeTargetId)
  const scopeLabel = scopeTarget?.name || 'Tất cả mục tiêu'
  $('inspector-scope-label').textContent = scopeLabel
  $('inspector-scope-label').title = scopeLabel

  syncTargetSwitcher(next)
  updateDirectorDisplays(next.settings?.directorName)
  office?.setGraphics(graphicsDraft ?? next.settings ?? {})
  if (typeof next.settings?.nightMode === 'boolean' && next.settings.nightMode !== nightMode) {
    applyNightMode(next.settings.nightMode, false)
  }

  renderOverview(next)
  renderAgentCards(next)
  renderGitPanel(next)
  renderLogsPanel(next)
  scheduleHistorySearch()
  renderChecklist(next)
  renderSettingsModal(next)
  renderMeetingBookings()
  syncBlinds()

  office?.update(next)

  if (!onboardingOpenedOnce && next.settings && next.settings.onboardingCompleted === false) {
    onboardingOpenedOnce = true
    openOnboarding()
  }
}

async function openDiffModal(file, trigger) {
  diffRequest?.controller.abort()
  const controller = new AbortController()
  const eventRow = trigger?.closest('.event')
  const origin = { node: trigger, eventId: eventRow?.dataset.eventId, list: eventRow?.parentElement, path: trigger?.dataset.path }
  const request = { controller, origin, file, retryOnReconnect: false }
  diffRequest = request
  const dialog = $('diff')
  $('diff-title').textContent = file.path
  const provenance = file.attribution === 'agent'
    ? `Trợ lý báo · ${file.attributedAgent?.name || 'Trợ lý'}`
    : 'Git phát hiện · chưa xác định agent'
  $('diff-meta').textContent = [file.repoName, file.branch ? `Nhánh ${file.branch}` : '', provenance].filter(Boolean).join(' · ')
  const out = $('diff-output')
  const status = $('diff-status')
  status.dataset.state = 'loading'
  status.textContent = 'Đang đọc thay đổi từ Git…'
  status.hidden = false
  out.hidden = true
  out.replaceChildren()
  dialog.setAttribute('aria-busy', 'true')
  office?.stopWalking()
  office?.setSuspendedWater(true)
  if (!dialog.open) dialog.showModal()

  try {
    const query = new URLSearchParams({ repoId: file.repoId, path: file.path })
    const res = await apiJson(`/api/diff?${query}`, { signal: controller.signal })
    if (controller.signal.aborted) return
    if (res.binary || !res.diff) {
      status.dataset.state = 'empty'
      status.textContent = res.binary ? 'Tệp nhị phân. Tệp này không có bản so sánh dạng văn bản.' : 'Tệp hiện không có chênh lệch nội dung so với HEAD. Đóng hộp thoại để xem các tệp khác.'
      return
    }
    let inHunk = false
    const nodes = res.diff.replace(/\r?\n$/, '').split('\n').map(line => {
      const header = line.startsWith('@@')
      if (header || line.startsWith('diff --git ')) inHunk = header
      const cls = header ? 'hunk' : inHunk && line.startsWith('+') ? 'addition' : inHunk && line.startsWith('-') ? 'deletion' : ''
      return el('span', line || ' ', cls)
    })
    out.replaceChildren(...nodes)
    out.hidden = false
    out.scrollTo(0, 0)
    status.hidden = !res.truncated
    status.dataset.state = 'ready'
    status.textContent = res.truncated ? 'Bản xem trước đã rút gọn. Nội dung vượt quá giới hạn 40 KB.' : ''
  } catch (err) {
    if (!controller.signal.aborted) {
      status.dataset.state = err.status ? 'error' : 'offline'
      request.retryOnReconnect = !err.status
      status.textContent = err.status
        ? `Không đọc được thay đổi trong tệp. ${err.message}`
        : 'Mất kết nối máy chủ cục bộ. CrewDeck sẽ tải lại nội dung thay đổi khi có tín hiệu.'
    }
  } finally {
    if (!controller.signal.aborted) dialog.setAttribute('aria-busy', 'false')
  }
}

$('close-diff').addEventListener('click', () => $('diff').close())
$('diff').addEventListener('close', () => {
  if ($('diff').open) return
  const origin = diffRequest?.origin
  diffRequest?.controller.abort()
  diffRequest = null
  $('diff').setAttribute('aria-busy', 'false')
  $('diff-output').replaceChildren()
  office?.setSuspendedWater(false)
  const newRow = origin?.eventId && [...origin.list.children].find(row => row.dataset.eventId === origin.eventId)
  const fileButton = origin?.path && [...$('files').querySelectorAll('button')].find(button => button.dataset.path === origin.path)
  const focus = origin?.node?.isConnected ? origin.node : newRow?.querySelector('button') || fileButton || $('inspect-close')
  focus?.focus({ preventScroll: true })
})

let chatTarget = null
let chatProviders = []
let chatSession = null
let chatGeneration = 0
let chatPending = false
let chatPolling = false
let musicDevice = 'phone'
const tvVideo = $('tv-video')
const tvPicture = tvVideo.parentElement
let tvObjectUrl = null
let tvRemoteUrl = null
let tvCanProject = false
let tvLoad = 0
let tvLowGraphics = false
let tvWindowTimer = null
let tvScreenTransform = ''

function chatStatus(message, error = false) {
  const field = $('chat-status')
  if (field.textContent !== message) field.textContent = message
  field.dataset.error = String(error)
}

function observedTargetFor(providerId, repoId) {
  if (!repoId) return null
  return (state?.targets || []).find(target => (target.kind === 'agent' || target.kind === 'session')
    && !target.paused && target.provider === providerId && target.live?.sessionId
    && target.resolvedBoundRepoId === repoId && (!chatTarget || target.id === chatTarget.id)) || null
}

function updateChatSetup({ keepSessionOptions = false } = {}) {
  const provider = chatProviders.find(item => item.id === $('chat-provider').value)
  const transportSelect = $('chat-transport')
  const transports = provider?.transports || []
  const prevTransport = transportSelect.value
  transportSelect.replaceChildren(...transports.map(item => {
    const suffix = item.supported === false ? ' (chưa hỗ trợ)' : !item.available ? ' (chưa sẵn sàng)' : ''
    return new Option(item.label + suffix, item.id)
  }))
  if (transports.some(item => item.id === prevTransport)) transportSelect.value = prevTransport
  else {
    const preferred = transports.find(item => item.available) || transports.find(item => item.supported !== false) || transports[0]
    if (preferred) transportSelect.value = preferred.id
  }
  const selectedTransport = transports.find(item => item.id === transportSelect.value) || transports[0]
  const repoSelect = $('chat-repo')
  const repoId = repoSelect.value
  const observedMatch = provider ? observedTargetFor(provider.id, repoId) : null
  const observed = Boolean(selectedTransport?.supportsObserved && observedMatch?.live?.sessionId)
  const select = $('chat-mode')
  if (!keepSessionOptions) {
    const mode = select.value
    select.replaceChildren(new Option('Phiên mới trong CrewDeck', 'managed'))
    if (observed) {
      const option = new Option(`Tiếp tục phiên đang theo dõi (${observedMatch.name || provider.label})`, 'observed')
      option.dataset.agentId = observedMatch.id
      option.dataset.sessionId = observedMatch.live.sessionId
      select.add(option)
    }
    select.value = observed && mode === 'observed' ? 'observed' : 'managed'
  }
  const selectedSession = select.selectedOptions[0]
  select.title = selectedSession?.textContent || ''
  repoSelect.title = repoSelect.selectedOptions[0]?.textContent || ''
  $('chat-connect').disabled = chatPending || !selectedTransport?.available || !repoId
  const capabilities = $('chat-capabilities')
  capabilities.hidden = !selectedTransport?.available
  if (selectedTransport?.available) {
    const isAntigravityApp = provider.id === 'antigravity' && selectedTransport.id === 'app-server'
    capabilities.textContent = isAntigravityApp
      ? select.value === 'observed' ? 'Chỉ đọc trạng thái phiên' : 'Có thể gửi chỉ dẫn khi tạo phiên'
      : ['Gửi tin nhắn', selectedTransport.supportsSteer && 'Chen chỉ dẫn', selectedTransport.supportsStop && 'Dừng lượt'].filter(Boolean).join(' · ')
  }
  if (!repoId) chatStatus('Gắn kho mã cho trợ lý để chọn thư mục làm việc.')
  else if (selectedTransport && !selectedTransport.available) chatStatus(selectedTransport.requirement, true)
  else if (select.value === 'observed') chatStatus(`Nối trực tiếp phiên đang theo dõi qua ${selectedTransport.label} (${selectedSession.dataset.sessionId}).`)
  else if (observedMatch?.live?.sessionId) chatStatus(`Tạo phiên riêng qua ${selectedTransport.label}. Phiên đang theo dõi vẫn giữ nguyên trong Nhật ký.`)
  else chatStatus(`Chọn kênh (${selectedTransport?.label || 'CLI'}) và kho mã để bắt đầu trò chuyện.`)
}

function syncChatDeviceChrome(device = $('agent-chat').dataset.device || 'panel') {
  const dialog = $('agent-chat')
  dialog.dataset.device = device
  const appName = device === 'panel' ? '' : dialog.dataset.deviceApp
  const appTitle = { home: 'Điện thoại', messages: 'Nhắn tin', music: 'Nghe nhạc' }
  $('agent-chat-title').textContent = device === 'panel' ? 'Trò chuyện với trợ lý'
    : device === 'computer' ? `Máy tính giám đốc · ${appTitle[appName]}` : appTitle[appName]
  const closeLabel = appName === 'music' ? 'Thu gọn trình phát' : device === 'phone' ? 'Đóng điện thoại' : device === 'computer' ? 'Đóng máy tính' : 'Đóng trò chuyện'
  $('chat-close').setAttribute('aria-label', closeLabel)
  $('chat-close').title = closeLabel
  $('phone-apps').hidden = device !== 'phone' || appName !== 'home'
  $('device-music').hidden = appName !== 'music'
  $('phone-home').disabled = device !== 'phone' || appName === 'home'
  for (const name of ['messages', 'music']) $('computer-' + name + '-open').setAttribute('aria-pressed', String(appName === name))
  const clock = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })
  $('phone-clock').textContent = clock
  $('computer-clock').textContent = clock
  const canSwitch = !$('office-computer').hidden && appName === 'messages'
  const switchBtn = $('chat-switch-device')
  switchBtn.hidden = !canSwitch
  if (canSwitch) {
    const next = device === 'phone' ? 'computer' : 'phone'
    switchBtn.dataset.target = next
    switchBtn.textContent = next === 'computer' ? 'Máy tính (M)' : 'Điện thoại (P)'
    switchBtn.title = next === 'computer' ? 'Chuyển sang máy tính giám đốc (M)' : 'Chuyển sang điện thoại (P)'
  }
}

const musicPlayback = mountPhoneMusic({
  form: $('device-music-form'), status: $('device-music-status'), player: $('device-music-player'), source: $('device-music-source'),
  label: () => musicDevice === 'computer' ? 'Máy tính' : 'Điện thoại',
  isExpanded: () => $('agent-chat').open && $('agent-chat').dataset.deviceApp === 'music',
  expand: () => showDeviceApp(musicDevice, 'music'),
  onChange: watchMediaWindow,
})

function showDeviceApp(device, appName) {
  const dialog = $('agent-chat')
  dialog.dataset.deviceApp = appName
  syncChatDeviceChrome(device)
  if (!dialog.open) dialog.showModal()
  if (appName === 'home') $('phone-messages-open').focus()
  if (appName === 'music') {
    musicDevice = device
    $('device-music-link').focus()
  }
  musicPlayback.refresh()
}

async function openAgentChat(targetId = null, device = 'panel') {
  const dialog = $('agent-chat')
  const openDialog = document.querySelector('dialog[open]')
  const switchingDevice = openDialog === dialog && device !== 'panel' && dialog.dataset.device !== device
  const fromOtherApp = dialog.dataset.device !== 'panel' && dialog.dataset.deviceApp !== 'messages'
  const openingDeviceMessages = openDialog === dialog && device !== 'panel' && fromOtherApp
  if (openDialog && !switchingDevice && !openingDeviceMessages) return
  const generation = ++chatGeneration
  dialog.dataset.deviceApp = 'messages'
  syncChatDeviceChrome(device)
  musicPlayback.refresh()
  office?.stopWalking()
  if (switchingDevice && !fromOtherApp) {
    if (chatSession) {
      if (!$('chat-input').disabled) $('chat-input').focus()
      if (!chatPending) {
        apiJson(`/api/chat/${chatSession.id}`).then(latest => {
          if (generation === chatGeneration && chatSession?.id === latest.session.id) renderChat(latest.session)
        }).catch(() => {})
      }
    }
    return
  }
  if (device !== 'panel' && chatSession) {
    const session = chatSession
    chatPending = true
    $('chat-setup').hidden = true
    $('chat-messages').hidden = false
    $('chat-compose').hidden = false
    if (!dialog.open) dialog.showModal()
    renderChat(session)
    try {
      const latest = await apiJson(`/api/chat/${session.id}`)
      if (generation !== chatGeneration) return
      chatPending = false
      renderChat(latest.session)
      $('chat-input').focus()
    } catch (err) {
      if (generation !== chatGeneration) return
      chatPending = false
      chatStatus(err.status === 404 ? 'Phiên cũ đã đóng. Mở phiên mới từ bảng Trợ lý.' : 'Mất kết nối khi đọc cuộc trò chuyện.', true)
      if (err.status === 404) chatSession = null
    }
    return
  }
  chatTarget = state?.targets.find(target => target.id === targetId) || null
  chatSession = null
  chatPending = true
  chatProviders = []
  $('chat-setup').hidden = false
  $('chat-compose').hidden = true
  $('chat-session-meta').hidden = true
  $('chat-messages').hidden = true
  $('chat-messages').replaceChildren()
  $('chat-provider').replaceChildren()
  $('chat-repo').replaceChildren()
  $('chat-capabilities').hidden = true
  $('chat-connect').disabled = true
  $('chat-input').value = ''
  chatStatus('Đang kiểm tra kết nối trò chuyện…')
  if (!dialog.open) dialog.showModal()
  try {
    const info = await apiJson('/api/chat/providers')
    if (generation !== chatGeneration) return
    chatProviders = info.providers
    $('chat-provider').replaceChildren(...chatProviders.map(provider => new Option(provider.label, provider.id)))
    const fallbackProvider = chatProviders.find(provider => provider.available)?.id || chatProviders[0]?.id
    if (chatTarget) $('chat-provider').value = chatTarget.provider
    else if (fallbackProvider) $('chat-provider').value = fallbackProvider
    $('chat-provider').disabled = Boolean(chatTarget)
    const scope = chatTarget?.resolvedBoundRepoId
    const repos = (state?.targets || []).filter(target => target.kind === 'repo' && !target.paused && (!chatTarget || target.id === scope))
    $('chat-repo').replaceChildren(...repos.map(repo => new Option(repo.name, repo.id)))
    if (repos.some(repo => repo.id === state?.activeTargetId)) $('chat-repo').value = state.activeTargetId
    $('chat-mode').value = 'managed'
    chatPending = false
    updateChatSetup()
  } catch (err) {
    if (generation === chatGeneration) {
      chatPending = false
      chatStatus(err.status === 404 ? 'Khởi động lại CrewDeck để mở kênh trò chuyện.' : 'Chưa mở được kênh trò chuyện. ' + err.message, true)
    }
  }
}

function renderChat(session) {
  chatSession = session
  const label = chatProviders.find(item => item.id === session.provider)?.label || session.provider
  const repo = state?.targets.find(target => target.id === session.repoId)?.name || 'Kho mã đã chọn'
  const list = $('chat-messages')
  const stickToBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 36
  const rows = new Map([...list.children].map(row => [row.dataset.messageId, row]))
  for (const message of session.messages) {
    let row = rows.get(message.id)
    if (!row) {
      row = el('li')
      row.dataset.messageId = message.id
      row.dataset.role = message.role
      row.append(el('strong', message.role === 'user' ? 'Bạn' : label), el('p'))
      list.append(row)
    }
    rows.delete(message.id)
    if (row.lastChild.textContent !== message.text) row.lastChild.textContent = message.text
  }
  for (const row of rows.values()) row.remove()
  if (stickToBottom) list.scrollTop = list.scrollHeight

  const sessionLabel = session.mode === 'observed' ? 'Tiếp tục phiên theo dõi' : 'Phiên mới trong CrewDeck'
  $('chat-session-meta').hidden = false
  $('chat-session-meta').textContent = [label, session.transportLabel, repo, sessionLabel, session.sessionId || session.observedThreadId].filter(Boolean).join(' · ')
  const running = session.status === 'running'
  const steer = running && session.canSteer
  $('chat-send').disabled = chatPending || (running && !steer)
  $('chat-send').textContent = steer ? 'Gửi chỉ dẫn' : 'Gửi tin nhắn'
  $('chat-stop').hidden = !session.canStop
  $('chat-stop').disabled = chatPending
  const statusText = session.error || session.notice || (running ? 'Trợ lý đang xử lý…' : session.status === 'interrupted' ? 'Đã dừng lượt.' : session.status === 'idle' ? 'Bạn có thể gửi tin nhắn đầu tiên.' : '')
  chatStatus(statusText, Boolean(session.error))
}

$('chat-open').addEventListener('click', () => openAgentChat())
$('office-phone').addEventListener('click', () => {
  const openDialog = document.querySelector('dialog[open]')
  if (openDialog && openDialog !== $('agent-chat')) return
  office?.stopWalking()
  showDeviceApp('phone', 'home')
})
$('phone-home').addEventListener('click', () => showDeviceApp('phone', 'home'))
$('phone-messages-open').addEventListener('click', () => openAgentChat(null, 'phone'))
$('phone-music-open').addEventListener('click', () => showDeviceApp('phone', 'music'))
$('computer-messages-open').addEventListener('click', () => openAgentChat(null, 'computer'))
$('computer-music-open').addEventListener('click', () => showDeviceApp('computer', 'music'))
$('office-computer').addEventListener('click', () => openAgentChat(null, 'computer'))
$('chat-switch-device').addEventListener('click', () => {
  const next = $('chat-switch-device').dataset.target
  if (next) openAgentChat(null, next)
})
function closeChatDevice() {
  const wasMusic = $('agent-chat').dataset.deviceApp === 'music' && musicPlayback.active
  chatGeneration++
  $('agent-chat').close()
  musicPlayback.refresh()
  if (wasMusic) musicPlayback.focus()
}

$('chat-close').addEventListener('click', closeChatDevice)
$('agent-chat').addEventListener('cancel', event => {
  event.preventDefault()
  closeChatDevice()
})

function tvStatus(message, error = false) {
  $('tv-status').textContent = message
  $('tv-status').dataset.error = String(error)
}

const tvLowMessage = 'TV tạm dừng ở mức đồ họa Thấp. Chọn Trung bình hoặc Cao để xem.'
const tvStandbyMessage = 'Chọn tệp trên máy hoặc dán liên kết YouTube.'

function stopTvWindowCheck() {
  clearTimeout(tvWindowTimer)
  tvWindowTimer = null
}

function hasYouTubeMusic() {
  return musicPlayback.current?.src.startsWith('https://www.youtube-nocookie.com/')
}

function watchMediaWindow() {
  if (!desktopWindow?.isMinimized || tvWindowTimer !== null) return
  if (tvVideo.paused && !(tvPlayback.current instanceof HTMLIFrameElement) && !hasYouTubeMusic()) return
  const check = async () => {
    const started = tvWindowTimer
    const minimized = await desktopWindow.isMinimized().catch(() => false)
    if (tvWindowTimer !== started) return
    tvWindowTimer = null
    if (minimized) suspendHiddenMedia()
    else watchMediaWindow()
  }
  tvWindowTimer = setTimeout(check, 350)
}

function suspendHiddenMedia() {
  suspendTv()
  if (hasYouTubeMusic()) musicPlayback.stop()
}

function suspendTv() {
  tvLoad++
  stopTvWindowCheck()
  tvVideo.pause()
  stopTvProjection()
  if (tvPlayback.current instanceof HTMLIFrameElement) {
    tvPlayback.stop()
    tvStatus('TV đã dừng. Mở lại liên kết để xem tiếp.')
  }
}

function stopTvProjection() {
  office?.setTvVideo(null)
  const stop = $('office-tv-stop')
  if (document.activeElement === stop) $('office-tv').focus()
  stop.hidden = true
}

function clearTvItem(media) {
  tvLoad++
  stopTvWindowCheck()
  stopTvProjection()
  $('office-tv-frame').hidden = true
  office?.trackTvScreen(false)
  tvVideo.pause()
  tvVideo.removeAttribute('src')
  tvVideo.load()
  tvVideo.removeAttribute('crossorigin')
  if (tvVideo.parentNode !== tvPicture) tvPicture.append(tvVideo)
  if (tvObjectUrl) URL.revokeObjectURL(tvObjectUrl)
  tvObjectUrl = null
  tvRemoteUrl = null
  tvCanProject = false
  tvVideo.hidden = $('tv-sound').hidden = $('tv-embed').hidden = true
  if (media instanceof HTMLIFrameElement) media.remove()
  $('tv-embed').replaceChildren()
  $('tv-standby').hidden = false
  $('tv-watch').disabled = true
}

function powerOffTv() {
  tvPlayback.stop()
  tvStatus(tvLowGraphics ? tvLowMessage : tvStandbyMessage)
}

function closeTv() {
  if (!tvVideo.paused) projectTvVideo()
  $('tv-dialog').close()
  if (tvPlayback.current instanceof HTMLIFrameElement) office?.trackTvScreen(true)
  tvPlayback.refresh()
  if (tvPlayback.active) tvPlayback.focus()
}

function stopDevicePlayback() {
  musicPlayback.stop()
  powerOffTv()
}

function loadTvVideo(src, title) {
  tvVideo.src = src
  tvVideo.volume = Number($('tv-volume').value) / 100
  tvVideo.muted = $('tv-mute').getAttribute('aria-pressed') === 'true'
  $('tv-standby').hidden = true
  tvVideo.hidden = $('tv-sound').hidden = false
  tvStatus(title)
}

function openTv() {
  if (document.querySelector('dialog[open]')) return
  office?.stopWalking()
  $('tv-dialog').showModal()
  office?.trackTvScreen(false)
  tvPlayback.refresh()
  if (tvLowGraphics) tvStatus(tvLowMessage)
}

function projectTvVideo() {
  if (!tvCanProject || tvLowGraphics || !office?.setTvVideo(tvVideo)) return false
  $('office-tv-stop').hidden = false
  return true
}

function showTvScreenFrame(transform) {
  const stage = $('office-tv-frame')
  const visible = Boolean(transform) && !tvLowGraphics && !$('tv-dialog').open
  if (visible && transform !== tvScreenTransform) {
    tvScreenTransform = transform
    stage.style.transform = transform
  }
  if (stage.hidden === visible) {
    stage.hidden = !visible
    tvPlayback.refresh()
  }
  return visible
}

const tvPlayback = createMediaQueue({
  kind: 'tv',
  label: () => 'TV khu thư giãn',
  isExpanded: () => $('tv-dialog').open,
  expand: openTv,
  frameHost: $('tv-embed'),
  sceneFrameHost: () => $('office-tv-frame').hidden ? null : $('office-tv-frame'),
  compactVideoHost: () => tvRemoteUrl && !tvCanProject ? tvPicture : null,
  clearItem: clearTvItem,
  openItem(item, autoplay) {
    if (item.frame) {
      const frame = createMediaFrame(item)
      $('tv-embed').hidden = false
      $('tv-standby').hidden = true
      $('tv-embed').append(frame)
      if (!$('tv-dialog').open) office?.trackTvScreen(true)
      tvStatus('Điều khiển phát trong trình phát YouTube.')
      return frame
    }
    tvObjectUrl = item.file ? URL.createObjectURL(item.file) : null
    tvRemoteUrl = item.src || null
    tvCanProject = true
    if (tvRemoteUrl) tvVideo.crossOrigin = 'anonymous'
    loadTvVideo(tvObjectUrl || tvRemoteUrl, item.title)
    if (autoplay && !tvLowGraphics) void tvVideo.play().catch(() => {})
    return tvVideo
  },
  changed(count, position) {
    $('tv-power').hidden = count === 0
    if (count > 1) tvStatus(`${position + 1}/${count} mục trong hàng đợi.`)
    if (!count) tvStatus(tvLowGraphics ? tvLowMessage : tvStandbyMessage)
    watchMediaWindow()
  },
})

function openLoungeTv() {
  if (document.querySelector('dialog[open]')) return
  selectOfficeView('lounge')
  openTv()
}

$('office-tv').addEventListener('click', openLoungeTv)
$('tv-close').addEventListener('click', closeTv)
$('tv-power').addEventListener('click', () => {
  powerOffTv()
  $('tv-link').focus()
})
$('office-tv-stop').addEventListener('click', powerOffTv)
$('tv-dialog').addEventListener('cancel', event => {
  event.preventDefault()
  closeTv()
})
$('tv-file').addEventListener('change', () => {
  const files = Array.from($('tv-file').files)
  $('tv-file').value = ''
  if (!files.length) return
  if (files.some(file => !/\.(mp4|webm)$/i.test(file.name))) {
    tvStatus('Hãy chọn tệp MP4 hoặc WebM.', true)
    return
  }
  tvPlayback.add(files.map(file => ({ file, title: file.name })))
  if (tvLowGraphics) tvStatus(tvLowMessage)
})
$('tv-link-form').addEventListener('submit', event => {
  event.preventDefault()
  if (tvLowGraphics) {
    tvStatus(tvLowMessage)
    return
  }
  const url = new URL($('tv-link').value)
  if (url.protocol !== 'https:' || url.username || url.password) {
    tvStatus('Hãy dùng liên kết video HTTPS.', true)
    return
  }
  const direct = /\.(mp4|webm)$/i.test(url.pathname)
  const item = direct ? { src: url.href, title: url.pathname.split('/').pop() } : parseMusicLink(url.href)
  if (!direct && item?.name !== 'YouTube') {
    tvStatus('Hãy dùng liên kết YouTube, MP4 hoặc WebM.', true)
    return
  }
  if (!direct) item.title = item.name
  tvPlayback.add([item], event.submitter?.value === 'queue')
})
tvVideo.addEventListener('loadedmetadata', () => { $('tv-watch').disabled = !tvCanProject })
tvVideo.addEventListener('play', () => {
  if (tvLowGraphics || document.hidden) suspendTv()
  else {
    if (!$('tv-dialog').open) projectTvVideo()
    watchMediaWindow()
  }
})
tvVideo.addEventListener('ended', stopTvProjection)
tvVideo.addEventListener('error', () => {
  if (!tvVideo.hasAttribute('src')) return
  if (tvRemoteUrl && tvVideo.crossOrigin) {
    tvCanProject = false
    tvVideo.removeAttribute('crossorigin')
    tvVideo.src = tvRemoteUrl
    $('tv-watch').disabled = true
    tvPlayback.refresh()
    tvStatus('Nguồn video giới hạn chiếu lên TV 3D. Có thể xem trong trình phát.')
    return
  }
  $('tv-watch').disabled = true
  tvStatus('Không phát được video. Thử tệp MP4 hoặc WebM khác.', true)
})
tvVideo.addEventListener('volumechange', () => {
  $('tv-volume').value = Math.round(tvVideo.volume * 100)
  $('tv-mute').setAttribute('aria-pressed', String(tvVideo.muted))
  $('tv-mute').textContent = tvVideo.muted ? 'Bật tiếng' : 'Tắt tiếng'
})
$('tv-volume').addEventListener('input', () => { tvVideo.volume = Number($('tv-volume').value) / 100 })
$('tv-mute').addEventListener('click', () => { tvVideo.muted = !tvVideo.muted })
$('tv-watch').addEventListener('click', async () => {
  if (!office || tvLowGraphics) {
    tvStatus(tvLowGraphics ? tvLowMessage : 'Cảnh 3D chưa sẵn sàng để chiếu video.', true)
    return
  }
  const request = tvLoad
  try {
    await tvVideo.play()
    if (request !== tvLoad || !$('tv-dialog').open) return
    if (!projectTvVideo()) { suspendTv(); return }
    closeTv()
  } catch {
    if (request !== tvLoad) return
    stopTvProjection()
    tvStatus('Chưa phát được video trên TV.', true)
  }
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) suspendHiddenMedia()
})
window.addEventListener('pagehide', stopDevicePlayback)

for (const id of ['chat-provider', 'chat-transport', 'chat-repo']) $(id).addEventListener('change', () => updateChatSetup())
$('chat-mode').addEventListener('change', () => updateChatSetup({ keepSessionOptions: true }))
$('chat-connect').addEventListener('click', async () => {
  const generation = chatGeneration
  chatPending = true
  $('chat-connect').disabled = true
  try {
    const providerId = $('chat-provider').value
    const repoId = $('chat-repo').value
    const modeSelect = $('chat-mode')
    const mode = modeSelect.value
    const observed = mode === 'observed' ? modeSelect.selectedOptions[0]?.dataset : null
    const { session } = await apiJson('/api/chat/open', {
      method: 'POST',
      body: JSON.stringify({
        provider: providerId,
        transport: $('chat-transport').value,
        repoId,
        agentId: observed?.agentId || chatTarget?.id,
        observedSessionId: observed?.sessionId,
        mode,
      }),
    })
    if (generation !== chatGeneration) return
    chatPending = false
    $('chat-setup').hidden = true
    $('chat-messages').hidden = false
    $('chat-compose').hidden = false
    renderChat(session)
    $('chat-input').focus()
  } catch (err) {
    if (generation !== chatGeneration) return
    chatPending = false
    $('chat-connect').disabled = false
    chatStatus(err.message, true)
  }
})

async function actOnChat(action) {
  if (!chatSession || chatPending) return
  const text = $('chat-input').value.trim()
  if (action === 'send' && !text) return
  const generation = chatGeneration
  chatPending = true
  $('chat-send').disabled = true
  $('chat-stop').disabled = true
  try {
    const { session } = await apiJson(`/api/chat/${chatSession.id}/${action}`, { method: 'POST', body: JSON.stringify({ text }) })
    if (generation !== chatGeneration) return
    if (action === 'send' && $('chat-input').value.trim() === text) $('chat-input').value = ''
    chatPending = false
    renderChat(session)
  } catch (err) {
    if (generation !== chatGeneration) return
    chatPending = false
    renderChat(chatSession)
    chatStatus(err.message, true)
  }
}

$('chat-compose').addEventListener('submit', event => {
  event.preventDefault()
  actOnChat('send')
})
$('chat-stop').addEventListener('click', () => actOnChat('stop'))
setInterval(async () => {
  if (!$('agent-chat').open || chatSession?.status !== 'running' || chatPending || chatPolling) return
  const generation = chatGeneration
  const before = chatSession
  chatPolling = true
  try {
    const { session } = await apiJson(`/api/chat/${before.id}`)
    if (generation === chatGeneration && chatSession === before && !chatPending) renderChat(session)
  } catch (err) {
    if (generation === chatGeneration) chatStatus(err.status === 404 ? 'Phiên trò chuyện đã đóng.' : 'Mất kết nối khi đọc phản hồi.', true)
  } finally {
    chatPolling = false
  }
}, 450)

// Reusable 3-choice Target Wizard (Repo / Agent / Session)
function mountTargetWizard(container, { onAdded } = {}) {
  let mode = 'repo'
  let providerId = 'codex'
  let sessionsCache = []
  let selectedSessionId = ''
  let sessionRequest = 0

  const root = el('div', '', 'target-wizard')
  const tabs = el('div', '', 'choice-tabs')
  const body = el('div', '', 'wizard-body')
  const errLine = el('p', '', 'form-error')
  errLine.setAttribute('role', 'status')

  const tabDefs = [
    ['repo', 'Kho Git trên máy', 'Chọn thư mục Git bất kỳ'],
    ['agent', 'Trợ lý', 'Codex, Antigravity, Claude Code, OpenCode'],
    ['session', 'Phiên làm việc', 'Chọn phiên cụ thể từ nguồn'],
  ]

  for (const [id, title, sub] of tabDefs) {
    const button = el('button', '', 'choice-tab')
    button.type = 'button'
    button.setAttribute('aria-pressed', String(mode === id))
    button.append(el('strong', title), el('span', sub))
    button.addEventListener('click', () => {
      if (id === mode) return
      mode = id
      errLine.textContent = ''
      for (const tab of tabs.children) tab.setAttribute('aria-pressed', String(tab === button))
      renderBody()
    })
    tabs.append(button)
  }

  async function loadSessions(rootPath) {
    const listWrap = body.querySelector('.session-list')
    if (!listWrap) return
    const request = ++sessionRequest
    sessionsCache = []
    selectedSessionId = ''
    listWrap.replaceChildren(el('p', 'Đang quét danh sách phiên cục bộ…', 'muted-meta'))
    try {
      const data = await apiJson(`/api/sessions?provider=${encodeURIComponent(providerId)}&rootPath=${encodeURIComponent(rootPath || '')}`)
      if (request !== sessionRequest || !listWrap.isConnected) return
      sessionsCache = data.sessions || []
      if (!sessionsCache.length) {
        listWrap.replaceChildren(el('p', 'Chưa tìm thấy phiên nào ở thư mục nguồn này.', 'empty'))
        selectedSessionId = ''
        return
      }
      if (!selectedSessionId || !sessionsCache.some(s => s.id === selectedSessionId)) {
        selectedSessionId = sessionsCache[0].id
      }
      listWrap.replaceChildren(
        ...sessionsCache.map(s => {
          const btn = el('button', '', 'session-item')
          btn.type = 'button'
          btn.setAttribute('aria-pressed', String(s.id === selectedSessionId))
          btn.append(
            el('strong', s.title || s.id),
            el('small', `${s.model || 'Chưa rõ mô hình'} · ${s.cwd || 'Chưa rõ thư mục'} · ${fmtDateTime(s.lastEventAt)}`),
          )
          btn.addEventListener('click', () => {
            selectedSessionId = s.id
            for (const item of listWrap.querySelectorAll('.session-item')) {
              item.setAttribute('aria-pressed', String(item === btn))
            }
          })
          return btn
        }),
      )
    } catch (err) {
      if (request !== sessionRequest || !listWrap.isConnected) return
      listWrap.replaceChildren(el('p', err.message, 'form-error'))
    }
  }

  function renderBody() {
    body.replaceChildren()
    const repos = (state?.targets || []).filter(t => t.kind === 'repo')

    if (mode === 'repo') {
      const hint = el('p', 'Ví dụ thư mục Git: C:\\DuAn\\ung-dung', 'field-hint')
      const row = el('div', '', 'inline-row')
      const input = el('input')
      input.type = 'text'
      input.id = 'wizard-repo-path'
      input.setAttribute('aria-label', 'Đường dẫn thư mục Git')
      input.placeholder = 'Đường dẫn thư mục Git…'
      const pickBtn = el('button', 'Chọn thư mục', 'secondary')
      pickBtn.type = 'button'
      pickBtn.addEventListener('click', async () => {
        errLine.textContent = ''
        pickBtn.disabled = true
        try {
          if (window.__TAURI__?.core?.invoke) {
            const folder = await window.__TAURI__.core.invoke('pick_repo_folder')
            if (folder) input.value = folder
          } else {
            const result = await apiJson('/api/fs/pick-folder', { method: 'POST', body: '{}' })
            if (result.path && !result.canceled) input.value = result.path
            if (!result.supported) {
              input.focus()
              errLine.textContent = 'Dán đường dẫn vào ô bên cạnh hoặc chọn thư mục trong app CrewDeck.'
            }
          }
        } catch (err) {
          errLine.textContent = `Không mở được hộp thoại chọn thư mục. ${err.message || err}`
        } finally {
          pickBtn.disabled = false
        }
      })
      row.append(input, pickBtn)

      const submit = el('button', 'Kiểm tra và thêm kho Git', 'primary')
      submit.type = 'button'
      submit.style.marginTop = '10px'
      submit.addEventListener('click', async () => {
        errLine.textContent = ''
        submit.disabled = true
        try {
          const res = await apiJson('/api/targets', {
            method: 'POST',
            body: JSON.stringify({ kind: 'repo', repoPath: input.value }),
          })
          input.value = ''
          await refresh(true)
          onAdded?.(res.target)
        } catch (err) {
          errLine.textContent = err.message
        } finally {
          submit.disabled = false
        }
      })
      body.append(hint, row, submit)
      return
    }

    // Agent or Session mode
    const providers = state?.providers || [
      { provider: 'codex', label: 'Codex' },
      { provider: 'antigravity', label: 'Antigravity' },
      { provider: 'claude-code', label: 'Claude Code' },
      { provider: 'opencode', label: 'OpenCode' },
    ]
    const pPills = el('div', '', 'provider-pills')
    const pInfoBox = el('div', '', 'wizard-info')
    const rootInput = el('input')
    rootInput.type = 'text'
    rootInput.id = `${container.id}-source-root`
    rootInput.placeholder = 'Để trống để dùng thư mục mặc định chính thức trên máy'
    if (mode === 'session') rootInput.addEventListener('change', () => loadSessions(rootInput.value))

    const bindSelect = el('select')
    bindSelect.id = `${container.id}-bound-repo`
    bindSelect.append(new Option('Tự gắn nếu nguồn xác nhận được cwd (mặc định)', ''))
    for (const r of repos) bindSelect.append(new Option(`Gắn với kho mã: ${r.name}`, r.id))

    const testOut = el('div', '', 'test-result')
    testOut.hidden = true
    testOut.setAttribute('role', 'status')

    function updateProviderInfo() {
      const p = providers.find(x => x.provider === providerId) || providers[0]
      pInfoBox.replaceChildren(
        el('strong', `${p.label} · ${p.requiresApiKey ? 'Cần API key' : 'Không cần API key'}`),
        el('p', `Nguồn dữ liệu: ${p.source || ''}`, 'muted-meta'),
        el('p', `Cấu hình: ${p.configRequired || ''}`, 'muted-meta'),
      )
      if (mode === 'session') loadSessions(rootInput.value)
    }

    for (const p of providers) {
      const b = el('button', p.label, 'secondary small-btn')
      b.type = 'button'
      b.setAttribute('aria-pressed', String(providerId === p.provider))
      b.addEventListener('click', () => {
        providerId = p.provider
        for (const btn of pPills.querySelectorAll('button')) btn.setAttribute('aria-pressed', String(btn === b))
        testOut.hidden = true
        updateProviderInfo()
      })
      pPills.append(b)
    }

    const sessionContainer = el('div', '', 'session-list')
    const testBtn = el('button', 'Kiểm tra kết nối', 'secondary')
    testBtn.type = 'button'
    testBtn.addEventListener('click', async () => {
      errLine.textContent = ''
      testBtn.disabled = true
      try {
        const res = await apiJson('/api/test-connection', {
          method: 'POST',
          body: JSON.stringify({ provider: providerId, rootPath: rootInput.value }),
        })
        testOut.hidden = false
        testOut.className = `test-result ${res.ok ? 'ok' : 'fail'}`
        testOut.textContent = res.ok
          ? `${res.message} Mô hình ${res.model || 'chưa rõ'} · Sự kiện cuối: ${fmtDateTime(res.lastEventAt)}`
          : `${res.error} ${res.hint || ''}`
      } catch (err) {
        testOut.hidden = false
        testOut.className = 'test-result fail'
        testOut.textContent = err.message
      } finally {
        testBtn.disabled = false
      }
    })

    const addBtn = el('button', mode === 'agent' ? 'Theo dõi trợ lý' : 'Thêm phiên làm việc', 'primary')
    addBtn.type = 'button'
    addBtn.addEventListener('click', async () => {
      errLine.textContent = ''
      if (mode === 'session' && !selectedSessionId) {
        errLine.textContent = 'Hãy chọn một phiên làm việc trong danh sách.'
        return
      }
      addBtn.disabled = true
      try {
        const chosenSess = sessionsCache.find(s => s.id === selectedSessionId)
        const res = await apiJson('/api/targets', {
          method: 'POST',
          body: JSON.stringify({
            kind: mode,
            provider: providerId,
            rootPath: rootInput.value,
            sessionId: mode === 'session' ? selectedSessionId : undefined,
            name: mode === 'session' && chosenSess ? `${chosenSess.title.slice(0, 28)}` : undefined,
            boundRepoId: bindSelect.value || null,
          }),
        })
        await refresh(true)
        onAdded?.(res.target)
      } catch (err) {
        errLine.textContent = err.message
      } finally {
        addBtn.disabled = false
      }
    })

    const actionRow = el('div', '', 'card-actions')
    actionRow.append(testBtn, addBtn)

    body.append(pPills, pInfoBox)
    if (mode === 'session') body.append(sessionContainer)
    const rootLabel = el('label', 'Thư mục nguồn tùy chỉnh (không bắt buộc)', 'field-hint')
    rootLabel.htmlFor = rootInput.id
    rootLabel.style.display = 'block'
    rootLabel.style.marginTop = '8px'
    const bindLabel = el('label', 'Kho mã liên kết (không bắt buộc)', 'field-hint')
    bindLabel.htmlFor = bindSelect.id
    bindLabel.style.display = 'block'
    bindLabel.style.marginTop = '8px'
    body.append(rootLabel, rootInput, bindLabel, bindSelect, actionRow, testOut)
    updateProviderInfo()
  }

  renderBody()
  root.append(tabs, body, errLine)
  container.replaceChildren(root)
}

function renderOnboardingAdded() {
  const wrap = $('onboarding-added-list')
  const targets = state?.targets || []
  wrap.hidden = targets.length === 0
  wrap.replaceChildren(
    ...targets.map(t => el('span', `${t.kind === 'repo' ? 'Kho mã' : t.kind === 'session' ? 'Phiên' : 'Trợ lý'}: ${t.name}`, 'pill live')),
  )
}

function syncOnboardingPreview(rawName) {
  const val = String(rawName || '').trim()
  $('director-tag-preview').textContent = val ? `Giám đốc · ${val}` : 'Giám đốc'
  $('nameplate-preview').textContent = val ? `Phòng ${val}` : 'Phòng giám đốc'
}

function openOnboarding() {
  const current = state?.settings?.directorName || ''
  $('onboarding-director-name').value = current
  syncOnboardingPreview(current)
  mountTargetWizard($('onboarding-target-form'), {
    onAdded: () => renderOnboardingAdded(),
  })
  renderOnboardingAdded()
  if (!$('onboarding-dialog').open) $('onboarding-dialog').showModal()
}

$('onboarding-director-name').addEventListener('input', e => {
  syncOnboardingPreview(e.target.value)
  updateDirectorDisplays(e.target.value.trim())
})

async function finishOnboarding(allowBlank) {
  const raw = $('onboarding-director-name').value.trim()
  if (!allowBlank && !raw) {
    $('onboarding-error').textContent = 'Hãy nhập tên nhân vật giám đốc (ví dụ: Khang).'
    $('onboarding-director-name').focus()
    return
  }
  const name = raw || 'Giám đốc'
  $('onboarding-error').textContent = ''
  await apiJson('/api/settings', {
    method: 'POST',
    body: JSON.stringify({ directorName: name, onboardingCompleted: true }),
  })
  $('onboarding-dialog').close()
  await refresh(true)
}

$('onboarding-finish').addEventListener('click', () => finishOnboarding(false))
$('onboarding-skip').addEventListener('click', () => finishOnboarding(true))
$('onboarding-dialog').addEventListener('close', () => {
  if (document.activeElement === document.body) $('target-select').focus({ preventScroll: true })
})
$('onboarding-dialog').addEventListener('cancel', () => updateDirectorDisplays(state?.settings?.directorName))

function openAddTargetModal() {
  mountTargetWizard($('modal-target-form'), {
    onAdded: () => {
      $('add-target-dialog').close()
    },
  })
  $('add-target-dialog').showModal()
}

$('quick-add-btn').addEventListener('click', openAddTargetModal)
$('settings-add-target').addEventListener('click', () => {
  $('settings-dialog').close()
  openAddTargetModal()
})
$('close-add-target').addEventListener('click', () => $('add-target-dialog').close())
$('add-target-dialog').addEventListener('close', () => {
  if (document.activeElement === document.body) $('quick-add-btn').focus({ preventScroll: true })
})

const desktopWindow = window.__TAURI__?.window?.getCurrentWindow?.()
if (desktopWindow) {
  $('win-controls').hidden = false
  const maxBtn = $('win-max')
  const iconMax = maxBtn.querySelector('.icon-max')
  const iconRestore = maxBtn.querySelector('.icon-restore')
  const syncWindowState = async () => {
    const maximized = await desktopWindow.isMaximized?.().catch(() => false)
    if (iconMax) iconMax.hidden = Boolean(maximized)
    if (iconRestore) iconRestore.hidden = !maximized
    const label = maximized ? 'Khôi phục' : 'Phóng to'
    maxBtn.setAttribute('aria-label', label)
    maxBtn.title = label
  }
  syncWindowState()
  window.addEventListener('resize', () => { void syncWindowState() })
  $('win-min').addEventListener('click', () => {
    suspendHiddenMedia()
    desktopWindow.minimize().catch(console.error)
  })
  maxBtn.addEventListener('click', async () => {
    await desktopWindow.toggleMaximize().catch(console.error)
    await syncWindowState()
  })
  $('win-close').addEventListener('click', () => {
    stopDevicePlayback()
    desktopWindow.close().catch(console.error)
  })
}

function openSettings(trigger) {
  const dialog = $('settings-dialog')
  if (document.querySelector('dialog[open]')) return
  settingsOpener = trigger
  const name = $('settings-director-name')
  name.defaultValue = state?.settings?.directorName || ''
  name.value = name.defaultValue
  setSettingsStatus('director-save-status', '')
  setSettingsStatus('settings-graphics-status', graphicsDraft ? 'Đang lưu…' : '')
  $('settings-targets-status').hidden = true
  dialog.showModal()
  if (state) renderSettingsModal(state)
  else renderGraphicsSettings({})
}

$('settings-open').addEventListener('click', e => openSettings(e.currentTarget))
$('settings-dialog').addEventListener('close', () => {
  if (document.activeElement === document.body) settingsOpener?.focus({ preventScroll: true })
  settingsOpener = null
})
function cycleDialogFocus(e, dialog) {
  const controls = [...dialog.querySelectorAll('button, input, select, textarea, summary, a[href], [tabindex]')]
    .filter(control => control.tabIndex >= 0 && !control.matches(':disabled')
      && control.getClientRects().length && getComputedStyle(control).visibility === 'visible')
  const first = controls[0]
  const last = controls.at(-1)
  const edge = e.shiftKey ? first : last
  if (document.activeElement === edge || !controls.includes(document.activeElement)) {
    e.preventDefault()
    const destination = e.shiftKey ? last : first
    destination?.focus()
  }
}
$('settings-dialog').querySelectorAll('[data-settings-section]').forEach(button => {
  button.addEventListener('click', () => {
    for (const item of $('settings-dialog').querySelectorAll('[data-settings-section]')) {
      const selected = item === button
      item.setAttribute('aria-pressed', String(selected))
      $(item.getAttribute('aria-controls')).hidden = !selected
    }
    $('settings-dialog').querySelector('.settings-pages').scrollTop = 0
  })
})
$('close-settings').addEventListener('click', () => $('settings-dialog').close())
$('settings-director-form').addEventListener('submit', async e => {
  e.preventDefault()
  const button = $('save-director-name')
  if (button.getAttribute('aria-disabled') === 'true') return
  const name = $('settings-director-name')
  const submitted = name.value
  const clean = submitted.trim()
  if (!clean) {
    setSettingsStatus('director-save-status', 'Tên không được để trống.', true)
    name.focus()
    return
  }
  button.setAttribute('aria-disabled', 'true')
  setSettingsStatus('director-save-status', 'Đang lưu…')
  try {
    const { settings } = await apiJson('/api/settings', { method: 'POST', body: JSON.stringify({ directorName: clean }) })
    if (name.value === submitted) name.value = settings.directorName
    name.defaultValue = settings.directorName
    if (state) state.settings = { ...state.settings, directorName: settings.directorName }
    updateDirectorDisplays(settings.directorName)
    setSettingsStatus('director-save-status', `Đã lưu tên “${settings.directorName}” trên máy.`)
    refresh(true)
  } catch (err) {
    setSettingsStatus('director-save-status', err.status ? err.message : 'Không lưu được tên. Kiểm tra kết nối và thử lại.', true)
  } finally {
    button.removeAttribute('aria-disabled')
  }
})
$('settings-graphics-form').addEventListener('change', e => {
  const patch = Object.fromEntries([...new FormData(e.currentTarget)].map(([key, value]) =>
    [key, key === 'qualityPreset' ? value : JSON.parse(value)],
  ))
  graphicsDraft = patch
  office?.setGraphics(patch)
  renderGraphicsSettings(patch)
  setSettingsStatus('settings-graphics-status', 'Đang lưu…')
  graphicsSave = graphicsSave.then(async () => {
    try {
      const { settings } = await apiJson('/api/settings', { method: 'POST', body: JSON.stringify(patch) })
      if (state) state.settings = { ...state.settings, ...patch }
      if (graphicsDraft !== patch) return
      setSettingsStatus('settings-graphics-status', 'Đã lưu cấu hình đồ họa.')
      await refresh(true)
      if (graphicsDraft === patch) {
        graphicsDraft = null
        office?.setGraphics(state?.settings ?? settings)
      }
    } catch (err) {
      if (graphicsDraft !== patch) return
      graphicsDraft = null
      office?.setGraphics(state?.settings ?? {})
      renderGraphicsSettings(state?.settings ?? {})
      setSettingsStatus('settings-graphics-status', err.status ? err.message : 'Không lưu được đồ họa. Kiểm tra kết nối và thử lại.', true)
    }
  })
})

// Target selection & inspector tabs
async function selectTarget(targetId) {
  await apiJson('/api/settings', { method: 'POST', body: JSON.stringify({ activeTargetId: targetId }) })
  await refresh(true, true)
}

$('target-select').addEventListener('change', e => selectTarget(e.target.value))

function selectPanel(name) {
  activePanel = name
  const inspectorOpen = !$('inspector').hidden
  for (const rb of document.querySelectorAll('[data-rail]')) {
    const active = rb.dataset.rail === name
    $(`panel-${rb.dataset.rail}`).hidden = !active
    rb.setAttribute('aria-pressed', String(inspectorOpen && active))
    if (active) $('inspector-title').textContent = rb.getAttribute('aria-label')
  }
  renderMonitorNotice()
  $('inspector-body').scrollTop = 0
}
for (const rb of document.querySelectorAll('[data-rail]')) {
  rb.setAttribute('aria-controls', `panel-${rb.dataset.rail}`)
  rb.setAttribute('aria-pressed', 'false')
  rb.addEventListener('click', () => {
    const targetPanel = rb.dataset.rail
    if (!$('inspector').hidden && activePanel === targetPanel) {
      showInspector(false)
    } else {
      showInspector(true, targetPanel, rb)
    }
  })
}

function showInspector(open, panel, trigger, restoreFocus = true) {
  if (open && ($('inspector').hidden || trigger)) returnFocusEl = trigger ?? document.activeElement
  if (open) office?.stopWalking()
  $('inspector').hidden = !open
  selectPanel(panel || activePanel)
  scheduleHistorySearch()
  if (open) $('inspect-close').focus()
  else if (restoreFocus) {
    const railButton = document.querySelector(`[data-rail="${activePanel}"]`)
    const focusTarget = returnFocusEl?.getClientRects().length ? returnFocusEl : railButton
    focusTarget?.focus()
  }
}

matchMedia('(max-width: 1180px)').addEventListener('change', event => {
  const inspector = $('inspector')
  if (event.matches && !inspector.hidden) {
    showInspector(false, activePanel, null, inspector.contains(document.activeElement))
  }
})

$('inspect-close').addEventListener('click', () => showInspector(false))
$('board-action').addEventListener('click', () => showInspector(true, 'git', $('board-action')))
$('interact-prompt').addEventListener('click', event => {
  office?.interact(event.shiftKey || Boolean(event.target.closest('#blind-row-hint')))
})

document.addEventListener('keydown', e => {
  if (e.defaultPrevented || e.isComposing) return
  const openDialog = document.querySelector('dialog[open]')
  if (e.key === 'Tab' && openDialog) {
    cycleDialogFocus(e, openDialog)
    return
  }
  if (e.key === 'Escape' && !$('inspector').hidden && !openDialog) {
    showInspector(false)
    return
  }
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === ',') {
    e.preventDefault()
    openSettings(document.activeElement === document.body ? $('settings-open') : document.activeElement)
    return
  }
  if (!e.ctrlKey && !e.altKey && !e.metaKey && !e.target.closest?.('input,textarea,select,[contenteditable]')) {
    if (office && !e.repeat && (!openDialog || openDialog === $('agent-chat'))
      && (e.code === 'KeyP' || (e.code === 'KeyM' && !$('office-computer').hidden))) {
      e.preventDefault()
      $(e.code === 'KeyP' ? 'office-phone' : 'office-computer').click()
      return
    }
    if (!openDialog) {
      const viewKeys = { '1': 'entrance', '2': 'agents', '3': 'director', '4': 'board', '5': 'river', '6': 'meeting' }
      if (viewKeys[e.key]) {
        document.querySelector(`[data-view="${viewKeys[e.key]}"]`)?.click()
      }
    }
  }
})

function historyKey(next) {
  const q = searchQuery.trim()
  if (!q || !next) return ''
  return new URLSearchParams({ targetId: next.activeTargetId || 'overview', q, kind: kindFilter, attribution: sourceFilter }).toString()
}

function scheduleHistorySearch(delay = 0) {
  const key = activePanel === 'activity' && !$('inspector').hidden ? historyKey(state) : ''
  if (key && historyRequest?.key === key) return
  if (historyRequest) {
    clearTimeout(historyRequest.timer)
    historyRequest.controller.abort()
    historyRequest = null
  }
  if (!key) return

  const controller = new AbortController()
  const timer = setTimeout(async () => {
    try {
      const result = await apiJson(`/api/history?${key}`, { signal: controller.signal })
      if (!controller.signal.aborted) historySearch = { key, items: result.items || [] }
    } catch (err) {
      if (!controller.signal.aborted) {
        historySearch = { key, error: err.status ? `Không tìm được nhật ký. ${err.message}` : 'Mất kết nối khi tìm nhật ký. CrewDeck đang thử lại.' }
      }
    } finally {
      if (!controller.signal.aborted) {
        historyRequest = null
        renderLogsPanel(state)
      }
    }
  }, delay)
  historyRequest = { key, controller, timer }
}

for (const btn of document.querySelectorAll('[data-filter]')) {
  btn.addEventListener('click', () => {
    kindFilter = btn.dataset.filter
    for (const o of document.querySelectorAll('[data-filter]')) o.setAttribute('aria-pressed', String(o === btn))
    if (state) renderLogsPanel(state)
    scheduleHistorySearch()
  })
}
for (const btn of document.querySelectorAll('[data-source-filter]')) {
  btn.addEventListener('click', () => {
    sourceFilter = btn.dataset.sourceFilter
    for (const o of document.querySelectorAll('[data-source-filter]')) o.setAttribute('aria-pressed', String(o === btn))
    if (state) renderLogsPanel(state)
    scheduleHistorySearch()
  })
}
$('history-search').addEventListener('input', e => {
  searchQuery = e.target.value
  if (!searchQuery.trim()) historySearch = null
  if (state) renderLogsPanel(state)
  scheduleHistorySearch(220)
})

// Camera viewpoints & Day/Night
const viewTitles = {
  entrance: ['Lối vào văn phòng mở', 'Tầng dưới · Saigon Marina IFC'],
  agents: ['Khu làm việc của trợ lý', 'Tầng dưới · 3 cụm làm việc mở'],
  director: ['Phòng giám đốc', 'Tầng trên · Thông tầng nhìn xuống khu làm việc'],
  board: ['Bảng LED điều hành', 'Trục lối đi chung · Dữ liệu theo mục tiêu'],
  lounge: ['Khu thư giãn', 'Tầng dưới · TV và góc trò chơi'],
  river: ['Cầu Ba Son & Sông Sài Gòn', 'Tầm nhìn từ Saigon Marina IFC'],
  meeting: ['Phòng họp Ba Son', 'Tầng dưới · Nhìn ra sông Sài Gòn'],
}

function selectOfficeView(view) {
  currentView = view
  office?.setView(view)
  syncBlinds()
  const [title, floor] = viewTitles[view]
  $('title').textContent = view === 'director' && state?.settings?.directorName ? `Phòng ${state.settings.directorName}` : title
  $('floor-label').textContent = floor
  $('board-action').hidden = view !== 'board'
  for (const button of document.querySelectorAll('[data-view]')) button.setAttribute('aria-pressed', String(button.dataset.view === view))
}

for (const button of document.querySelectorAll('[data-view]')) {
  button.addEventListener('click', () => selectOfficeView(button.dataset.view))
}

const meetingTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short',
})

const northBlindIds = Array.from({ length: 3 }, (_, index) => `north-${index + 1}`)
const eastBlindIds = Array.from({ length: 7 }, (_, index) => `east-${index + 1}`)
const blindPanel = $('blind-panel')
const blindTrigger = $('office-blinds')
const blindChoices = []
let blindSaveQueue = Promise.resolve()
let blindSaveRevision = 0
let blindPanelSaving = false
let blindTimer
const autoControls = new Map()

function facadeLevels(now) {
  const sun = officeSun(now)
  const daylight = !nightMode && currentView !== 'river' && sun.up > 0.05
  const levels = {}
  for (const id of eastBlindIds) levels[id] = daylight && sun.east > 0.15 ? 0.5 : 0
  for (const id of northBlindIds) levels[id] = daylight && sun.north > 0.15 ? 0.5 : 0
  return levels
}

function syncBlinds() {
  clearTimeout(blindTimer)
  const settings = state?.settings
  if (!settings) return
  const now = Date.now()
  let delay = Infinity
  const levels = { meeting: 0, ...settings.blinds }
  for (const id of eastBlindIds) levels[id] ??= 0
  for (const id of northBlindIds) levels[id] ??= 0
  if (settings.facadeBlindAuto) {
    Object.assign(levels, facadeLevels(now))
    delay = 60000 - now % 60000
  }
  if (settings.meetingBlindAuto) {
    const booking = settings.meetingBookings?.find(item => item.endAt > now)
    const busy = booking && booking.startAt <= now
    levels.meeting = busy ? 1 : 0
    if (booking) {
      const boundary = busy ? booking.endAt : booking.startAt
      delay = Math.min(delay, boundary - now, 2_147_483_647)
    }
  }
  if (Number.isFinite(delay)) blindTimer = setTimeout(syncBlinds, delay)
  office?.setBlinds(levels)
  renderBlindControls(levels)
}

function renderBlindControls(levels) {
  if (blindPanel.hidden) return
  for (const [key, input] of autoControls) {
    input.checked = Boolean(state?.settings?.[key])
    input.disabled = blindPanelSaving
  }
  for (const { button, ids, level } of blindChoices) {
    button.setAttribute('aria-pressed', String(ids.every(id => (levels[id] ?? 0) === level)))
    button.setAttribute('aria-disabled', String(blindPanelSaving))
  }
}

function saveBlindLevels(patch, auto = {}) {
  const next = blindSaveQueue.then(async () => {
    const manualFacade = Object.keys(patch).some(id => id !== 'meeting')
    const body = { ...auto }
    if (Object.keys(patch).length) {
      body.blinds = manualFacade && state?.settings?.facadeBlindAuto ? { ...facadeLevels(Date.now()), ...patch } : patch
    }
    const { settings } = await apiJson('/api/settings', { method: 'POST', body: JSON.stringify(body) })
    if (Object.entries(auto).some(([key, value]) => settings[key] !== value)
      || Object.entries(patch).some(([id, level]) => settings.blinds?.[id] !== level)) {
      throw new Error('Vị trí rèm chưa được lưu.')
    }
    blindSaveRevision += 1
    if (state?.settings) {
      state.settings.blinds = settings.blinds
      state.settings.meetingBlindAuto = settings.meetingBlindAuto
      state.settings.facadeBlindAuto = settings.facadeBlindAuto
    }
    syncBlinds()
  })
  blindSaveQueue = next.catch(() => {})
  return next
}

async function savePanelChoice(patch, auto) {
  if (blindPanelSaving) return
  blindPanelSaving = true
  const status = $('blind-panel-status')
  status.hidden = false
  status.textContent = 'Đang lưu…'
  syncBlinds()
  try {
    await saveBlindLevels(patch, auto)
    status.textContent = 'Đã lưu cài đặt rèm.'
  } catch (error) {
    status.textContent = error.message
  } finally {
    blindPanelSaving = false
    syncBlinds()
  }
}

function blindControlRow(label, ids, key, sectionLabel) {
  const row = el('div', '', 'blind-row')
  const controls = el('div', '', 'blind-choices')
  controls.setAttribute('role', 'group')
  controls.setAttribute('aria-label', sectionLabel ? `${sectionLabel} · ${label}` : label)
  for (const [level, title] of [[0, 'Mở'], [0.5, 'Hạ nửa'], [1, 'Đóng']]) {
    const button = el('button', title, 'secondary small-btn')
    button.type = 'button'
    button.dataset.blindScope = key
    button.dataset.blindLevel = level
    button.addEventListener('click', () => {
      if (button.getAttribute('aria-pressed') === 'true') return
      void savePanelChoice(Object.fromEntries(ids.map(id => [id, level])))
    })
    blindChoices.push({ button, ids, level })
    controls.append(button)
  }
  row.append(el('span', label), controls)
  return row
}

const blindPanelBody = $('blind-panel-body')
function appendBlindMode(key, id, title) {
  const input = el('input')
  input.type = 'checkbox'
  input.id = id
  autoControls.set(key, input)
  const label = el('label', '', 'blind-auto')
  label.append(input, title)
  blindPanelBody.append(label)
  input.addEventListener('change', () => savePanelChoice({}, { [key]: input.checked }))
}
blindPanelBody.append(blindControlRow('Toàn bộ kính ngoài', [...northBlindIds, ...eastBlindIds], 'facade'))
appendBlindMode('facadeBlindAuto', 'facade-blind-auto', 'Tự hạ rèm theo nắng')
for (const [label, ids, key] of [['Dãy kính hướng sông', eastBlindIds, 'east'], ['Dãy kính phía bắc', northBlindIds, 'north']]) {
  const section = el('details')
  section.append(el('summary', label), blindControlRow('Cả dãy', ids, key, label))
  for (const [index, id] of ids.entries()) section.append(blindControlRow(`Ô kính ${index + 1}`, [id], id, label))
  blindPanelBody.append(section)
}
blindPanelBody.append(blindControlRow('Phòng họp Ba Son', ['meeting'], 'meeting'))
appendBlindMode('meetingBlindAuto', 'meeting-blind-auto', 'Tự đóng khi họp, mở khi hết lịch')

function showBlindPanel(open) {
  blindPanel.hidden = !open
  blindTrigger.setAttribute('aria-expanded', String(open))
  if (open) {
    $('blind-panel-status').hidden = !blindPanelSaving
    syncBlinds()
    $('blind-panel-close').focus()
  } else blindTrigger.focus()
}

blindTrigger.addEventListener('click', () => showBlindPanel(blindPanel.hidden))
$('blind-panel-close').addEventListener('click', () => showBlindPanel(false))
blindPanel.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return
  event.preventDefault()
  showBlindPanel(false)
})

const meetingBookingDialog = $('meeting-booking')
const meetingBookingForm = $('meeting-booking-form')
let meetingBookingsKey
let meetingRevision = 0
let savingMeeting = false

function renderMeetingBookings() {
  if (!meetingBookingDialog.open) return
  const bookings = state?.settings?.meetingBookings?.filter(booking => booking.endAt > Date.now()) ?? []
  const key = JSON.stringify([bookings, savingMeeting])
  if (key === meetingBookingsKey) return
  meetingBookingsKey = key
  const rows = bookings.map(booking => {
    const content = el('div')
    content.append(el('strong', booking.title), el('p', `${meetingTime.format(booking.startAt)} – ${meetingTime.format(booking.endAt)}`))
    const button = el('button', 'Hủy lịch', 'secondary small-btn')
    button.type = 'button'
    button.disabled = savingMeeting
    button.setAttribute('aria-label', `Hủy lịch ${booking.title}`)
    button.addEventListener('click', () => saveMeeting(`/api/meeting-bookings/${booking.id}`, { method: 'DELETE' }, 'Đã hủy lịch.'))
    const row = el('li')
    row.append(content, button)
    return row
  })
  $('meeting-booking-list').replaceChildren(...(rows.length ? rows : [el('li', 'Chưa có lịch sắp tới.')]))
}

function openMeetingBooking() {
  if (document.querySelector('dialog[open]')) return
  office?.stopWalking()
  const minute = 60_000
  const firstSlot = Math.ceil((Date.now() + minute) / (15 * minute)) * 15 * minute
  const timeInput = ms => new Date(ms + 7 * 60 * minute).toISOString().slice(0, 16)
  meetingBookingForm.reset()
  $('meeting-booking-start').value = timeInput(firstSlot)
  $('meeting-booking-end').value = timeInput(firstSlot + 30 * minute)
  $('meeting-booking-message').textContent = ''
  meetingBookingsKey = null
  meetingBookingDialog.showModal()
  renderMeetingBookings()
}

async function saveMeeting(path, options, success) {
  if (savingMeeting) return
  savingMeeting = true
  const submit = meetingBookingForm.querySelector('[type="submit"]')
  submit.disabled = true
  $('meeting-booking-message').textContent = 'Đang lưu lịch…'
  renderMeetingBookings()
  try {
    const { bookings } = await apiJson(path, options)
    meetingRevision += 1
    if (state?.settings) state.settings.meetingBookings = bookings
    office?.setMeetingBookings(bookings)
    syncBlinds()
    $('meeting-booking-message').textContent = success
    if (options.method === 'POST') $('meeting-booking-name').value = ''
  } catch (error) {
    $('meeting-booking-message').textContent = error.message
  } finally {
    savingMeeting = false
    submit.disabled = false
    renderMeetingBookings()
  }
}

meetingBookingForm.addEventListener('submit', event => {
  event.preventDefault()
  const parse = id => Date.parse(`${$(id).value}+07:00`)
  void saveMeeting('/api/meeting-bookings', {
    method: 'POST', body: JSON.stringify({
      title: $('meeting-booking-name').value, startAt: parse('meeting-booking-start'), endAt: parse('meeting-booking-end'),
    }),
  }, 'Đã đặt phòng.')
})

function applyNightMode(nextNight, persist = true) {
  nightMode = Boolean(nextNight)
  office?.setNight(nightMode)
  syncBlinds()
  $('daylight-toggle').setAttribute('aria-pressed', String(nightMode))
  $('daylight-label').textContent = nightMode ? 'Ban ngày' : 'Ban đêm'
  $('daylight-icon').setAttribute(
    'd',
    nightMode
      ? 'M12 3v2m0 14v2M3 12h2m14 0h2M6 6l1.4 1.4m9.2 9.2L18 18M6 18l1.4-1.4m9.2-9.2L18 6M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z'
      : 'M20 15.2A8.5 8.5 0 0 1 8.8 4 8.5 8.5 0 1 0 20 15.2Z',
  )
  if (persist) {
    apiJson('/api/settings', { method: 'POST', body: JSON.stringify({ nightMode }) }).catch(() => {})
  }
}

$('daylight-toggle').addEventListener('click', () => applyNightMode(!nightMode, true))
$('refresh').addEventListener('click', () => refresh(true, true))

async function refresh(force = false, showLoading = false) {
  if (!force && (pendingFetch || document.hidden)) return
  liveRefreshQueued = false
  lastRefreshStartedAt = Date.now()
  const generation = ++refreshGeneration
  const blindRevision = blindSaveRevision
  const bookingRevision = meetingRevision
  pendingFetch = true
  if (showLoading && monitorStatus.phase === 'ready') monitorStatus = { phase: 'loading' }
  $('inspector-body').setAttribute('aria-busy', String(monitorStatus.phase === 'loading'))
  renderMonitorNotice()
  $('refresh').disabled = true
  try {
    const data = await apiJson(`/api/state?force=${force ? '1' : '0'}`)
    if (generation !== refreshGeneration) return
    if (bookingRevision !== meetingRevision && state?.settings && data.settings) {
      data.settings.meetingBookings = state.settings.meetingBookings
    }
    if (blindRevision !== blindSaveRevision && state?.settings && data.settings) {
      data.settings.blinds = state.settings.blinds
      data.settings.meetingBlindAuto = state.settings.meetingBlindAuto
      data.settings.facadeBlindAuto = state.settings.facadeBlindAuto
    }
    monitorStatus = { phase: 'ready' }
    render(data)
    renderMonitorNotice()
    if (diffRequest?.retryOnReconnect && $('diff').open) {
      openDiffModal(diffRequest.file, diffRequest.origin.node)
    }
  } catch (err) {
    if (generation !== refreshGeneration) return
    $('lamp').classList.remove('live')
    $('lamp').classList.add('err')
    monitorStatus = { phase: err.status ? 'error' : 'offline', reason: err.message }
    const connectionError = err.status ? 'Không đọc được dữ liệu' : 'Mất kết nối'
    $('updated').textContent = connectionError
    if (state) renderAgentCards(state, connectionError)
    office?.update({
      board: { ...state?.board, connectionLabel: connectionError },
      sceneAgents: state?.sceneAgents.map(agent => ({ ...agent, status: 'no_signal', statusText: connectionError })),
    })
    renderMonitorNotice()
  } finally {
    if (generation === refreshGeneration) {
      $('inspector-body').setAttribute('aria-busy', 'false')
      $('refresh').disabled = false
      pendingFetch = false
      if (liveRefreshQueued) queueLiveRefresh()
    }
  }
}

function queueLiveRefresh() {
  liveRefreshQueued = true
  if (pendingFetch || document.hidden || liveRefreshTimer) return
  const delay = Math.max(0, 650 - (Date.now() - lastRefreshStartedAt))
  liveRefreshTimer = setTimeout(() => {
    liveRefreshTimer = null
    if (liveRefreshQueued) refresh()
  }, delay)
}

refresh()
if (typeof EventSource !== 'undefined') {
  const events = new EventSource('/api/live')
  events.addEventListener('open', () => {
    liveStreamOpen = true
    renderFileWatchStatus(state)
    queueLiveRefresh()
  })
  events.addEventListener('changed', queueLiveRefresh)
  events.addEventListener('error', () => {
    liveStreamOpen = false
    renderFileWatchStatus(state)
  })
}
setInterval(() => {
  if (Date.now() - lastRefreshStartedAt >= (liveStreamOpen ? 12000 : 3500)) refresh()
}, 1000)
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh() })

function setSceneProgress(message, percent) {
  $('scene-status').textContent = message
  $('scene-progress-bar').value = percent
  $('scene-progress-value').textContent = `${percent}%`
}

async function loadOffice() {
  $('scene-retry').hidden = true
  $('scene-progress').hidden = false
  setSceneProgress('Đang mở không gian 3D…', 0)
  try {
    const { mountOffice } = await import('./office.js')
    office = await mountOffice($('office'), {
      graphicsSettings: graphicsDraft ?? state?.settings,
      onLoadStage: setSceneProgress,
      onBoardClick: () => showInspector(true, 'git', document.querySelector('[data-rail="git"]')),
      onTvClick: openLoungeTv,
      onMeetingBooking: openMeetingBooking,
      onBlindChange: saveBlindLevels,
      onTvScreenTransform: showTvScreenFrame,
      onGraphicsQuality: quality => {
        tvLowGraphics = quality === 'performance'
        tvVideo.controls = !tvLowGraphics
        if (tvLowGraphics) {
          suspendTv()
          if ($('tv-dialog').open) tvStatus(tvLowMessage)
        } else if ($('tv-status').textContent === tvLowMessage) {
          tvStatus(tvVideo.hidden ? tvStandbyMessage : 'Video đã sẵn sàng phát.')
        }
      },
      onAgentClick: async agentId => {
        if (state?.targets?.some(t => t.id === agentId)) {
          await selectTarget(agentId)
        }
        showInspector(true, 'agents', document.querySelector('[data-rail="agents"]'))
      },
      onPromptChange: prompt => {
        if (!prompt) {
          $('interact-prompt').hidden = true
          return
        }
        $('interact-label').textContent = prompt.label
        $('blind-row-hint').hidden = !prompt.hasBlindRow
        $('interact-prompt').hidden = false
      },
      onDeskReach: reachable => {
        $('office-computer').hidden = !reachable
        if ($('agent-chat').open) syncChatDeviceChrome()
      },
      onNotice: msg => {
        $('floor-label').textContent = msg
      },
      directorTag: $('director-tag'),
      agentPinsContainer: $('agent-pins'),
      movePad: $('move-pad'),
    })
    if (!$('tv-dialog').open && tvPlayback.current instanceof HTMLIFrameElement) office.trackTvScreen(true)
    setSceneProgress('Văn phòng đã sẵn sàng', 100)
    requestAnimationFrame(() => { $('scene-message').hidden = true })
    $('views').hidden = false
    $('move-pad').hidden = false
    $('director-tag').hidden = false
    $('daylight-toggle').disabled = false
    blindTrigger.disabled = false
    if (state) {
      updateDirectorDisplays(state.settings?.directorName)
      office.setGraphics(graphicsDraft ?? state.settings ?? {})
      if (state.settings?.nightMode) applyNightMode(true, false)
      office.update(state)
      syncBlinds()
    }
  } catch (err) {
    console.error(err)
    $('scene-status').textContent = 'Không mở được cảnh 3D. Bạn vẫn có thể mở Bảng theo dõi hoặc thử tải lại cảnh.'
    $('scene-progress').hidden = true
    $('scene-retry').hidden = false
  }
}

$('scene-retry').addEventListener('click', loadOffice)
loadOffice()
