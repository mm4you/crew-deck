import * as THREE from 'three'
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { OFFICE_BOUNDS } from './office-layout.js'

const UP = new THREE.Vector3(0, 1, 0)

const sharedGeos = {
  cup: new THREE.LatheGeometry([new THREE.Vector2(0, -3.5), new THREE.Vector2(3.1, -3.5), new THREE.Vector2(4, 3.8), new THREE.Vector2(3.55, 3.8), new THREE.Vector2(2.65, -2.7), new THREE.Vector2(0, -2.7)], 16),
  shadow: new THREE.CircleGeometry(0.27, 20),
}

function ellipsoid(x, y, z, rx, ry, rz) {
  return new THREE.SphereGeometry(1, 10, 8).scale(rx, ry, rz).translate(x, y, z)
}
const cupHandle = new THREE.TorusGeometry(2.2, 0.62, 6, 12).translate(4, 0, 0)
const gamepadBody = mergeGeometries([
  ellipsoid(0, 0, 0, 0.079, 0.015, 0.044),
  ellipsoid(-0.053, -0.006, -0.014, 0.028, 0.019, 0.038),
  ellipsoid(0.053, -0.006, -0.014, 0.028, 0.019, 0.038),
])
const gamepadButtons = mergeGeometries([-1, 1].map(side => ellipsoid(side * 0.038, 0.015, 0.006, 0.011, 0.006, 0.011)))

function makeLimbSolver(root, first, second, end) {
  const upperAxis = second.position.clone().normalize()
  const lowerAxis = end.position.clone().normalize()
  const length1 = second.position.length()
  const length2 = end.position.length()
  const origin = new THREE.Vector3()
  const direction = new THREE.Vector3()
  const pole = new THREE.Vector3()
  const joint = new THREE.Vector3()
  const aimVector = new THREE.Vector3()
  const parentRotation = new THREE.Quaternion()
  const reference = new THREE.Quaternion()
  const desired = new THREE.Quaternion()

  function aim(bone, axis, worldDirection, weight) {
    bone.parent.getWorldQuaternion(parentRotation).invert()
    desired.setFromUnitVectors(axis, worldDirection.applyQuaternion(parentRotation).normalize())
    bone.quaternion.slerp(desired, weight)
  }

  return (x, y, z, poleX, poleY, poleZ, endYaw, weight) => {
    first.getWorldPosition(origin)
    direction.set(x, y, z).applyMatrix4(root.matrixWorld).sub(origin)
    const scale = first.matrixWorld.getMaxScaleOnAxis()
    const upper = length1 * scale
    const lower = length2 * scale
    const distance = THREE.MathUtils.clamp(direction.length(), Math.abs(upper - lower) + 0.001, upper + lower - 0.001)
    direction.normalize()
    pole.set(poleX, poleY, poleZ).transformDirection(root.matrixWorld)
    pole.addScaledVector(direction, -pole.dot(direction)).normalize()
    const along = (upper * upper - lower * lower + distance * distance) / (2 * distance)
    joint.copy(direction).multiplyScalar(along).addScaledVector(pole, Math.sqrt(Math.max(0, upper * upper - along * along)))
    aim(first, upperAxis, aimVector.copy(joint), weight)
    aim(second, lowerAxis, direction.multiplyScalar(distance).sub(joint), weight)

    second.getWorldQuaternion(parentRotation).invert()
    reference.copy(root.quaternion).multiply(desired.setFromAxisAngle(UP, endYaw))
    end.quaternion.slerp(parentRotation.multiply(reference), weight)
  }
}

const poseClips = {
  stand: 'idle',
  walk: 'walk',
  sit_idle: 'sit',
  sit_work: 'sit_desk',
  sit_nap: 'sit',
  sit_game: 'sit_desk',
  sit_movie: 'sit_low',
  coffee: 'drink',
}

function createSkinnedAvatar(root, { asset, profile }) {
  const body = SkeletonUtils.clone(asset.scene)
  body.scale.setScalar(profile.scale ?? 1)
  const bones = {}
  body.traverse(node => {
    if (/^col_/.test(node.name)) node.visible = false
    if (node.isBone) bones[node.name.replace(/^mixamorig:?/i, '')] = node
    if (node.isSkinnedMesh) {
      node.castShadow = true
      node.receiveShadow = true
      node.frustumCulled = false
    }
  })
  const mixer = new THREE.AnimationMixer(body)
  const actions = new Map(asset.animations.map(clip => [clip.name.toLowerCase(), mixer.clipAction(clip)]))
  const idle = actions.get(profile.clips?.stand ?? poseClips.stand)
  const requiredBones = ['Hips', 'Head', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightArm', 'RightForeArm', 'RightHand']
  if (!idle || requiredBones.some(name => !bones[name])) throw new Error(`Avatar ${profile.id} is missing idle or required bones`)

  root.add(body)
  const cupMaterial = new THREE.MeshStandardMaterial({ color: 0xf2e8d9, roughness: 0.3 })
  const cup = new THREE.Mesh(sharedGeos.cup, cupMaterial)
  cup.add(new THREE.Mesh(cupHandle, cupMaterial))
  cup.scale.setScalar(0.01)
  cup.position.set(-0.07, 0.03, 0)
  cup.rotation.z = 0.25
  cup.visible = false
  bones.RightHand.add(cup)
  const gamepad = new THREE.Mesh(gamepadBody, new THREE.MeshStandardMaterial({ color: 0x20252a, roughness: 0.58 }))
  gamepad.add(new THREE.Mesh(gamepadButtons, new THREE.MeshStandardMaterial({ color: 0x6f9e97, roughness: 0.68 })))
  gamepad.position.set(0, 0.782, 0.33)
  gamepad.visible = false
  root.add(gamepad)

  const arms = [
    makeLimbSolver(root, bones.RightArm, bones.RightForeArm, bones.RightHand),
    makeLimbSolver(root, bones.LeftArm, bones.LeftForeArm, bones.LeftHand),
  ]
  const legs = ['Right', 'Left'].map(side => {
    const thigh = bones[`${side}UpLeg`]
    const knee = bones[`${side}Leg`]
    const ankle = bones[`${side}Foot`]
    if (!thigh || !knee || !ankle) return null
    return makeLimbSolver(root, thigh, knee, ankle)
  })
  const thighOffset = bones.LeftUpLeg?.position.y ?? -0.16
  let active = idle.play()
  let poseWeight = 0
  let elapsedInPose = 0
  let priorMode = null
  let wasStatic = false
  function update(mode, elapsed, dt, still) {
    if (still && wasStatic && priorMode === mode) return
    const clipName = profile.clips?.[mode] ?? poseClips[mode]
    const next = actions.get(clipName) ?? idle
    if (still) {
      mixer.stopAllAction()
      next.reset().setEffectiveWeight(1).play()
      active = next
      elapsed = dt = 0
    } else if (next !== active) {
      next.reset().setEffectiveWeight(1).play().crossFadeFrom(active, 0.22, false)
      active = next
    }
    wasStatic = Boolean(still)
    if (priorMode !== mode) {
      elapsedInPose = 0
      priorMode = mode
    }
    elapsedInPose += dt
    mixer.update(dt)

    const seated = mode.startsWith('sit_')
    poseWeight = THREE.MathUtils.lerp(poseWeight, Number(seated), still ? 1 : 1 - Math.exp(-dt * 9))
    cup.visible = mode === 'coffee'
    gamepad.visible = mode === 'sit_game'
    const couch = mode === 'sit_movie'
    const chairTop = couch ? 0.46 : 0.45
    const thighHeight = (bones.Hips.position.y + thighOffset) * body.scale.y
    body.position.y += (poseWeight * (chairTop + 0.062 - thighHeight) - body.position.y) * (still ? 1 : 1 - Math.exp(-dt * 14))
    if (mode === 'sit_nap') {
      bones.Head.rotation.x += (0.52 + Math.sin(elapsed * 1.6) * 0.025) * poseWeight
    }
    if (bones.Spine && (mode === 'sit_work' || mode === 'sit_nap')) bones.Spine.rotation.x += (mode === 'sit_work' ? 0.19 : 0.28) * poseWeight
    const handsOnProp = mode === 'sit_work' || mode === 'sit_game'
    if (!handsOnProp && poseWeight < 0.003) return
    root.updateWorldMatrix(true, false)
    const weight = still ? 1 : Math.min(1, elapsedInPose * 5)
    for (let i = 0; i < legs.length; i++) {
      const side = i * 2 - 1
      legs[i]?.(side * 0.104, 0.086, couch ? 0.36 : 0.29, 0, 0, 1, -side * 0.04, poseWeight)
    }
    if (mode === 'sit_game') {
      gamepad.rotation.z = Math.sin(elapsed * 3) * 0.08
      for (let i = 0; i < arms.length; i++) {
        const side = i * 2 - 1
        arms[i](side * 0.105, 0.78, 0.29, side * 0.6, -1, 0, -side * 2.16, weight)
      }
    } else if (mode === 'sit_work') {
      arms[0](0.015, 0.775 + Math.sin(elapsed * 9.5) * 0.006, 0.4, -0.48, -1, 0, Math.PI / 2, weight)
      arms[1](0.20, 0.779 + Math.sin(elapsed * 10.5) * 0.008, 0.4, 0.48, -1, 0, -Math.PI / 2, weight)
    }
  }

  return {
    id: profile.id,
    update,
    dispose() {
      mixer.stopAllAction()
      mixer.uncacheRoot(body)
      cupMaterial.dispose()
      gamepad.material.dispose()
      gamepad.children[0].material.dispose()
      root.remove(body, gamepad)
    },
  }
}

export function createCharacterRig(role, getAvatar, initialModel) {
  const root = new THREE.Group()
  const shadowMaterial = new THREE.MeshBasicMaterial({ color: 0x211d19, transparent: true, opacity: 0.22, depthWrite: false })
  const shadow = new THREE.Mesh(sharedGeos.shadow, shadowMaterial)
  shadow.rotation.x = -Math.PI / 2
  shadow.position.y = 0.012
  shadow.visible = false
  root.add(shadow)

  let body = null
  let requestedModel
  let requestVersion = 0
  let pending
  function setModel(name = '') {
    if (name === requestedModel) return pending
    requestedModel = name
    const version = ++requestVersion
    const request = getAvatar({ role, model: name })
    pending = Promise.resolve(request).then(avatar => {
      if (!avatar || version !== requestVersion || body?.id === avatar.profile.id) return
      const next = createSkinnedAvatar(root, avatar)
      body?.dispose()
      body = next
      shadow.visible = true
    }).catch(error => console.warn('CrewDeck avatar:', error.message))
    return pending
  }
  setModel(initialModel)

  return {
    root,
    setModel,
    applyPose: (mode, t, dt, still) => body?.update(mode, t, dt, still),
    dispose() {
      requestVersion++
      body?.dispose()
      shadowMaterial.dispose()
    },
  }
}
function shortestPath(waypoints, edges, startPos, goalPos) {
  const keys = Object.keys(waypoints)
  const nearest = pos => {
    let best = keys[0]
    let bestDist = Infinity
    for (const k of keys) {
      const d = waypoints[k].distanceToSquared(pos)
      if (d < bestDist) {
        bestDist = d
        best = k
      }
    }
    return best
  }
  const startNode = nearest(startPos)
  const goalNode = nearest(goalPos)
  if (startNode === goalNode) return [goalPos.clone()]

  const adj = new Map(keys.map(k => [k, []]))
  for (const [a, b] of edges) {
    const w = waypoints[a].distanceTo(waypoints[b])
    adj.get(a).push([b, w])
    adj.get(b).push([a, w])
  }

  const dist = new Map(keys.map(k => [k, Infinity]))
  const prev = new Map()
  const unvisited = new Set(keys)
  dist.set(startNode, 0)

  while (unvisited.size) {
    let u = null
    let minD = Infinity
    for (const k of unvisited) {
      const d = dist.get(k)
      if (d < minD) {
        minD = d
        u = k
      }
    }
    if (!u || u === goalNode) break
    unvisited.delete(u)
    for (const [v, w] of adj.get(u)) {
      if (!unvisited.has(v)) continue
      const alt = minD + w
      if (alt < dist.get(v)) {
        dist.set(v, alt)
        prev.set(v, u)
      }
    }
  }

  const chain = []
  let cur = goalNode
  while (cur) {
    chain.unshift(waypoints[cur].clone())
    cur = prev.get(cur)
  }
  chain.push(goalPos.clone())
  return chain
}

export function createDirectorController(scene, layout, getAvatar) {
  const rig = createCharacterRig('director', getAvatar)
  scene.add(rig.root)

  const state = {
    pos: new THREE.Vector3(-1.15, 0, 7.2),
    yaw: 0,
    floor: 0,
    sitSpot: null,
    coffeeTimer: 0,
    walkQueue: [],
    moving: false,
    name: 'Giám đốc',
  }
  rig.root.position.copy(state.pos)
  rig.root.rotation.y = Math.PI

  function canStand(px, py, pz) {
    const r = 0.28
    const { left, right, back, front, upperY, mezzRight, mezzFront } = OFFICE_BOUNDS
    const onStair = px >= -6.32 && px <= -4.68 && pz >= 4.1 && pz <= 9.35
    const level = py > 1.85 ? 1 : 0

    if (level === 1 && !onStair) {
      if (px < left + r || px > mezzRight - r || pz < back + r || pz > mezzFront - r) return false
    } else if (level === 0) {
      if (px < left + r || px > right - r || pz < back + r || pz > front - r) return false
    }

    for (const c of layout.colliders) {
      if (c.disabled || c.floor !== level) continue
      if (px > c.minX - r && px < c.maxX + r && pz > c.minZ - r && pz < c.maxZ + r) return false
    }
    return true
  }

  function updateStairElevation(px, pz, curY) {
    if (px >= -6.35 && px <= -4.65 && pz >= 4.2 && pz <= 9.3) {
      const f = THREE.MathUtils.clamp((9.2 - pz) / 4.9, 0, 1)
      return f * OFFICE_BOUNDS.upperY
    }
    return curY > 1.85 ? OFFICE_BOUNDS.upperY : 0
  }

  function step(dt, forward, strafe, cameraYaw, elapsed, reduceMotion) {
    state.moving = false
    if (forward !== 0 || strafe !== 0) {
      state.walkQueue.length = 0
    }
    if (state.coffeeTimer > 0) {
      state.coffeeTimer = Math.max(0, state.coffeeTimer - dt)
      rig.applyPose('coffee', elapsed, dt, reduceMotion)
      if (forward === 0 && strafe === 0 && !state.walkQueue.length) return
      state.coffeeTimer = 0
    }

    if (state.sitSpot) {
      const wantsToStand = forward !== 0 || strafe !== 0 || state.walkQueue.length > 0
      if (!wantsToStand || !standUp()) {
        rig.root.position.copy(state.sitSpot.pos)
        rig.root.rotation.y = state.sitSpot.rotY
        rig.applyPose(state.sitSpot.pose || 'sit_idle', elapsed, dt, reduceMotion)
        return
      }
    }

    let dx = 0
    let dz = 0
    if (forward !== 0 || strafe !== 0) {
      state.moving = true
      const len = Math.hypot(forward, strafe)
      const speed = 1.85 * dt / len
      dx = (Math.sin(cameraYaw) * forward + Math.cos(cameraYaw) * strafe) * speed
      dz = (-Math.cos(cameraYaw) * forward + Math.sin(cameraYaw) * strafe) * speed
    } else if (state.walkQueue.length) {
      const target = state.walkQueue[0]
      const tx = target.x - state.pos.x
      const tz = target.z - state.pos.z
      const dist = Math.hypot(tx, tz)
      const speed = 1.85 * dt
      if (dist <= 0.16) {
        state.walkQueue.shift()
      } else {
        state.moving = true
        const stepLen = Math.min(dist, speed)
        dx = (tx / dist) * stepLen
        dz = (tz / dist) * stepLen
      }
    }

    if (state.moving) {
      const prevX = state.pos.x
      const prevZ = state.pos.z
      const nx = state.pos.x + dx
      const nz = state.pos.z + dz
      const nyFromX = updateStairElevation(nx, state.pos.z, state.pos.y)
      if (canStand(nx, nyFromX, state.pos.z)) {
        state.pos.x = nx
        state.pos.y = nyFromX
      }
      const nyFromZ = updateStairElevation(state.pos.x, nz, state.pos.y)
      if (canStand(state.pos.x, nyFromZ, nz)) {
        state.pos.z = nz
        state.pos.y = nyFromZ
      }
      state.floor = state.pos.y > 1.85 ? 1 : 0

      if (state.walkQueue.length && Math.hypot(state.pos.x - prevX, state.pos.z - prevZ) < 0.001) {
        state.walkQueue.length = 0
        state.moving = false
      }

      if (Math.hypot(dx, dz) > 0.0001) {
        const targetAngle = Math.atan2(dx, dz)
        let diff = targetAngle - rig.root.rotation.y
        while (diff > Math.PI) diff -= Math.PI * 2
        while (diff < -Math.PI) diff += Math.PI * 2
        rig.root.rotation.y += diff * Math.min(1, dt * 12)
      }
    }

    rig.root.position.copy(state.pos)
    rig.applyPose(state.moving ? 'walk' : 'stand', elapsed, dt, reduceMotion && !state.moving)
  }

  function walkTo(point) {
    if (state.sitSpot && !standUp()) return
    state.coffeeTimer = 0
    const destFloor = point.y > 1.85 ? 1 : 0
    const queue = []
    if (destFloor !== state.floor) {
      const stairFoot = new THREE.Vector3(-5.5, 0, 9.25)
      const stairTop = new THREE.Vector3(-5.5, OFFICE_BOUNDS.upperY, 4.15)
      if (state.floor === 0) queue.push(stairFoot, stairTop)
      else queue.push(stairTop, stairFoot)
    }
    queue.push(point.clone())
    state.walkQueue = queue
  }

  function teleport(pos, yaw = 0) {
    state.sitSpot = null
    state.coffeeTimer = 0
    state.walkQueue.length = 0
    state.pos.copy(pos)
    state.floor = pos.y > 1.85 ? 1 : 0
    rig.root.position.copy(pos)
    rig.root.rotation.y = yaw + Math.PI
  }

  function getSeatExit(spot) {
    const isClear = point => point && Math.abs(point.y - spot.pos.y) < 0.4 && canStand(point.x, point.y, point.z)
    if (isClear(spot.standPos)) return spot.standPos
    if (isClear(spot.entryPos)) return spot.entryPos
    const candidate = new THREE.Vector3()
    for (const distance of [0.45, 0.65, 0.85, 1.05]) {
      for (let i = 0; i < 8; i++) {
        const angle = spot.rotY + i * Math.PI / 4
        candidate.copy(spot.pos)
        candidate.x += Math.sin(angle) * distance
        candidate.z += Math.cos(angle) * distance
        if (isClear(candidate)) return candidate
      }
    }
    return null
  }

  function standUp() {
    if (!state.sitSpot) return false
    const exit = getSeatExit(state.sitSpot)
    if (!exit) return false
    state.sitSpot = null
    state.pos.copy(exit)
    rig.root.position.copy(exit)
    return true
  }

  function sitAt(spot) {
    const seat = { ...spot, entryPos: state.pos.clone() }
    if (!getSeatExit(seat)) return false
    state.sitSpot = seat
    state.walkQueue.length = 0
    state.coffeeTimer = 0
    state.pos.copy(spot.pos)
    state.floor = spot.pos.y > 1.85 ? 1 : 0
    return true
  }

  function brewCoffee() {
    state.sitSpot = null
    state.walkQueue.length = 0
    state.pos.copy(layout.coffeeSpot.standPos)
    rig.root.position.copy(state.pos)
    rig.root.rotation.y = layout.coffeeSpot.standRotY
    state.coffeeTimer = 4.5
  }

  function getLabelPosition(outVec) {
    return outVec.copy(rig.root.position).add(new THREE.Vector3(0, 2.04, 0))
  }

  return {
    state,
    rig,
    step,
    walkTo,
    teleport,
    sitAt,
    standUp,
    brewCoffee,
    getLabelPosition,
  }
}

export function createAgentManager(scene, layout, getAvatar) {
  const agents = new Map()
  const leisureClaims = {
    coffee: null,
    movie0: null,
    movie1: null,
    game: null,
  }

  function releaseClaims(agentId) {
    for (const k of Object.keys(leisureClaims)) {
      if (leisureClaims[k] === agentId) leisureClaims[k] = null
    }
  }

  function pickLeisure(agentId, prevMode) {
    const choices = []
    if (!leisureClaims.coffee) choices.push('coffee')
    choices.push('nap')
    if (!leisureClaims.movie0 || !leisureClaims.movie1) choices.push('movie')
    if (!leisureClaims.game) choices.push('game')
    const filtered = choices.filter(c => c !== prevMode)
    const pool = filtered.length ? filtered : choices
    const pick = pool[Math.floor(Math.random() * pool.length)] || 'nap'

    releaseClaims(agentId)
    if (pick === 'coffee') {
      leisureClaims.coffee = agentId
      return { activity: 'coffee', targetPos: layout.coffeeSpot.agentWaitPos, targetRotY: layout.coffeeSpot.agentWaitRotY }
    }
    if (pick === 'movie') {
      if (!leisureClaims.movie0) {
        leisureClaims.movie0 = agentId
        return { activity: 'movie', targetPos: layout.movieSeats[0].pos, targetRotY: layout.movieSeats[0].rotY }
      }
      leisureClaims.movie1 = agentId
      return { activity: 'movie', targetPos: layout.movieSeats[1].pos, targetRotY: layout.movieSeats[1].rotY }
    }
    if (pick === 'game') {
      leisureClaims.game = agentId
      return { activity: 'game', targetPos: layout.gameSeat.pos, targetRotY: layout.gameSeat.rotY }
    }
    return { activity: 'nap', targetPos: null, targetRotY: null }
  }

  function syncAgents(agentList) {
    const activeIds = new Set(agentList.map(a => a.id))
    for (const [id, item] of agents.entries()) {
      if (!activeIds.has(id)) {
        releaseClaims(id)
        item.rig.dispose()
        scene.remove(item.rig.root)
        agents.delete(id)
      }
    }

    const usedSeats = new Set()
    for (const item of agents.values()) usedSeats.add(item.stationIdx)

    agentList.forEach((info, orderIdx) => {
      let entry = agents.get(info.id)
      if (!entry) {
        let stationIdx = layout.stations.findIndex((_, idx) => !usedSeats.has(idx))
        if (stationIdx < 0) stationIdx = orderIdx % layout.stations.length
        usedSeats.add(stationIdx)
        const station = layout.stations[stationIdx]
        const rig = createCharacterRig(info.provider || 'custom', getAvatar, info.model)
        rig.root.position.copy(station.seatPos)
        rig.root.rotation.y = station.seatRotY
        scene.add(rig.root)
        entry = {
          id: info.id,
          info,
          stationIdx,
          station,
          rig,
          pos: station.seatPos.clone(),
          path: [],
          activity: 'work',
          leisureTimer: 3 + (orderIdx % 4) * 2.2,
          seed: (orderIdx + 1) * 1.37,
          sceneActivityLabel: info.statusText || 'Chưa có tín hiệu',
        }
        agents.set(info.id, entry)
      }

      const prevStatus = entry.info.status
      entry.info = info
      entry.rig.setModel(info.model)
      entry.station.updateScreen(info)

      if (info.status === 'working' && (prevStatus !== 'working' || entry.activity !== 'work')) {
        releaseClaims(info.id)
        entry.activity = 'work'
        if (entry.pos.distanceTo(entry.station.seatPos) > 0.35) {
          entry.path = shortestPath(layout.waypoints, layout.edges, entry.pos, entry.station.approachPos)
          entry.path.push(entry.station.seatPos.clone())
        } else {
          entry.path = []
        }
      }
    })

    const occupied = new Set([...agents.values()].map(a => a.stationIdx))
    layout.stations.forEach((st, idx) => {
      if (!occupied.has(idx)) st.updateScreen(null)
    })
  }

  function step(dt, elapsed, reduceMotion) {
    let movieActive = false
    let gameActive = false
    let coffeeActive = false

    for (const entry of agents.values()) {
      const { info, station, rig } = entry
      const status = info.status

      if (reduceMotion) {
        if (entry.activity !== 'still') {
          releaseClaims(entry.id)
          entry.activity = 'still'
          entry.path.length = 0
          entry.pos.copy(station.seatPos)
          rig.root.position.copy(entry.pos)
          rig.root.rotation.y = station.seatRotY
        }
        rig.applyPose(status === 'working' ? 'sit_work' : 'sit_idle', elapsed, dt, true)
        entry.sceneActivityLabel = info.statusText || 'Chưa có tín hiệu'
        continue
      }

      if (status === 'idle') {
        entry.leisureTimer -= dt
        if (entry.leisureTimer <= 0 && !entry.path.length) {
          const picked = pickLeisure(entry.id, entry.activity)
          entry.activity = picked.activity
          entry.leisureTimer = 14 + Math.random() * 10
          if (picked.targetPos) {
            entry.path = shortestPath(layout.waypoints, layout.edges, entry.pos, picked.targetPos)
            entry.destRotY = picked.targetRotY
          } else {
            if (entry.pos.distanceTo(station.seatPos) > 0.35) {
              entry.path = shortestPath(layout.waypoints, layout.edges, entry.pos, station.approachPos)
              entry.path.push(station.seatPos.clone())
            }
            entry.destRotY = station.seatRotY
          }
        }
      } else if (status === 'working') {
        entry.activity = 'work'
      } else {
        if (entry.activity !== 'standby') {
          releaseClaims(entry.id)
          entry.activity = 'standby'
          if (entry.pos.distanceTo(station.seatPos) > 0.35) {
            entry.path = shortestPath(layout.waypoints, layout.edges, entry.pos, station.approachPos)
            entry.path.push(station.seatPos.clone())
          }
        }
      }

      if (entry.path.length) {
        const nextPt = entry.path[0]
        const dx = nextPt.x - entry.pos.x
        const dz = nextPt.z - entry.pos.z
        const dist = Math.hypot(dx, dz)
        const moveStep = 1.65 * dt
        if (dist <= moveStep) {
          entry.pos.copy(nextPt)
          entry.path.shift()
        } else {
          entry.pos.x += (dx / dist) * moveStep
          entry.pos.z += (dz / dist) * moveStep
          const targetYaw = Math.atan2(dx, dz)
          let diff = targetYaw - rig.root.rotation.y
          while (diff > Math.PI) diff -= Math.PI * 2
          while (diff < -Math.PI) diff += Math.PI * 2
          rig.root.rotation.y += diff * Math.min(1, dt * 10)
        }
        rig.root.position.copy(entry.pos)
        rig.applyPose('walk', elapsed + entry.seed, dt)
        entry.sceneActivityLabel = 'Đang di chuyển trong văn phòng'
        continue
      }

      if (status === 'working') {
        rig.root.position.copy(station.seatPos)
        rig.root.rotation.y = station.seatRotY
        rig.applyPose('sit_work', elapsed + entry.seed, dt)
        entry.sceneActivityLabel = 'Đang làm việc tại bàn'
      } else if (status === 'idle') {
        if (entry.activity === 'coffee') {
          coffeeActive = true
          rig.root.rotation.y = entry.destRotY ?? rig.root.rotation.y
          rig.applyPose('coffee', elapsed + entry.seed, dt)
          entry.sceneActivityLabel = 'Đang pha cà phê ở Pantry'
        } else if (entry.activity === 'movie') {
          movieActive = true
          rig.root.rotation.y = entry.destRotY ?? 0
          rig.applyPose('sit_movie', elapsed + entry.seed, dt)
          entry.sceneActivityLabel = 'Đang xem phim ở khu Sofa'
        } else if (entry.activity === 'game') {
          gameActive = true
          rig.root.rotation.y = entry.destRotY ?? Math.PI / 2
          rig.applyPose('sit_game', elapsed + entry.seed, dt)
          entry.sceneActivityLabel = 'Đang chơi game ở góc thư giãn'
        } else {
          rig.root.position.copy(station.seatPos)
          rig.root.rotation.y = station.seatRotY
          rig.applyPose('sit_nap', elapsed + entry.seed, dt)
          entry.sceneActivityLabel = 'Đang ngủ gục trên ghế'
        }
      } else {
        rig.root.position.copy(station.seatPos)
        rig.root.rotation.y = station.seatRotY
        rig.applyPose('sit_idle', elapsed + entry.seed, dt)
        entry.sceneActivityLabel = info.status === 'last_seen' ? 'Hoạt động gần nhất' : 'Chưa có tín hiệu'
      }
    }

    return { movieActive, gameActive, coffeeActive }
  }

  function getAgentStates() {
    return [...agents.values()].map(a => ({
      id: a.id,
      name: a.info.name,
      provider: a.info.provider,
      model: a.info.model,
      status: a.info.status,
      statusText: a.info.statusText,
      selected: a.info.selected,
      sceneActivityLabel: a.sceneActivityLabel,
      pos: a.pos.clone(),
      walking: a.path.length > 0,
      labelPos: new THREE.Vector3(a.pos.x, 2.04, a.pos.z),
    }))
  }

  function hasWalkingAgents() {
    for (const agent of agents.values()) {
      if (agent.path.length) return true
    }
    return false
  }

  return {
    syncAgents,
    step,
    getAgentStates,
    hasWalkingAgents,
  }
}
