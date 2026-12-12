import * as THREE from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js'
import { buildSaigon } from './saigon.js'
import { buildOfficeLayout, createSurfaces, loadOfficeAssets, OFFICE_BOUNDS, OFFICE_LOBBY } from './office-layout.js'
import { createAgentManager, createDirectorController } from './office-characters.js'
import { resolveGraphics } from './graphics-settings.mjs'

RectAreaLightUniformsLib.init()

const VIEWPOINTS = {
  entrance: {
    pos: new THREE.Vector3(0.45, 1.85, 9.8),
    target: new THREE.Vector3(0.1, 1.28, -2.8),
    fov: 55,
    directorPos: new THREE.Vector3(-1.15, 0, 7.2),
  },
  agents: {
    pos: new THREE.Vector3(-1.8, 2.1, 6.4),
    target: new THREE.Vector3(3.4, 1.05, -1.8),
    fov: 52,
    directorPos: new THREE.Vector3(-0.6, 0, 4.4),
  },
  director: {
    pos: new THREE.Vector3(-11.4, OFFICE_BOUNDS.upperY + 1.92, -1.4),
    target: new THREE.Vector3(1.8, 1.25, -3.5),
    fov: 54,
    directorPos: new THREE.Vector3(-6.2, OFFICE_BOUNDS.upperY, -2.5),
  },
  board: {
    pos: new THREE.Vector3(-0.6, 2.0, -2.5),
    target: new THREE.Vector3(-0.6, 2.1, OFFICE_BOUNDS.back + 0.25),
    fov: 40,
    directorPos: new THREE.Vector3(-2.2, 0, -5.6),
  },
  lounge: {
    pos: new THREE.Vector3(5.1, 1.58, 9.65),
    target: new THREE.Vector3(5.1, 1.32, 6.322),
    fov: 42,
    directorPos: new THREE.Vector3(3.7, 0, 8.3),
  },
  river: {
    pos: new THREE.Vector3(-3.6, OFFICE_BOUNDS.upperY + 1.8, -1.5),
    target: new THREE.Vector3(14.0, OFFICE_BOUNDS.upperY + 0.3, -7.2),
    fov: 48,
    directorPos: new THREE.Vector3(-4.4, OFFICE_BOUNDS.upperY, -1.8),
  },
  meeting: {
    pos: new THREE.Vector3(-10.75, 2.96, -7.22),
    target: new THREE.Vector3(-6.7, 1.42, -4.84),
    fov: 58,
    directorPos: new THREE.Vector3(-7.65, 0, -3.3),
  },
}

const KEY_DIRS = {
  KeyW: 'forward',
  ArrowUp: 'forward',
  KeyS: 'back',
  ArrowDown: 'back',
  KeyA: 'left',
  ArrowLeft: 'left',
  KeyD: 'right',
  ArrowRight: 'right',
}

function poseFromView(view) {
  const sight = view.target.clone().sub(view.pos).normalize()
  return {
    pos: view.pos.clone(),
    yaw: Math.atan2(sight.x, -sight.z),
    pitch: Math.asin(THREE.MathUtils.clamp(sight.y, -0.85, 0.85)),
    fov: view.fov,
  }
}

// Keep the entire camera near plane inside the pull cords and roller rails.
export function facadeClearance(camera) {
  const halfHeight = camera.near * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
  return Math.max(0.35, 0.21 + Math.hypot(camera.near, halfHeight, halfHeight * camera.aspect))
}

export function clampCameraPos(origin, desired, colliders, inset = 0.35) {
  const out = desired.clone()
  const { left, right, back, front, roofY } = OFFICE_BOUNDS
  const inLobby = origin.z > front
  out.x = THREE.MathUtils.clamp(out.x, (inLobby ? -OFFICE_LOBBY.halfWidth : left) + inset, (inLobby ? OFFICE_LOBBY.halfWidth : right) - inset)
  out.z = THREE.MathUtils.clamp(out.z, (inLobby ? front : back) + inset, (inLobby ? OFFICE_LOBBY.front : front) - inset)
  out.y = THREE.MathUtils.clamp(out.y, 0.65, inLobby ? 3.0 : roofY - 0.45)

  // Pull camera in smoothly if a partition wall sits between director head and desired camera
  const dir = out.clone().sub(origin)
  const dist = dir.length()
  if (dist > 0.05) {
    for (const c of colliders) {
      if (c.disabled) continue
      if (Math.abs(c.floor - (origin.y > 1.85 ? 1 : 0)) > 0) continue
      const mid = origin.clone().lerp(out, 0.55)
      if (mid.x > c.minX - 0.25 && mid.x < c.maxX + 0.25 && mid.z > c.minZ - 0.25 && mid.z < c.maxZ + 0.25) {
        out.copy(origin).addScaledVector(dir.normalize(), Math.min(dist, Math.max(0.65, dist * 0.48)))
        break
      }
    }
  }
  return out
}

export async function mountOffice(container, callbacks) {
  const {
    onBoardClick,
    onTvClick,
    onTvScreenTransform,
    onGraphicsQuality,
    onAgentClick,
    onPromptChange,
    onDeskReach,
    onBlindChange,
    onMeetingBooking,
    onNotice,
    onLoadStage,
    graphicsSettings,
    directorTag,
    agentPinsContainer,
    movePad,
  } = callbacks

  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' })
  renderer.setClearAlpha(1)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.1
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.shadowMap.autoUpdate = false

  const canvas = renderer.domElement
  canvas.setAttribute('aria-hidden', 'true')
  const inputSurface = document.createElement('div')
  inputSurface.className = 'office-input'

  const scene = new THREE.Scene()
  let assets
  try {
    const message = 'Đang tải mô hình và vật liệu văn phòng…'
    onLoadStage?.(message, 10)
    assets = await loadOfficeAssets(Math.min(renderer.capabilities.getMaxAnisotropy(), 6), fraction => {
      onLoadStage?.(message, Math.round(10 + fraction * 65))
    })
  } catch (err) {
    renderer.dispose()
    throw err
  }

  onLoadStage?.('Đang dựng ánh sáng và bố cục…', 75)
  await new Promise(requestAnimationFrame)
  // Render targets have no CPU copy for Three.js to re-upload after context loss.
  let environmentTarget
  function rebuildEnvironment() {
    const env = new RoomEnvironment()
    const pmrem = new THREE.PMREMGenerator(renderer)
    try {
      environmentTarget = pmrem.fromScene(env, 0.04)
      scene.environment = environmentTarget.texture
    } finally {
      env.dispose()
      pmrem.dispose()
    }
  }
  rebuildEnvironment()
  scene.environmentIntensity = 0.48

  const surfaces = createSurfaces(assets)
  const layout = buildOfficeLayout(scene, assets, surfaces)
  const saigon = buildSaigon(scene, layout.sunlightDirection)
  const directorDesk = layout.interactables.find(item => item.id === 'director-desk-chair')
  let trackTvScreen = false
  let tvScreenInView = false
  const tvBounds = new THREE.Box3().setFromObject(layout.tvScreenMesh)
  const tvCorners = [
    new THREE.Vector3(tvBounds.min.x, tvBounds.max.y, tvBounds.max.z),
    new THREE.Vector3(tvBounds.max.x, tvBounds.max.y, tvBounds.max.z),
    new THREE.Vector3(tvBounds.min.x, tvBounds.min.y, tvBounds.max.z),
    new THREE.Vector3(tvBounds.max.x, tvBounds.min.y, tvBounds.max.z),
  ]
  const tvProjection = tvCorners.map(() => new THREE.Vector4())
  const cameraProjection = new THREE.Matrix4()
  const director = createDirectorController(scene, layout, assets.getAvatar)
  const agentManager = createAgentManager(scene, layout, assets.getAvatar)
  onLoadStage?.('Đang chuẩn bị nhân vật và camera…', 90)
  await director.rig.setModel()

  // Subtle floor ring showing Click-to-Walk target
  const walkRing = new THREE.Mesh(
    new THREE.RingGeometry(0.18, 0.27, 28),
    new THREE.MeshBasicMaterial({ color: 0x49d6b7, side: THREE.DoubleSide, transparent: true, opacity: 0.85, depthWrite: false }),
  )
  walkRing.rotation.x = -Math.PI / 2
  walkRing.visible = false
  scene.add(walkRing)

  renderer.shadowMap.needsUpdate = true
  container.append(canvas, inputSurface)

  let viewName = 'entrance'
  let followMode = false
  const pendingBlinds = new Set()
  let nextMeetingDisplayUpdate = 0
  let nextCasterCheck = 0
  let characterShadowUpdates = 0
  let current = poseFromView(VIEWPOINTS.entrance)
  let aim = poseFromView(VIEWPOINTS.entrance)
  let followDistance = 2.35
  let graphics
  let nightMode = false
  let nightProgress = 0
  let lightingStartedAt = 0
  let lightingStartProgress = 0
  let canvasWidth = 0
  let canvasHeight = 0
  let displayPixelRatio = 0
  let suspendedWater = false
  let rafId = null
  let contextLost = false
  let contextLosses = 0
  let contextRecoveries = 0
  let prevTime = 0
  let lastActiveAt = performance.now()
  let nextRenderAt = 0
  let idleThrottled = false
  let drag = null
  let lastPromptKey = ''
  let deskReachable = false
  let currentNearest = null
  let frameCounter = 0
  let measuredFps = 60
  let fpsFrames = 0
  let fpsLastCheck = performance.now()
  const movement = new Map()
  let buttonStep = null
  const camera = new THREE.PerspectiveCamera(current.fov, 1, 0.08, 2200)
  const raycaster = new THREE.Raycaster()
  const projVec = new THREE.Vector3()
  const agentBadgeMap = new Map()
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

  function markActive() {
    lastActiveAt = performance.now()
  }


  function findNearestInteractable() {
    const dPos = director.state.pos
    const dFloor = director.state.floor

    if (director.state.sitSpot) {
      return {
        kind: 'standup',
        label: 'Đứng dậy khỏi ghế',
        target: director.state.sitSpot,
      }
    }

    let best = null
    let bestDist = Infinity

    // Check agents first if close
    for (const ag of agentManager.getAgentStates()) {
      if (dFloor !== 0) continue
      const d = dPos.distanceTo(ag.pos)
      if (d < 2.25 && d < bestDist) {
        bestDist = d
        best = {
          kind: 'agent',
          agentId: ag.id,
          label: `Xem tiến độ ${ag.name}`,
          target: ag,
        }
      }
    }

    for (const item of layout.interactables) {
      if (item.floor !== dFloor) continue
      const d = dPos.distanceTo(item.pos)
      if (d < item.radius && d < bestDist) {
        bestDist = d
        let label = item.label
        if (item.type === 'door') {
          label = item.door.open ? (item.altLabel || item.label) : item.label
        } else if (item.type === 'blind') {
          const level = layout.getBlindLevel(item.blindId)
          label = `${level === 0 ? 'Hạ nửa' : level === 0.5 ? 'Đóng' : 'Mở'} ${item.title}`
        }
        best = { kind: item.type, label, item }
      }
    }
    return best
  }

  function projectTvScreen(width, height) {
    if (camera.position.z <= tvBounds.max.z || camera.position.y >= OFFICE_BOUNDS.upperY) return null
    cameraProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    for (let i = 0; i < tvCorners.length; i++) {
      const { x, y, z } = tvCorners[i]
      const point = tvProjection[i].set(x, y, z, 1).applyMatrix4(cameraProjection)
      if (point.w <= 0 || Math.abs(point.z) >= point.w) return null
      // Keep clip-space W so the browser uses the same perspective as the office camera.
      point.x = (point.x + point.w) * width / 2
      point.y = (point.w - point.y) * height / 2
    }
    const [tl, tr, bl, br] = tvProjection
    const left = Math.max(0, tl.x / tl.w, bl.x / bl.w)
    const right = Math.min(width, tr.x / tr.w, br.x / br.w)
    const top = Math.max(0, tl.y / tl.w, tr.y / tr.w)
    const bottom = Math.min(height, bl.y / bl.w, br.y / br.w)
    const minimum = tvScreenInView ? 200 : 210
    if (right - left < minimum || bottom - top < minimum) return null

    const sx = 480 * tl.w
    const sy = 270 * tl.w
    const values = [
      (tr.x - tl.x) / sx, (tr.y - tl.y) / sx, 0, (tr.w - tl.w) / sx,
      (bl.x - tl.x) / sy, (bl.y - tl.y) / sy, 0, (bl.w - tl.w) / sy,
      0, 0, 1, 0,
      tl.x / tl.w, tl.y / tl.w, 0, 1,
    ]
    const transform = `matrix3d(${values.map(value => value.toFixed(7)).join(',')})`
    const tvEdges = [tl, tr, br, bl, tl].map(point => `${(point.x / point.w).toFixed(2)}px ${(point.y / point.w).toFixed(2)}px`)
    const hitArea = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${tvEdges.join(',')})`
    return { transform, hitArea }
  }

  function updateProjections() {
    const w = container.clientWidth
    const h = container.clientHeight
    if (!w || !h) return

    const labelWidth = agentPinsContainer?.clientWidth || w
    const placed = []
    const gap = 7
    function badgePosition(px, py, width, height) {
      const half = width / 2
      const minX = half + gap
      const maxX = labelWidth - minX
      const minY = height + gap
      const maxY = h - 66
      if (minX > maxX || minY > maxY) return null

      const x = THREE.MathUtils.clamp(px, minX, maxX)
      const y = THREE.MathUtils.clamp(py, minY, maxY)
      const rise = height + gap
      const slide = Math.min(35, width / 3)
      const candidates = [
        [x, y], [x, y - rise], [x, y + rise],
        [x - slide, y], [x + slide, y],
        [x - slide, y - rise], [x + slide, y - rise],
      ]
      for (const [left, bottom] of candidates) {
        if (left < minX || left > maxX || bottom < minY || bottom > maxY) continue
        const rect = { left: left - half, right: left + half, top: bottom - height, bottom }
        if (placed.some(other =>
          rect.left < other.right + gap && rect.right > other.left - gap
          && rect.top < other.bottom + gap && rect.bottom > other.top - gap,
        )) continue
        return { x: left, y: bottom, rect }
      }
      return null
    }

    function positionBadge(element, { x, y, rect }) {
      element.style.left = `${x.toFixed(1)}px`
      element.style.top = `${y.toFixed(1)}px`
      placed.push(rect)
    }

    if (directorTag) {
      director.getLabelPosition(projVec).project(camera)
      const px = (projVec.x + 1) * w * 0.5
      const offscreen = projVec.z > 1 || projVec.z < -1 || Math.abs(projVec.x) > 0.96 || Math.abs(projVec.y) > 0.88 || px > labelWidth
      directorTag.hidden = offscreen
      if (!offscreen) {
        const py = (1 - projVec.y) * h * 0.5
        const position = badgePosition(px, py, directorTag.offsetWidth, directorTag.offsetHeight)
        directorTag.hidden = !position
        if (position) positionBadge(directorTag, position)
      }
    }

    // Agent floating tags
    const states = agentManager.getAgentStates()
    const alive = new Set(states.map(s => s.id))
    for (const [id, item] of agentBadgeMap.entries()) {
      if (!alive.has(id)) {
        item.badge.remove()
        agentBadgeMap.delete(id)
      }
    }

    // The dedicated Director view never shows ground-floor pins through the mezzanine.
    const hideLowerAgents = (viewName === 'director' && !followMode)
      || (director.state.floor === 1 && camera.position.y > 3.2 && current.pitch > -0.45)
    const watchingTv = viewName === 'lounge' && !followMode

    const visiblePins = []
    for (const ag of states) {
      let item = agentBadgeMap.get(ag.id)
      if (!item) {
        const badge = document.createElement('button')
        badge.type = 'button'
        badge.className = 'agent-pin'
        badge.dataset.agentId = ag.id
        badge.innerHTML = '<i aria-hidden="true"></i><div><strong></strong><span class="agent-model"></span><span class="agent-status"></span></div>'
        badge.addEventListener('click', () => onAgentClick?.(ag.id))
        agentPinsContainer.append(badge)
        item = {
          badge,
          heading: badge.querySelector('strong'),
          model: badge.querySelector('.agent-model'),
          caption: badge.querySelector('.agent-status'),
          metricsKey: '',
        }
        agentBadgeMap.set(ag.id, item)
      }
      projVec.copy(ag.labelPos).project(camera)
      const distCam = camera.position.distanceTo(ag.labelPos)
      const px = (projVec.x + 1) * w * 0.5
      const hidden = hideLowerAgents || watchingTv || projVec.z > 1 || projVec.z < -1 || Math.abs(projVec.x) > 0.96
        || Math.abs(projVec.y) > 0.86 || distCam > 22 || px > labelWidth
      if (hidden) {
        item.badge.hidden = true
        continue
      }
      const py = (1 - projVec.y) * h * 0.5
      const priority = item.badge === document.activeElement ? 2 : Number(ag.selected)
      visiblePins.push({ item, ag, px, py, distCam, priority })
    }

    visiblePins.sort((a, b) => b.priority - a.priority || a.distCam - b.distCam)
    const maxPins = labelWidth < 850 ? 4 : 6
    for (const { item, ag, px, py, distCam, priority } of visiblePins) {
      const { badge, heading, model, caption } = item
      if (placed.length >= maxPins) {
        badge.hidden = true
        continue
      }
      const fullName = ag.model ? `${ag.name} · ${ag.model}` : ag.name
      const status = ag.status === 'idle' ? ag.sceneActivityLabel : ag.statusText
      const accentColor = ag.accentColor || ''
      const metricsKey = JSON.stringify([fullName, status, ag.status, accentColor, labelWidth])
      if (metricsKey !== item.metricsKey) {
        badge.dataset.status = ag.status
        badge.style.setProperty('--agent-accent', accentColor)
        badge.title = fullName
        badge.setAttribute('aria-label', `${fullName}. ${status}`)
        heading.textContent = ag.name
        model.textContent = ag.model || ''
        caption.textContent = status
        item.metricsKey = metricsKey
        item.sizes = {}
      }

      const variants = priority ? ['full'] : distCam > 10 ? ['compact'] : ['full', 'compact']
      let position
      for (const variant of variants) {
        const compact = variant === 'compact'
        if (!item.sizes[variant]) {
          badge.hidden = false
          badge.classList.toggle('compact', compact)
          item.sizes[variant] = { width: badge.offsetWidth, height: badge.offsetHeight }
        }
        const { width, height } = item.sizes[variant]
        position = badgePosition(px, py, width, height)
        if (!position) continue
        badge.classList.toggle('compact', compact)
        badge.dataset.selected = String(ag.selected)
        positionBadge(badge, position)
        break
      }
      badge.hidden = !position
    }
  }

  function renderFrame(now) {
    if (contextLost) return
    rafId = requestAnimationFrame(renderFrame)
    if (document.hidden) return
    if (displayPixelRatio !== devicePixelRatio) resize()

    const agentsWalking = agentManager.hasWalkingAgents()
    const camMoving = current.pos.distanceToSquared(aim.pos) > 0.0005 || Math.abs(current.yaw - aim.yaw) > 0.001 || Math.abs(current.pitch - aim.pitch) > 0.001
    const activeInteraction = movement.size > 0 || buttonStep || director.state.moving || director.state.seatMotion || director.state.walkQueue.length > 0 || drag !== null || camMoving || agentsWalking || layout.hasMovingBlinds()
    if (activeInteraction) markActive()

    idleThrottled = now - lastActiveAt > 2500
    const interval = 1000 / (idleThrottled ? Math.min(graphics.fps, 20) : graphics.fps)
    // Carry a fraction of a vsync forward so a 60 FPS limit can run at 60 Hz.
    if (now + 0.5 < nextRenderAt) return
    nextRenderAt = Math.max(nextRenderAt + interval, now + interval * 0.5)

    const dt = Math.min((now - (prevTime || now - 16)) / 1000, 0.065)
    prevTime = now
    const elapsed = now / 1000
    const reduce = reducedMotion.matches
    if (nightProgress !== Number(nightMode)) {
      const step = reduce ? 1 : Math.max(0, now - lightingStartedAt) / 650
      nightProgress = nightMode ? Math.min(1, lightingStartProgress + step) : Math.max(0, lightingStartProgress - step)
      applyLighting()
    }
    frameCounter++
    fpsFrames++
    if (now - fpsLastCheck >= 1000) {
      measuredFps = Math.round((fpsFrames * 1000) / (now - fpsLastCheck))
      fpsFrames = 0
      fpsLastCheck = now
    }

    // Movement input
    const dirs = new Set(movement.values())
    if (buttonStep) {
      dirs.add(buttonStep.direction)
      buttonStep.remaining -= dt
      if (buttonStep.remaining <= 0) buttonStep = null
    }
    const forward = Number(dirs.has('forward')) - Number(dirs.has('back'))
    const strafe = Number(dirs.has('right')) - Number(dirs.has('left'))
    if (forward !== 0 || strafe !== 0) {
      followMode = true
    }

    director.step(dt, forward, strafe, aim.yaw, elapsed, reduce)
    if (director.state.walkQueue.length) {
      const targetPt = director.state.walkQueue[director.state.walkQueue.length - 1]
      walkRing.position.set(targetPt.x, targetPt.y + 0.025, targetPt.z)
      walkRing.scale.setScalar(reduce ? 1 : 1 + Math.sin(elapsed * 6) * 0.1)
      walkRing.visible = true
    } else {
      walkRing.visible = false
    }
    const ambient = agentManager.step(dt, elapsed, reduce)
    // Sample movement independently of frame rate. A final check catches the resting pose.
    if (renderer.shadowMap.enabled && now >= nextCasterCheck) {
      nextCasterCheck = now + 1000 / 12
      const directorChanged = director.rig.consumeShadowChange()
      if (agentManager.consumeShadowChange() || directorChanged) {
        renderer.shadowMap.needsUpdate = true
        characterShadowUpdates++
      }
    }
    layout.updateDoors(dt, reduce)
    if (layout.updateBlinds(dt, reduce)) renderer.shadowMap.needsUpdate = true
    if (now >= nextMeetingDisplayUpdate) {
      if (layout.updateSun(Date.now())) renderer.shadowMap.needsUpdate = true
      layout.updateMeetingDisplay()
      nextMeetingDisplayUpdate = now + 1000
    }
    layout.updateAmbientScreens(elapsed, ambient.gameActive, ambient.coffeeActive || director.state.coffeeTimer > 0, reduce)

    if (followMode) {
      const headPos = director.state.pos.clone().add(new THREE.Vector3(0, 1.56, 0))
      const backDir = new THREE.Vector3(-Math.sin(aim.yaw), Math.sin(-aim.pitch) * 0.55 + 0.18, Math.cos(aim.yaw)).normalize()
      const desiredCam = clampCameraPos(headPos, headPos.clone().addScaledVector(backDir, followDistance), layout.colliders, facadeClearance(camera))
      aim.pos.copy(desiredCam)
    }

    const blend = reduce ? 1 : 1 - Math.exp(-dt * 12)
    current.pos.lerp(aim.pos, blend)
    current.yaw = THREE.MathUtils.lerp(current.yaw, aim.yaw, blend)
    current.pitch = THREE.MathUtils.lerp(current.pitch, aim.pitch, blend)
    current.fov = THREE.MathUtils.lerp(current.fov, aim.fov, blend)

    camera.position.copy(current.pos)
    camera.rotation.set(current.pitch, -current.yaw, 0, 'YXZ')
    const narrow = container.clientWidth / Math.max(container.clientHeight, 1) < 0.85
    camera.fov = current.fov + (narrow ? (viewName === 'board' ? 18 : 12) : 0)
    if (followMode) {
      const inset = facadeClearance(camera)
      camera.position.x = Math.min(camera.position.x, OFFICE_BOUNDS.right - inset)
      camera.position.z = Math.max(camera.position.z, OFFICE_BOUNDS.back + inset)
    }
    camera.updateProjectionMatrix()

    if (trackTvScreen) {
      camera.updateMatrixWorld()
      const projection = projectTvScreen(container.clientWidth, container.clientHeight)
      tvScreenInView = Boolean(onTvScreenTransform?.(projection?.transform))
      layout.setTvEmbedVisible(tvScreenInView)
      inputSurface.style.clipPath = tvScreenInView ? projection.hitArea : ''
    }

    if (!reduce && !suspendedWater && (!idleThrottled || frameCounter % 2 === 0)) {
      saigon.frame(elapsed, renderer.shadowMap.enabled && renderer.shadowMap.needsUpdate)
    }

    renderer.render(scene, camera)
    updateProjections()

    const nearest = findNearestInteractable()
    currentNearest = nearest
    const promptKey = nearest ? `${nearest.kind}:${nearest.label}` : ''
    if (promptKey !== lastPromptKey) {
      lastPromptKey = promptKey
      const hasBlindRow = nearest?.kind === 'blind' && nearest.item.blindId !== 'meeting'
      onPromptChange?.(nearest ? { kind: nearest.kind, label: nearest.label, hasBlindRow } : null)
    }
    const atDesk = Boolean(directorDesk && director.state.floor === directorDesk.floor
      && director.state.pos.distanceToSquared(directorDesk.pos) <= directorDesk.radius ** 2)
    if (atDesk !== deskReachable) {
      deskReachable = atDesk
      onDeskReach?.(atDesk)
    }
  }

  function startWalking(key, direction) {
    markActive()
    movement.set(key, direction)
  }

  function stopWalking() {
    movement.clear()
    buttonStep = null
  }

  function interact(wholeRow = false) {
    const nearest = currentNearest || findNearestInteractable()
    if (!nearest) return false
    if (nearest.kind === 'standup') {
      const stood = director.standUp()
      onNotice?.(stood ? 'Đang đứng dậy.' : 'Chưa tìm được chỗ đứng cạnh ghế.')
      return true
    }
    if (nearest.kind === 'agent') {
      onAgentClick?.(nearest.agentId)
      return true
    }
    if (nearest.kind === 'board') {
      onBoardClick?.()
      return true
    }
    if (nearest.kind === 'tv') {
      onTvClick?.()
      return true
    }
    if (nearest.kind === 'door') {
      if (director.state.controlMotion) return true
      const toggle = () => {
        const opened = layout.toggleDoor(nearest.item.door)
        renderer.shadowMap.needsUpdate = true
        onNotice?.(opened ? 'Đã mở cửa kính.' : 'Đã đóng cửa kính.')
      }
      if (reducedMotion.matches) toggle()
      else if (!director.signalDoor(nearest.item, toggle)) onNotice?.('Chưa tới được vị trí trước cửa.')
      return true
    }
    if (nearest.kind === 'meeting-booking') {
      onMeetingBooking?.()
      return true
    }
    if (nearest.kind === 'light') {
      return useControl(nearest.item.control, () => {
        const lit = layout.toggleCeiling()
        onNotice?.(lit ? 'Đã bật đèn trần.' : 'Đã tắt đèn trần.')
      })
    }
    if (nearest.kind === 'blind') {
      const { blindId, title } = nearest.item
      const row = wholeRow && blindId !== 'meeting' ? blindId.split('-')[0] : null
      const ids = row
        ? layout.interactables.filter(item => item.blindId?.startsWith(row + '-')).map(item => item.blindId)
        : [blindId]
      if (ids.some(id => pendingBlinds.has(id))) return true
      const previous = layout.getBlindLevel(blindId)
      const next = previous === 1 ? 0 : previous + 0.5
      const target = row ? 'cả dãy rèm' : title
      const activate = async () => {
        for (const id of ids) pendingBlinds.add(id)
        try {
          await onBlindChange?.(Object.fromEntries(ids.map(id => [id, next])))
          onNotice?.(`${next === 0 ? 'Đã mở' : next === 0.5 ? 'Đã hạ nửa' : 'Đã đóng'} ${target}.`)
        } catch {
          onNotice?.('Chưa lưu được vị trí rèm. Thử lại bằng phím E.')
        } finally {
          for (const id of ids) pendingBlinds.delete(id)
        }
      }
      return useControl(nearest.item.control, activate)
    }
    if (nearest.kind === 'coffee') {
      director.brewCoffee()
      onNotice?.('Đang pha một ly espresso tại quầy cà phê.')
      return true
    }
    if (nearest.kind === 'sit') {
      const { seatPos, seatRotY, standPos, seatPose, chair } = nearest.item
      const sat = director.sitAt({ pos: seatPos, rotY: seatRotY, standPos, pose: seatPose, chair })
      onNotice?.(sat ? `${nearest.item.label}. Nhấn E hoặc di chuyển để đứng dậy.` : 'Chưa tìm được chỗ đứng cạnh ghế.')
      return true
    }
    return false
  }

  function useControl(control, activate) {
    if (director.state.controlMotion) return true
    if (reducedMotion.matches) void activate()
    else if (!director.operateControl(control, activate)) onNotice?.('Chưa đến được vị trí điều khiển.')
    return true
  }

  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.target.closest?.('textarea,input,select,[contenteditable]') || document.querySelector('dialog[open]')) {
      return
    }
    if ((event.code === 'KeyE' || event.key === 'e' || event.key === 'E') && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey) {
      if (currentNearest) {
        event.preventDefault()
        interact(event.shiftKey)
      }
      return
    }
    const dir = KEY_DIRS[event.code]
    if (!dir || event.ctrlKey || event.altKey || event.metaKey) return
    if (document.querySelector('#inspector:not([hidden])')) return
    event.preventDefault()
    startWalking(event.code, dir)
  })
  document.addEventListener('keyup', event => movement.delete(event.code))
  window.addEventListener('blur', stopWalking)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopWalking()
  })

  if (movePad) {
    for (const btn of movePad.querySelectorAll('button')) {
      btn.addEventListener('pointerdown', e => {
        if (e.button !== 0) return
        btn.setPointerCapture(e.pointerId)
        startWalking(e.pointerId, btn.dataset.move)
      })
      for (const evt of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        btn.addEventListener(evt, e => movement.delete(e.pointerId))
      }
      btn.addEventListener('click', e => {
        if (e.detail !== 0) return
        buttonStep = { direction: btn.dataset.move, remaining: 0.16 }
        markActive()
      })
    }
  }

  function resize() {
    if (contextLost) return
    const { clientWidth, clientHeight } = container
    if (!clientWidth || !clientHeight) return
    displayPixelRatio = devicePixelRatio
    const ratio = Math.min(displayPixelRatio || 1, graphics?.pixelRatio ?? 1) * (graphics?.scale ?? 1)
    if (clientWidth === canvasWidth && clientHeight === canvasHeight && ratio === renderer.getPixelRatio()) return
    canvasWidth = clientWidth
    canvasHeight = clientHeight
    camera.aspect = clientWidth / clientHeight
    renderer.setDrawingBufferSize(clientWidth, clientHeight, ratio)
    nextRenderAt = 0
    markActive()
  }
  const resizeObserver = new ResizeObserver(resize)
  resizeObserver.observe(container)
  resize()

  function pauseRendering(event) {
    event.preventDefault()
    if (contextLost) return
    contextLost = true
    contextLosses++
    cancelAnimationFrame(rafId)
    rafId = null
    stopWalking()
    drag = null
    scene.environment = null
    environmentTarget?.dispose()
    environmentTarget = null
    onNotice?.('Đang chờ khôi phục đồ họa văn phòng…')
  }

  function resumeRendering() {
    if (!contextLost) return
    // WebGLRenderer registered its restore listener first and has reset its GL state.
    rebuildEnvironment()
    renderer.shadowMap.needsUpdate = renderer.shadowMap.enabled
    saigon.invalidateReflection()
    layout.prepareBlindMaterial(renderer, camera)
    contextLost = false
    contextRecoveries++
    canvasWidth = canvasHeight = 0
    resize()
    prevTime = nextRenderAt = fpsFrames = 0
    fpsLastCheck = performance.now()
    markActive()
    rafId = requestAnimationFrame(renderFrame)
    onNotice?.('Đã khôi phục đồ họa văn phòng.')
  }
  canvas.addEventListener('webglcontextlost', pauseRendering)
  canvas.addEventListener('webglcontextrestored', resumeRendering)

  function pickAt(event, includeFloor = false) {
    const bounds = canvas.getBoundingClientRect()
    const pt = new THREE.Vector2(
      ((event.clientX - bounds.left) / bounds.width) * 2 - 1,
      1 - ((event.clientY - bounds.top) / bounds.height) * 2,
    )
    raycaster.setFromCamera(pt, camera)
    const ledHit = raycaster.intersectObjects([layout.ledBoardTarget, layout.ledScreenMesh], false)[0]
    const tvHit = director.state.floor === 0 ? raycaster.intersectObject(layout.tvScreenMesh, false)[0] : null
    const bookingHit = director.state.floor === 0 ? raycaster.intersectObject(layout.meetingBookingScreen, false)[0] : null
    if (bookingHit && bookingHit.distance < 4.5 && bookingHit.distance < Math.min(ledHit?.distance ?? Infinity, tvHit?.distance ?? Infinity)) {
      return { kind: 'meeting-booking' }
    }
    if (tvHit && tvHit.distance < 12 && tvHit.distance < (ledHit?.distance ?? Infinity)) return { kind: 'tv' }
    if (ledHit) return { kind: 'board' }
    if (includeFloor && layout.walkSurfaces?.length) {
      const hits = raycaster.intersectObjects(layout.walkSurfaces, false)
      if (hits.length > 0) {
        return { kind: 'floor', point: hits[0].point }
      }
    }
    return null
  }

  inputSurface.addEventListener('pointerdown', e => {
    if ((e.button !== 0 && e.button !== 2) || drag) return
    markActive()
    drag = { id: e.pointerId, button: e.button, x: e.clientX, y: e.clientY, yaw: aim.yaw, pitch: aim.pitch, moved: false }
    inputSurface.setPointerCapture(e.pointerId)
  })
  inputSurface.addEventListener('contextmenu', e => e.preventDefault())
  inputSurface.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return
    markActive()
    const dx = e.clientX - drag.x
    const dy = e.clientY - drag.y
    if (Math.hypot(dx, dy) > 5) drag.moved = true
    if (!drag.moved) return
    inputSurface.classList.add('dragging')
    aim.yaw = drag.yaw - dx * 0.0042
    aim.pitch = THREE.MathUtils.clamp(drag.pitch + dy * 0.003, -0.62, 0.55)
  })
  function endDrag(e) {
    if (!drag || e.pointerId !== drag.id) return
    if (e.type === 'pointerup' && !drag.moved && drag.button === 0) {
      markActive()
      const hit = pickAt(e, true)
      if (hit?.kind === 'board') {
        onBoardClick?.()
      } else if (hit?.kind === 'tv') {
        onTvClick?.()
      } else if (hit?.kind === 'meeting-booking') {
        onMeetingBooking?.()
      } else if (hit?.kind === 'floor') {
        followMode = true
        director.walkTo(hit.point)
      }
    }
    drag = null
    inputSurface.classList.remove('dragging')
  }
  inputSurface.addEventListener('pointerup', endDrag)
  inputSurface.addEventListener('pointercancel', endDrag)
  inputSurface.addEventListener('lostpointercapture', endDrag)

  inputSurface.addEventListener(
    'wheel',
    e => {
      e.preventDefault()
      markActive()
      if (followMode) {
        followDistance = THREE.MathUtils.clamp(followDistance + Math.sign(e.deltaY) * 0.25, 1.4, 4.8)
      } else {
        aim.fov = THREE.MathUtils.clamp(aim.fov + Math.sign(e.deltaY) * 2.5, 30, 68)
      }
    },
    { passive: false },
  )

  function setView(name) {
    const view = VIEWPOINTS[name]
    if (!view) return
    markActive()
    viewName = name
    followMode = false
    stopWalking()
    const p = poseFromView(view)
    aim = p
    if (view.directorPos) {
      director.teleport(view.directorPos, p.yaw)
    }
  }

  function setNight(night) {
    lightingStartedAt = performance.now()
    lightingStartProgress = nightProgress
    nightMode = Boolean(night)
    markActive()
    if (!frameCounter || reducedMotion.matches) {
      nightProgress = Number(nightMode)
      applyLighting()
    }
    renderer.shadowMap.needsUpdate = true
  }

  function applyLighting() {
    const blend = THREE.MathUtils.smoothstep(nightProgress, 0, 1)
    saigon.setNight(blend)
    layout.setNight(blend)
    scene.environmentIntensity = THREE.MathUtils.lerp(0.48, 0.14, blend)
  }

  function setGraphics(settings) {
    const next = resolveGraphics(settings, navigator)
    if (graphics && Object.keys(next).every(key => next[key] === graphics[key])) return
    const qualityChanged = next.quality !== graphics?.quality
    const lightingChanged = qualityChanged || Boolean(graphics?.shadowSize) !== Boolean(next.shadowSize)
    graphics = next
    resize()
    renderer.shadowMap.enabled = Boolean(graphics.shadowSize)
    renderer.shadowMap.needsUpdate = renderer.shadowMap.enabled
    layout.setGraphics(graphics.quality, graphics.shadowSize)
    if (qualityChanged) onGraphicsQuality?.(graphics.quality)
    saigon.setWaterMode(graphics.water)
    if (lightingChanged && !contextLost) layout.prepareBlindMaterial?.(renderer, camera)
    nextRenderAt = 0
    markActive()
  }

  function setDirectorName(name) {
    const clean = (name || '').trim() || 'Giám đốc'
    director.state.name = clean
    layout.updateDirectorName(clean)
    if (directorTag) {
      const strong = directorTag.querySelector('strong')
      if (strong) strong.textContent = clean
    }
  }

  function update(data) {
    if (!data) return
    if (data.board) layout.updateBoard(data.board)
    if (Array.isArray(data.sceneAgents)) agentManager.syncAgents(data.sceneAgents)
    if (data.settings?.directorName) setDirectorName(data.settings.directorName)
    if (Array.isArray(data.settings?.meetingBookings)) layout.setMeetingBookings(data.settings.meetingBookings)
  }

  window.__crewdeckFocusPose = ({ pos, target, fov = 42 }) => {
    markActive()
    followMode = false
    stopWalking()
    const nextPose = poseFromView({
      pos: new THREE.Vector3(...pos),
      target: new THREE.Vector3(...target),
      fov,
    })
    aim = nextPose
    current = poseFromView({
      pos: new THREE.Vector3(...pos),
      target: new THREE.Vector3(...target),
      fov,
    })
    nextRenderAt = 0
  }

  window.__crewdeckPerf = () => ({
    frameCounter,
    contextLosses,
    contextRecoveries,
    drawCalls: renderer.info.render.calls,
    characterShadowUpdates,
    triangles: renderer.info.render.triangles,
    geometries: renderer.info.memory.geometries,
    textures: renderer.info.memory.textures,
    programs: renderer.info.programs?.length || 0,
    agentsCount: agentManager.getAgentStates().length,
    agents: agentManager.getAgentStates().map(a => ({
      id: a.id,
      name: a.name,
      provider: a.provider,
      accentColor: a.accentColor,
      appearance: a.appearance,
      pos: a.pos.toArray(),
      rotY: a.rotY,
      speed: a.speed,
      walkScale: a.walkScale,
      walkRefSpeed: a.walkRefSpeed,
      walking: a.walking,
    })),
    directorFloor: director.state.floor,
    blinds: layout.getBlindLevels(),
    directorPosition: director.state.pos.toArray(),
    directorYaw: director.rig.root.rotation.y,
    directorSpeed: director.state.speed,
    directorMoving: director.state.moving,
    directorWalkScale: director.rig.getWalkTelemetry().walkScale,
    directorWalkRefSpeed: director.rig.getWalkTelemetry().walkRefSpeed,
    cameraPosition: camera.position.toArray(),
    ...graphics,
    renderPixelRatio: renderer.getPixelRatio(),
    fpsLimit: graphics.fps,
    nightMode,
    nightProgress,
    idleThrottled,
    reducedMotion: reducedMotion.matches,
    fps: measuredFps,
  })

  setNight(false)
  setGraphics(graphicsSettings ?? {})
  rafId = requestAnimationFrame(renderFrame)

  return {
    update,
    setView,
    setNight,
    setMeetingBookings: layout.setMeetingBookings,
    setBlinds(levels) {
      for (const [id, level] of Object.entries(levels)) {
        if (layout.getBlindLevel(id) === level) continue
        layout.setBlind(id, level)
        markActive()
      }
    },
    setGraphics,
    setDirectorName,
    setTvVideo(video) {
      if (video && graphics.quality === 'performance') return false
      layout.setTvVideo(video)
      markActive()
      return true
    },
    trackTvScreen(enabled) {
      trackTvScreen = enabled
      if (!enabled) {
        tvScreenInView = false
        layout.setTvEmbedVisible(false)
        inputSurface.style.clipPath = ''
        onTvScreenTransform?.(null)
      } else markActive()
    },
    interact,
    setSuspendedWater(flag) {
      suspendedWater = Boolean(flag)
    },
    stopWalking,
    dispose() {
      canvas.removeEventListener('webglcontextlost', pauseRendering)
      canvas.removeEventListener('webglcontextrestored', resumeRendering)
      if (rafId) cancelAnimationFrame(rafId)
      resizeObserver.disconnect()
      layout.setTvVideo(null)
      environmentTarget?.dispose()
      renderer.dispose()
    },
  }
}
