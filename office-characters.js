import * as THREE from 'three'
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { OFFICE_BOUNDS, OFFICE_LOBBY, OFFICE_STAIRS } from './office-layout.js'
import { resolveAgentAppearances } from './agent-appearance.mjs'

const UP = new THREE.Vector3(0, 1, 0)

const sharedGeos = {
  cup: new THREE.LatheGeometry([new THREE.Vector2(0, -3.5), new THREE.Vector2(3.1, -3.5), new THREE.Vector2(4, 3.8), new THREE.Vector2(3.55, 3.8), new THREE.Vector2(2.65, -2.7), new THREE.Vector2(0, -2.7)], 16),
  shadow: new THREE.CircleGeometry(0.27, 20),
  glassesRim: new THREE.TorusGeometry(0.036, 0.0045, 6, 16),
  glassesBridge: new THREE.BoxGeometry(0.028, 0.006, 0.006),
  glassesTemple: new THREE.BoxGeometry(0.005, 0.006, 0.125),
  headband: new THREE.TorusGeometry(0.162, 0.009, 6, 20, Math.PI),
  earcup: new THREE.CylinderGeometry(0.038, 0.038, 0.022, 16),
  earcupRing: new THREE.TorusGeometry(0.034, 0.004, 6, 16),
  watchBand: new THREE.CylinderGeometry(0.049, 0.049, 0.024, 16),
  watchCase: new THREE.CylinderGeometry(0.017, 0.017, 0.008, 16),
  watchDial: new THREE.CircleGeometry(0.013, 14),
  neckBand: new THREE.TorusGeometry(0.092, 0.0085, 6, 18, Math.PI * 1.25),
}

const AVATAR_SWATCHES = {
  'crewdeck-it-tech.glb': {
    skin: [16, 18],
    lip: [21],
    hair: [23, 25],
    hairDark: [26],
    shirtLight: [1],
    shirtMid: [0, 9, 17],
    shirtDark: [],
    accentLight: [],
    accentMid: [10],
    accentDark: [11],
    pants: [2],
  },
  'crewdeck-it-tech-f.glb': {
    skin: [11],
    lip: [12],
    hair: [14, 16],
    hairDark: [18],
    shirtLight: [0],
    shirtMid: [5],
    shirtDark: [],
    accentLight: [17],
    accentMid: [6],
    accentDark: [7],
    pants: [1],
  },
  'crewdeck-office-clerk.glb': {
    skin: [22],
    lip: [23],
    hair: [25, 27],
    hairDark: [],
    shirtLight: [7],
    shirtMid: [4, 5],
    shirtDark: [6, 8, 9],
    accentLight: [],
    accentMid: [11, 16],
    accentDark: [12, 17, 18],
    pants: [2],
  },
}

const AVATAR_ACCESSORY_FIT = {
  'crewdeck-it-tech.glb': { headY: 0.138, eyeZ: 0.172, earX: 0.162, headScale: 1, chestZ: 0.136, forearmX: 0.145, wristScale: 1.0 },
  'crewdeck-it-tech-f.glb': { headY: 0.128, eyeZ: 0.156, earX: 0.150, headScale: 0.93, chestZ: 0.128, forearmX: 0.136, wristScale: 0.86 },
  'crewdeck-office-clerk.glb': { headY: 0.134, eyeZ: 0.170, earX: 0.160, headScale: 0.98, chestZ: 0.163, forearmX: 0.144, wristScale: 1.24 },
}

function paintSwatches(ctx, indices, color) {
  if (!indices?.length || !color) return
  ctx.fillStyle = color
  for (const idx of indices) ctx.fillRect(idx * 16, 0, 16, 16)
}

function recolorAvatarMaterials(body, file, appearance) {
  const layout = AVATAR_SWATCHES[file]
  if (!layout || !appearance) return () => {}
  const clones = []
  const textures = []
  const clonedBySource = new Map()

  body.traverse(node => {
    if (!node.isSkinnedMesh || !node.material) return
    const mats = Array.isArray(node.material) ? node.material : [node.material]
    const nextMats = mats.map(srcMat => {
      if (clonedBySource.has(srcMat)) return clonedBySource.get(srcMat)
      const img = srcMat.map?.image
      if (!img?.width || !img?.height) return srcMat
      const canvas = document.createElement('canvas')
      canvas.width = img.width
      canvas.height = img.height
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0)
      paintSwatches(ctx, layout.skin, appearance.skin.hex)
      paintSwatches(ctx, layout.lip, appearance.skin.lip)
      paintSwatches(ctx, layout.hair, appearance.hair.hex)
      paintSwatches(ctx, layout.hairDark, appearance.hair.dark)
      paintSwatches(ctx, layout.shirtLight, appearance.accent.light)
      paintSwatches(ctx, layout.shirtMid, appearance.accent.mid)
      paintSwatches(ctx, layout.shirtDark, appearance.accent.dark)
      paintSwatches(ctx, layout.accentLight, appearance.accent.light)
      paintSwatches(ctx, layout.accentMid, appearance.accent.dark)
      paintSwatches(ctx, layout.accentDark, appearance.accent.dark)
      paintSwatches(ctx, layout.pants, appearance.pants.hex)

      const tex = new THREE.CanvasTexture(canvas)
      tex.colorSpace = THREE.SRGBColorSpace
      tex.flipY = srcMat.map.flipY
      tex.minFilter = srcMat.map.minFilter
      tex.magFilter = srcMat.map.magFilter
      tex.wrapS = srcMat.map.wrapS
      tex.wrapT = srcMat.map.wrapT
      tex.needsUpdate = true
      textures.push(tex)

      const mat = srcMat.clone()
      mat.map = tex
      mat.needsUpdate = true
      clones.push(mat)
      clonedBySource.set(srcMat, mat)
      return mat
    })
    node.material = Array.isArray(node.material) ? nextMats : nextMats[0]
  })

  return () => {
    for (const mat of clones) mat.dispose()
    for (const tex of textures) tex.dispose()
  }
}

function attachAccessory(bones, file, appearance) {
  if (!appearance) return () => {}
  const fit = AVATAR_ACCESSORY_FIT[file] || AVATAR_ACCESSORY_FIT['crewdeck-it-tech.glb']
  const mats = []
  const attached = []
  const mkMat = (color, roughness = 0.45, metalness = 0.15) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness, metalness })
    mats.push(m)
    return m
  }
  const addPart = (bone, obj) => {
    bone.add(obj)
    attached.push([bone, obj])
  }

  const kind = appearance.accessory === 'glasses' && file === 'crewdeck-it-tech.glb' ? 'watch' : appearance.accessory

  if (kind === 'glasses') {
    const group = new THREE.Group()
    const frameMat = mkMat(0x1b2024, 0.35, 0.55)
    for (const side of [-1, 1]) {
      const rim = new THREE.Mesh(sharedGeos.glassesRim, frameMat)
      rim.position.set(side * 0.048, fit.headY, fit.eyeZ)
      group.add(rim)
      const temple = new THREE.Mesh(sharedGeos.glassesTemple, frameMat)
      temple.position.set(side * 0.088, fit.headY + 0.003, fit.eyeZ - 0.062)
      group.add(temple)
    }
    const bridge = new THREE.Mesh(sharedGeos.glassesBridge, frameMat)
    bridge.position.set(0, fit.headY + 0.004, fit.eyeZ)
    group.add(bridge)
    group.scale.setScalar(fit.headScale)
    addPart(bones.Head, group)
  } else if (kind === 'headphones') {
    const group = new THREE.Group()
    const bandMat = mkMat(0x23282c, 0.55, 0.2)
    const accentMat = mkMat(appearance.accent.hex, 0.42, 0.25)
    const band = new THREE.Mesh(sharedGeos.headband, bandMat)
    band.position.set(0, fit.headY + 0.005, 0.004)
    group.add(band)
    for (const side of [-1, 1]) {
      const cup = new THREE.Mesh(sharedGeos.earcup, bandMat)
      cup.rotation.z = Math.PI / 2
      cup.position.set(side * fit.earX, fit.headY - 0.005, 0.005)
      group.add(cup)
      const ring = new THREE.Mesh(sharedGeos.earcupRing, accentMat)
      ring.rotation.y = side * (Math.PI / 2)
      ring.position.set(side * (fit.earX + 0.011), fit.headY - 0.005, 0.005)
      group.add(ring)
    }
    addPart(bones.Head, group)
  } else if (kind === 'watch' && bones.LeftForeArm) {
    const group = new THREE.Group()
    const strapMat = mkMat(0x202528, 0.65, 0.1)
    const bezelMat = mkMat(appearance.accent.hex, 0.32, 0.55)
    const dialMat = mkMat(0xf4f2ec, 0.4, 0.05)
    const band = new THREE.Mesh(sharedGeos.watchBand, strapMat)
    band.rotation.z = Math.PI / 2
    band.scale.set(fit.wristScale, 1, fit.wristScale)
    const watchCase = new THREE.Mesh(sharedGeos.watchCase, bezelMat)
    watchCase.position.set(0, 0.050 * fit.wristScale, 0)
    const dial = new THREE.Mesh(sharedGeos.watchDial, dialMat)
    dial.rotation.x = -Math.PI / 2
    dial.position.set(0, 0.0545 * fit.wristScale, 0)
    group.add(band, watchCase, dial)
    group.position.set(fit.forearmX, 0, 0)
    addPart(bones.LeftForeArm, group)
  } else if (kind === 'neck_headphones' && bones.Spine2) {
    const group = new THREE.Group()
    const bandMat = mkMat(0x23282c, 0.55, 0.2)
    const accentMat = mkMat(appearance.accent.hex, 0.42, 0.25)
    const band = new THREE.Mesh(sharedGeos.neckBand, bandMat)
    band.position.set(0, 0.155, -0.005)
    band.rotation.set(Math.PI * 0.46, 0, -Math.PI * 0.125)
    group.add(band)
    for (const side of [-1, 1]) {
      const cup = new THREE.Mesh(sharedGeos.earcup, bandMat)
      cup.rotation.set(0.25, side * 0.32, Math.PI / 2)
      cup.position.set(side * 0.082, 0.125, fit.chestZ - 0.022)
      group.add(cup)
      const ring = new THREE.Mesh(sharedGeos.earcupRing, accentMat)
      ring.rotation.set(0.25, side * (Math.PI / 2 + 0.32), 0)
      ring.position.set(side * 0.091, 0.125, fit.chestZ - 0.020)
      group.add(ring)
    }
    addPart(bones.Spine2, group)
  }

  return () => {
    for (const [bone, obj] of attached) bone.remove(obj)
    for (const m of mats) m.dispose()
  }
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
  coffee_put_down: 'idle',
}

const cupSetDownTime = 0.68

function createSkinnedAvatar(root, { asset, profile }, appearance = null) {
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

  const disposeRecolor = recolorAvatarMaterials(body, profile.file, appearance)
  const disposeAccessory = attachAccessory(bones, profile.file, appearance)

  root.add(body)
  const cupMaterial = new THREE.MeshStandardMaterial({ color: 0xf2e8d9, roughness: 0.3 })
  const cup = new THREE.Mesh(sharedGeos.cup, cupMaterial)
  cup.name = 'held-coffee-cup'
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
  const legLen = ((bones.LeftLeg?.position.length() || 0.34) + (bones.LeftFoot?.position.length() || 0.31)) * body.scale.y
  const walkAction = actions.get(profile.clips?.walk ?? poseClips.walk)
  const walkDuration = walkAction?.getClip()?.duration || 1
  const walkRefSpeed = Math.max(0.6, (4 * legLen * Math.sin(0.435)) / walkDuration)
  let currentWalkScale = 1
  let active = idle.play()
  let poseWeight = 0
  let elapsedInPose = 0
  let priorMode = null
  let wasStatic = false
  function update(mode, elapsed, dt, still, moveSpeed = null) {
    if (still && wasStatic && priorMode === mode) return
    const clipName = profile.clips?.[mode] ?? poseClips[mode]
    const next = actions.get(clipName) ?? idle
    if (still) {
      mixer.stopAllAction()
      next.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).play()
      active = next
      currentWalkScale = 1
      elapsed = dt = 0
    } else if (next !== active) {
      next.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).play().crossFadeFrom(active, 0.20, false)
      active = next
    }
    if (!still && mode === 'walk') {
      const targetScale = moveSpeed != null ? THREE.MathUtils.clamp(moveSpeed / walkRefSpeed, 0.35, 1.85) : 1
      currentWalkScale = THREE.MathUtils.lerp(currentWalkScale, targetScale, 1 - Math.exp(-dt * 14))
      next.setEffectiveTimeScale(currentWalkScale)
    } else {
      currentWalkScale = 1
      if (!still) next.setEffectiveTimeScale(1)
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
    cup.visible = mode === 'coffee' || (mode === 'coffee_put_down' && elapsedInPose < cupSetDownTime)
    gamepad.visible = mode === 'sit_game'
    const couch = mode === 'sit_movie'
    const chairTop = couch ? 0.46 : 0.45
    const thighHeight = (bones.Hips.position.y + thighOffset) * body.scale.y
    body.position.y += (poseWeight * (chairTop + 0.062 - thighHeight) - body.position.y) * (still ? 1 : 1 - Math.exp(-dt * 14))
    if (mode === 'sit_nap') {
      bones.Head.rotation.x += (0.52 + Math.sin(elapsed * 1.6) * 0.025) * poseWeight
    }
    if (bones.Spine && (mode === 'sit_work' || mode === 'sit_nap')) bones.Spine.rotation.x += (mode === 'sit_work' ? 0.19 : 0.28) * poseWeight
    const handsOnProp = mode === 'sit_work' || mode === 'sit_game' || mode === 'coffee_put_down'
    if (!handsOnProp && poseWeight < 0.003) return
    root.updateWorldMatrix(true, false)
    const weight = still ? 1 : Math.min(1, elapsedInPose * 5)
    const ankleHeight = couch ? 0.116 : mode === 'sit_game' ? 0.113 : 0.100
    for (let i = 0; i < legs.length; i++) {
      const side = i * 2 - 1
      legs[i]?.(side * 0.104, ankleHeight, couch ? 0.36 : 0.29, 0, 0, 1, -side * 0.04, poseWeight)
    }
    if (mode === 'coffee_put_down') {
      arms[0](-0.16, 1.105, 0.54, -0.75, -1, 0, 0, weight)
    } else if (mode === 'sit_game') {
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
    appearanceKey: appearance?.key || '',
    update,
    reach(target, weight) {
      root.worldToLocal(target)
      arms[0](target.x, target.y + 0.015, target.z - 0.042, -0.45, -1, 0, 0, weight)
    },
    getWalkTelemetry: () => ({ walkScale: currentWalkScale, walkRefSpeed }),
    dispose() {
      mixer.stopAllAction()
      mixer.uncacheRoot(body)
      disposeAccessory()
      disposeRecolor()
      cupMaterial.dispose()
      gamepad.material.dispose()
      gamepad.children[0].material.dispose()
      root.remove(body, gamepad)
    },
  }
}

export function createCharacterRig(role, getAvatar, initialModel, initialAppearance = null) {
  const root = new THREE.Group()
  const shadowMaterial = new THREE.MeshBasicMaterial({ color: 0x211d19, transparent: true, opacity: 0.22, depthWrite: false })
  const shadow = new THREE.Mesh(sharedGeos.shadow, shadowMaterial)
  shadow.rotation.x = -Math.PI / 2
  shadow.position.y = 0.012
  shadow.visible = false
  root.add(shadow)

  let body = null
  let requestedKey
  let requestVersion = 0
  let pending
  function setModel(name = '', appearance = null) {
    const appKey = appearance?.key || ''
    const nextKey = `${name || ''}|${appKey}`
    if (nextKey === requestedKey) return pending
    requestedKey = nextKey
    const version = ++requestVersion
    const request = getAvatar({ role, model: name })
    pending = Promise.resolve(request).then(avatar => {
      if (!avatar || version !== requestVersion) return
      if (body?.id === avatar.profile.id && body?.appearanceKey === appKey) return
      const next = createSkinnedAvatar(root, avatar, appearance)
      body?.dispose()
      body = next
      shadowDirty = true
      shadow.visible = true
    }).catch(error => console.warn('CrewDeck avatar:', error.message))
    return pending
  }
  const shadowPosition = new THREE.Vector3()
  let shadowYaw, shadowPose, pose
  let shadowDirty = true
  setModel(initialModel, initialAppearance)

  return {
    root,
    setModel,
    applyPose(mode, t, dt, still, moveSpeed = null) {
      pose = mode
      body?.update(mode, t, dt, still, moveSpeed)
    },
    consumeShadowChange() {
      if (!shadowDirty && shadowPose === pose && shadowPosition.equals(root.position) && Math.abs(shadowYaw - root.rotation.y) < 0.01) return false
      shadowPosition.copy(root.position)
      shadowYaw = root.rotation.y
      shadowPose = pose
      shadowDirty = false
      return true
    },
    reach: (target, weight) => body?.reach(target, weight),
    getWalkTelemetry: () => body?.getWalkTelemetry?.() ?? { walkScale: 1, walkRefSpeed: 1 },
    dispose() {
      requestVersion++
      body?.dispose()
      shadowMaterial.dispose()
    },
  }
}
const clearance = 0.28
function canStand(layout, px, py, pz) {
  const r = clearance
  const { left, right, back, front, mezzRight, mezzFront } = OFFICE_BOUNDS
  const stairs = OFFICE_STAIRS
  const onStair = px >= stairs.left + r && px <= stairs.right - r && pz >= stairs.topZ - r && pz <= stairs.footZ + r
  if (py > 0.06 && py < OFFICE_BOUNDS.upperY - 0.06 && !onStair) return false
  const level = py > 1.85 ? 1 : 0

  if (level === 1 && !onStair) {
    if (px < left + r || px > mezzRight - r || pz < back + r || pz > mezzFront - r) return false
  } else if (level === 0) {
    if (pz > front) {
      if (Math.abs(px) > OFFICE_LOBBY.halfWidth - r || pz > OFFICE_LOBBY.front - r) return false
    } else if (px < left + r || px > right - r || pz < back + r) return false
  }

  for (const c of layout.colliders) {
    if (c.disabled || c.floor !== level) continue
    if (px > c.minX - r && px < c.maxX + r && pz > c.minZ - r && pz < c.maxZ + r) return false
  }
  return true
}

function findWalkingRoute(layout, start, end, cornerRoom = 0.22) {
  if (!canStand(layout, end.x, end.y, end.z)) return null
  const floor = end.y > 1.85 ? 1 : 0
  const blocked = layout.colliders.filter(box => !box.disabled && box.floor === floor)
  const lineClear = (from, to) => {
    const dx = to.x - from.x
    const dz = to.z - from.z
    const count = Math.ceil(Math.hypot(dx, dz) / 0.055)
    for (let i = 1; i <= count; i++) {
      if (!canStand(layout, from.x + dx * i / count, end.y, from.z + dz * i / count)) return false
    }
    return true
  }
  if (lineClear(start, end)) return [end.clone()]

  // Use corners just outside padded obstacles so the walking controller can round them.
  const nodes = [start, end]
  const margin = clearance + cornerRoom
  for (const box of blocked) {
    for (const x of [box.minX - margin, box.maxX + margin]) {
      for (const z of [box.minZ - margin, box.maxZ + margin]) {
        if (canStand(layout, x, end.y, z)) nodes.push(new THREE.Vector3(x, end.y, z))
      }
    }
  }
  const cost = nodes.map(() => Infinity)
  const previous = nodes.map(() => -1)
  const visited = new Set()
  cost[0] = 0
  while (visited.size < nodes.length) {
    let current = -1
    let estimate = Infinity
    for (let i = 0; i < nodes.length; i++) {
      const total = cost[i] + nodes[i].distanceTo(end)
      if (!visited.has(i) && total < estimate) { current = i; estimate = total }
    }
    if (current === -1) return null
    if (current === 1) {
      const route = []
      for (let i = current; i > 0; i = previous[i]) route.unshift(nodes[i].clone())
      return route
    }
    visited.add(current)
    for (let i = 1; i < nodes.length; i++) {
      const nextCost = cost[current] + nodes[current].distanceTo(nodes[i])
      if (!visited.has(i) && nextCost < cost[i] && lineClear(nodes[current], nodes[i])) {
        cost[i] = nextCost
        previous[i] = current
      }
    }
  }
  return null
}

function dampAngle(current, target, rate, dt) {
  let diff = target - current
  while (diff > Math.PI) diff -= Math.PI * 2
  while (diff < -Math.PI) diff += Math.PI * 2
  return current + diff * (1 - Math.exp(-Math.max(0, dt) * rate))
}

function createSeatMotion(rig, seat, from, to, sitting) {
  const angle = seat.rotY - rig.root.rotation.y
  const turn = Math.atan2(Math.sin(angle), Math.cos(angle))
  return {
    seat, from: from.clone(), to: to.clone(), sitting, time: 0,
    initialYaw: rig.root.rotation.y,
    turn, turnTime: sitting ? Math.abs(turn) / 7 : 0,
    slideTime: Math.max(0.62, from.distanceTo(to) / 1.3),
    chairOrigin: seat.chair?.position.clone(),
  }
}

function advanceSeatMotion(rig, pos, motion, dt, elapsed) {
  const { seat, from, to, sitting, turnTime, slideTime, chairOrigin } = motion
  motion.time += dt
  const turn = THREE.MathUtils.smoothstep(motion.time, 0, Math.max(turnTime, 0.001))
  const slide = THREE.MathUtils.smoothstep(motion.time - turnTime, 0, slideTime)
  rig.root.rotation.y = motion.initialYaw + motion.turn * turn
  if (slide >= 1) pos.copy(to)
  else pos.lerpVectors(from, to, slide)
  if (chairOrigin) {
    const travel = Math.sin(slide * Math.PI) * 0.075
    seat.chair.position.set(chairOrigin.x - Math.sin(seat.rotY) * travel, chairOrigin.y, chairOrigin.z - Math.cos(seat.rotY) * travel)
  }
  rig.root.position.copy(pos)
  const lowering = motion.time > turnTime + slideTime * 0.18
  rig.applyPose(sitting === lowering ? seat.pose || 'sit_idle' : 'stand', elapsed, dt)
  return slide >= 1
}

function resetSeatChair(motion) {
  if (motion?.chairOrigin) motion.seat.chair.position.copy(motion.chairOrigin)
}

export function createDirectorController(scene, layout, getAvatar) {
  const rig = createCharacterRig('director', getAvatar)
  scene.add(rig.root)

  const state = {
    pos: new THREE.Vector3(-1.15, 0, 7.2),
    vel: new THREE.Vector3(),
    speed: 0,
    maxSpeed: 1.85,
    yaw: 0,
    floor: 0,
    sitSpot: null,
    seatMotion: null,
    seatApproach: null,
    controlMotion: null,
    coffeeTimer: 0,
    walkQueue: [],
    moving: false,
    name: 'Giám đốc',
  }
  rig.root.position.copy(state.pos)
  rig.root.rotation.y = Math.PI

  // Ground-floor routes must go around the flight. Only a stair transition can use its center lane.
  const stairs = OFFICE_STAIRS
  const groundLayout = { colliders: [...layout.colliders, {
    minX: stairs.left, maxX: stairs.right, minZ: stairs.topZ, maxZ: stairs.footZ, floor: 0,
  }] }

  function updateStairElevation(px, pz, curY) {
    const { left, right, topZ, footZ } = OFFICE_STAIRS
    if (px >= left + clearance && px <= right - clearance && pz >= topZ - clearance && pz <= footZ + clearance) {
      const f = THREE.MathUtils.clamp((footZ - pz) / (footZ - topZ), 0, 1)
      return f * OFFICE_BOUNDS.upperY
    }
    return curY > 1.85 ? OFFICE_BOUNDS.upperY : 0
  }

  function cancelControlMotion() {
    state.controlMotion?.control.move?.(0)
    state.controlMotion = null
  }

  function operateControl(control, activate) {
    if (state.controlMotion || state.sitSpot || state.seatMotion) return false
    const route = findWalkingRoute(groundLayout, state.pos, control.access)
    if (!route) return false
    state.walkQueue = route
    state.seatApproach = null
    state.controlMotion = { control, activate, time: 0, hand: new THREE.Vector3() }
    return true
  }

  function signalDoor({ pos: position, door }, activate) {
    if (state.controlMotion || state.sitSpot || state.seatMotion) return false
    const side = state.pos.z >= position.z ? 1 : -1
    const access = position.clone()
    // The entrance swings inward, both room doors swing toward the corridor.
    const swingsTowardDirector = door.pairedPivot ? side < 0 : side > 0
    access.z += side * (swingsTowardDirector ? 1.48 : 0.84)
    const target = access.clone()
    target.y += 1.41
    target.z -= side * 0.37
    target.x += side * 0.18
    return operateControl({ access, target, yaw: side > 0 ? Math.PI : 0, wave: side }, activate)
  }

  function stepControlMotion(dt, elapsed, reduceMotion) {
    const motion = state.controlMotion
    const { control, hand } = motion
    if (state.pos.distanceTo(control.access) > 0.16) {
      cancelControlMotion()
      return
    }
    state.vel.set(0, 0, 0)
    state.speed = 0
    motion.time += dt
    const time = motion.time
    rig.root.rotation.y = dampAngle(rig.root.rotation.y, control.yaw, 16, dt)
    rig.applyPose('stand', elapsed, dt, false)
    const smooth = THREE.MathUtils.smoothstep
    const reach = smooth(time, 0.13, 0.44) * (1 - smooth(time, 0.81, 1.12))
    const pull = control.move ? 0.26 * smooth(time, 0.44, 0.76) * (1 - smooth(time, 0.81, 1.10)) : 0
    control.move?.(pull)
    hand.copy(control.target)
    if (control.wave) hand.x += control.wave * 0.12 * Math.sin((time - 0.46) * 12)
    hand.y -= pull
    rig.reach(hand, reach)
    if (motion.activate && (reduceMotion || time >= 0.46)) {
      motion.activate()
      motion.activate = null
    }
    if (reduceMotion || time >= 1.12) cancelControlMotion()
  }

  function step(dt, forward, strafe, cameraYaw, elapsed, reduceMotion) {
    state.moving = false
    const walkingByKey = forward !== 0 || strafe !== 0
    if (walkingByKey) {
      cancelControlMotion()
      state.walkQueue.length = 0
      state.seatApproach = null
    }
    if (state.controlMotion && !state.walkQueue.length) {
      stepControlMotion(dt, elapsed, reduceMotion)
      return
    }
    if (state.seatMotion) {
      stepSeatMotion(dt, elapsed)
      return
    }
    if (state.seatApproach && !state.walkQueue.length) {
      const { seat, access } = state.seatApproach
      state.seatApproach = null
      if (state.pos.distanceTo(access) <= 0.15) {
        startSeatMotion(seat, state.pos, seat.pos, true)
        stepSeatMotion(dt, elapsed)
        return
      }
    }
    if (state.coffeeTimer > 0) {
      state.coffeeTimer = Math.max(0, state.coffeeTimer - dt)
      state.vel.set(0, 0, 0)
      state.speed = 0
      rig.applyPose('coffee', elapsed, dt, reduceMotion)
      if (forward === 0 && strafe === 0 && !state.walkQueue.length) return
      state.coffeeTimer = 0
    }

    if (state.sitSpot) {
      const wantsToStand = walkingByKey || state.walkQueue.length > 0
      if (!wantsToStand || !standUp()) {
        state.vel.set(0, 0, 0)
        state.speed = 0
        rig.root.position.copy(state.sitSpot.pos)
        rig.root.rotation.y = state.sitSpot.rotY
        rig.applyPose(state.sitSpot.pose || 'sit_idle', elapsed, dt, reduceMotion)
        return
      }
      stepSeatMotion(dt, elapsed)
      return
    }

    let desiredVx = 0
    let desiredVz = 0
    if (forward !== 0 || strafe !== 0) {
      const len = Math.hypot(forward, strafe)
      const factor = state.maxSpeed / len
      desiredVx = (Math.sin(cameraYaw) * forward + Math.cos(cameraYaw) * strafe) * factor
      desiredVz = (-Math.cos(cameraYaw) * forward + Math.sin(cameraYaw) * strafe) * factor
    } else if (state.walkQueue.length) {
      while (state.walkQueue.length > 1 && Math.hypot(state.walkQueue[0].x - state.pos.x, state.walkQueue[0].z - state.pos.z) <= 0.28) {
        state.walkQueue.shift()
      }
      const target = state.walkQueue[0]
      const tx = target.x - state.pos.x
      const tz = target.z - state.pos.z
      const dist = Math.hypot(tx, tz)
      if (state.walkQueue.length === 1 && dist <= 0.10) {
        state.walkQueue.shift()
      } else if (dist > 0.001) {
        const targetSpeed = state.walkQueue.length === 1
          ? state.maxSpeed * THREE.MathUtils.clamp(dist / 0.65, 0.22, 1)
          : state.maxSpeed
        desiredVx = (tx / dist) * targetSpeed
        desiredVz = (tz / dist) * targetSpeed
      }
    }

    const hasDesired = Math.hypot(desiredVx, desiredVz) > 0.01
    const accelRate = hasDesired ? 11.5 : 13.5
    const velBlend = reduceMotion ? 1 : 1 - Math.exp(-dt * accelRate)
    state.vel.x = THREE.MathUtils.lerp(state.vel.x, desiredVx, velBlend)
    state.vel.z = THREE.MathUtils.lerp(state.vel.z, desiredVz, velBlend)
    if (!hasDesired && Math.hypot(state.vel.x, state.vel.z) < 0.04) {
      state.vel.set(0, 0, 0)
    }

    const reqDx = state.vel.x * dt
    const reqDz = state.vel.z * dt
    const prevX = state.pos.x
    const prevZ = state.pos.z
    if (Math.abs(reqDx) > 1e-6 || Math.abs(reqDz) > 1e-6) {
      const nx = state.pos.x + reqDx
      const nz = state.pos.z + reqDz
      const nyFromX = updateStairElevation(nx, state.pos.z, state.pos.y)
      if (Math.abs(nyFromX - state.pos.y) <= 0.12 && canStand(layout, nx, nyFromX, state.pos.z)) {
        state.pos.x = nx
        state.pos.y = nyFromX
      } else if (Math.abs(reqDx) > 0.002) {
        state.vel.x = 0
      }
      const nyFromZ = updateStairElevation(state.pos.x, nz, state.pos.y)
      if (Math.abs(nyFromZ - state.pos.y) <= 0.14 && canStand(layout, state.pos.x, nyFromZ, nz)) {
        state.pos.z = nz
        state.pos.y = nyFromZ
      } else if (Math.abs(reqDz) > 0.002) {
        state.vel.z = 0
      }
      state.floor = state.pos.y > 1.85 ? 1 : 0
    }

    const actualDx = state.pos.x - prevX
    const actualDz = state.pos.z - prevZ
    const actualDist = Math.hypot(actualDx, actualDz)
    const actualSpeed = dt > 0.0001 ? actualDist / dt : 0
    if (state.walkQueue.length && actualDist < 0.0008 && hasDesired) {
      state.walkQueue.length = 0
      state.vel.set(0, 0, 0)
      state.speed = 0
      state.moving = false
    } else {
      state.speed = actualSpeed
      state.moving = actualSpeed > 0.08
    }

    if (state.moving) {
      rig.root.rotation.y = dampAngle(rig.root.rotation.y, Math.atan2(actualDx, actualDz), 11, dt)
    }

    rig.root.position.copy(state.pos)
    rig.applyPose(state.moving ? 'walk' : 'stand', elapsed, dt, reduceMotion && !state.moving, state.speed)
  }

  function walkTo(point) {
    cancelControlMotion()
    state.seatApproach = null
    if (state.sitSpot && !standUp()) return
    state.coffeeTimer = 0
    const destFloor = point.y > 1.85 ? 1 : 0
    const { x, topZ, footZ } = OFFICE_STAIRS
    const stairFoot = new THREE.Vector3(x, 0, footZ + 0.36)
    const stairTop = new THREE.Vector3(x, OFFICE_BOUNDS.upperY, topZ - 0.48)
    const start = state.seatMotion?.to || state.pos
    const onRamp = start.y > 0.06 && start.y < OFFICE_BOUNDS.upperY - 0.06
    const toRamp = point.y > 0.06 && point.y < OFFICE_BOUNDS.upperY - 0.06
    const upperRoute = (from, to) => findWalkingRoute(layout, from, to) || []
    const groundRoute = (from, to) => findWalkingRoute(groundLayout, from, to) || []
    if (onRamp && toRamp) state.walkQueue = [point.clone()]
    else if (toRamp) {
      const head = state.floor ? upperRoute(start, stairTop) : groundRoute(start, stairFoot)
      state.walkQueue = head.length ? [...head, point.clone()] : []
    } else if (destFloor) {
      if (onRamp || !state.floor) {
        const tail = upperRoute(stairTop, point)
        const head = onRamp ? [] : groundRoute(start, stairFoot)
        state.walkQueue = (onRamp || head.length) && tail.length ? [...head, stairTop, ...tail] : []
      } else state.walkQueue = upperRoute(start, point)
    } else if (onRamp || state.floor) {
      const head = onRamp ? [] : upperRoute(start, stairTop)
      const tail = groundRoute(stairFoot, point)
      state.walkQueue = (onRamp || head.length) && tail.length ? [...head, stairFoot, ...tail] : []
    } else state.walkQueue = groundRoute(start, point)
  }

  function teleport(pos, yaw = 0) {
    cancelControlMotion()
    cancelSeatMotion()
    state.sitSpot = null
    state.coffeeTimer = 0
    state.walkQueue.length = 0
    state.vel.set(0, 0, 0)
    state.speed = 0
    state.moving = false
    state.pos.copy(pos)
    state.floor = pos.y > 1.85 ? 1 : 0
    rig.root.position.copy(pos)
    rig.root.rotation.y = yaw + Math.PI
  }

  function getSeatExit(spot) {
    const isClear = point => point && Math.abs(point.y - spot.pos.y) < 0.4 && canStand(layout, point.x, point.y, point.z)
    if (isClear(spot.standPos)) return spot.standPos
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
    return isClear(spot.entryPos) ? spot.entryPos : null
  }

  function cancelSeatMotion() {
    resetSeatChair(state.seatMotion)
    state.seatMotion = null
    state.seatApproach = null
  }

  function startSeatMotion(seat, from, to, sitting) {
    state.seatMotion = createSeatMotion(rig, seat, from, to, sitting)
    state.vel.set(0, 0, 0)
    state.speed = 0
  }

  function stepSeatMotion(dt, elapsed) {
    if (!advanceSeatMotion(rig, state.pos, state.seatMotion, dt, elapsed)) return
    const { seat, sitting } = state.seatMotion
    state.sitSpot = sitting ? seat : null
    cancelSeatMotion()
  }

  function standUp() {
    if (state.seatMotion) return !state.seatMotion.sitting
    if (!state.sitSpot) return false
    const exit = getSeatExit(state.sitSpot)
    if (!exit) return false
    startSeatMotion(state.sitSpot, state.pos, exit, false)
    return true
  }

  function sitAt(spot) {
    cancelControlMotion()
    if (state.seatMotion || state.sitSpot || Math.abs(spot.pos.y - state.pos.y) > 0.4) return false
    const seat = { ...spot, entryPos: state.pos.clone() }
    const access = getSeatExit(seat)
    if (!access) return false
    const path = findWalkingRoute(layout, state.pos, access)
    if (!path) return false
    state.walkQueue = path
    state.seatApproach = { seat, access }
    state.coffeeTimer = 0
    return true
  }

  function brewCoffee() {
    cancelControlMotion()
    cancelSeatMotion()
    state.sitSpot = null
    state.walkQueue.length = 0
    state.vel.set(0, 0, 0)
    state.speed = 0
    state.pos.copy(layout.coffeeSpot.standPos)
    rig.root.position.copy(state.pos)
    rig.root.rotation.y = layout.coffeeSpot.standRotY
    state.coffeeTimer = 4.5
  }

  function getLabelPosition(outVec) {
    return outVec.copy(rig.root.position).add(new THREE.Vector3(0, 1.94, 0))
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
    operateControl,
    signalDoor,
    getLabelPosition,
  }
}

export function createAgentManager(scene, layout, getAvatar) {
  let removedCaster = false
  const agents = new Map()
  const walkingLayout = { colliders: [...layout.colliders, ...layout.agentFurniture] }
  const leisureClaims = {
    coffee: null,
    movie0: null,
    movie1: null,
    game: null,
  }
  const leisureSeats = { movie0: layout.movieSeats[0], movie1: layout.movieSeats[1], game: layout.gameSeat }

  function releaseClaims(agentId, occupiedSeat = null) {
    for (const k of Object.keys(leisureClaims)) {
      if (leisureClaims[k] === agentId && leisureSeats[k] !== occupiedSeat) leisureClaims[k] = null
    }
  }

  function beginWork(entry) {
    if (!routeAgent(entry, entry.station.approachPos, entry.deskSeat)) return
    // If this agent actually reached the counter, keep its reservation while it puts the cup down.
    if (entry.activity === 'coffee' && !entry.sitSpot && entry.pos.distanceTo(layout.coffeeSpot.agentWaitPos) < 0.035) {
      entry.putDownCoffee = cupSetDownTime
    } else {
      releaseClaims(entry.id, entry.motionSeat || entry.sitSpot)
    }
    entry.activity = 'work'
  }

  function releaseSeat(agentId, seat) {
    for (const [key, target] of Object.entries(leisureSeats)) {
      if (target === seat && leisureClaims[key] === agentId) leisureClaims[key] = null
    }
  }

  function routeAgent(entry, destination, seat = null) {
    if (seat && entry.sitSpot === seat && !entry.seatMotion) {
      entry.path = []
      entry.nextSeat = seat
      return true
    }
    const from = entry.seatMotion?.seat.standPos || entry.sitSpot?.standPos || entry.pos
    const path = from.distanceTo(destination) <= 0.035
      ? [] : findWalkingRoute(walkingLayout, from, destination, 0.012)
    if (!path) return false
    entry.nextSeat = seat
    entry.path = path
    return true
  }

  function pickLeisure(prevMode) {
    const choices = []
    if (!leisureClaims.coffee) choices.push('coffee')
    choices.push('nap')
    if (!leisureClaims.movie0 || !leisureClaims.movie1) choices.push('movie')
    if (!leisureClaims.game) choices.push('game')
    const pool = choices.filter(choice => choice !== prevMode)
    const pick = pool[Math.floor(Math.random() * pool.length)] || 'rest'

    if (pick === 'coffee') {
      return { activity: 'coffee', claim: 'coffee', targetPos: layout.coffeeSpot.agentWaitPos, targetRotY: layout.coffeeSpot.agentWaitRotY }
    }
    if (pick === 'movie') {
      const claim = leisureClaims.movie0 ? 'movie1' : 'movie0'
      return { activity: 'movie', claim, seat: leisureSeats[claim] }
    }
    if (pick === 'game') {
      return { activity: 'game', claim: 'game', seat: layout.gameSeat }
    }
    return { activity: pick }
  }

  function syncAgents(agentList) {
    const activeIds = new Set(agentList.map(a => a.id))
    for (const [id, item] of agents.entries()) {
      if (!activeIds.has(id)) {
        resetSeatChair(item.seatMotion)
        releaseClaims(id)
        item.station.setOccupiedWork(false)
        item.rig.dispose()
        scene.remove(item.rig.root)
        agents.delete(id)
        removedCaster = true
      }
    }

    const usedSeats = new Set()
    for (const item of agents.values()) usedSeats.add(item.stationIdx)
    const appearances = resolveAgentAppearances(agentList)

    agentList.forEach((info, orderIdx) => {
      const appearance = appearances.get(info.id) || null
      let entry = agents.get(info.id)
      if (!entry) {
        let stationIdx = layout.stations.findIndex((_, idx) => !usedSeats.has(idx))
        if (stationIdx < 0) stationIdx = orderIdx % layout.stations.length
        usedSeats.add(stationIdx)
        const station = layout.stations[stationIdx]
        const deskSeat = { pos: station.seatPos, rotY: station.seatRotY, standPos: station.approachPos, chair: station.chair }
        const rig = createCharacterRig(info.provider || 'custom', getAvatar, info.model, appearance)
        rig.root.position.copy(station.seatPos)
        rig.root.rotation.y = station.seatRotY
        scene.add(rig.root)
        entry = {
          id: info.id,
          info,
          appearance,
          stationIdx,
          station,
          rig,
          pos: station.seatPos.clone(),
          velX: 0,
          velZ: 0,
          speed: 0,
          path: [],
          deskSeat,
          sitSpot: deskSeat,
          nextSeat: deskSeat,
          seatMotion: null,
          activity: 'work',
          leisureTimer: 3 + Math.random() * 7,
          seed: (orderIdx + 1) * 1.37,
          sceneActivityLabel: info.statusText || 'Chưa có tín hiệu',
        }
        agents.set(info.id, entry)
      }

      const prevStatus = entry.info.status
      entry.info = info
      if (info.status === 'idle' && prevStatus !== 'idle') entry.leisureTimer = 3 + Math.random() * 7
      entry.appearance = appearance
      entry.rig.setModel(info.model, appearance)
      entry.station.updateScreen({ ...info, accentColor: appearance?.accent?.hex || '' })

      if (info.status === 'working' && (prevStatus !== 'working' || entry.activity !== 'work')) {
        beginWork(entry)
      }
    })

    const occupied = new Set([...agents.values()].map(a => a.stationIdx))
    layout.stations.forEach((st, idx) => {
      if (!occupied.has(idx)) st.updateScreen(null)
    })
  }

  function step(dt, elapsed, reduceMotion) {
    let gameActive = false
    let coffeeActive = false

    for (const entry of agents.values()) {
      const { info, station, rig } = entry
      const status = info.status
      station.setOccupiedWork(status === 'working' && (reduceMotion || (entry.sitSpot === entry.deskSeat && !entry.seatMotion)))

      if (reduceMotion) {
        if (entry.activity !== 'still') {
          resetSeatChair(entry.seatMotion)
          entry.seatMotion = null
          entry.putDownCoffee = 0
          entry.sitSpot = entry.nextSeat = entry.deskSeat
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
        const settled = !entry.path.length && !entry.seatMotion && entry.sitSpot === entry.nextSeat
        if (settled) entry.leisureTimer -= dt
        if (settled && entry.leisureTimer <= 0) {
          const picked = pickLeisure(entry.activity)
          const seat = picked.seat || (picked.targetPos ? null : entry.deskSeat)
          if (!routeAgent(entry, seat?.standPos || picked.targetPos, seat)) {
            entry.leisureTimer = 2 + Math.random() * 2
            continue
          }
          releaseClaims(entry.id, entry.sitSpot)
          if (picked.claim) leisureClaims[picked.claim] = entry.id
          entry.activity = picked.activity
          entry.leisureTimer = picked.activity === 'rest' ? 3 + Math.random() * 4 : 14 + Math.random() * 10
          entry.destRotY = picked.targetRotY
        }
      } else if (status === 'working') {
        if (entry.activity !== 'work') beginWork(entry)
      } else {
        if (entry.activity !== 'standby') {
          releaseClaims(entry.id, entry.motionSeat || entry.sitSpot)
          if (routeAgent(entry, station.approachPos, entry.deskSeat)) entry.activity = 'standby'
        }
      }

      if (entry.putDownCoffee > 0) {
        entry.putDownCoffee = Math.max(0, entry.putDownCoffee - dt)
        entry.sceneActivityLabel = 'Đang đặt ly xuống'
        rig.applyPose('coffee_put_down', elapsed + entry.seed, dt)
        if (entry.putDownCoffee === 0) {
          releaseClaims(entry.id)
          layout.coffeeSpot.setCupParked(true)
        }
        continue
      }

      const deskPose = status === 'working' ? 'sit_work' : status === 'idle' && entry.activity === 'nap' ? 'sit_nap' : 'sit_idle'
      const seatPose = seat => seat === entry.deskSeat ? deskPose : seat === layout.gameSeat ? 'sit_game' : 'sit_movie'
      if (!entry.seatMotion) {
        if (entry.sitSpot && entry.sitSpot !== entry.nextSeat) {
          const seat = entry.sitSpot
          entry.seatMotion = createSeatMotion(rig, { ...seat, pose: entry.seatedPose || seatPose(seat) }, entry.pos, seat.standPos, false)
          entry.motionSeat = seat
        } else if (!entry.path.length && !entry.sitSpot && entry.nextSeat) {
          const seat = entry.nextSeat
          entry.seatMotion = createSeatMotion(rig, { ...seat, pose: seatPose(seat) }, entry.pos, seat.pos, true)
          entry.motionSeat = seat
        }
      }
      if (entry.seatMotion) {
        const motion = entry.seatMotion
        entry.sceneActivityLabel = motion.sitting ? 'Đang ngồi xuống' : 'Đang đứng dậy'
        if (advanceSeatMotion(rig, entry.pos, motion, dt, elapsed + entry.seed)) {
          resetSeatChair(motion)
          if (!motion.sitting && entry.motionSeat !== entry.nextSeat) releaseSeat(entry.id, entry.motionSeat)
          entry.sitSpot = motion.sitting ? entry.motionSeat : null
          entry.seatedPose = motion.sitting ? motion.seat.pose : null
          entry.seatMotion = null
          entry.motionSeat = null
        }
        continue
      }

      if (entry.path.length) {
        const nextPt = entry.path[0]
        const dx = nextPt.x - entry.pos.x
        const dz = nextPt.z - entry.pos.z
        const dist = Math.hypot(dx, dz)
        if (dist <= 0.035) {
          entry.pos.copy(nextPt)
          entry.path.shift()
          entry.velX = 0
          entry.velZ = 0
          entry.speed = 0
          rig.root.position.copy(entry.pos)
          if (entry.path.length) continue
        } else {
          const maxCruise = 1.45
          const targetSpeed = maxCruise * THREE.MathUtils.clamp(dist / 0.60, 0.25, 1)
          const desVx = dist > 0.001 ? (dx / dist) * targetSpeed : 0
          const desVz = dist > 0.001 ? (dz / dist) * targetSpeed : 0
          const blend = 1 - Math.exp(-dt * 9.5)
          entry.velX = THREE.MathUtils.lerp(entry.velX, desVx, blend)
          entry.velZ = THREE.MathUtils.lerp(entry.velZ, desVz, blend)
          const stepX = entry.velX * dt
          const stepZ = entry.velZ * dt
          if (Math.hypot(stepX, stepZ) >= dist) {
            entry.pos.copy(nextPt)
            entry.path.shift()
            entry.velX = 0
            entry.velZ = 0
          } else {
            const x = entry.pos.x + stepX
            const z = entry.pos.z + stepZ
            if (canStand(walkingLayout, x, entry.pos.y, z)) {
              entry.pos.x = x
              entry.pos.z = z
            } else {
              entry.velX = entry.velZ = 0
            }
          }
          entry.speed = Math.hypot(entry.velX, entry.velZ)
          if (entry.speed > 0.05) {
            rig.root.rotation.y = dampAngle(rig.root.rotation.y, Math.atan2(entry.velX, entry.velZ), 9, dt)
          }
          rig.root.position.copy(entry.pos)
          rig.applyPose('walk', elapsed + entry.seed, dt, false, entry.speed)
          entry.sceneActivityLabel = 'Đang di chuyển trong văn phòng'
          continue
        }
      }

      entry.velX = 0
      entry.velZ = 0
      entry.speed = 0
      if (!entry.sitSpot && entry.nextSeat) {
        rig.root.position.copy(entry.pos)
        rig.applyPose('stand', elapsed + entry.seed, dt)
        continue
      }
      if (entry.sitSpot) entry.seatedPose = seatPose(entry.sitSpot)
      if (status !== 'idle' && entry.sitSpot !== entry.deskSeat) {
        rig.applyPose(entry.sitSpot ? seatPose(entry.sitSpot) : 'stand', elapsed + entry.seed, dt)
        entry.sceneActivityLabel = info.statusText || 'Chưa có tín hiệu'
        continue
      }
      if (status === 'working') {
        rig.root.position.copy(station.seatPos)
        rig.root.rotation.y = dampAngle(rig.root.rotation.y, station.seatRotY, 10, dt)
        rig.applyPose('sit_work', elapsed + entry.seed, dt)
        entry.sceneActivityLabel = 'Đang làm việc tại bàn'
      } else if (status === 'idle') {
        if (entry.activity === 'coffee') {
          coffeeActive = true
          layout.coffeeSpot.setCupParked(false)
          if (entry.destRotY != null) rig.root.rotation.y = dampAngle(rig.root.rotation.y, entry.destRotY, 10, dt)
          rig.applyPose('coffee', elapsed + entry.seed, dt)
          entry.sceneActivityLabel = 'Đang pha cà phê tại quầy'
        } else if (entry.activity === 'movie') {
          rig.root.rotation.y = dampAngle(rig.root.rotation.y, entry.sitSpot.rotY, 10, dt)
          rig.applyPose('sit_movie', elapsed + entry.seed, dt)
          entry.sceneActivityLabel = 'Đang xem phim ở khu thư giãn'
        } else if (entry.activity === 'game') {
          gameActive = true
          rig.root.rotation.y = dampAngle(rig.root.rotation.y, entry.sitSpot.rotY, 10, dt)
          rig.applyPose('sit_game', elapsed + entry.seed, dt)
          entry.sceneActivityLabel = 'Đang chơi ở góc trò chơi'
        } else {
          rig.root.position.copy(station.seatPos)
          rig.root.rotation.y = dampAngle(rig.root.rotation.y, station.seatRotY, 10, dt)
          rig.applyPose(deskPose, elapsed + entry.seed, dt)
          entry.sceneActivityLabel = entry.activity === 'nap' ? 'Đang ngủ gục trên ghế' : info.statusText || 'Đang rảnh'
        }
      } else {
        rig.root.position.copy(station.seatPos)
        rig.root.rotation.y = dampAngle(rig.root.rotation.y, station.seatRotY, 10, dt)
        rig.applyPose('sit_idle', elapsed + entry.seed, dt)
        entry.sceneActivityLabel = info.status === 'last_seen' ? 'Hoạt động gần nhất' : 'Chưa có tín hiệu'
      }
    }

    return { gameActive, coffeeActive }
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
      accentColor: a.appearance?.accent?.hex || null,
      appearance: a.appearance
        ? {
            accent: a.appearance.accent.id,
            accentHex: a.appearance.accent.hex,
            skin: a.appearance.skin.id,
            hair: a.appearance.hair.id,
            pants: a.appearance.pants.id,
            accessory: a.appearance.accessory,
          }
        : null,
      sceneActivityLabel: a.sceneActivityLabel,
      pos: a.pos.clone(),
      rotY: a.rig.root.rotation.y,
      speed: a.speed,
      walkScale: a.rig.getWalkTelemetry().walkScale,
      walkRefSpeed: a.rig.getWalkTelemetry().walkRefSpeed,
      walking: a.path.length > 0 || Boolean(a.seatMotion),
      labelPos: new THREE.Vector3(a.pos.x, 1.94, a.pos.z),
    }))
  }

  function hasWalkingAgents() {
    for (const agent of agents.values()) {
      if (agent.path.length || agent.seatMotion) return true
    }
    return false
  }

  return {
    syncAgents,
    step,
    getAgentStates,
    hasWalkingAgents,
    consumeShadowChange() {
      let changed = removedCaster
      removedCaster = false
      for (const agent of agents.values()) if (agent.rig.consumeShadowChange()) changed = true
      return changed
    },
  }
}
