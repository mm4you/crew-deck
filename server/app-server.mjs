import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getProvider, getProviderCatalog } from './connectors/index.mjs'
import { matchPathToRepos } from './connectors/common.mjs'
import { isPrivatePath, normalizeRepoPath, readRepoDiff, readRepoState, validateGitRepo } from './git-service.mjs'
import { createStore, resolveDataDir } from './store.mjs'
import { createLiveWatch } from './live-watch.mjs'
import { createAgentChat } from './agent-chat.mjs'
import { graphicsOptions, qualityLabels } from '../graphics-settings.mjs'
import { musicFrameOrigins } from '../device-media.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(here, '..')

const IMPORT_MAP = '{"imports":{"three":"/three.module.min.js","three/addons/":"/addons/"}}'
const IMPORT_MAP_HASH = createHash('sha256').update(IMPORT_MAP).digest('base64')

function agentRepoPath(repoPath, cwd, reportedPath) {
  if (!repoPath || !reportedPath || (!isAbsolute(reportedPath) && !cwd)) return null
  const fullPath = resolve(cwd || repoPath, reportedPath)
  if (!normalizeRepoPath(fullPath).startsWith(normalizeRepoPath(repoPath) + '/')) return null
  return relative(repoPath, fullPath).replace(/\\/g, '/')
}

function eventDiff(event, target, repos) {
  const local = event.attribution === 'git' || event.attribution === 'filesystem'
  if (!local && event.title !== 'Sửa tệp') return null
  const repoId = local ? target.id : target.resolvedBoundRepoId
  const repo = repos.get(repoId)
  if (!repo || repo.paused || !repo.live?.ok) return null
  const path = local ? event.filePath : agentRepoPath(repo.config.repoPath, target.live?.cwd, event.filePath)
  if (!path) return null
  const file = (repo.live.files || []).find(item => item.path.toLowerCase() === path.toLowerCase())
  if (!file || file.protected) return null
  if (event.attribution === 'filesystem') return file.at && file.at === event.detail ? file : null
  if (file.attribution !== event.attribution) return null
  if (event.attribution === 'agent' && (
    file.attributedAgent?.targetId !== target.id || !(Math.abs(Date.parse(event.at) - Date.parse(file.at)) <= 60_000)
  )) return null
  return file
}

function scopedTargets(targets, targetId) {
  const selected = targetId === 'overview' ? null : targets.find(target => target.id === targetId)
  const repos = targets.filter(target => target.kind === 'repo')
  const agents = targets.filter(target => target.kind === 'agent' || target.kind === 'session')
  if (!selected) return { repos, agents }
  if (selected.kind === 'repo') {
    return { repos: [selected], agents: agents.filter(agent => agent.resolvedBoundRepoId === selected.id) }
  }
  return { repos: repos.filter(repo => repo.id === selected.resolvedBoundRepoId), agents: [selected] }
}

const STATIC_ASSETS = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/favicon.svg', ['assets/favicon.svg', 'image/svg+xml']],
  ['/favicon.ico', ['assets/crewdeck.ico', 'image/vnd.microsoft.icon']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/graphics-settings.mjs', ['graphics-settings.mjs', 'text/javascript; charset=utf-8']],
  ['/office-sun.mjs', ['office-sun.mjs', 'text/javascript; charset=utf-8']],
  ['/device-media.mjs', ['device-media.mjs', 'text/javascript; charset=utf-8']],
  ['/agent-appearance.mjs', ['agent-appearance.mjs', 'text/javascript; charset=utf-8']],
  ['/office.js', ['office.js', 'text/javascript; charset=utf-8']],
  ['/office-layout.js', ['office-layout.js', 'text/javascript; charset=utf-8']],
  ['/office-characters.js', ['office-characters.js', 'text/javascript; charset=utf-8']],
  ['/saigon.js', ['saigon.js', 'text/javascript; charset=utf-8']],
  ['/three.module.min.js', ['node_modules/three/build/three.module.min.js', 'text/javascript; charset=utf-8']],
  ['/three.core.min.js', ['node_modules/three/build/three.core.min.js', 'text/javascript; charset=utf-8']],
])

for (const file of [
  'loaders/GLTFLoader.js',
  'utils/BufferGeometryUtils.js',
  'utils/SkeletonUtils.js',
  'geometries/RoundedBoxGeometry.js',
  'environments/RoomEnvironment.js',
  'objects/Water.js',
  'lights/RectAreaLightUniformsLib.js',
  'lights/RectAreaLightTexturesLib.js',
]) {
  STATIC_ASSETS.set(`/addons/${file}`, [`node_modules/three/examples/jsm/${file}`, 'text/javascript; charset=utf-8'])
}

for (const [file, mime] of [
  ['agent-office.glb', 'model/gltf-binary'],
  ['executive-office.glb', 'model/gltf-binary'],
  ['oak.jpg', 'image/jpeg'],
  ['floor.jpg', 'image/jpeg'],
  ['floor-normal.jpg', 'image/jpeg'],
  ['ficus.glb', 'model/gltf-binary'],
  ['avatars.json', 'application/json; charset=utf-8'],
  ['Xbot.glb', 'model/gltf-binary'],
  ['manrope.woff2', 'font/woff2'],
]) {
  STATIC_ASSETS.set(`/assets/${file}`, [`assets/${file}`, mime])
}

const avatarCatalog = JSON.parse(await readFile(join(rootDir, 'assets', 'avatars.json'), 'utf8'))
for (const { file } of avatarCatalog.profiles) {
  if (typeof file === 'string' && /^[a-z0-9][a-z0-9-]*\.glb$/i.test(file)) {
    STATIC_ASSETS.set(`/assets/${file}`, [`assets/${file}`, 'model/gltf-binary'])
  }
}

async function readJsonBody(request, maxBytes = 64_000) {
  let body = ''
  for await (const chunk of request) {
    body += chunk
    if (body.length > maxBytes) throw Object.assign(new Error('Payload too large'), { status: 413 })
  }
  try {
    return body ? JSON.parse(body) : {}
  } catch {
    throw Object.assign(new Error('Invalid JSON'), { status: 400 })
  }
}

function send(response, status, mime, body) {
  response.writeHead(status, {
    'Content-Type': mime,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      `default-src 'none'; script-src 'self' 'sha256-${IMPORT_MAP_HASH}'; style-src 'self'; font-src 'self'; img-src 'self' blob: data:; media-src 'self' blob: https:; frame-src ${musicFrameOrigins.join(' ')}; connect-src 'self' blob: ipc: http://ipc.localhost; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`,
  })
  response.end(body)
}

async function readChecklist() {
  const md = await readFile(join(rootDir, 'CHECKLIST.md'), 'utf8').catch(() => '')
  return [...md.matchAll(/^- \[([ x])\] ([^\r\n]+)/gm)].map(([, check, label]) => ({
    done: check === 'x',
    label: label.trim(),
  }))
}

async function readCustomSignals() {
  const file = join(rootDir, 'agent-signals.json')
  const info = await lstat(file).catch(() => null)
  if (!info?.isFile() || info.size > 32_000) return []
  const raw = await readFile(file, 'utf8').catch(() => '')
  try {
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
    return Array.isArray(parsed?.agents) ? parsed.agents : []
  } catch {
    return []
  }
}

export async function createCrewDeckServer({
  port = Number(process.env.ANTI_MONITOR_PORT ?? 5186),
  dataDir = resolveDataDir(),
  pickFolderHandler = null,
  chatService = createAgentChat(),
} = {}) {
  await mkdir(dataDir, { recursive: true })
  const store = createStore(dataDir)
  const chat = chatService
  const providersCatalog = getProviderCatalog()

  let liveCache = null
  let liveRevision = 0
  let refreshingPromise = null
  const liveClients = new Set()
  const liveWatch = createLiveWatch(events => {
    if (events.length) {
      try {
        const activeRepos = new Set(store.listTargets().filter(target => target.kind === 'repo' && !target.paused).map(target => target.id))
        store.recordHistory(events.filter(event => activeRepos.has(event.targetId)))
      } catch {}
    }
    liveRevision++
    liveCache = null
    for (const client of liveClients) {
      if (!client.writableNeedDrain) client.write('event: changed\ndata: {}\n\n')
    }
  }, dataDir)

  async function computeLiveTargets(force = false) {
    if (!force && liveCache && Date.now() - liveCache.ts < 2400) {
      return liveCache.data
    }
    refreshingPromise ??= (async () => {
      const revision = liveRevision
      const targets = store.listTargets()
      liveWatch.sync(targets)
      const repoTargets = targets.filter(t => t.kind === 'repo')

      const repoStates = new Map()
      await Promise.all(
        repoTargets.map(async t => {
          if (t.paused) {
            repoStates.set(t.id, { ok: true, paused: true, path: t.config?.repoPath || '', name: t.name, branch: 'Đang tạm dừng', files: [], commits: [], head: null, latestFile: null })
            return
          }
          const state = await readRepoState(t.config?.repoPath || '')
          repoStates.set(t.id, state)
        }),
      )

      const agentTargets = targets.filter(t => t.kind === 'agent' || t.kind === 'session')
      const agentStates = new Map()
      const historyBatch = []

      await Promise.all(
        agentTargets.map(async t => {
          if (t.paused) {
            agentStates.set(t.id, {
              ok: true,
              paused: true,
              provider: t.provider,
              name: t.name,
              model: null,
              status: 'paused',
              statusText: 'Đang tạm dừng theo dõi',
              lastEventAt: null,
              cwd: null,
              sessionId: t.config?.sessionId || null,
              events: [],
              editedFiles: [],
            })
            return
          }
          const provider = getProvider(t.provider)
          if (!provider) {
            agentStates.set(t.id, {
              ok: false,
              provider: t.provider,
              name: t.name,
              status: 'no_signal',
              statusText: 'Nguồn không hỗ trợ',
              events: [],
              editedFiles: [],
              error: `Không tìm thấy bộ đọc dữ liệu cho ${t.provider}`,
            })
            return
          }
          const state = await provider.readState(t.config || {}, t.kind === 'session' ? t.config?.sessionId : null)
          agentStates.set(t.id, state)

          if (state.events?.length) {
            for (const ev of state.events.slice(0, 35)) {
              historyBatch.push({
                id: `${t.id}:${ev.id}`,
                targetId: t.id,
                provider: t.provider,
                sessionId: ev.sessionId || state.sessionId,
                model: ev.model || state.model,
                kind: ev.kind,
                title: ev.title,
                detail: ev.detail,
                filePath: ev.filePath,
                attribution: 'agent',
                at: ev.at,
              })
            }
          }
        }),
      )

      // Record recent Git changes into history cleanly (deduped by repo+path+mtime)
      for (const r of repoTargets) {
        if (r.paused) continue
        const rs = repoStates.get(r.id)
        if (!rs?.ok) continue
        for (const f of (rs.files || []).slice(0, 15)) {
          if (f.protected) continue
          historyBatch.push({
            id: `git:${r.id}:${f.path}:${f.at || f.status}`,
            targetId: r.id,
            provider: 'git',
            sessionId: null,
            model: null,
            kind: 'files',
            title: `Git phát hiện (${f.status})`,
            detail: f.path,
            filePath: f.path,
            attribution: 'git',
            at: f.at || new Date().toISOString(),
          })
        }
      }

      if (historyBatch.length) {
        try {
          store.recordHistory(historyBatch)
        } catch {}
      }

      // Resolve repo bindings + file attribution honestly
      const enrichedTargets = targets.map(t => {
        if (t.kind === 'repo') {
          const rs = repoStates.get(t.id) || { ok: false, files: [], commits: [] }
          return {
            ...t,
            live: rs,
          }
        }

        const as = agentStates.get(t.id) || { ok: false, status: 'no_signal', statusText: 'Chưa có tín hiệu', events: [], editedFiles: [] }
        let boundRepo = null
        let bindingMode = 'none'
        if (t.boundRepoId) {
          boundRepo = repoTargets.find(r => r.id === t.boundRepoId) || null
          if (boundRepo) bindingMode = 'manual'
        } else if (as.cwd) {
          const match = matchPathToRepos(as.cwd, repoTargets)
          if (match) {
            boundRepo = match.repo
            bindingMode = 'auto'
          }
        }

        return {
          ...t,
          resolvedBoundRepoId: boundRepo?.id || null,
          resolvedBoundRepoName: boundRepo?.name || null,
          bindingMode,
          live: as,
        }
      })

      // Compute file-level attribution per repo from active agent/session targets bound to that repo
      for (const rt of enrichedTargets) {
        if (rt.kind !== 'repo' || !rt.live?.ok) continue
        const repoPath = rt.config?.repoPath
        const boundAgents = enrichedTargets.filter(
          a => (a.kind === 'agent' || a.kind === 'session') && !a.paused && a.resolvedBoundRepoId === rt.id,
        )

        const attributedMap = new Map()
        for (const ag of boundAgents) {
          for (const ef of ag.live.editedFiles || []) {
            if (!Number.isFinite(Date.parse(ef.at))) continue
            const path = agentRepoPath(repoPath, ag.live.cwd, ef.path)
            if (!path) continue
            const key = path.toLowerCase()
            const candidates = attributedMap.get(key) || []
            candidates.push({
              targetId: ag.id,
              name: ag.name,
              provider: ag.provider,
              model: ag.live.model || null,
              at: ef.at,
            })
            attributedMap.set(key, candidates)
          }
        }

        rt.live.files = (rt.live.files || []).map(f => {
          const mtime = Date.parse(f.at)
          const matches = (attributedMap.get(f.path.toLowerCase()) || [])
            .filter(report => Math.abs(Date.parse(report.at) - mtime) <= 60_000)
            .sort((a, b) => b.at.localeCompare(a.at))
          const match = matches.length && matches.every(report => report.targetId === matches[0].targetId) ? matches[0] : null
          return {
            ...f,
            repoId: rt.id,
            repoName: rt.name,
            branch: rt.live.branch,
            attribution: match ? 'agent' : 'git',
            attributedAgent: match || null,
          }
        })
      }

      const customSignals = await readCustomSignals()
      const checklist = await readChecklist()

      const data = {
        at: new Date().toISOString(),
        targets: enrichedTargets,
        customSignals,
        checklist,
      }
      if (revision === liveRevision) liveCache = { ts: Date.now(), data }
      return data
    })().finally(() => {
      refreshingPromise = null
    })
    return refreshingPromise
  }

  function buildViewState(snapshot, requestedTargetId) {
    const settings = store.getSettings()
    const allTargets = snapshot.targets
    const activeTargetId =
      requestedTargetId && (requestedTargetId === 'overview' || allTargets.some(t => t.id === requestedTargetId))
        ? requestedTargetId
        : settings.activeTargetId && (settings.activeTargetId === 'overview' || allTargets.some(t => t.id === settings.activeTargetId))
          ? settings.activeTargetId
          : 'overview'

    const selectedTarget = activeTargetId === 'overview' ? null : allTargets.find(t => t.id === activeTargetId) || null

    const { repos: scopedRepos, agents: scopedAgents } = scopedTargets(allTargets, activeTargetId)

    const activeRepos = scopedRepos.filter(r => !r.paused && r.live?.ok)
    const failedRepoCount = scopedRepos.filter(r => !r.paused && !r.live?.ok).length
    const pausedRepoCount = scopedRepos.filter(r => r.paused).length
    const files = activeRepos.flatMap(r => r.live.files || [])
    files.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))

    const commits = activeRepos
      .flatMap(r => (r.live.commits || []).map(c => ({ ...c, repoId: r.id, repoName: r.name })))
      .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
      .slice(0, 20)

    const primaryRepo = activeRepos[0] || null
    const reposById = new Map(activeRepos.map(repo => [repo.id, repo]))

    // Combine agent events + git detection events for the log feed
    const agentEvents = scopedAgents
      .filter(a => !a.paused)
      .flatMap(a =>
        (a.live.events || []).map(ev => ({
          ...ev,
          targetId: a.id,
          targetName: a.name,
          attribution: 'agent',
          diffFile: eventDiff(ev, a, reposById),
        })),
      )

    const gitEvents = files
      .filter(f => !f.protected && f.attribution === 'git')
      .slice(0, 20)
      .map(f => ({
        id: `git-ev:${f.repoId}:${f.path}`,
        targetId: f.repoId,
        targetName: f.repoName,
        provider: 'git',
        model: null,
        kind: 'files',
        title: `Git phát hiện thay đổi (${f.status})`,
        detail: f.path,
        filePath: f.path,
        repoId: f.repoId,
        diffFile: f,
        attribution: 'git',
        at: f.at || snapshot.at,
      }))

    const reposByTarget = new Map(scopedRepos.map(repo => [repo.id, repo]))
    const fileEvents = store.queryHistory({ targetIds: [...reposByTarget.keys()], attribution: 'filesystem', limit: 60 }).map(event => {
      const repo = reposByTarget.get(event.targetId)
      return { ...event, targetName: repo.name, diffFile: eventDiff(event, repo, reposById) }
    })
    const events = [...agentEvents, ...gitEvents, ...fileEvents]
      .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
      .slice(0, 120)

    // Scene agents reflect ALL unpaused configured agent/session targets (plus customSignals if any)
    const sceneAgents = allTargets
      .filter(t => (t.kind === 'agent' || t.kind === 'session') && !t.paused)
      .map(t => ({
        id: t.id,
        provider: t.provider,
        name: t.name,
        model: t.live?.model || null,
        status: t.live?.status || 'no_signal',
        statusText: t.live?.statusText || 'Chưa có tín hiệu',
        lastEventAt: t.live?.lastEventAt || null,
        repoName: t.resolvedBoundRepoName || 'Chưa gắn kho mã',
        sessionId: t.live?.sessionId || t.config?.sessionId || null,
        error: t.live?.error || null,
        selected: selectedTarget ? t.id === selectedTarget.id : false,
      }))

    const seenSessions = new Map()
    for (let i = 0; i < sceneAgents.length; i++) {
      const agent = sceneAgents[i]
      if (!agent.sessionId) continue
      const key = `${agent.provider}:${agent.sessionId}`
      const previous = seenSessions.get(key)
      if (previous === undefined) {
        seenSessions.set(key, i)
      } else {
        if (agent.selected) sceneAgents[previous] = agent
        sceneAgents.splice(i--, 1)
      }
    }

    for (const extra of snapshot.customSignals || []) {
      if (!extra?.id || !extra?.name || sceneAgents.some(a => a.id === extra.id)) continue
      const validAt = typeof extra.at === 'string' && Number.isFinite(Date.parse(extra.at)) ? extra.at : null
      sceneAgents.push({
        id: extra.id,
        provider: 'custom',
        name: String(extra.name).slice(0, 45),
        model: extra.model || null,
        status: extra.status || (validAt ? 'last_seen' : 'no_signal'),
        statusText: validAt ? 'Hoạt động gần nhất' : 'Chưa có tín hiệu',
        lastEventAt: validAt,
        repoName: extra.repoName || 'Chưa gắn kho mã',
        sessionId: null,
        error: null,
        selected: false,
      })
    }

    // LED Board summary filtered by active target
    const latestFile = files[0] || null
    const latestCommit = commits[0] || null
    const gitStatus = failedRepoCount ? 'Chưa đọc được Git' : pausedRepoCount ? 'Đang tạm dừng' : 'Chưa gắn kho mã'
    const board = {
      scopeTitle: selectedTarget ? selectedTarget.name : 'Tổng quan mục tiêu',
      scopeKind: selectedTarget ? selectedTarget.kind : 'overview',
      gitReadState: failedRepoCount ? 'error' : activeRepos.length ? 'ready' : pausedRepoCount ? 'paused' : 'empty',
      branch: primaryRepo?.live?.branch || (scopedRepos.length ? '—' : 'Chưa gắn kho mã'),
      fileText: latestFile?.path || (failedRepoCount ? gitStatus : activeRepos.length ? 'Không có thay đổi' : gitStatus),
      fileAttribution: latestFile?.attribution || '',
      fileSource: latestFile
        ? latestFile.attribution === 'agent'
          ? `Trợ lý báo: ${latestFile.attributedAgent.name}`
          : 'Git phát hiện · chưa xác định agent'
        : '',
      commitText: latestCommit ? `${latestCommit.hash} · ${latestCommit.title}` : failedRepoCount || !activeRepos.length ? '—' : 'Chưa có bản ghi Git',
      countText: activeRepos.length
        ? `${files.length} tệp thay đổi · ${activeRepos.length}/${scopedRepos.length} kho mã đã đọc`
        : selectedTarget?.kind === 'agent' || selectedTarget?.kind === 'session'
          ? `${selectedTarget.live?.statusText || 'Chưa có tín hiệu'}`
          : scopedRepos.length ? '' : 'Chưa thêm mục tiêu theo dõi',
    }

    return {
      at: snapshot.at,
      storageEngine: store.engine,
      dbPath: store.dbPath,
      settings,
      providers: providersCatalog,
      activeTargetId,
      targets: allTargets,
      filtered: {
        repos: scopedRepos,
        agents: scopedAgents,
        files,
        commits,
        events,
      },
      sceneAgents,
      board,
      watchedRepoIds: liveWatch.watchedRepoIds(),
      checklist: snapshot.checklist,
    }
  }

  async function handleRequest(request, response) {
    const hostHeader = request.headers.host || ''
    if (!/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(hostHeader)) {
      return send(response, 403, 'application/json; charset=utf-8', '{}')
    }
    const origin = request.headers.origin
    if (['POST', 'PATCH', 'DELETE'].includes(request.method || '')) {
      if (origin && origin !== `http://${hostHeader}`) {
        return send(response, 403, 'application/json; charset=utf-8', '{}')
      }
    }
    const url = new URL(request.url, `http://${hostHeader}`)
    const pathname = url.pathname

    if (pathname.startsWith('/api/chat/') && request.method === 'POST' && !origin) {
      return send(response, 403, 'application/json; charset=utf-8', JSON.stringify({ error: 'Mở bảng Trò chuyện trong CrewDeck để gửi yêu cầu.' }))
    }
    if (pathname === '/api/chat/providers' && request.method === 'GET') {
      return send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ providers: await chat.capabilities() }))
    }
    if (pathname === '/api/chat/open' && request.method === 'POST') {
      const body = await readJsonBody(request)
      const mode = body.mode === 'observed' ? 'observed' : 'managed'
      const { targets } = await computeLiveTargets(mode === 'observed')
      const repo = targets.find(target => target.id === body.repoId && target.kind === 'repo' && !target.paused)
      const agent = body.agentId ? targets.find(target => target.id === body.agentId && (target.kind === 'agent' || target.kind === 'session')
        && target.provider === body.provider && target.resolvedBoundRepoId === body.repoId && !target.paused) : null
      const requestedSessionId = typeof body.observedSessionId === 'string' ? body.observedSessionId.trim() : ''
      const matchingLiveAgent = mode === 'observed' && !body.agentId && requestedSessionId
        ? targets.find(target => (target.kind === 'agent' || target.kind === 'session') && !target.paused
          && target.provider === body.provider && target.resolvedBoundRepoId === body.repoId
          && target.live?.sessionId === requestedSessionId)
        : null
      if (!repo?.config?.repoPath || (body.agentId && !agent)) {
        return send(response, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'Chọn kho mã đã liên kết với trợ lý này.' }))
      }
      const trackedAgent = agent || matchingLiveAgent
      if (mode === 'observed' && (!requestedSessionId || trackedAgent?.live?.sessionId !== requestedSessionId)) {
        return send(response, 409, 'application/json; charset=utf-8', JSON.stringify({ error: 'Phiên đã chọn không còn được theo dõi trong kho mã này. Mở lại Trò chuyện để chọn phiên hiện tại.' }))
      }
      const session = await chat.open({
        provider: body.provider,
        transport: body.transport || null,
        repoId: repo.id,
        agentId: trackedAgent?.id,
        cwd: repo.config.repoPath,
        observedThreadId: mode === 'observed' ? requestedSessionId : undefined,
        mode,
      })
      return send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ session }))
    }
    const chatAction = pathname.match(/^\/api\/chat\/([a-f0-9-]{36})(?:\/(send|stop))?$/)
    if (chatAction) {
      const [, id, action] = chatAction
      if (!action && request.method === 'GET') return send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ session: chat.read(id) }))
      if (action && request.method === 'POST') {
        const tracked = chat.read(id)
        const repo = store.getTarget(tracked.repoId)
        const agent = tracked.agentId && store.getTarget(tracked.agentId)
        if (action === 'send' && (!repo || repo.paused || (tracked.agentId && (!agent || agent.paused)))) {
          return send(response, 409, 'application/json; charset=utf-8', JSON.stringify({ error: 'Mục tiêu trò chuyện đã tạm dừng hoặc bị bỏ theo dõi.' }))
        }
        const session = action === 'send' ? await chat.send(id, (await readJsonBody(request)).text) : await chat.stop(id)
        return send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ session }))
      }
    }

    if (request.method === 'GET' && pathname === '/api/live') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
      response.write('retry: 3500\n\n')
      liveClients.add(response)
      response.once('close', () => liveClients.delete(response))
      return
    }

    if (request.method === 'GET' && pathname === '/api/state') {
      const force = url.searchParams.get('force') === '1'
      const targetId = url.searchParams.get('targetId') || null
      const snap = await computeLiveTargets(force)
      return send(response, 200, 'application/json; charset=utf-8', JSON.stringify(buildViewState(snap, targetId)))
    }

    if (request.method === 'GET' && pathname === '/api/diff') {
      const repoId = url.searchParams.get('repoId') || ''
      const filePath = url.searchParams.get('path') || ''
      const repoTarget = store.getTarget(repoId)
      if (!repoTarget || repoTarget.kind !== 'repo') {
        return send(response, 404, 'application/json; charset=utf-8', JSON.stringify({ error: 'Không tìm thấy kho mã đang theo dõi.' }))
      }
      if (isPrivatePath(filePath)) {
        return send(response, 403, 'application/json; charset=utf-8', JSON.stringify({ error: 'Tệp nhạy cảm được bảo vệ.' }))
      }
      const result = await readRepoDiff(repoTarget.config?.repoPath || '', filePath)
      if (!result.ok) {
        return send(response, result.status || 400, 'application/json; charset=utf-8', JSON.stringify({ error: result.error }))
      }
      return send(response, 200, 'application/json; charset=utf-8', JSON.stringify(result))
    }

    if (request.method === 'GET' && pathname === '/api/sessions') {
      const providerId = url.searchParams.get('provider') || ''
      const rootPath = url.searchParams.get('rootPath') || ''
      const provider = getProvider(providerId)
      if (!provider) {
        return send(response, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'Nguồn trợ lý không hợp lệ.' }))
      }
      const sessions = await provider.listSessions({ rootPath })
      return send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ provider: providerId, sessions }))
    }

    if (request.method === 'POST' && pathname === '/api/test-connection') {
      const body = await readJsonBody(request)
      const provider = getProvider(body.provider)
      if (!provider) {
        return send(response, 400, 'application/json; charset=utf-8', JSON.stringify({ ok: false, error: 'Nguồn trợ lý không hợp lệ.' }))
      }
      const config = { rootPath: body.rootPath || '' }
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
      let result
      if (sessionId) {
        const live = await provider.readState(config, sessionId)
        result = live.ok
          ? { ok: true, sessionId: live.sessionId, model: live.model, lastEventAt: live.lastEventAt, message: 'Đã đọc nguồn của phiên được chọn.' }
          : { ok: false, error: live.error || 'Không đọc được phiên được chọn.' }
      } else {
        result = await provider.testConnection(config)
      }
      return send(response, 200, 'application/json; charset=utf-8', JSON.stringify(result))
    }

    if (request.method === 'POST' && pathname === '/api/fs/validate-dir') {
      const body = await readJsonBody(request)
      if (body.kind === 'repo') {
        const result = await validateGitRepo(body.path)
        return send(response, 200, 'application/json; charset=utf-8', JSON.stringify(result))
      }
      const target = resolve(String(body.path || '').trim())
      const st = await stat(target).catch(() => null)
      if (!st?.isDirectory()) {
        return send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: false, error: `Không tìm thấy thư mục: ${target}` }))
      }
      return send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true, path: target }))
    }

    if (request.method === 'POST' && pathname === '/api/fs/pick-folder') {
      if (!pickFolderHandler) {
        return send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ supported: false, canceled: true }))
      }
      const picked = await pickFolderHandler()
      return send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ supported: true, ...picked }))
    }

    if (pathname === '/api/meeting-bookings' && request.method === 'POST') {
      const body = await readJsonBody(request) ?? {}
      const title = typeof body.title === 'string' ? body.title.trim() : ''
      const { startAt, endAt } = body
      const now = Date.now()
      if (!title || title.length > 80 || !Number.isSafeInteger(startAt) || !Number.isSafeInteger(endAt)
        || startAt < now || endAt <= startAt || endAt > 8.64e15) {
        return send(response, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'Nhập tên cuộc họp và chọn giờ kết thúc sau giờ bắt đầu trong tương lai.' }))
      }
      const bookings = store.getSettings().meetingBookings.filter(item => item.endAt > now)
      if (bookings.some(item => startAt < item.endAt && endAt > item.startAt)) {
        return send(response, 409, 'application/json; charset=utf-8', JSON.stringify({ error: 'Phòng Ba Son đã có lịch trong khoảng giờ này.' }))
      }
      const booking = { id: randomUUID(), title, startAt, endAt }
      bookings.push(booking)
      bookings.sort((a, b) => a.startAt - b.startAt)
      store.updateSettings({ meetingBookings: bookings })
      return send(response, 201, 'application/json; charset=utf-8', JSON.stringify({ booking, bookings }))
    }

    const meetingBooking = /^\/api\/meeting-bookings\/([a-f0-9-]{36})$/.exec(pathname)
    if (request.method === 'DELETE' && meetingBooking) {
      const now = Date.now()
      const bookings = store.getSettings().meetingBookings.filter(item => item.id !== meetingBooking[1] && item.endAt > now)
      store.updateSettings({ meetingBookings: bookings })
      return send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ bookings }))
    }

    if (request.method === 'POST' && pathname === '/api/settings') {
      const body = await readJsonBody(request)
      const patch = {}
      if (typeof body.directorName === 'string') {
        const clean = body.directorName.trim().slice(0, 32)
        if (!clean) return send(response, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'Tên giám đốc không được để trống.' }))
        patch.directorName = clean
      }
      if (typeof body.onboardingCompleted === 'boolean') patch.onboardingCompleted = body.onboardingCompleted
      if (typeof body.activeTargetId === 'string') patch.activeTargetId = body.activeTargetId
      if (typeof body.nightMode === 'boolean') patch.nightMode = body.nightMode
      for (const key of ['meetingBlindAuto', 'facadeBlindAuto']) {
        if (!Object.hasOwn(body, key)) continue
        if (typeof body[key] !== 'boolean') {
          return send(response, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'Chế độ rèm không hợp lệ.' }))
        }
        patch[key] = body[key]
      }
      if (Object.hasOwn(body, 'blinds')) {
        if (!body.blinds || typeof body.blinds !== 'object' || Array.isArray(body.blinds)
          || Object.entries(body.blinds).some(([id, level]) => !/^(meeting|north-[1-3]|east-[1-7])$/.test(id) || ![0, 0.5, 1].includes(level))) {
          return send(response, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'Vị trí rèm không hợp lệ.' }))
        }
        patch.blinds = { ...store.getSettings().blinds, ...body.blinds }
        if (Object.hasOwn(body.blinds, 'meeting') && !Object.hasOwn(body, 'meetingBlindAuto')) patch.meetingBlindAuto = false
        if (Object.keys(body.blinds).some(id => id !== 'meeting') && !Object.hasOwn(body, 'facadeBlindAuto')) patch.facadeBlindAuto = false
      }
      if (Object.hasOwn(body, 'qualityPreset')) {
        if (typeof body.qualityPreset !== 'string' || !Object.hasOwn(qualityLabels, body.qualityPreset)) {
          return send(response, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'Mức đồ họa không hợp lệ.' }))
        }
        patch.qualityPreset = body.qualityPreset
      }
      for (const [key, values] of Object.entries(graphicsOptions)) {
        if (!Object.hasOwn(body, key)) continue
        if (!values.includes(body[key])) {
          return send(response, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'Tùy chọn đồ họa không hợp lệ.' }))
        }
        patch[key] = body[key]
      }
      const updated = store.updateSettings(patch)
      return send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ settings: updated }))
    }

    if (request.method === 'POST' && pathname === '/api/targets') {
      const body = await readJsonBody(request)
      const kind = body.kind
      if (!['repo', 'agent', 'session'].includes(kind)) {
        return send(response, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'Loại mục tiêu không hợp lệ.' }))
      }
      if (kind === 'repo') {
        const check = await validateGitRepo(body.repoPath)
        if (!check.ok) {
          return send(response, 400, 'application/json; charset=utf-8', JSON.stringify({ error: check.error }))
        }
        const existing = store.listTargets().find(
          t => t.kind === 'repo' && normalizeRepoPath(t.config?.repoPath) === normalizeRepoPath(check.repoPath),
        )
        if (existing) {
          return send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ target: existing, duplicate: true }))
        }
        const target = store.createTarget({
          kind: 'repo',
          name: (typeof body.name === 'string' && body.name.trim()) || check.name,
          config: { repoPath: check.repoPath },
        })
        liveCache = null
        return send(response, 201, 'application/json; charset=utf-8', JSON.stringify({ target }))
      }

      const provider = getProvider(body.provider)
      if (!provider) {
        return send(response, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'Nguồn trợ lý không hợp lệ.' }))
      }
      const rootPath = typeof body.rootPath === 'string' && body.rootPath.trim() ? resolve(body.rootPath.trim()) : ''
      const config = { rootPath }
      if (kind === 'session') {
        if (!body.sessionId) {
          return send(response, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'Cần chọn một phiên làm việc cụ thể.' }))
        }
        config.sessionId = String(body.sessionId)
      }
      const defaultName = kind === 'session'
        ? (body.name?.trim() || `${provider.describe().label} · ${config.sessionId.slice(0, 8)}`)
        : (body.name?.trim() || provider.describe().label)
      const target = store.createTarget({
        kind,
        name: defaultName.slice(0, 48),
        provider: provider.id,
        config,
        boundRepoId: body.boundRepoId || null,
      })
      liveCache = null
      return send(response, 201, 'application/json; charset=utf-8', JSON.stringify({ target }))
    }

    if (pathname.startsWith('/api/targets/')) {
      const id = decodeURIComponent(pathname.slice('/api/targets/'.length))
      if (request.method === 'PATCH') {
        const body = await readJsonBody(request)
        const patch = {}
        if (typeof body.name === 'string' && body.name.trim()) patch.name = body.name.trim().slice(0, 48)
        if (typeof body.paused === 'boolean') patch.paused = body.paused
        if (body.boundRepoId === null || typeof body.boundRepoId === 'string') patch.boundRepoId = body.boundRepoId
        if (body.config && typeof body.config === 'object') patch.config = body.config
        const updated = store.updateTarget(id, patch)
        if (!updated) return send(response, 404, 'application/json; charset=utf-8', JSON.stringify({ error: 'Không tìm thấy mục tiêu.' }))
        liveCache = null
        return send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ target: updated }))
      }
      if (request.method === 'DELETE') {
        store.deleteTarget(id)
        liveCache = null
        return send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ deleted: true }))
      }
    }

    if (request.method === 'GET' && pathname === '/api/history') {
      const { targets } = await computeLiveTargets()
      const targetId = url.searchParams.get('targetId') || 'overview'
      if (targetId !== 'overview' && !targets.some(target => target.id === targetId)) {
        return send(response, 404, 'application/json; charset=utf-8', JSON.stringify({ error: 'Không tìm thấy mục tiêu theo dõi.' }))
      }
      const { repos, agents } = scopedTargets(targets, targetId)
      const items = store.queryHistory({
        targetIds: [...repos, ...agents].map(target => target.id),
        query: url.searchParams.get('q') || '',
        kind: url.searchParams.get('kind') || 'all',
        attribution: url.searchParams.get('attribution') || 'all',
        limit: Number(url.searchParams.get('limit') || 120),
      })
      const targetsById = new Map(targets.map(target => [target.id, target]))
      const reposById = new Map(targets.filter(target => target.kind === 'repo').map(repo => [repo.id, repo]))
      const linkedItems = items.map(event => {
        const target = targetsById.get(event.targetId)
        return target ? { ...event, targetName: target.name, diffFile: eventDiff(event, target, reposById) } : event
      })
      return send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ items: linkedItems }))
    }

    const asset = STATIC_ASSETS.get(pathname)
    if (request.method === 'GET' && asset) {
      const [file, mime] = asset
      const body = await readFile(join(rootDir, file)).catch(() => null)
      if (body) return send(response, 200, mime, body)
    }

    return send(response, 404, 'application/json; charset=utf-8', '{}')
  }

  const server = createServer((req, res) => {
    handleRequest(req, res).catch(err => {
      send(res, err.status || 500, 'application/json; charset=utf-8', JSON.stringify({ error: err.message || 'Lỗi máy chủ' }))
    })
  })

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(port, '127.0.0.1', () => resolveListen())
  })

  const actualPort = server.address().port
  liveWatch.sync(store.listTargets())
  const heartbeat = setInterval(() => {
    for (const client of liveClients) if (!client.writableNeedDrain) client.write(': keep-alive\n\n')
  }, 15000)
  heartbeat.unref()
  return {
    server,
    store,
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    close: async () => {
      chat.close()
      liveWatch.close()
      clearInterval(heartbeat)
      for (const client of liveClients) client.end()
      await new Promise(r => server.close(r))
      store.close()
    },
  }
}
