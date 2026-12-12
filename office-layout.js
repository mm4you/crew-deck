import * as THREE from 'three'
import { officeSun } from './office-sun.mjs'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

export const OFFICE_BOUNDS = {
  left: -13.5,
  right: 9.0,
  back: -8.0,
  front: 10.5,
  upperY: 3.7,
  roofY: 7.2,
  mezzRight: -3.2,
  mezzFront: 4.3,
}

export const OFFICE_STAIRS = { x: -5.5, left: -6.32, right: -4.68, topZ: OFFICE_BOUNDS.mezzFront, footZ: 9.2 }
export const OFFICE_LOBBY = { halfWidth: 4.45, front: 14.45, doorHalfWidth: 1.71 }

const vec = (x, y, z) => new THREE.Vector3(x, y, z)

function makeGeoCache() {
  const map = new Map()
  return {
    box(w, h, d, r = 0) {
      const k = `b:${w.toFixed(3)}:${h.toFixed(3)}:${d.toFixed(3)}:${r.toFixed(3)}`
      if (!map.has(k)) {
        map.set(k, r > 0 ? new RoundedBoxGeometry(w, h, d, 2, r) : new THREE.BoxGeometry(w, h, d))
      }
      return map.get(k)
    },
    cyl(rTop, rBot, h, seg = 24) {
      const k = `c:${rTop.toFixed(3)}:${rBot.toFixed(3)}:${h.toFixed(3)}:${seg}`
      if (!map.has(k)) {
        map.set(k, new THREE.CylinderGeometry(rTop, rBot, h, seg))
      }
      return map.get(k)
    },
    plane(w, h) {
      const k = `p:${w.toFixed(3)}:${h.toFixed(3)}`
      if (!map.has(k)) {
        map.set(k, new THREE.PlaneGeometry(w, h))
      }
      return map.get(k)
    },
  }
}

export function canvasTexture(width, height, paint) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  if (paint) paint(context, width, height)
  return { context, texture, canvas }
}

const graphemes = new Intl.Segmenter('vi', { granularity: 'grapheme' })

function fitText(ctx, text, maxWidth, font) {
  ctx.font = font
  if (ctx.measureText(text).width <= maxWidth) return text
  const parts = [...graphemes.segment(text)]
  for (let i = parts.length - 1; i > 0; i--) {
    const shortened = text.slice(0, parts[i].index).trimEnd() + '…'
    if (ctx.measureText(shortened).width <= maxWidth) return shortened
  }
  return '…'
}

export async function loadOfficeAssets(anisotropy, onProgress) {
  const gltf = new GLTFLoader()
  const textures = new THREE.TextureLoader()
  const crewDeckLogo = new Image()
  crewDeckLogo.src = '/favicon.svg'
  const downloads = [
    gltf.loadAsync('/assets/agent-office.glb'),
    gltf.loadAsync('/assets/executive-office.glb'),
    textures.loadAsync('/assets/oak.jpg'),
    textures.loadAsync('/assets/floor.jpg'),
    textures.loadAsync('/assets/floor-normal.jpg'),
    fetch('/assets/avatars.json').then(response => {
      if (!response.ok) throw new Error(`Avatar catalog returned ${response.status}`)
      return response.json()
    }).catch(error => {
      console.warn('CrewDeck avatar catalog:', error.message)
      return { profiles: [] }
    }),
    document.fonts.load('600 32px Manrope', 'Văn phòng mở · Saigon Marina IFC'),
    crewDeckLogo.decode(),
  ]
  let completed = 0
  const [work, executive, oak, floor, normal, avatarCatalog] = await Promise.all(downloads.map(async download => {
    const result = await download
    onProgress?.(++completed / downloads.length)
    return result
  }))
  for (const t of [oak, floor, normal]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.anisotropy = anisotropy
  }
  oak.colorSpace = floor.colorSpace = THREE.SRGBColorSpace
  const profiles = new Map(avatarCatalog.profiles.map(profile => [profile.id, profile]))
  const models = new Map()
  function getAvatar({ role, model = '' }) {
    const modelName = model?.toLowerCase() || ''
    const profile = role === 'director'
      ? profiles.get(avatarCatalog.director)
      : avatarCatalog.profiles.find(item => item.modelPrefixes?.some(prefix => modelName.startsWith(prefix)))
        || avatarCatalog.profiles.find(item => item.providers?.includes(role)) || profiles.get(avatarCatalog.agent)
    if (!profile) return null
    const base = profiles.get(profile.base) ?? profile
    let modelAsset = models.get(base.file)
    if (!modelAsset) {
      modelAsset = gltf.loadAsync(`/assets/${base.file}`).catch(error => {
        models.delete(base.file)
        throw error
      })
      models.set(base.file, modelAsset)
    }
    return modelAsset.then(asset => ({ asset, profile: { ...base, ...profile } }))
  }
  return {
    work: work.scene,
    executive: executive.scene,
    getAvatar,
    crewDeckLogo,
    oak,
    floor,
    normal,
  }
}

function makeShadowBlobMaterial() {
  const { texture } = canvasTexture(96, 96, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2)
    g.addColorStop(0, 'rgba(18, 15, 11, 0.52)')
    g.addColorStop(0.5, 'rgba(18, 15, 11, 0.20)')
    g.addColorStop(1, 'rgba(18, 15, 11, 0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, w, h)
  })
  return new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  })
}

function makeRugMaterial(baseHex, accentHex) {
  const { texture } = canvasTexture(256, 256, (ctx, w, h) => {
    ctx.fillStyle = baseHex
    ctx.fillRect(0, 0, w, h)
    let seed = 131
    for (let y = 0; y < h; y += 2) {
      for (let x = 0; x < w; x += 2) {
        seed = (seed * 16807) % 2147483647
        const v = (seed % 26) - 13
        ctx.fillStyle = v > 4 ? accentHex : 'rgba(255,255,255,0.035)'
        ctx.fillRect(x, y, 2, 1)
      }
    }
  })
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.repeat.set(4, 3)
  return new THREE.MeshStandardMaterial({ map: texture, roughness: 0.94, metalness: 0.02 })
}

export function createSurfaces({ oak, floor, normal }) {
  const std = (color, roughness = 0.7, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness, ...extra })
  const wallGrain = canvasTexture(128, 128, (ctx, w, h) => {
    const pixels = ctx.createImageData(w, h)
    let seed = 17471
    for (let i = 0; i < pixels.data.length; i += 4) {
      seed = (seed * 16807) % 2147483647
      const shade = 115 + seed % 30
      pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = shade
      pixels.data[i + 3] = 255
    }
    ctx.putImageData(pixels, 0, 0)
  }).texture
  wallGrain.colorSpace = THREE.NoColorSpace
  wallGrain.wrapS = wallGrain.wrapT = THREE.RepeatWrapping
  wallGrain.repeat.set(4, 3)
  const plasterFinish = { bumpMap: wallGrain, bumpScale: 0.012 }
  const floorGround = std(0xcbbba8, 0.56, { map: floor.clone(), normalMap: normal.clone(), normalScale: new THREE.Vector2(0.22, 0.22) })
  floorGround.map.repeat.set(9.5, 8)
  floorGround.map.needsUpdate = true
  floorGround.normalMap.repeat.copy(floorGround.map.repeat)
  floorGround.normalMap.needsUpdate = true

  const floorMezz = std(0xc6b49e, 0.54, { map: floor.clone(), normalMap: normal.clone(), normalScale: new THREE.Vector2(0.2, 0.2) })
  floorMezz.map.repeat.set(4.5, 5.2)
  floorMezz.map.needsUpdate = true
  floorMezz.normalMap.repeat.copy(floorMezz.map.repeat)
  floorMezz.normalMap.needsUpdate = true

  return {
    ceiling: std(0xede9df, 0.90, { ...plasterFinish, emissive: 0x6f6a60, emissiveIntensity: 0.22 }),
    plaster: std(0xd1c9b8, 0.91, plasterFinish),
    warmWall: std(0xa8a193, 0.89, plasterFinish),
    sageWall: std(0x536358, 0.89, plasterFinish),
    slabEdge: std(0x3a3e3b, 0.45, { metalness: 0.35 }),
    frame: std(0x282c2a, 0.34, { metalness: 0.62 }),
    graphite: std(0x232826, 0.48, { metalness: 0.3 }),
    chrome: std(0xc8cecb, 0.22, { metalness: 0.88 }),
    brass: std(0xc9a96e, 0.32, { metalness: 0.75 }),
    walnut: std(0x7c583f, 0.56, { map: oak }),
    lightWood: std(0xc7a982, 0.58, { map: oak }),
    crewdeckEnamel: std(0x3a8a74, 0.46, { metalness: 0.18 }),
    glazedTile: std(0x55746a, 0.54),
    terrazzo: std(0xdcd8ce, 0.42),
    floorGround,
    floorMezz,
    glass: new THREE.MeshPhysicalMaterial({
      color: 0xdff2f4,
      roughness: 0.06,
      metalness: 0.08,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      side: THREE.DoubleSide,
      envMapIntensity: 1.25,
    }),
    partitionGlass: new THREE.MeshPhysicalMaterial({
      color: 0xd6eceb,
      roughness: 0.08,
      metalness: 0.05,
      clearcoat: 0.85,
      transparent: true,
      opacity: 0.19,
      depthWrite: false,
      side: THREE.DoubleSide,
      forceSinglePass: true,
      envMapIntensity: 1.05,
    }),
    lightStrip: new THREE.MeshBasicMaterial({ color: 0xffefd2, toneMapped: false }),
    rugLounge: makeRugMaterial('#3b453f', 'rgba(165,216,176,0.06)'),
    rugExec: makeRugMaterial('#55594f', 'rgba(233,210,165,0.07)'),
    shadowBlob: makeShadowBlobMaterial(),
    sofaFabric: std(0x46524b, 0.9),
    leatherDark: std(0x2c2825, 0.55),
    fabricWarm: std(0x9a8f7d, 0.88),
  }
}

export function buildOfficeLayout(scene, assets, surfaces) {
  const geo = makeGeoCache()
  const root = new THREE.Group()
  scene.add(root)

  const { left, right, back, front, upperY, roofY, mezzRight, mezzFront } = OFFICE_BOUNDS
  const width = right - left
  const depth = front - back
  const cx = (left + right) / 2
  const cz = (back + front) / 2

  const colliders = []
  const interactables = []
  const doors = []
  const blinds = new Map()
  const chairSpots = []
  const walkSurfaces = []

  const addBox = (parent, mat, x, y, z, w, h, d, r = 0, shadow = true) => {
    const m = new THREE.Mesh(geo.box(w, h, d, r), mat)
    m.position.set(x, y, z)
    m.castShadow = shadow
    m.receiveShadow = shadow
    parent.add(m)
    return m
  }
  const addCyl = (parent, mat, x, y, z, rt, rb, h, seg = 20, shadow = true) => {
    const m = new THREE.Mesh(geo.cyl(rt, rb, h, seg), mat)
    m.position.set(x, y, z)
    m.castShadow = shadow
    m.receiveShadow = shadow
    parent.add(m)
    return m
  }
  const addPlane = (parent, mat, x, y, z, w, h) => {
    const m = new THREE.Mesh(geo.plane(w, h), mat)
    m.position.set(x, y, z)
    parent.add(m)
    return m
  }
  const addEnamel = (parent, x, y, z, w, h, d) => {
    const inlay = addBox(parent, surfaces.crewdeckEnamel, x, y, z, w, h, d, 0, false)
    inlay.name = 'crewdeck-enamel-accent'
    return inlay
  }
  const rollerWeave = canvasTexture(96, 96, (ctx, width, height) => {
    ctx.fillStyle = '#b9b7a2'
    ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = '#a9ad9a'
    for (let x = 1; x < width; x += 4) ctx.fillRect(x, 0, 1, height)
    ctx.fillStyle = 'rgba(244,237,210,0.31)'
    for (let y = 1; y < height; y += 3) ctx.fillRect(0, y, width, 1)
  }).texture
  rollerWeave.wrapS = rollerWeave.wrapT = THREE.RepeatWrapping
  rollerWeave.repeat.set(6, 7)
  const blindFabric = new THREE.MeshStandardMaterial({ map: rollerWeave, roughness: 0.96, opacity: 0.86, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1 })
  // Each panel has only one surface. Both sides can share a draw, including in reflections.
  blindFabric.forceSinglePass = true
  const windowGlass = surfaces.glass.clone()
  windowGlass.forceSinglePass = true
  function addRollerBlind(id, x, top, z, yaw, width, drop, pull = true) {
    // Trim only the end against the LED housing or the perpendicular roller.
    // Keep the opposite jamb aligned on both storeys.
    const trimStart = id === 'north-1' ? 0.10 : id === 'east-1' ? 0.12 : 0
    const trimEnd = id === 'north-3' ? 0.12 : 0
    width -= trimStart + trimEnd
    const roller = new THREE.Group()
    roller.name = `${id}-roller`
    roller.position.set(x, top, z)
    roller.rotation.y = yaw
    roller.translateX((trimStart - trimEnd) / 2)
    root.add(roller)
    const housing = addBox(roller, surfaces.graphite, 0, 0, 0, width + 0.035, 0.102, 0.104, 0.011, false)
    const cloth = addPlane(roller, blindFabric, 0, -0.063, 0.018, width - 0.035, 1)
    cloth.name = 'roller-cloth'
    cloth.castShadow = true
    cloth.renderOrder = 4
    const rail = addBox(roller, surfaces.frame, 0, -0.069, 0.018, width - 0.025, 0.027, 0.034, 0.005, false)
    rail.castShadow = true
    if (!blinds.has(id)) blinds.set(id, { target: 0, travel: 0, panels: [] })
    const blind = blinds.get(id)
    if (pull && id !== 'meeting') {
      // Keep the pull beside the gaming desk clear of its near corner.
      const cordX = id === 'east-6' ? 0.62 : width / 2 - 0.23
      const length = top - 1.42
      const cord = addBox(roller, surfaces.chrome, cordX, -length / 2, 0.074, 0.007, length, 0.007, 0.002, false)
      const grip = addBox(roller, surfaces.graphite, cordX, -length, 0.074, 0.032, 0.115, 0.032, 0.009, false)
      blind.pull = {
        target: grip.getWorldPosition(new THREE.Vector3()),
        move(distance) {
          grip.position.y = -length - distance
          cord.scale.y = 1 + distance / length
          cord.position.y = grip.position.y / 2
        },
      }
    }
    blind.panels.push({ cloth, housing, rail, drop })
    cloth.visible = false
  }
  // Group fixed housings per wall. Rails move independently and cloth needs transparency sorting.
  function batchBlindHardware(row, storey) {
    const panels = [...blinds].filter(([id]) => id.startsWith(row + '-')).map(([, blind]) => blind.panels[storey])
    const parts = panels.map(panel => {
      const { housing } = panel
      const roller = housing.parent
      roller.updateMatrix()
      roller.remove(housing)
      panel.housing = null
      return housing.geometry.clone().applyMatrix4(roller.matrix)
    })
    const batch = new THREE.Mesh(mergeGeometries(parts), surfaces.graphite)
    batch.name = row + '-blind-housing-' + storey
    root.add(batch)
    for (const part of parts) part.dispose()
  }
  function addBlindControl(id, title, x, z) {
    const control = blinds.get(id).pull ?? { target: vec(-6.81, 1.12, -2.70) }
    control.yaw = id.startsWith('north-') ? Math.PI : Math.PI / 2
    control.access = vec(0.18, 0, -0.425).applyAxisAngle(new THREE.Vector3(0, 1, 0), control.yaw).add(control.target)
    control.access.y = 0
    const pos = vec(x, 0, z)
    if (control.move) pos.lerp(control.access, 0.4)
    interactables.push({ id: `${id}-blind-control`, blindId: id, type: 'blind', title, pos, floor: 0, radius: 0.95, control })
  }
  function setBlind(id, level) {
    const blind = blinds.get(id)
    if (blind && [0, 0.5, 1].includes(level)) blind.target = level
  }
  function updateBlinds(dt, immediate = false) {
    let changed = false
    let moving = false
    for (const blind of blinds.values()) {
      const next = immediate || Math.abs(blind.travel - blind.target) < 0.004
        ? blind.target : THREE.MathUtils.lerp(blind.travel, blind.target, 1 - Math.exp(-dt * 6.5))
      if (next === blind.travel) continue
      changed = true
      if (next !== blind.target) moving = true
      blind.travel = next
      for (const { cloth, rail, drop } of blind.panels) {
        const travel = drop * next
        cloth.visible = travel > 0.003
        cloth.scale.y = Math.max(0.003, travel)
        cloth.position.y = -0.063 - travel / 2
        rail.position.y = -0.069 - travel
      }
    }
    if (!changed || officeNight) return false
    const now = performance.now()
    if (moving && now - lastShadowRefresh < 100) return false
    lastShadowRefresh = now
    updateMeetingLight()
    if (daylightWash.visible) paintDaylight()
    return hasShadowMap
  }
  function mountRoomSign(parent, x, y, z, yaw, width, height, section) {
    const mount = new THREE.Group()
    mount.position.set(x, y, z)
    mount.rotation.y = yaw
    parent.add(mount)
    addBox(mount, surfaces.graphite, 0, 0, 0.010, width, height, 0.036, 0.016, false)
    addBox(mount, surfaces.brass, 0, 0, 0.028, width - 0.016, height - 0.016, 0.018, 0.012, false)
    addBox(mount, surfaces.lightStrip, 0, -height / 2 + 0.009, 0.024, width - 0.11, 0.009, 0.015, 0, false)
    const face = canvasTexture(768, Math.round(768 * (height - 0.035) / (width - 0.035)))
    addPlane(mount, new THREE.MeshBasicMaterial({ map: face.texture, toneMapped: false }), 0, 0, 0.038, width - 0.035, height - 0.035)

    return title => {
      const { context: ctx, texture, canvas: { width: w, height: h } } = face
      const mid = h / 2
      const shade = ctx.createLinearGradient(0, 0, w, h)
      shade.addColorStop(0, '#172824')
      shade.addColorStop(1, '#121a18')
      ctx.fillStyle = shade
      ctx.fillRect(0, 0, w, h)

      ctx.drawImage(assets.crewDeckLogo, 28, mid - 52, 104, 104)
      ctx.fillStyle = '#4c6055'
      ctx.fillRect(135, mid - 38, 1.5, 76)

      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = '#d6ba90'
      ctx.font = '700 22px Manrope, sans-serif'
      ctx.fillText(section, 164, mid - 31)
      ctx.fillStyle = '#f6f2e9'
      ctx.font = '700 61px Manrope, sans-serif'
      ctx.fillText(fitText(ctx, title, w - 200, ctx.font), 161, mid + 21)
      texture.needsUpdate = true
    }
  }
  const addFootShadow = (parent, x, z, w, d, y = 0.008) => {
    const m = addPlane(parent, surfaces.shadowBlob, x, y, z, w, d)
    m.rotation.x = -Math.PI / 2
    m.renderOrder = 1
    return m
  }
  const blockWalk = (minX, maxX, minZ, maxZ, floorLevel = 0) => {
    colliders.push({ minX, maxX, minZ, maxZ, floor: floorLevel })
  }
  const cloneModel = (source, name, parent, x, y, z, rotY = 0, scale = 1, center = false, shadow = true) => {
    const orig = name ? source.getObjectByName(name) : source
    if (!orig) return null
    const clone = orig.clone()
    const holder = new THREE.Group()
    holder.position.set(x, y, z)
    holder.rotation.y = rotY
    holder.scale.setScalar(scale)
    clone.position.set(0, 0, 0)
    clone.rotation.set(0, 0, 0)
    if (center) {
      const box = new THREE.Box3().setFromObject(clone)
      const mid = box.getCenter(new THREE.Vector3())
      clone.position.set(-mid.x, -box.min.y, -mid.z)
    }
    clone.traverse(n => {
      if (n.isMesh) {
        n.castShadow = shadow
        n.receiveShadow = true
      }
    })
    holder.add(clone)
    parent.add(holder)
    return holder
  }

  // ================= 1. ARCHITECTURE SHELL & CURTAIN WALLS =================
  // Ground slab & double-height ceiling
  const groundFloorMesh = addBox(root, surfaces.floorGround, cx, -0.1, cz, width, 0.2, depth, 0, true)
  walkSurfaces.push(groundFloorMesh)
  const roof = addBox(root, surfaces.ceiling, cx, roofY + 0.08, cz, width, 0.16, depth, 0, false)
  roof.castShadow = true

  // West solid wall
  addBox(root, surfaces.plaster, left - 0.1, roofY / 2, cz, 0.2, roofY, depth)

  // North back wall: Left/Center solid + Sage accent up to x = 2.0, Right (x = 2.0..9.0) is full double-height glass to Ba Son Bridge
  const northSolidW = 2.0 - left
  addBox(root, surfaces.sageWall, left + northSolidW / 2, roofY / 2, back - 0.1, northSolidW, roofY, 0.2)

  // North-East curtain glass bay (x: 2.0 .. 9.0)
  const neBayCount = 3
  const neBayW = (right - 2.0) / neBayCount
  for (let i = 0; i < neBayCount; i++) {
    const bx = 2.0 + (i + 0.5) * neBayW
    addBox(root, surfaces.frame, bx, 0.11, back, neBayW, 0.22, 0.14, 0, false)
    addBox(root, surfaces.frame, bx, roofY - 0.08, back, neBayW, 0.16, 0.14, 0, false)
    addBox(root, surfaces.frame, bx, upperY, back, neBayW, 0.14, 0.14)
    const pane = addPlane(root, windowGlass, bx, roofY / 2, back, neBayW - 0.06, roofY - 0.3)
    pane.renderOrder = 2
    const id = `north-${i + 1}`
    addRollerBlind(id, bx, upperY - 0.061, back + 0.102, 0, neBayW - 0.14, upperY - 0.24)
    addRollerBlind(id, bx, roofY - 0.119, back + 0.102, 0, neBayW - 0.14, roofY - upperY - 0.24, false)
    addBlindControl(id, `rèm kính bắc ${i + 1}`, bx, back + 0.66)
  }
  for (let i = 0; i <= neBayCount; i++) {
    addBox(root, surfaces.frame, 2.0 + i * neBayW, roofY / 2, back, 0.08, roofY, 0.15, 0, true)
  }

  // East curtain wall (x = right = 9.0, z: -8.0 .. 10.5) — 7 panoramic glass bays
  const eastBays = 7
  const eastBayW = depth / eastBays
  addBox(root, surfaces.frame, right, 0.11, cz, 0.16, 0.22, depth, 0, false)
  addBox(root, surfaces.frame, right, roofY - 0.08, cz, 0.18, 0.16, depth, 0, false)
  addBox(root, surfaces.frame, right, upperY, cz, 0.14, 0.14, depth)
  for (let i = 0; i <= eastBays; i++) {
    addBox(root, surfaces.frame, right, roofY / 2, back + i * eastBayW, 0.16, roofY, 0.08, 0, true)
  }
  for (let i = 0; i < eastBays; i++) {
    const bz = back + (i + 0.5) * eastBayW
    const pane = addPlane(root, windowGlass, right, roofY / 2, bz, eastBayW - 0.08, roofY - 0.3)
    pane.rotation.y = -Math.PI / 2
    pane.renderOrder = 2
    const id = `east-${i + 1}`
    addRollerBlind(id, right - 0.106, upperY - 0.061, bz, -Math.PI / 2, eastBayW - 0.18, upperY - 0.24)
    addRollerBlind(id, right - 0.106, roofY - 0.119, bz, -Math.PI / 2, eastBayW - 0.18, roofY - upperY - 0.24, false)
    addBlindControl(id, `rèm kính sông ${i + 1}`, right - 0.61, bz)
  }

  for (const storey of [0, 1]) {
    batchBlindHardware('north', storey)
    batchBlindHardware('east', storey)
  }

  // South front wall with Main Entrance Opening (x: -1.8 .. 1.8)
  const southLeftW = -1.8 - left
  const southRightW = right - 1.8
  addBox(root, surfaces.plaster, left + southLeftW / 2, roofY / 2, front + 0.1, southLeftW, roofY, 0.2)
  addBox(root, surfaces.plaster, 1.8 + southRightW / 2, roofY / 2, front + 0.1, southRightW, roofY, 0.2)
  addBox(root, surfaces.plaster, 0, (roofY + 2.8) / 2, front + 0.1, 3.6, roofY - 2.8, 0.2)

  // Main Entrance Glass Double Door, Welcome Mat & Full Saigon Marina IFC Elevator Lobby
  addBox(root, surfaces.walnut, 0, 2.84, front, 3.8, 0.14, 0.28)
  for (const sx of [-1.82, 1.82]) addBox(root, surfaces.frame, sx, 1.4, front, 0.1, 2.8, 0.22)
  addBox(root, surfaces.frame, 0, 2.30, front, 3.54, 0.063, 0.103, 0, false)
  addPlane(root, surfaces.partitionGlass, 0, 2.562, front, 3.52, 0.487).renderOrder = 2
  addBox(root, surfaces.rugLounge, 0, 0.006, front - 0.91, 2.70, 0.012, 1.40, 0.02, false)
  addBox(root, surfaces.brass, 0, 0.006, front, 3.42, 0.012, 0.078, 0, false)
  const entranceLeaves = []
  const markedGlass = new THREE.MeshBasicMaterial({ color: 0xb7c5b9, transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })
  for (const [hingeX, dir] of [[-1.76, 1], [1.76, -1]]) {
    const leafPivot = new THREE.Group()
    leafPivot.name = 'entrance-glass-leaf'
    leafPivot.position.set(hingeX, 0, front)
    const leafX = dir * 0.862
    addPlane(leafPivot, surfaces.partitionGlass, leafX, 1.145, 0, 1.69, 2.21).renderOrder = 2
    for (const y of [0.045, 2.236]) addBox(leafPivot, surfaces.frame, leafX, y, 0, 1.73, 0.055, 0.056, 0, false)
    for (const x of [0.025, 1.696]) addBox(leafPivot, surfaces.frame, dir * x, 1.141, 0, 0.042, 2.24, 0.053, 0, false)
    for (const y of [0.33, 1.93]) addCyl(leafPivot, surfaces.brass, 0, y, 0.025, 0.025, 0.025, 0.094, 10, false)
    for (const z of [-0.078, 0.078]) addBox(leafPivot, surfaces.chrome, dir * 1.506, 1.12, z, 0.030, 0.47, 0.028, 0.009, false)
    for (const y of [0.941, 1.302]) addBox(leafPivot, surfaces.chrome, dir * 1.506, y, 0, 0.022, 0.024, 0.166, 0.006, false)
    addPlane(leafPivot, markedGlass, leafX, 1.46, 0.004, 1.67, 0.033).renderOrder = 3
    leafPivot.rotation.y = dir * Math.PI * 0.492
    entranceLeaves.push(leafPivot)
    root.add(leafPivot)
  }
  const entranceCollider = { minX: -OFFICE_LOBBY.doorHalfWidth, maxX: OFFICE_LOBBY.doorHalfWidth, minZ: front - 0.055, maxZ: front + 0.055, floor: 0, disabled: true }
  const entranceDoor = { id: 'office-entrance-door', pivot: entranceLeaves[0], pairedPivot: entranceLeaves[1], open: true, openAngle: Math.PI * 0.492, closedAngle: 0, collider: entranceCollider }
  colliders.push(entranceCollider)
  doors.push(entranceDoor)
  interactables.push({
    id: entranceDoor.id, type: 'door', door: entranceDoor, label: 'Mở cửa kính văn phòng', altLabel: 'Đóng cửa kính văn phòng',
    pos: vec(0, 0, front), floor: 0, radius: 1.80,
  })
  blockWalk(left, -OFFICE_LOBBY.doorHalfWidth, front, front + 0.20, 0)
  blockWalk(OFFICE_LOBBY.doorHalfWidth, right, front, front + 0.20, 0)

  // The lobby begins where the oak ends, so the threshold has two adjacent floor faces.
  const lobby = new THREE.Group()
  lobby.name = 'elevator-lobby'
  lobby.position.set(0, 0, front + 2.0)
  root.add(lobby)
  const stone = new THREE.MeshStandardMaterial({ color: 0xa9a295, roughness: 0.63 })
  const lobbyDepth = OFFICE_LOBBY.front - front + 0.2
  const lobbyCenterZ = lobbyDepth / 2 - 2
  const lobbyFloor = addBox(lobby, stone, 0, -0.09, lobbyCenterZ, 9.2, 0.18, lobbyDepth)
  lobbyFloor.name = 'elevator-lobby-floor'
  walkSurfaces.push(lobbyFloor)
  const grout = new THREE.MeshBasicMaterial({ color: 0x8c8577, toneMapped: false })
  for (const x of [-3.6, -2.4, -1.2, 0, 1.2, 2.4, 3.6]) {
    addPlane(lobby, grout, x, 0.001, lobbyCenterZ, 0.008, lobbyDepth - 0.11).rotation.x = -Math.PI / 2
  }
  for (const z of [-0.87, 0.25, 1.37]) addPlane(lobby, grout, 0, 0.002, z, 8.88, 0.008).rotation.x = -Math.PI / 2
  addBox(lobby, surfaces.ceiling, 0, 3.55, 0, 9.2, 0.16, 4.2, 0, false)
  addBox(lobby, surfaces.warmWall, 0, 1.75, 2.05, 9.2, 3.5, 0.2, 0, true)
  addBox(lobby, surfaces.plaster, -4.55, 1.75, 0.05, 0.2, 3.5, 4.1, 0, true)
  addBox(lobby, surfaces.plaster, 4.55, 1.75, 0.05, 0.2, 3.5, 4.1, 0, true)
  addBox(lobby, surfaces.walnut, 0, 1.75, 1.9, 5.9, 3.30, 0.08, 0.01, true)
  addBox(lobby, surfaces.graphite, 0, 3.417, 0.26, 5.64, 0.101, 0.234, 0.011, false)
  addBox(lobby, surfaces.lightStrip, 0, 3.352, 0.26, 5.52, 0.030, 0.142, 0.004, false)
  for (const x of [-3.55, 3.55]) {
    addBox(lobby, surfaces.warmWall, x, 1.72, 1.892, 1.17, 3.26, 0.07, 0.011, false)
    addEnamel(lobby, x, 1.67, 1.844, 0.025, 2.62, 0.018)
  }
  for (const side of [-1, 1]) {
    addBox(lobby, surfaces.sageWall, side * 4.421, 0.613, 0.06, 0.054, 1.226, 3.77, 0.009, false)
    addBox(lobby, surfaces.lightWood, side * 4.387, 1.239, 0.06, 0.061, 0.033, 3.80, 0.006, false)
  }
  const indicator = canvasTexture(128, 64, (ctx, w, h) => {
    ctx.fillStyle = '#192622'
    ctx.fillRect(0, 0, w, h)
    ctx.fillStyle = '#80cdb3'
    ctx.font = '700 30px Manrope'
    ctx.textAlign = 'center'
    ctx.fillText('24', w / 2, 43)
  })
  const indicatorFace = new THREE.MeshBasicMaterial({ map: indicator.texture, toneMapped: false })
  for (const ex of [-1.25, 1.25]) {
    addBox(lobby, surfaces.graphite, ex, 1.114, 1.833, 1.57, 2.229, 0.098, 0.010, false).name = 'elevator-surround'
    for (const side of [-1, 1]) addBox(lobby, surfaces.chrome, ex + side * 0.333, 1.067, 1.771, 0.656, 2.094, 0.040, 0.004, false)
    addBox(lobby, surfaces.chrome, ex, 0.017, 1.726, 1.41, 0.031, 0.090, 0.003, false)
    addBox(lobby, surfaces.frame, ex, 2.405, 1.802, 0.382, 0.155, 0.085, 0.012, false)
    addPlane(lobby, indicatorFace, ex, 2.406, 1.757, 0.34, 0.126).rotation.y = Math.PI
  }
  mountRoomSign(lobby, 0, 2.82, 1.838, Math.PI, 2.02, 0.43, 'SAIGON MARINA IFC · TẦNG 24')('CrewDeck')
  mountRoomSign(lobby, 2.52, 1.73, -1.770, 0, 1.16, 0.32, 'TẦNG 24')('Văn phòng')
  for (const z of [0.09, 1.15]) addBox(lobby, surfaces.frame, -3.83, 0.217, z, 0.38, 0.43, 0.052, 0.008)
  addBox(lobby, surfaces.walnut, -3.83, 0.425, 0.62, 0.485, 0.070, 1.46, 0.019)
  addBox(lobby, surfaces.sofaFabric, -3.80, 0.474, 0.62, 0.39, 0.043, 1.34, 0.014)
  blockWalk(-4.10, -3.56, front + 1.86, front + 3.35, 0)

  // Structural columns positioned cleanly along the mezzanine edge (clear open-plan floor!)
  for (const [colX, colZ] of [
    [-3.2, -3.8],
    [-3.2, 4.3],
    [-6.6, 1.8],
  ]) {
    addBox(root, surfaces.plaster, colX, roofY / 2, colZ, 0.38, roofY, 0.38, 0.025).name = 'structural-column'
    addBox(root, surfaces.lightWood, colX, 0.588, colZ, 0.411, 1.176, 0.411, 0.019)
    addBox(root, surfaces.graphite, colX, 0.085, colZ, 0.422, 0.17, 0.422, 0.016, false)
    addBox(root, surfaces.graphite, colX, 1.185, colZ, 0.418, 0.032, 0.418, 0.005, false)
    addEnamel(root, colX, 1.155, colZ - 0.209, 0.384, 0.023, 0.015)
    blockWalk(colX - 0.22, colX + 0.22, colZ - 0.22, colZ + 0.22, 0)
  }

  // ================= 2. MEZZANINE SLAB & STAIRCASE =================
  const mezzW = mezzRight - left
  const mezzD = mezzFront - back
  const mezzCx = (left + mezzRight) / 2
  const mezzCz = (back + mezzFront) / 2
  // Floor slab of Director level (y = 3.55..3.70)
  const mezzFloorMesh = addBox(root, surfaces.floorMezz, mezzCx, upperY - 0.08, mezzCz, mezzW, 0.16, mezzD, 0, true)
  walkSurfaces.push(mezzFloorMesh)
  addBox(root, surfaces.slabEdge, mezzRight + 0.03, upperY - 0.11, mezzCz, 0.08, 0.24, mezzD + 0.04, 0, true)
  addBox(root, surfaces.slabEdge, mezzCx, upperY - 0.11, mezzFront + 0.03, mezzW + 0.04, 0.24, 0.08, 0, true)

  // Mezzanine Glass Balustrade along East edge (x = mezzRight) & South stair landing edge
  const railH = 1.08
  addPlane(root, surfaces.glass, mezzRight, upperY + railH / 2, mezzCz, mezzD - 0.1, railH).rotation.y = Math.PI / 2
  addBox(root, surfaces.walnut, mezzRight, upperY + railH, mezzCz, 0.09, 0.05, mezzD + 0.05, 0.01, false)
  // Balustrade on South edge excluding stair opening (stair opening x: -6.4 .. -4.6)
  const railLeftW = -6.4 - left
  addPlane(root, surfaces.glass, left + railLeftW / 2, upperY + railH / 2, mezzFront, railLeftW, railH)
  addBox(root, surfaces.walnut, left + railLeftW / 2, upperY + railH, mezzFront, railLeftW, 0.05, 0.09, 0.01, false)
  const railRightW = mezzRight - -4.6
  addPlane(root, surfaces.glass, -4.6 + railRightW / 2, upperY + railH / 2, mezzFront, railRightW, railH)
  addBox(root, surfaces.walnut, -4.6 + railRightW / 2, upperY + railH, mezzFront, railRightW, 0.05, 0.09, 0.01, false)

  // Instanced balustrade steel posts
  const postPositions = []
  for (let z = back + 0.4; z <= mezzFront; z += 1.6) postPositions.push([mezzRight, upperY + railH / 2, z])
  for (let x = left + 0.4; x <= -6.4; x += 1.6) postPositions.push([x, upperY + railH / 2, mezzFront])
  postPositions.push([-4.6, upperY + railH / 2, mezzFront], [-3.3, upperY + railH / 2, mezzFront])
  const postInst = new THREE.InstancedMesh(geo.box(0.038, railH, 0.038), surfaces.frame, postPositions.length)
  const tmpObj = new THREE.Object3D()
  postPositions.forEach(([px, py, pz], idx) => {
    tmpObj.position.set(px, py, pz)
    tmpObj.updateMatrix()
    postInst.setMatrixAt(idx, tmpObj.matrix)
  })
  root.add(postInst)

  const stairs = OFFICE_STAIRS
  const stairRun = stairs.footZ - stairs.topZ
  const stairMidZ = (stairs.footZ + stairs.topZ) / 2
  const stairCount = 16
  const treadInst = new THREE.InstancedMesh(geo.box(1.64, 0.06, 0.34, 0.01), surfaces.lightWood, stairCount)
  treadInst.castShadow = true
  treadInst.receiveShadow = true
  for (let i = 0; i < stairCount; i++) {
    const f = (i + 0.5) / stairCount
    tmpObj.position.set(stairs.x, f * upperY, stairs.footZ - f * stairRun)
    tmpObj.updateMatrix()
    treadInst.setMatrixAt(i, tmpObj.matrix)
  }
  root.add(treadInst)
  const upAxis = new THREE.Vector3(0, 1, 0)
  const addBeam = (mat, x1, y1, z1, x2, y2, z2, w, d) => {
    const p1 = vec(x1, y1, z1)
    const p2 = vec(x2, y2, z2)
    const delta = p2.clone().sub(p1)
    const len = delta.length()
    const beamMesh = new THREE.Mesh(geo.box(w, len, d, 0.008), mat)
    beamMesh.position.copy(p1).add(p2).multiplyScalar(0.5)
    beamMesh.quaternion.setFromUnitVectors(upAxis, delta.normalize())
    beamMesh.castShadow = true
    root.add(beamMesh)
    return beamMesh
  }
  const stairSlopeLen = Math.hypot(upperY, stairRun)
  for (const [side, sx] of [['left', stairs.left], ['right', stairs.right]]) {
    addBeam(surfaces.frame, sx, -0.04, 9.28, sx, upperY - 0.06, 4.22, 0.07, 0.14)
    addBeam(surfaces.walnut, sx, 0.98, 9.28, sx, upperY + 0.96, 4.22, 0.055, 0.06)
    for (const f of [0.02, 0.34, 0.67, 0.98]) {
      addBox(root, surfaces.frame, sx, f * upperY + 0.48, 9.28 - f * 5.06, 0.04, 1.0, 0.04, 0, false)
    }
    // Keep all four vertices in the rail's vertical plane. Only the edges rise with the treads.
    const glassShape = new THREE.BufferGeometry()
    glassShape.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0.10, stairs.footZ, 0, 0.89, stairs.footZ,
      0, upperY + 0.10, stairs.topZ, 0, upperY + 0.89, stairs.topZ,
    ], 3))
    glassShape.setIndex([0, 1, 2, 1, 3, 2])
    glassShape.computeVertexNormals()
    const glassPanel = new THREE.Mesh(glassShape, surfaces.glass)
    glassPanel.name = `stair-glass-${side}`
    glassPanel.position.x = sx
    root.add(glassPanel)
  }
  const stairWalkRamp = new THREE.Mesh(geo.plane(1.64, stairSlopeLen), new THREE.MeshBasicMaterial({ visible: false }))
  stairWalkRamp.position.set(stairs.x, upperY / 2 + 0.05, stairMidZ)
  stairWalkRamp.rotation.x = -Math.PI / 2 + Math.atan2(upperY, stairRun)
  root.add(stairWalkRamp)
  walkSurfaces.push(stairWalkRamp)

  // Architectural details: south wall walnut feature panels and CrewDeck sign.
  for (const sx of [-2.9, 2.9]) {
    addBox(root, surfaces.walnut, sx, 1.6, front - 0.05, 1.35, 3.1, 0.05, 0.01, false)
  }
  for (const [x, span] of [[-8.65, 5.38], [5.75, 4.26]]) {
    addBox(root, surfaces.sageWall, x, 0.556, front - 0.022, span, 1.105, 0.039, 0.011, false)
    addBox(root, surfaces.lightWood, x, 1.114, front - 0.029, span + 0.03, 0.034, 0.049, 0.004, false)
  }
  const drawEntranceSign = mountRoomSign(root, 2.9, 1.85, front - 0.084, Math.PI, 1.26, 0.41, 'SAIGON MARINA IFC · TẦNG 24')
  drawEntranceSign('CrewDeck')
  const switchX = -2.45
  const switchZ = front - 0.104
  const switchIndicator = new THREE.MeshBasicMaterial({ color: 0x59e3c5, toneMapped: false })
  addBox(root, surfaces.brass, switchX, 1.18, switchZ + 0.016, 0.138, 0.168, 0.024, 0.009, false)
  addBox(root, surfaces.graphite, switchX, 1.18, switchZ, 0.127, 0.157, 0.014, 0.006, false)
  const rocker = addBox(root, surfaces.frame, switchX, 1.18, switchZ - 0.012, 0.096, 0.119, 0.017, 0.006, false)
  addBox(rocker, switchIndicator, 0, 0.033, -0.009, 0.046, 0.006, 0.002, 0, false)
  const lightSwitch = {
    id: 'ceiling-switch', type: 'light', label: 'Tắt đèn trần', floor: 0, radius: 0.94,
    pos: vec(switchX, 0, front - 0.78),
    control: { target: vec(switchX, 1.18, switchZ - 0.02), access: vec(switchX + 0.18, 0, switchZ - 0.37), yaw: 0 },
  }
  interactables.push(lightSwitch)
  // Baseboard trims along walls
  addBox(root, surfaces.frame, left + 0.02, 0.06, cz, 0.04, 0.12, depth, 0, false)
  // Block walking directly under stair waist from side
  blockWalk(-6.45, -4.55, 4.3, 6.4, 0)

  const acousticFelt = new THREE.MeshStandardMaterial({ color: 0x666e62, roughness: 0.97 })
  const acousticFabric = new THREE.MeshStandardMaterial({ color: 0xaaa79a, roughness: 0.98 })
  const ceilingDiffuser = new THREE.MeshBasicMaterial({ color: 0xfff1d7, toneMapped: false })
  const unitBox = geo.box(1, 1, 1)
  const ceilingDetails = new THREE.Group()
  ceilingDetails.name = 'ceiling-fine-details'
  root.add(ceilingDetails)

  function buildCeilingBay(cx, top, cz, width, depth, slatted) {
    const bay = new THREE.Group()
    bay.name = 'acoustic-ceiling-bay'
    bay.position.set(cx, top, cz)
    root.add(bay)
    const batches = new Map()
    function box(material, name, x, y, z, w, h, d) {
      if (!batches.has(material)) batches.set(material, { name, boxes: [] })
      batches.get(material).boxes.push([x, y, z, w, h, d])
    }
    const faceY = top > 5 ? -0.268 : -0.185
    box(surfaces.graphite, 'ceiling-frame', 0, faceY / 2, 0, width, -faceY, depth)
    box(slatted ? acousticFelt : acousticFabric, 'ceiling-acoustic-infill', 0, faceY + 0.017, 0, width - 0.102, 0.052, depth - 0.102)

    if (slatted) {
      for (let i = 1; i <= 5; i++) {
        for (const side of [-1, 1]) {
          const z = side * (0.22 + (i - 1) * (depth / 2 - 0.43) / 4)
          box(surfaces.lightWood, 'ceiling-oak-slats', 0, faceY - 0.027, z, width - 0.28, 0.070, 0.085)
        }
      }
    } else {
      for (const x of [-width / 3, -width / 6, width / 6, width / 3]) {
        box(surfaces.graphite, 'ceiling-fabric-joints', x, faceY - 0.011, 0, 0.014, 0.010, depth - 0.12)
      }
    }

    const lightLength = width * 0.34
    for (const x of [-width * 0.237, width * 0.237]) {
      box(surfaces.graphite, 'ceiling-luminaire-housing', x, faceY - 0.041, 0, lightLength, 0.063, 0.178)
      box(ceilingDiffuser, 'ceiling-luminaire-diffusers', x, faceY - 0.070, 0, lightLength - 0.10, 0.013, 0.115)
    }
    // At the center gap the visible grille sits below the acoustic infill.
    box(surfaces.graphite, 'ceiling-air-register', 0, faceY - 0.018, 0, width * 0.101, 0.036, 0.226)
    for (let i = -3; i <= 3; i++) {
      box(surfaces.chrome, 'ceiling-air-vanes', 0, faceY - 0.038, i * 0.026, width * 0.080, 0.009, 0.009)
    }
    for (const [material, { name, boxes }] of batches) {
      const batch = new THREE.InstancedMesh(unitBox, material, boxes.length)
      batch.name = name
      const matrix = new THREE.Matrix4()
      for (const [i, [x, y, z, w, h, d]] of boxes.entries()) {
        matrix.makeScale(w, h, d).setPosition(x, y, z)
        batch.setMatrixAt(i, matrix)
      }
      if (name === 'ceiling-air-vanes') {
        batch.position.copy(bay.position)
        ceilingDetails.add(batch)
      } else bay.add(batch)
    }
  }

  for (const z of [-5.6, -1.15, 3.30, 7.75]) buildCeilingBay(3.98, roofY - 0.025, z, 7.25, 2.86, true)
  buildCeilingBay(-5.70, roofY - 0.025, 7.78, 6.25, 2.17, true)
  for (const z of [-5.65, -2.65]) buildCeilingBay(-10.16, upperY - 0.18, z, 5.50, 2.29, false)
  buildCeilingBay(-8.70, upperY - 0.18, 1.36, 6.05, 2.57, false)
  for (const z of [-5.27, -0.89]) buildCeilingBay(-8.65, roofY - 0.025, z, 7.0, 2.61, false)

  // ================= 3. CENTRAL LED BOARD (NORTH PROMENADE) =================
  const ledWall = new THREE.Group()
  ledWall.position.set(-0.6, 0, back + 0.16)
  root.add(ledWall)
  addBox(ledWall, surfaces.graphite, 0, 2.05, 0, 5.4, 3.85, 0.09, 0.015, true)

  // Walnut trim flanks the display's graphite mounting panel.
  const slatCount = 10
  const slatInst = new THREE.InstancedMesh(geo.box(0.06, 3.77, 0.055), surfaces.walnut, slatCount)
  for (let i = 0; i < slatCount; i++) {
    const side = i < 5 ? -1 : 1
    tmpObj.position.set(side * (2.2 + (i % 5) * 0.105), 2.05, 0.05)
    tmpObj.updateMatrix()
    slatInst.setMatrixAt(i, tmpObj.matrix)
  }
  ledWall.add(slatInst)

  const ledBezel = addBox(ledWall, surfaces.frame, 0, 2.15, 0.125, 4.26, 2.23, 0.15, 0.035, true)
  addBox(ledWall, surfaces.graphite, 0, 2.15, 0.20, 4.15, 2.13, 0.052, 0.02, false)
  const ledCanvas = canvasTexture(896, 448)
  const ledScreen = addPlane(
    ledWall,
    new THREE.MeshBasicMaterial({ map: ledCanvas.texture, toneMapped: false }),
    0,
    2.15,
    0.228,
    4.02,
    2.01,
  )
  const ledIndicator = new THREE.MeshBasicMaterial({ color: 0x798b88, toneMapped: false })
  const ledStatusDot = addBox(ledWall, ledIndicator, 1.92, 1.10, 0.229, 0.050, 0.010, 0.009, 0.004, false)
  blockWalk(-3.35, 2.15, back, back + 0.6, 0)

  interactables.push({
    id: 'led-board',
    type: 'board',
    label: 'Đọc bảng LED',
    pos: vec(-0.6, 0, back + 1.5),
    floor: 0,
    radius: 2.6,
    meshes: [ledBezel, ledScreen, ledStatusDot],
  })

  // ================= 4. THREE OPEN-PLAN DESK PODS (12 WORKSTATIONS) =================
  const stations = []
  const deskDetails = []
  const leafShape = new THREE.SphereGeometry(1, 7, 5)
  const leafMaterial = new THREE.MeshStandardMaterial({ color: 0x40664c, roughness: 0.84 })
  const deskLeaves = []
  const headsetBand = new THREE.TorusGeometry(0.052, 0.004, 6, 13, Math.PI)
  const monitorCable = new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(
    vec(0, 0.837, -0.294), vec(0.105, 0.78, -0.349), vec(0.04, 0.756, -0.329),
  ), 5, 0.003, 5, false)
  const dockCable = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
    vec(0.46, 0.768, 0.03), vec(0.43, 0.753, -0.026), vec(0.392, 0.746, -0.23), vec(0.39, 0.746, -0.307),
  ]), 9, 0.0025, 5, false)
  const deskCoverMaterials = [surfaces.sageWall, surfaces.fabricWarm, surfaces.graphite]

  function createWorkChair(kind = 'work') {
    const chair = new THREE.Group()
    chair.name = kind === 'work' ? 'ergonomic-work-chair' : `${kind}-chair`
    const executiveLeather = kind === 'executive'
    const upholstery = executiveLeather ? new THREE.MeshStandardMaterial({ color: 0x594132, roughness: 0.52 })
      : kind === 'gaming' ? surfaces.leatherDark : new THREE.MeshStandardMaterial({ color: 0x536b60, roughness: 0.90 })
    let net

    const backrest = new THREE.Group()
    backrest.position.set(0, 0.805, -0.216)
    backrest.rotation.x = -0.16
    chair.add(backrest)
    if (executiveLeather) {
      addBox(backrest, upholstery, 0, 0.068, 0.019, 0.49, 0.615, 0.125, 0.053)
      for (const y of [-0.105, 0.068, 0.241]) addBox(backrest, upholstery, 0, y, 0.081, 0.438, 0.168, 0.060, 0.029)
      for (const x of [-0.216, 0.216]) addBox(backrest, upholstery, x, 0.048, 0.074, 0.046, 0.529, 0.058, 0.021)
    } else if (kind === 'gaming') {
      addBox(backrest, upholstery, 0, 0.047, 0.024, 0.43, 0.57, 0.098, 0.043)
      addBox(backrest, surfaces.sofaFabric, 0, 0.206, 0.077, 0.24, 0.106, 0.047, 0.027)
      addBox(backrest, surfaces.sofaFabric, 0, -0.103, 0.073, 0.256, 0.085, 0.039, 0.022)
      for (const x of [-0.185, 0.185]) {
        addBox(backrest, surfaces.sofaFabric, x, 0.02, 0.074, 0.072, 0.428, 0.064, 0.025).rotation.y = x * -1.6
      }
    } else {
      const { texture } = canvasTexture(128, 128, (ctx, w, h) => {
        ctx.fillStyle = '#4b6056'
        for (let x = 0; x < w; x += 4) ctx.fillRect(x, 0, 2, h)
        ctx.fillStyle = '#6a7d72'
        for (let y = 0; y < h; y += 4) ctx.fillRect(0, y, w, 2)
      })
      net = new THREE.MeshStandardMaterial({ map: texture, alphaTest: 0.34, side: THREE.DoubleSide, roughness: 0.95 })
      addBox(backrest, surfaces.graphite, 0, -0.218, 0.015, 0.40, 0.044, 0.045, 0.012)
      addBox(backrest, surfaces.graphite, 0, 0.225, 0.015, 0.39, 0.046, 0.045, 0.012)
      for (const x of [-0.203, 0.203]) addBox(backrest, surfaces.graphite, x, 0.0, 0.015, 0.036, 0.46, 0.049, 0.011)
      addPlane(backrest, net, 0, 0.002, 0.037, 0.37, 0.421)
      addBox(backrest, upholstery, 0, -0.147, 0.014, 0.335, 0.060, 0.05, 0.018)
    }
    addBox(chair, surfaces.graphite, 0, 0.513, -0.208, 0.10, 0.21, 0.055, 0.009)

    addBox(chair, surfaces.graphite, 0, 0.394, 0.037, 0.47, 0.045, 0.425, 0.014)
    addBox(chair, upholstery, 0, 0.426, 0.046, 0.463, 0.048, 0.414, 0.020)
    for (const x of [-0.252, 0.252]) {
      addBox(chair, surfaces.frame, x, 0.511, -0.045, 0.026, 0.206, 0.032, 0.006)
      addBox(chair, executiveLeather ? upholstery : surfaces.graphite, x, 0.619, 0.014, 0.061, 0.035, 0.22, 0.013)
    }
    addCyl(chair, surfaces.graphite, 0, 0.215, 0.03, 0.038, 0.046, 0.255, 12)
    addCyl(chair, surfaces.chrome, 0, 0.354, 0.03, 0.022, 0.022, 0.071, 12)
    for (let i = 0; i < 5; i++) {
      const leg = new THREE.Group()
      leg.position.z = 0.03
      leg.rotation.y = i * Math.PI * 0.4
      chair.add(leg)
      addBox(leg, surfaces.frame, 0, 0.084, 0.147, 0.047, 0.035, 0.272, 0.010)
      addCyl(leg, surfaces.graphite, 0, 0.051, 0.273, 0.017, 0.020, 0.048, 10)
      for (const x of [-0.013, 0.013]) {
        const wheel = addCyl(leg, surfaces.graphite, x, 0.025, 0.274, 0.025, 0.025, 0.019, 12)
        wheel.rotation.z = Math.PI / 2
      }
    }

    // Bake local transforms into one geometry per material before reusing this chair at each desk.
    const byMaterial = new Map()
    chair.updateMatrixWorld(true)
    chair.traverse(mesh => {
      if (!mesh.isMesh) return
      const geometry = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone()
      geometry.applyMatrix4(mesh.matrixWorld)
      if (!byMaterial.has(mesh.material)) byMaterial.set(mesh.material, [])
      byMaterial.get(mesh.material).push(geometry)
    })
    chair.clear()
    for (const [material, parts] of byMaterial) {
      const mesh = new THREE.Mesh(mergeGeometries(parts), material)
      parts.forEach(part => part.dispose())
      mesh.castShadow = material !== net
      mesh.receiveShadow = true
      chair.add(mesh)
    }
    chair.userData = { casters: 5, armrests: 2, meshBack: kind === 'work', seatHeight: 0.45, groups: byMaterial.size }
    return chair
  }
  const workChairTemplate = createWorkChair()

  function addDeskPlant(parent, x, z, turn) {
    addCyl(parent, surfaces.terrazzo, x, 0.781, z, 0.053, 0.04, 0.082, 10, false).name = 'desk-plant'
    addCyl(parent, surfaces.walnut, x, 0.822, z, 0.046, 0.046, 0.006, 10, false)
    for (let i = 0; i < 5; i++) {
      const angle = turn + i * 2.4
      const leaf = new THREE.Object3D()
      leaf.scale.set(0.025, 0.063, 0.009)
      leaf.position.set(x + Math.sin(angle) * 0.027, 0.863 + (i % 2) * 0.024, z + Math.cos(angle) * 0.027)
      leaf.rotation.set(0, angle, 0.49)
      leaf.updateMatrix()
      parent.updateMatrix()
      deskLeaves.push(leaf.matrix.premultiply(parent.matrix))
    }
  }

  function buildStation(x, z, rotY) {
    const idx = stations.length
    const deskCode = `${'ABC'[Math.floor(idx / 4)]}${idx % 4 + 1}`
    const g = new THREE.Group()
    g.name = `workstation-${deskCode}`
    g.position.set(x, 0, z)
    g.rotation.y = rotY
    root.add(g)

    const deskW = 1.72
    const deskD = 0.78
    addBox(g, surfaces.lightWood, 0, 0.72, 0, deskW, 0.04, deskD, 0.01, true).name = 'workstation-desktop'
    addBox(g, surfaces.graphite, 0, 0.65, -0.18, deskW - 0.12, 0.06, 0.04, 0.006, false)
    for (const side of [-1, 1]) {
      const lx = (deskW / 2 - 0.1) * side
      addBox(g, surfaces.frame, lx, 0.69, 0, 0.045, 0.045, deskD - 0.08, 0.004, false)
      for (const lz of [-0.3, 0.3]) {
        addBox(g, surfaces.graphite, lx, 0.35, lz, 0.046, 0.7, 0.050, 0.006, true)
      }
    }

    // Both panels share one mount, with a clear working surface below.
    const mount = new THREE.Group()
    mount.name = 'dual-monitor-mount'
    g.add(mount)
    addBox(mount, surfaces.graphite, 0, 0.76, -0.277, 0.29, 0.04, 0.14, 0.012, false)
    addBox(mount, surfaces.frame, 0, 0.89, -0.29, 0.036, 0.24, 0.040, 0.006, false)
    addBox(mount, surfaces.frame, 0, 0.99, -0.282, 0.55, 0.026, 0.036, 0.006, false)
    const monitors = new THREE.Group()
    monitors.name = 'dual-monitors'
    g.add(monitors)
    for (const mx of [-0.25, 0.25]) {
      addBox(monitors, surfaces.graphite, mx, 1.021, -0.232, 0.474, 0.294, 0.036, 0.011, false)
    }
    const screenSurf = canvasTexture(384, 208)
    const infoSurf = canvasTexture(288, 162)
    const primaryFace = new THREE.MeshBasicMaterial({ map: screenSurf.texture, toneMapped: false })
    const secondaryFace = new THREE.MeshBasicMaterial({ map: infoSurf.texture, toneMapped: false })
    const screen = addPlane(monitors, primaryFace, -0.25, 1.025, -0.213, 0.448, 0.269)
    screen.name = `station-${idx}-screen`
    const secondary = addPlane(monitors, secondaryFace, 0.25, 1.025, -0.213, 0.448, 0.269)
    secondary.name = `station-${idx}-secondary-screen`
    screen.material.color.setScalar(0.66)
    secondary.material.color.setScalar(0.66)
    const mat = addBox(g, surfaces.leatherDark, 0.04, 0.742, 0.271, 0.70, 0.004, 0.215, 0.012, false)
    mat.name = 'keyboard-mat'
    cloneModel(assets.work, '006-keyboard-full-size', g, -0.08, 0.744, 0.302, 0, 1, false, false).name = 'keyboard'
    cloneModel(assets.work, '008-mouse-office', g, 0.27, 0.744, 0.295, 0, 1, false, false).name = 'mouse'
    const deskLamp = cloneModel(assets.work, '029-task-light', g, -0.72, 0.74, -0.10, -0.26, 0.86, false, false)
    deskLamp.name = 'task-lamp'
    const pedestal = new THREE.Group()
    pedestal.name = 'drawer-unit'
    pedestal.position.set(-0.585, 0.006, -0.015)
    g.add(pedestal)
    addBox(pedestal, surfaces.terrazzo, 0, 0.285, 0, 0.366, 0.462, 0.424, 0.015, false)
    addBox(pedestal, surfaces.frame, 0, 0.051, 0, 0.304, 0.024, 0.355, 0.005, false)
    const drawerFaces = new THREE.InstancedMesh(geo.box(0.351, 0.136, 0.033, 0.009), surfaces.lightWood, 3)
    const drawerPulls = new THREE.InstancedMesh(geo.box(0.091, 0.012, 0.019, 0.004), surfaces.graphite, 3)
    const accessoryMatrix = new THREE.Matrix4()
    for (const [i, y] of [0.131, 0.273, 0.415].entries()) {
      drawerFaces.setMatrixAt(i, accessoryMatrix.makeTranslation(0, y, 0.212))
      drawerPulls.setMatrixAt(i, accessoryMatrix.makeTranslation(0, y + 0.027, 0.233))
    }
    pedestal.add(drawerFaces, drawerPulls)
    const drawerCasters = new THREE.InstancedMesh(geo.cyl(0.024, 0.024, 0.025, 10), surfaces.graphite, 4)
    drawerCasters.name = 'drawer-casters'
    pedestal.add(drawerCasters)
    for (let i = 0; i < drawerCasters.count; i++) {
      drawerCasters.setMatrixAt(i, accessoryMatrix.makeRotationZ(Math.PI / 2).setPosition(i < 2 ? -0.133 : 0.133, 0.024, i % 2 ? 0.149 : -0.149))
    }
    const bin = cloneModel(assets.work, '045-waste-bin', g, 0.66, 0.01, -0.22, idx % 3 * 0.27, 0.77, false, false)
    bin.name = 'desk-bin'
    addDeskPlant(g, 0.74, -0.24, idx * 0.9)
    cloneModel(assets.work, '030-mug-and-coaster-set', g, 0.659, 0.74, -0.047, idx * 0.48, 0.75, false, false).name = 'desk-mug'
    const bottleTint = [surfaces.crewdeckEnamel, surfaces.graphite, surfaces.fabricWarm][idx % 3]
    addCyl(g, bottleTint, 0.777, 0.816, -0.103 + idx % 2 * 0.045, 0.030, 0.033, 0.152, 12, false).name = 'insulated-bottle'
    addCyl(g, surfaces.chrome, 0.777, 0.899, -0.103 + idx % 2 * 0.045, 0.027, 0.032, 0.018, 12, false)
    const divider = addBox(g, surfaces.sofaFabric, 0.839, 0.878, -0.147, 0.024, 0.25, 0.357, 0.014, false)
    divider.name = 'desk-divider'
    for (const z of [-0.273, -0.034]) addBox(g, surfaces.graphite, 0.839, 0.761, z, 0.041, 0.052, 0.034, 0.005, false)

    const notebook = addBox(g, deskCoverMaterials[idx % 3], -0.57, 0.749, 0.244, 0.20, 0.018, 0.195, 0.006, false)
    notebook.name = 'notebook'
    notebook.rotation.y = (idx % 4 - 1.5) * 0.07
    const tray = addBox(g, surfaces.graphite, 0.12, 0.681, -0.305, 0.97, 0.031, 0.118, 0.009, false)
    tray.name = 'cable-tray'
    const label = canvasTexture(144, 48, (ctx, w, h) => {
      ctx.fillStyle = '#253630'
      ctx.fillRect(0, 0, w, h)
      ctx.fillStyle = '#e6ddd0'
      ctx.font = '700 29px Manrope, sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(deskCode, w / 2, h / 2)
    })
    const tag = addPlane(g, new THREE.MeshBasicMaterial({ map: label.texture, toneMapped: false }), 0.59, 0.709, 0.393, 0.12, 0.034)
    tag.name = 'desk-nameplate'

    const details = new THREE.Group()
    details.name = 'desktop-accessories'
    g.add(details)
    deskDetails.push(details)
    const pen = addBox(details, surfaces.brass, -0.53, 0.765, 0.243, 0.010, 0.009, 0.117, 0.003, false)
    pen.name = 'notebook-pen'
    pen.rotation.y = notebook.rotation.y + 0.23
    const laptop = addBox(details, surfaces.frame, 0.59, 0.752, 0.23, 0.25, 0.024, 0.22, 0.009, false)
    laptop.name = 'laptop'
    laptop.rotation.y = -0.17 + idx % 4 * 0.09
    addBox(laptop, surfaces.chrome, 0, 0.011, 0, 0.246, 0.008, 0.212, 0.008, false)
    addBox(details, surfaces.graphite, 0.50, 0.768, 0.06, 0.17, 0.047, 0.063, 0.008, false).name = 'dock'
    const note = addBox(details, deskCoverMaterials[(idx + 1) % 3], -0.40, 0.897, -0.211, 0.055, 0.063, 0.004, 0.002, false)
    note.name = 'sticky-note'
    note.rotation.z = -0.19
    addBox(details, surfaces.frame, 0.30, 0.689, -0.311, 0.23, 0.031, 0.043, 0.006, false)
    addBox(details, surfaces.graphite, 0.0, 0.748, -0.329, 0.16, 0.016, 0.054, 0.008, false).name = 'power-strip'
    for (const x of [-0.051, -0.014, 0.046]) addBox(details, surfaces.chrome, x, 0.756, -0.33, 0.020, 0.003, 0.016, 0.003, false)
    const cable = new THREE.Mesh(monitorCable, surfaces.frame)
    cable.name = 'monitor-cable'
    details.add(cable)
    const dockLead = new THREE.Mesh(dockCable, surfaces.frame)
    dockLead.name = 'dock-cable'
    details.add(dockLead)

    const headphones = new THREE.Group()
    headphones.name = 'headphones'
    headphones.position.set(0.535, 0.760, -0.098)
    headphones.rotation.set(-Math.PI / 2, 0, 0.16 + (idx % 4) * 0.24)
    headphones.add(new THREE.Mesh(headsetBand, surfaces.graphite))
    for (const side of [-1, 1]) addBox(headphones, surfaces.leatherDark, side * 0.05, 0, 0, 0.025, 0.04, 0.028, 0.008, false)
    details.add(headphones)

    const miniature = new THREE.Group()
    miniature.name = 'miniature'
    const shape = idx % 3
    miniature.position.set(0.762, 0.74, 0.268 + Math.floor(idx / 3) * 0.016)
    miniature.rotation.y = idx * 0.43
    miniature.userData.arrangement = [shape, miniature.position.z, miniature.rotation.y]
    details.add(miniature)
    addCyl(miniature, surfaces.graphite, 0, 0.007, 0, 0.036, 0.036, 0.014, 12, false)
    if (shape === 0) {
      addBox(miniature, surfaces.crewdeckEnamel, 0, 0.032, 0, 0.042, 0.039, 0.030, 0.007, false)
      addBox(miniature, surfaces.terrazzo, 0, 0.060, 0.003, 0.038, 0.027, 0.034, 0.007, false)
      addBox(miniature, surfaces.graphite, 0, 0.062, 0.021, 0.025, 0.007, 0.005, 0.002, false)
    } else if (shape === 1) {
      addCyl(miniature, surfaces.brass, 0, 0.045, 0, 0.020, 0.032, 0.067, 5, false)
      addCyl(miniature, surfaces.fabricWarm, 0, 0.080, 0, 0.008, 0.020, 0.025, 5, false)
    } else {
      addBox(miniature, surfaces.lightWood, 0, 0.040, 0, 0.028, 0.052, 0.044, 0.004, false).rotation.z = -0.26
      addBox(miniature, surfaces.brass, 0.015, 0.068, 0, 0.022, 0.031, 0.033, 0.004, false).rotation.z = -0.26
    }

    addBox(details, surfaces.graphite, -0.63, 0.758, -0.285, 0.200, 0.036, 0.13, 0.007, false).name = 'document-rack'
    for (let i = 0; i < 3; i++) {
      addBox(details, deskCoverMaterials[(idx + i) % 3], -0.693 + i * 0.044, 0.803 + ((idx + i) % 3) * 0.006, -0.287, 0.023, 0.09 + ((idx + i) % 3) * 0.012, 0.101, 0.003, false)
    }

    // Status desk lamp puck
    const lampMat = new THREE.MeshBasicMaterial({ color: 0x4c5a54, toneMapped: false })
    addCyl(g, surfaces.graphite, -0.767, 0.752, 0.299, 0.029, 0.029, 0.025, 16, false)
    const workLight = addCyl(g, lampMat, -0.767, 0.768, 0.299, 0.021, 0.021, 0.012, 16, false)
    workLight.name = `station-${stations.length}-work-lamp`

    // Task chair positioned on local +Z side
    const chairLocal = vec(0.05, 0, 0.77)
    const chairWorld = chairLocal.clone().applyAxisAngle(vec(0, 1, 0), rotY).add(vec(x, 0, z))
    const chair = workChairTemplate.clone()
    chair.position.copy(chairWorld)
    chair.rotation.y = rotY + Math.PI + 0.08
    root.add(chair)
    addFootShadow(root, x, z, 2.0, 1.25)

    // World collider around desk (rotated bounding approx)
    const halfX = Math.abs(Math.cos(rotY)) * (deskW / 2) + Math.abs(Math.sin(rotY)) * (deskD / 2)
    const halfZ = Math.abs(Math.sin(rotY)) * (deskW / 2) + Math.abs(Math.cos(rotY)) * (deskD / 2)
    blockWalk(x - halfX - 0.06, x + halfX + 0.06, z - halfZ - 0.06, z + halfZ + 0.06, 0)

    const workApproach = vec(0.55, 0, 1.35).applyAxisAngle(vec(0, 1, 0), rotY).add(vec(x, 0, z))
    const seatPos = chairWorld.clone()

    let lastDrawKey = ''
    let occupiedWork = false
    chairSpots.push({
      id: `desk-chair-${idx}`,
      label: 'Ngồi thử ghế làm việc',
      pos: seatPos.clone(),
      rotY: rotY + Math.PI,
      chair,
      floor: 0,
      radius: 1.35,
    })

    const stationObj = {
      index: idx,
      x,
      z,
      rotY,
      seatPos,
      seatRotY: rotY + Math.PI,
      approachPos: workApproach,
      chair,
      setOccupiedWork(active) {
        if (occupiedWork === active) return
        occupiedWork = active
        lampMat.color.setHex(active ? 0x5be3bd : 0x4c5a54)
        screen.material.color.setScalar(active ? 1 : 0.66)
        secondary.material.color.setScalar(active ? 1 : 0.66)
      },
      updateScreen(agent) {
        const name = agent?.name || 'Bàn sẵn sàng'
        const status = agent?.status || 'empty'
        const model = agent?.model || ''
        const statusText = agent?.statusText || 'Có thể bố trí trợ lý mới'
        const repoName = agent?.repoName || ''
        const accentColor = agent?.accentColor || ''
        const key = `${name}|${status}|${model}|${statusText}|${repoName}|${accentColor}`
        if (key === lastDrawKey) return
        lastDrawKey = key

        const { context: ctx, texture } = screenSurf
        const { width, height } = ctx.canvas
        const colorMap = {
          working: '#5be3bd',
          idle: '#ebd08b',
          last_seen: '#b8c9c2',
          no_signal: '#8f9893',
          empty: '#737d78',
        }
        const accent = colorMap[status] || '#8f9893'
        ctx.fillStyle = '#141e1b'
        ctx.fillRect(0, 0, width, height)
        if (accentColor) {
          ctx.fillStyle = accentColor
          ctx.fillRect(0, 0, width, 6)
        }
        ctx.fillStyle = '#1c2a25'
        ctx.fillRect(0, height - 48, width, 48)
        ctx.textBaseline = 'middle'

        ctx.fillStyle = '#f3efe6'
        ctx.font = '700 32px Manrope'
        ctx.fillText(fitText(ctx, name, width - 56, ctx.font), 26, 46)

        if (model) {
          ctx.fillStyle = '#9fd7c5'
          ctx.font = '600 18px Manrope'
          ctx.fillText(fitText(ctx, model, width - 56, ctx.font), 26, 82)
        }

        ctx.fillStyle = accent
        ctx.beginPath()
        ctx.arc(33, model ? 124 : 106, 6, 0, Math.PI * 2)
        ctx.fill()
        ctx.font = '500 21px Manrope'
        ctx.fillText(fitText(ctx, statusText, width - 70, ctx.font), 50, model ? 124 : 106)

        ctx.fillStyle = '#9fb0a7'
        ctx.font = '500 18px Manrope'
        ctx.fillText(fitText(ctx, repoName || 'Chưa gắn kho mã', width - 56, ctx.font), 26, height - 24)
        texture.needsUpdate = true
        const info = infoSurf.context
        info.fillStyle = '#202c29'
        info.fillRect(0, 0, 288, 162)
        info.fillStyle = accent
        info.font = '700 19px Manrope'
        info.fillText(model ? 'Mô hình' : 'Bàn làm việc', 18, 31)
        info.fillStyle = '#f3efe6'
        info.font = '700 24px Manrope'
        info.fillText(fitText(info, model || deskCode, 250, info.font), 18, 64)
        info.fillStyle = '#a9b9b2'
        info.font = '500 16px Manrope'
        info.fillText(fitText(info, repoName || 'Chưa gắn kho mã', 250, info.font), 18, 126)
        infoSurf.texture.needsUpdate = true
      },
    }
    stations.push(stationObj)
    return stationObj
  }

  // Pod A: Northeast Riverfront (4 desks facing North/South)
  buildStation(3.8, -5.0, 0)
  buildStation(6.2, -5.0, 0)
  buildStation(3.8, -2.5, Math.PI)
  buildStation(6.2, -2.5, Math.PI)
  // Planter divider in Pod A
  cloneModel(assets.work, '039-planter-divider', root, 5.0, 0, -3.75, 0, 1.05)

  // Pod B: East-Center Collaborative (4 desks facing East/West)
  buildStation(3.8, 1.2, Math.PI / 2)
  buildStation(3.8, 3.4, Math.PI / 2)
  buildStation(6.5, 1.2, -Math.PI / 2)
  buildStation(6.5, 3.4, -Math.PI / 2)

  // Pod C: Central-West L-Wing (4 desks facing East and North)
  buildStation(-3.9, -4.64, Math.PI / 2)
  buildStation(-3.9, -1.6, Math.PI / 2)
  buildStation(-3.9, 1.2, 0)
  buildStation(-1.7, 1.2, 0)
  const officeDeskLeaves = new THREE.InstancedMesh(leafShape, leafMaterial, deskLeaves.length)
  deskLeaves.forEach((matrix, i) => officeDeskLeaves.setMatrixAt(i, matrix))
  root.add(officeDeskLeaves)

  // Recessed-height carpet tiles define each work group while the central circulation stays oak.
  const workstationCarpet = makeRugMaterial('#666b61', 'rgba(218,224,205,0.12)')
  for (const [x, z, w, d] of [[5.03, -3.75, 4.38, 4.05], [5.16, 2.28, 4.38, 4.05], [-3.92, -3.14, 2.58, 4.81], [-2.82, 1.28, 3.75, 1.55]]) {
    const carpet = addBox(root, workstationCarpet, x, 0.003, z, w, 0.006, d, 0, false)
    carpet.name = 'workstation-carpet'
    carpet.receiveShadow = true
  }

  // ================= 5. GLASS MEETING ROOM (NORTHWEST) =================
  const meetingGlass = surfaces.partitionGlass.clone()
  meetingGlass.opacity = 0.24
  meetingGlass.roughness = 0.14
  const frost = new THREE.MeshBasicMaterial({ color: 0xbccdc5, opacity: 0.35, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })
  function addPartitionPane(parent, x, y, z, width, height, yaw = 0) {
    const pane = new THREE.Group()
    pane.position.set(x, y, z)
    pane.rotation.y = yaw
    parent.add(pane)
    addPlane(pane, meetingGlass, 0, 0, 0, width, height).renderOrder = 2
    const markingY = 1.42 - y
    if (Math.abs(markingY) < height / 2) {
      for (const offset of [-0.032, 0.032]) addPlane(pane, frost, 0, markingY + offset, 0.003, width, 0.019).renderOrder = 3
    }
  }
  const partitionDoorHeight = 2.18
  function addPartitionTransom(parent, x, z) {
    const bottom = partitionDoorHeight + 0.068
    addPartitionPane(parent, x, (3.36 + bottom) / 2, z, 1.24, 3.36 - bottom)
    addBox(parent, surfaces.frame, x, partitionDoorHeight + 0.044, z, 1.25, 0.047, 0.067).name = 'partition-door-header'
  }
  function addPartitionLeaf(parent, x, z) {
    const pivot = new THREE.Group()
    pivot.position.set(x, 0, z)
    parent.add(pivot)
    addPartitionPane(pivot, 0.60, (0.035 + partitionDoorHeight) / 2, 0, 1.18, partitionDoorHeight - 0.035)
    for (const y of [0.045, partitionDoorHeight - 0.014]) addBox(pivot, surfaces.frame, 0.60, y, 0, 1.20, 0.046, 0.050, 0, false)
    for (const side of [0.016, 1.187]) addBox(pivot, surfaces.frame, side, (partitionDoorHeight + 0.023) / 2, 0, 0.032, partitionDoorHeight - 0.023, 0.050, 0, false)
    for (const depth of [-0.07, 0.07]) addBox(pivot, surfaces.chrome, 1.08, 1.12, depth, 0.025, 0.34, 0.024, 0.009, false)
    for (const y of [0.99, 1.25]) addBox(pivot, surfaces.chrome, 1.08, y, 0, 0.020, 0.022, 0.145, 0.006, false)
    return pivot
  }
  for (const z of [-6.25, -3.15]) addPartitionPane(root, -6.7, 1.68, z, 3.10, 3.36, Math.PI / 2)
  addBox(root, surfaces.frame, -6.7, 3.38, -4.7, 0.08, 0.09, 6.2)
  addBox(root, surfaces.frame, -6.7, 0.06, -4.7, 0.08, 0.12, 6.2)
  for (const z of [-7.75, -4.70, -1.60]) addBox(root, surfaces.frame, -6.7, 1.7, z, 0.06, 3.4, 0.06)
  blockWalk(-6.82, -6.58, -7.8, -1.6, 0)

  // South wall of Meeting room: x from -13.4 to -9.0 (solid glass), door x: -9.0..-7.7, x: -7.7..-6.7 (glass)
  for (const x of [-12.30, -10.10]) addPartitionPane(root, x, 1.68, -1.6, 2.20, 3.36)
  addBox(root, surfaces.frame, -11.20, 1.70, -1.60, 0.06, 3.36, 0.06)
  addBox(root, surfaces.frame, -11.2, 3.38, -1.6, 4.4, 0.09, 0.08)
  addBox(root, surfaces.frame, -11.2, 0.06, -1.6, 4.4, 0.12, 0.08)
  blockWalk(-13.4, -9.0, -1.72, -1.48, 0)
  addPartitionPane(root, -7.2, 1.68, -1.6, 1.0, 3.36)
  addPartitionTransom(root, -8.35, -1.6)
  addBox(root, surfaces.frame, -8.35, 3.38, -1.6, 2.3, 0.09, 0.08)
  addBox(root, surfaces.frame, -9.0, 1.7, -1.6, 0.08, 3.4, 0.08)
  addBox(root, surfaces.frame, -7.7, 1.7, -1.6, 0.08, 3.4, 0.08)
  blockWalk(-7.7, -6.7, -1.72, -1.48, 0)

  // Hinged interactive meeting door
  const meetDoorPivot = addPartitionLeaf(root, -8.96, -1.6)

  const meetDoorEntry = {
    id: 'meeting-door',
    pivot: meetDoorPivot,
    open: false,
    openAngle: -Math.PI * 0.48,
    closedAngle: 0,
    pos: vec(-8.35, 0, -1.6),
    floor: 0,
    collider: { minX: -9.0, maxX: -7.7, minZ: -1.72, maxZ: -1.48, floor: 0 },
  }
  colliders.push(meetDoorEntry.collider)
  doors.push(meetDoorEntry)
  interactables.push({
    id: 'meeting-door',
    type: 'door',
    door: meetDoorEntry,
    label: 'Mở cửa phòng họp kính',
    altLabel: 'Đóng cửa phòng họp kính',
    pos: vec(-8.35, 0, -1.6),
    floor: 0,
    radius: 2.0,
  })

  mountRoomSign(root, -7.18, 1.73, -1.586, 0, 0.86, 0.28, 'PHÒNG HỌP')('Ba Son')
  const bookingDisplay = canvasTexture(480, 272)
  addBox(root, surfaces.frame, -7.18, 1.308, -1.565, 0.48, 0.284, 0.085, 0.017, false)
  const meetingBookingScreen = addPlane(root, new THREE.MeshBasicMaterial({ map: bookingDisplay.texture, toneMapped: false }), -7.18, 1.308, -1.520, 0.430, 0.244)
  meetingBookingScreen.name = 'meeting-booking-screen'
  interactables.push({ id: 'meeting-booking', type: 'meeting-booking', label: 'Đặt phòng Ba Son', pos: vec(-6.98, 0, -1.30), floor: 0, radius: 0.8 })

  const meetingClock = canvasTexture(192, 192)
  const clockBezel = addCyl(root, surfaces.frame, -8.05, 2.17, -7.938, 0.194, 0.194, 0.062, 32, false)
  clockBezel.rotation.x = Math.PI / 2
  const clockDial = addPlane(root, new THREE.MeshBasicMaterial({ map: meetingClock.texture, transparent: true, toneMapped: false }), -8.05, 2.17, -7.903, 0.365, 0.365)
  clockDial.name = 'meeting-clock-dial'
  const roomTime = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const roomDate = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit' })
  let meetingBookings = null
  let clockMinute = -1
  let displayKey

  function updateMeetingDisplay(now = Date.now()) {
    const minute = Math.floor(now / 60_000)
    if (minute !== clockMinute) {
      clockMinute = minute
      const { context: ctx, canvas, texture } = meetingClock
      const [hour, minutes] = roomTime.format(now).split(':').map(Number)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.save()
      ctx.translate(96, 96)
      ctx.beginPath()
      ctx.arc(0, 0, 95, 0, Math.PI * 2)
      ctx.fillStyle = '#eee8d7'
      ctx.fill()
      ctx.fillStyle = '#253b34'
      for (let tick = 0; tick < 12; tick++) {
        ctx.fillRect(-2, -85, 4, tick % 3 ? 7 : 13)
        ctx.rotate(Math.PI / 6)
      }
      for (const [angle, length, width] of [[(hour + minutes / 60) * Math.PI / 6, 45, 7], [minutes * Math.PI / 30, 67, 4]]) {
        ctx.save()
        ctx.rotate(angle)
        ctx.fillRect(-width / 2, -length, width, length + 8)
        ctx.restore()
      }
      ctx.fillStyle = '#3a8a74'
      ctx.beginPath()
      ctx.arc(0, 0, 5, 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()
      texture.needsUpdate = true
    }

    const booking = meetingBookings?.find(item => item.endAt > now)
    const busy = Boolean(booking && booking.startAt <= now)
    const key = JSON.stringify([meetingBookings === null, booking, busy])
    if (key === displayKey) return
    displayKey = key
    const { context: ctx, texture, canvas: { width, height } } = bookingDisplay
    ctx.fillStyle = '#14221e'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(assets.crewDeckLogo, 23, 19, 37, 37)
    ctx.fillStyle = '#eaece2'
    ctx.font = '700 31px Manrope'
    ctx.fillText('Ba Son', 72, 48)
    ctx.fillStyle = busy ? '#e1b878' : '#87d8ba'
    ctx.fillRect(28, 74, width - 56, 2)
    ctx.font = '700 35px Manrope'
    ctx.fillText(meetingBookings === null ? 'Đang tải lịch' : busy ? 'Đang sử dụng' : 'Phòng trống', 28, 126)
    ctx.fillStyle = '#d6dfd3'
    ctx.font = '600 24px Manrope'
    if (booking) {
      ctx.fillText(fitText(ctx, booking.title, width - 56, ctx.font), 28, 169)
      ctx.fillText(`${roomDate.format(booking.startAt)} · ${roomTime.format(booking.startAt)}–${roomTime.format(booking.endAt)}`, 28, 202)
    } else if (meetingBookings) ctx.fillText('Chưa có lịch sắp tới', 28, 169)
    ctx.fillStyle = '#a2bfaf'
    ctx.font = '650 22px Manrope'
    ctx.fillText('E   Đặt phòng', 28, 247)
    texture.needsUpdate = true
  }

  function setMeetingBookings(bookings) {
    meetingBookings = bookings
    updateMeetingDisplay()
  }
  updateMeetingDisplay()
  for (const z of [-6.25, -3.15]) addRollerBlind('meeting', -6.799, 3.255, z, Math.PI / 2, 2.96, 3.06)
  for (const x of [-12.30, -10.10]) addRollerBlind('meeting', x, 3.255, -1.730, Math.PI, 2.08, 3.06)
  addRollerBlind('meeting', -7.20, 3.255, -1.730, Math.PI, 0.865, 3.06)
  addBox(root, surfaces.graphite, -6.763, 1.12, -2.70, 0.061, 0.173, 0.124, 0.014, false)
  addEnamel(root, -6.801, 1.12, -2.70, 0.017, 0.076, 0.046)
  addBlindControl('meeting', 'rèm phòng họp', -7.105, -2.70)

  const tabletop = new THREE.Shape()
  tabletop.moveTo(-1.568, -0.675)
  tabletop.lineTo(1.568, -0.675)
  tabletop.quadraticCurveTo(1.6, -0.675, 1.6, -0.643)
  tabletop.lineTo(1.6, 0.643)
  tabletop.quadraticCurveTo(1.6, 0.675, 1.568, 0.675)
  tabletop.lineTo(-1.568, 0.675)
  tabletop.quadraticCurveTo(-1.6, 0.675, -1.6, 0.643)
  tabletop.lineTo(-1.6, -0.643)
  tabletop.quadraticCurveTo(-1.6, -0.675, -1.568, -0.675)
  const outletCutout = new THREE.Path()
  outletCutout.moveTo(-0.174, -0.064)
  outletCutout.lineTo(-0.174, 0.064)
  outletCutout.lineTo(0.174, 0.064)
  outletCutout.lineTo(0.174, -0.064)
  outletCutout.closePath()
  tabletop.holes.push(outletCutout)
  const tabletopGeometry = new THREE.ExtrudeGeometry(tabletop, { depth: 0.060, bevelEnabled: false, curveSegments: 5 })
  // Convert the extruded face from meter coordinates to the same grain scale as the other desktops.
  const tableUv = tabletopGeometry.attributes.uv
  for (let i = 0; i < tableUv.count; i++) tableUv.setXY(i, tableUv.getX(i) / 3.2 + 0.5, tableUv.getY(i) / 1.35 + 0.5)
  const meetingTable = new THREE.Mesh(tabletopGeometry, surfaces.walnut.clone())
  meetingTable.position.set(-10.2, 0.71, -4.8)
  meetingTable.rotation.x = -Math.PI / 2
  meetingTable.castShadow = meetingTable.receiveShadow = true
  meetingTable.name = 'meeting-table'
  root.add(meetingTable)
  addBox(root, surfaces.rugExec, -10.2, 0.007, -4.8, 4.62, 0.014, 3.33, 0.013, false).receiveShadow = true
  for (const x of [-11.32, -9.08]) {
    addBox(root, surfaces.graphite, x, 0.68, -4.8, 0.07, 0.06, 0.91, 0.007, false)
    for (const z of [-5.21, -4.39]) addBox(root, surfaces.graphite, x, 0.35, z, 0.07, 0.70, 0.065, 0.007)
  }
  blockWalk(-11.82, -8.58, -5.49, -4.11, 0)
  for (const z of [-5.83, -3.77]) blockWalk(-11.48, -8.92, z - 0.27, z + 0.27, 0)

  const meetingUpholstery = new THREE.MeshStandardMaterial({ color: 0x55615a, roughness: 0.89 })
  for (const x of [-11.23, -10.2, -9.17]) {
    for (const side of [-1, 1]) {
      const chair = new THREE.Group()
      chair.name = 'meeting-chair'
      chair.position.set(x, 0, -4.8 + side * 1.03)
      chair.rotation.y = side > 0 ? Math.PI : 0
      root.add(chair)
      addBox(chair, meetingUpholstery, 0, 0.424, 0, 0.48, 0.072, 0.47, 0.033)
      addBox(chair, meetingUpholstery, 0, 0.68, -0.219, 0.46, 0.37, 0.066, 0.030).rotation.x = -0.10
      for (const dx of [-0.18, 0.18]) {
        addBox(chair, surfaces.walnut, dx, 0.54, -0.185, 0.036, 0.27, 0.036, 0.008, false)
        for (const dz of [-0.16, 0.16]) {
          const leg = addCyl(chair, surfaces.graphite, dx * 1.08, 0.202, dz * 1.08, 0.014, 0.011, 0.405, 8, false)
          leg.rotation.z = dx * 0.29
          leg.rotation.x = -dz * 0.32
        }
      }
      const deskZ = -4.8 + side * 0.42
      addBox(root, surfaces.terrazzo, x, 0.777, deskZ, 0.215, 0.013, 0.157, 0.004, false).rotation.y = side * 0.05
      addBox(root, surfaces.graphite, x + 0.135, 0.782, deskZ, 0.009, 0.009, 0.112, 0.003, false).rotation.y = 0.14
    }
  }
  addBox(root, surfaces.graphite, -10.2, 0.714, -4.8, 0.350, 0.029, 0.128, 0.004, false)
  for (const x of [-10.368, -10.032]) addBox(root, surfaces.graphite, x, 0.747, -4.8, 0.013, 0.046, 0.127, 0, false)
  for (const z of [-4.858, -4.742]) addBox(root, surfaces.graphite, -10.2, 0.747, z, 0.322, 0.046, 0.012, 0, false)
  for (const x of [-10.30, -10.10]) {
    addBox(root, surfaces.frame, x, 0.735, -4.8, 0.060, 0.014, 0.060, 0.004, false)
    for (const offset of [-0.015, 0.015]) addBox(root, surfaces.leatherDark, x + offset, 0.742, -4.8, 0.006, 0.002, 0.017, 0, false)
  }
  addBox(root, surfaces.chrome, -10.2, 0.738, -4.8, 0.031, 0.008, 0.014, 0.002, false).name = 'meeting-recessed-outlet'

  const whiteboard = canvasTexture(1024, 480, (ctx, w, h) => {
    ctx.fillStyle = '#eef2e8'
    ctx.fillRect(0, 0, w, h)
    ctx.fillStyle = '#253e36'
    ctx.font = '700 54px Manrope'
    ctx.fillText('Luồng theo dõi CrewDeck', 65, 105)
    ctx.strokeStyle = '#baccc0'
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.moveTo(65, 145)
    ctx.lineTo(959, 145)
    ctx.stroke()
    ctx.font = '700 34px Manrope'
    ctx.textAlign = 'center'
    for (const [x, label] of [[65, 'Log agent'], [384, 'Trạng thái'], [703, 'Văn phòng 3D']]) {
      ctx.fillStyle = '#dce8de'
      ctx.fillRect(x, 205, 256, 102)
      ctx.fillStyle = '#253e36'
      ctx.fillText(label, x + 128, 270)
    }
    ctx.strokeStyle = '#327d6b'
    ctx.lineWidth = 5
    for (const x of [327, 646]) {
      ctx.beginPath()
      ctx.moveTo(x, 256)
      ctx.lineTo(x + 48, 256)
      ctx.lineTo(x + 35, 245)
      ctx.moveTo(x + 48, 256)
      ctx.lineTo(x + 35, 267)
      ctx.stroke()
    }
    ctx.textAlign = 'left'
    ctx.fillStyle = '#415b50'
    ctx.font = '500 32px Manrope'
    ctx.fillText('Git cục bộ → Nhật ký thay đổi và bản diff', 65, 392)
  })
  addBox(root, surfaces.frame, -10.2, 1.78, -7.85, 2.5, 1.2, 0.033, 0.01, false)
  addPlane(root, new THREE.MeshBasicMaterial({ map: whiteboard.texture, toneMapped: false }), -10.2, 1.78, -7.827, 2.44, 1.144).name = 'meeting-whiteboard'
  addBox(root, surfaces.chrome, -10.2, 1.174, -7.802, 0.64, 0.022, 0.073, 0.004, false)
  for (const x of [-10.36, -10.15]) {
    const pen = addCyl(root, surfaces.graphite, x, 1.196, -7.786, 0.010, 0.010, 0.13, 8, false)
    pen.rotation.z = Math.PI / 2
  }
  addBox(root, surfaces.frame, -10.2, 2.9, -4.8, 2.2, 0.05, 0.06, 0.005, false)
  addBox(root, ceilingDiffuser, -10.2, 2.86, -4.8, 2.1, 0.012, 0.03, 0, false)
  // Meeting presentation TV on West wall
  addBox(root, surfaces.sageWall, -13.426, 1.84, -4.8, 0.104, 2.31, 3.54, 0.018, false).receiveShadow = true
  addBox(root, surfaces.lightWood, -13.362, 0.718, -4.8, 0.047, 0.053, 3.56, 0.006, false)
  addEnamel(root, -13.350, 2.83, -4.8, 0.008, 0.020, 2.89)
  addBox(root, surfaces.graphite, -13.28, 1.75, -4.8, 0.08, 1.28, 2.25, 0.02)
  const meetTvSurf = canvasTexture(512, 288, (ctx, w, h) => {
    ctx.fillStyle = '#141d1a'
    ctx.fillRect(0, 0, w, h)
    ctx.fillStyle = '#49d6b7'
    ctx.fillRect(42, 63, 50, 4)
    ctx.font = '700 40px Manrope'
    ctx.fillText('Phòng họp Ba Son', 42, 135)
    ctx.fillStyle = '#a8b8b0'
    ctx.font = '600 23px Manrope'
    ctx.fillText('Sẵn sàng trình chiếu', 42, 184)
  })
  const meetTvPlane = addPlane(root, new THREE.MeshBasicMaterial({ map: meetTvSurf.texture, toneMapped: false }), -13.22, 1.75, -4.8, 2.12, 1.18)
  meetTvPlane.rotation.y = Math.PI / 2
  meetTvPlane.name = 'meeting-display'
  addBox(root, surfaces.graphite, -13.205, 2.44, -4.8, 0.10, 0.058, 0.29, 0.012, false)
  addCyl(root, surfaces.glass, -13.151, 2.44, -4.8, 0.018, 0.018, 0.014, 10, false).rotation.z = Math.PI / 2
  addBox(root, surfaces.graphite, -13.21, 1.02, -4.8, 0.13, 0.07, 1.28, 0.017, false)

  // ================= 6. PANTRY & ESPRESSO BAR (SOUTHWEST) =================
  const pantryCabinet = new THREE.MeshStandardMaterial({ color: 0x657467, roughness: 0.76 })
  addBox(root, surfaces.glazedTile, -13.456, 1.356, 7.10, 0.071, 0.700, 4.20, 0.009, false)
  const tileJoints = new THREE.InstancedMesh(unitBox, surfaces.sageWall, 13)
  const tileMatrix = new THREE.Matrix4()
  for (let i = 0; i < tileJoints.count; i++) {
    tileJoints.setMatrixAt(i, tileMatrix.makeScale(0.009, 0.694, 0.007).setPosition(-13.414, 1.356, 5.16 + i * 0.322))
  }
  root.add(tileJoints)
  addEnamel(root, -13.407, 1.35, 7.10, 0.010, 0.008, 4.16)
  addBox(root, surfaces.graphite, -12.36, 0.060, 7.1, 0.83, 0.12, 4.04, 0.01, false)
  addBox(root, pantryCabinet, -12.30, 0.53, 7.1, 0.94, 0.84, 4.10, 0.012)
  for (const z of [5.40, 6.08, 6.76, 7.44, 8.12, 8.80]) {
    addBox(root, pantryCabinet, -11.817, 0.53, z, 0.029, 0.81, 0.663, 0.013, false)
    addBox(root, surfaces.graphite, -11.784, 0.841, z, 0.044, 0.022, 0.155, 0.007, false)
  }
  addBox(root, surfaces.terrazzo, -12.30, 0.99, 6.49, 1.02, 0.06, 2.96, 0.010)
  addBox(root, surfaces.terrazzo, -12.30, 0.99, 8.90, 1.02, 0.06, 0.58, 0.010)
  for (const x of [-12.71, -11.89]) addBox(root, surfaces.terrazzo, x, 0.99, 8.29, 0.20, 0.06, 0.64, 0, false)
  addBox(root, pantryCabinet, -13.095, 0.53, 7.1, 0.65, 0.84, 4.10, 0.010)
  addBox(root, surfaces.terrazzo, -13.115, 0.99, 7.10, 0.610, 0.06, 4.18, 0, false)
  const sink = new THREE.Group()
  sink.name = 'pantry-sink'
  sink.position.set(-12.30, 0, 8.29)
  root.add(sink)
  for (const x of [-0.302, 0.302]) addBox(sink, surfaces.chrome, x, 1.022, 0, 0.056, 0.012, 0.661, 0.006, false)
  for (const z of [-0.305, 0.305]) addBox(sink, surfaces.chrome, 0, 1.022, z, 0.56, 0.012, 0.051, 0.006, false)
  addBox(sink, surfaces.frame, 0, 0.965, 0, 0.553, 0.014, 0.557, 0.010, false)
  addCyl(sink, surfaces.chrome, 0.04, 0.977, 0, 0.042, 0.042, 0.008, 12, false)
  const faucet = new THREE.CatmullRomCurve3([
    vec(-0.403, 1.028, 0), vec(-0.403, 1.27, 0), vec(-0.349, 1.33, 0), vec(-0.206, 1.33, 0), vec(-0.168, 1.275, 0),
  ])
  sink.add(new THREE.Mesh(new THREE.TubeGeometry(faucet, 12, 0.014, 8, false), surfaces.chrome))
  addCyl(sink, surfaces.chrome, -0.403, 1.043, 0, 0.040, 0.040, 0.04, 12, false)
  blockWalk(-12.9, -11.75, 5.0, 9.2, 0)

  addBox(root, surfaces.graphite, -12.4, 0.85, 4.35, 0.78, 1.7, 0.82, 0.025).name = 'pantry-fridge'
  for (const [y, height, handleHeight] of [[0.57, 1.06, 0.37], [1.38, 0.52, 0.25]]) {
    addBox(root, surfaces.chrome, -11.993, y, 4.35, 0.064, height, 0.774, 0.017, false)
    addBox(root, surfaces.graphite, -11.941, y, 4.59, 0.037, handleHeight, 0.028, 0.009, false)
  }
  blockWalk(-12.85, -11.95, 3.9, 4.8, 0)

  // Espresso Coffee Machine on counter (x = -12.15, z = 6.7)
  const espresso = new THREE.Group()
  espresso.name = 'pantry-espresso'
  espresso.position.set(-12.15, 1.02, 6.7)
  root.add(espresso)
  addBox(espresso, surfaces.chrome, 0, 0.24, 0, 0.44, 0.46, 0.52, 0.025)
  addBox(espresso, surfaces.graphite, 0.08, 0.2, 0, 0.34, 0.28, 0.44, 0.01)
  addCyl(espresso, surfaces.brass, 0.24, 0.28, -0.09, 0.028, 0.028, 0.06, 12, false)
  addCyl(espresso, surfaces.brass, 0.24, 0.28, 0.09, 0.028, 0.028, 0.06, 12, false)
  const coffeeLed = new THREE.MeshBasicMaterial({ color: 0xffb95e, toneMapped: false })
  addBox(espresso, coffeeLed, 0.225, 0.41, 0, 0.02, 0.035, 0.14, 0, false)
  addBox(espresso, surfaces.chrome, 0.19, 0.043, 0, 0.21, 0.043, 0.50, 0.011, false)
  for (const z of [-0.09, 0.09]) addBox(espresso, surfaces.graphite, 0.304, 0.265, z, 0.11, 0.023, 0.027, 0.007, false)
  addBox(root, surfaces.graphite, -12.36, 1.135, 5.99, 0.24, 0.23, 0.26, 0.015, false)
  addCyl(root, surfaces.brass, -12.36, 1.345, 5.99, 0.098, 0.065, 0.19, 16, false)
  addCyl(root, surfaces.graphite, -12.36, 1.447, 5.99, 0.102, 0.102, 0.021, 16, false)
  // Animated coffee steam puffs
  const steamGroup = new THREE.Group()
  steamGroup.position.set(0.24, 0.35, 0)
  espresso.add(steamGroup)
  const steamMat = new THREE.MeshBasicMaterial({ color: 0xf4f1ea, transparent: true, opacity: 0.35, depthWrite: false })
  const steamPuffs = Array.from({ length: 4 }, (_, i) => {
    const s = new THREE.Mesh(new THREE.SphereGeometry(0.032 + i * 0.008, 8, 8), steamMat)
    s.position.set(0, i * 0.07, 0)
    steamGroup.add(s)
    return s
  })

  addBox(root, surfaces.walnut, -13.19, 1.70, 6.86, 0.39, 0.045, 1.80, 0.008, false).name = 'pantry-shelf'
  for (const z of [6.23, 7.49]) {
    addBox(root, surfaces.graphite, -13.44, 1.625, z, 0.032, 0.128, 0.052, 0.006, false)
    addBox(root, surfaces.graphite, -13.31, 1.665, z, 0.27, 0.017, 0.05, 0.005, false)
  }
  const mugGlaze = new THREE.MeshStandardMaterial({ color: 0xf0e7d5, roughness: 0.42 })
  const mugHandle = new THREE.TorusGeometry(0.032, 0.008, 6, 14)
  for (const z of [6.13, 6.31, 6.49]) {
    addCyl(root, mugGlaze, -13.10, 1.768, z, 0.047, 0.037, 0.091, 14, false)
    addCyl(root, surfaces.frame, -13.10, 1.814, z, 0.038, 0.038, 0.002, 14, false)
    const handle = new THREE.Mesh(mugHandle, mugGlaze)
    handle.rotation.y = Math.PI / 2
    handle.position.set(-13.10, 1.770, z + 0.051)
    root.add(handle)
  }
  for (const y of [1.733, 1.751, 1.769, 1.787]) addCyl(root, mugGlaze, -13.13, y, 6.93, 0.118, 0.101, 0.016, 16, false)
  for (const [z, height] of [[7.29, 0.14], [7.49, 0.19]]) {
    addCyl(root, surfaces.walnut, -13.11, 1.722 + height / 2, z, 0.055, 0.055, height, 12, false)
    addCyl(root, surfaces.brass, -13.11, 1.731 + height, z, 0.060, 0.060, 0.019, 12, false)
  }
  const pantryMenu = canvasTexture(560, 640, (ctx, w, h) => {
    ctx.fillStyle = '#1d2d27'
    ctx.fillRect(0, 0, w, h)
    ctx.fillStyle = '#f4e9d2'
    ctx.font = '700 67px Manrope'
    ctx.fillText('Đồ uống', 56, 107)
    ctx.fillStyle = '#c7a676'
    ctx.fillRect(56, 156, w - 112, 3)
    ctx.fillStyle = '#e2e9df'
    ctx.font = '600 41px Manrope'
    for (const [i, label] of ['Espresso', 'Cà phê sữa', 'Trà nóng', 'Nước lọc'].entries()) ctx.fillText(label, 56, 240 + i * 65)
    ctx.fillStyle = '#b9c9bd'
    ctx.font = '500 26px Manrope'
    ctx.fillText('Vui lòng rửa ly sau khi dùng', 56, 570)
  })
  addBox(root, surfaces.walnut, -13.36, 1.86, 8.92, 0.043, 0.72, 0.64, 0.012, false)
  const menuFace = addPlane(root, new THREE.MeshBasicMaterial({ map: pantryMenu.texture, toneMapped: false }), -13.335, 1.86, 8.92, 0.60, 0.68)
  menuFace.rotation.y = Math.PI / 2
  menuFace.name = 'pantry-menu'
  cloneModel(assets.work, '037-recycling-station-3-stream', root, -12.45, 0.01, 9.75, Math.PI / 2, 0.95)
  cloneModel(assets.work, '034-phone-booth-acoustic', root, -12.6, 0.01, 2.9, Math.PI / 2, 0.96)
  blockWalk(-13.3, -11.9, 2.2, 3.6, 0)
  addBox(root, surfaces.walnut, -9.35, 0.99, 8.34, 0.80, 0.060, 1.70, 0.036).name = 'pantry-bar'
  for (const z of [7.63, 9.05]) {
    for (const x of [-9.62, -9.08]) addBox(root, surfaces.frame, x, 0.49, z, 0.058, 0.98, 0.056, 0.006)
    addBox(root, surfaces.frame, -9.35, 0.22, z, 0.55, 0.042, 0.041, 0.006, false)
  }
  addBox(root, surfaces.frame, -9.62, 0.22, 8.34, 0.044, 0.043, 1.44, 0.006, false)
  blockWalk(-9.77, -8.93, 7.46, 9.22, 0)
  const footRing = new THREE.TorusGeometry(0.111, 0.012, 7, 18)
  for (const z of [7.96, 8.75]) {
    const x = -10.05
    const stool = new THREE.Group()
    stool.name = 'pantry-stool'
    stool.position.set(x, 0, z)
    root.add(stool)
    addCyl(stool, surfaces.leatherDark, 0, 0.714, 0, 0.174, 0.173, 0.057, 16)
    addCyl(stool, surfaces.frame, 0, 0.348, 0, 0.028, 0.033, 0.69, 12)
    addCyl(stool, surfaces.frame, 0, 0.017, 0, 0.158, 0.169, 0.034, 16, false)
    const rest = new THREE.Mesh(footRing, surfaces.chrome)
    rest.position.y = 0.29
    rest.rotation.x = Math.PI / 2
    stool.add(rest)
    addBox(stool, surfaces.chrome, 0, 0.29, 0, 0.221, 0.017, 0.017, 0.004, false)
    blockWalk(x - 0.17, x + 0.17, z - 0.17, z + 0.17, 0)
  }
  addCyl(root, surfaces.terrazzo, -9.35, 1.058, 8.34, 0.150, 0.096, 0.073, 16, false)
  const fruitColors = [0xcf8e36, 0xb77c3b, 0x839146, 0xa1a450]
  for (let i = 0; i < fruitColors.length; i++) {
    const fruit = new THREE.Mesh(new THREE.SphereGeometry(0.052, 12, 8), new THREE.MeshStandardMaterial({ color: fruitColors[i], roughness: 0.72 }))
    fruit.position.set(-9.35 + Math.cos(i * Math.PI / 2) * 0.061, 1.12, 8.34 + Math.sin(i * Math.PI / 2) * 0.061)
    root.add(fruit)
  }

  const parkedCup = new THREE.Group()
  parkedCup.name = 'coffee-cup-on-counter'
  parkedCup.position.set(-11.83, 1.06, 6.54)
  addCyl(parkedCup, surfaces.terrazzo, 0, 0, 0, 0.034, 0.027, 0.075, 16, false)
  addCyl(parkedCup, surfaces.walnut, 0, 0.038, 0, 0.026, 0.026, 0.003, 16, false)
  parkedCup.visible = false
  root.add(parkedCup)
  const coffeeSpot = {
    id: 'espresso-machine',
    standPos: vec(-11.05, 0, 6.7),
    standRotY: -Math.PI / 2,
    agentWaitPos: vec(-11.19, 0, 6.7),
    agentWaitRotY: -Math.PI / 2,
    setCupParked: visible => { parkedCup.visible = visible },
  }
  interactables.push({
    id: 'espresso-machine',
    type: 'coffee',
    label: 'Pha một ly cà phê espresso',
    pos: vec(-11.4, 0, 6.7),
    floor: 0,
    radius: 2.1,
  })

  // ================= 7. LOUNGE SOFA, MOVIE TV & GAMING CORNER (SOUTHEAST) =================
  addBox(root, surfaces.rugLounge, 5.5, 0.009, 8.2, 5.4, 0.018, 3.6, 0.015, false).receiveShadow = true

  // TV credenza faces the sofa. The television and its playback plane share the existing screen position.
  addBox(root, surfaces.walnut, 5.1, 0.315, 6.35, 2.80, 0.45, 0.50, 0.025)
  addBox(root, surfaces.graphite, 5.1, 0.052, 6.34, 2.62, 0.102, 0.40, 0.012, false)
  addEnamel(root, 5.1, 0.113, 6.607, 2.56, 0.014, 0.011)
  for (const x of [4.10, 6.10]) {
    addBox(root, surfaces.walnut, x, 0.318, 6.615, 0.69, 0.358, 0.041, 0.012, false)
    addBox(root, surfaces.frame, x, 0.454, 6.641, 0.135, 0.012, 0.025, 0.004, false)
  }
  addBox(root, surfaces.frame, 5.10, 0.32, 6.607, 1.24, 0.338, 0.026, 0.009, false)
  for (const y of [0.207, 0.334]) addBox(root, surfaces.walnut, 5.10, y, 6.632, 1.19, 0.022, 0.071, 0.004, false)
  for (const [x, color] of [[4.701, 0x6f8074], [4.745, 0xad996d], [4.784, 0x364f45], [4.821, 0xa49b88]]) {
    const spine = new THREE.MeshStandardMaterial({ color, roughness: 0.82 })
    addBox(root, spine, x, 0.274, 6.639, 0.035, 0.102, 0.071, 0.002, false)
  }
  const loungeLed = new THREE.MeshBasicMaterial({ color: 0x65ceab, toneMapped: false })
  addBox(root, loungeLed, 5.10, 0.080, 6.56, 2.42, 0.012, 0.017, 0.003, false).name = 'lounge-led'
  blockWalk(3.7, 6.5, 6.1, 6.6, 0)
  addBox(root, surfaces.graphite, 5.1, 1.32, 6.28, 2.25, 1.24, 0.07, 0.02)
  addBox(root, surfaces.graphite, 5.1, 0.6, 6.51, 1.58, 0.11, 0.13, 0.018)
  for (const x of [4.26, 5.94]) {
    addBox(root, surfaces.graphite, x, 0.63, 6.29, 0.05, 0.19, 0.06, 0.006)
    addBox(root, surfaces.graphite, x, 0.555, 6.29, 0.19, 0.025, 0.18, 0.006)
  }
  addBox(root, surfaces.graphite, 5.35, 0.251, 6.662, 0.38, 0.063, 0.13, 0.015, false).name = 'lounge-console'
  addBox(root, surfaces.frame, 5.35, 0.254, 6.730, 0.340, 0.017, 0.010, 0.004, false)
  addBox(root, loungeLed, 5.49, 0.255, 6.736, 0.018, 0.005, 0.003, 0, false)
  const tvCanvas = canvasTexture(480, 270, (ctx, width, height) => {
    ctx.fillStyle = '#131a17'
    ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = '#24302b'
    ctx.fillRect(22, 22, width - 44, height - 44)
    ctx.fillStyle = '#b9cec2'
    ctx.font = '600 26px Manrope'
    ctx.fillText('TV đang tắt', 42, height / 2 - 8)
    ctx.fillStyle = '#a2b5ab'
    ctx.font = '500 17px Manrope'
    ctx.fillText('Bấm TV để chọn video', 42, height / 2 + 24)
  })
  const tvPictureMaterial = new THREE.MeshBasicMaterial({ map: tvCanvas.texture, toneMapped: false })
  // The embedded player sits behind the canvas. Depth testing leaves foreground objects in front of the glass.
  const tvEmbedMaterial = new THREE.MeshBasicMaterial({ color: 0x000000, opacity: 0, transparent: true, blending: THREE.NoBlending, depthWrite: false, toneMapped: false, fog: false })
  const tvPlane = addPlane(root, tvPictureMaterial, 5.1, 1.32, 6.322, 2.14, 1.2)
  tvPlane.renderOrder = 1000
  let tvTexture = null
  interactables.push({ id: 'lounge-tv', type: 'tv', label: 'Mở TV khu thư giãn', pos: vec(5.1, 0, 7.12), floor: 0, radius: 1.95 })

  function setTvVideo(video) {
    if (tvTexture?.image === video || (!tvTexture && !video)) return
    tvTexture?.dispose()
    tvTexture = video ? new THREE.VideoTexture(video) : null
    if (tvTexture) tvTexture.colorSpace = THREE.SRGBColorSpace
    tvPictureMaterial.map = tvTexture || tvCanvas.texture
    tvPictureMaterial.needsUpdate = true
  }

  function setTvEmbedVisible(visible) {
    tvPlane.material = visible ? tvEmbedMaterial : tvPictureMaterial
  }

  // Lounge Sofa facing North (-Z) + decorative cushions & floor lamp
  const sofaSeatFront = 8.92
  const sofaSeatRear = 9.72
  const cushion = new THREE.MeshStandardMaterial({ color: 0x677c70, roughness: 0.96 })
  const pillowGold = new THREE.MeshStandardMaterial({ color: 0xb99a70, roughness: 0.94 })
  addBox(root, surfaces.sofaFabric, 5.1, 0.232, 9.38, 2.76, 0.30, 0.76, 0.05)
  addBox(root, surfaces.walnut, 5.1, 0.089, 9.36, 2.58, 0.072, 0.66, 0.012, false)
  for (const x of [4.30, 5.10, 5.90]) {
    addBox(root, cushion, x, 0.40, (sofaSeatFront + sofaSeatRear) / 2, 0.786, 0.12, sofaSeatRear - sofaSeatFront, 0.047)
    addBox(root, cushion, x, 0.659, 9.55, 0.787, 0.47, 0.19, 0.069).rotation.x = 0.13
  }
  addBox(root, surfaces.sofaFabric, 5.1, 0.59, 9.695, 2.76, 0.56, 0.19, 0.045)
  for (const x of [3.77, 6.43]) addBox(root, surfaces.sofaFabric, x, 0.435, 9.29, 0.19, 0.43, 0.91, 0.055)
  for (const [x, tint, roll] of [[4.07, surfaces.fabricWarm, -0.19], [6.16, pillowGold, 0.20]]) {
    const pillow = addBox(root, tint, x, 0.588, 9.36, 0.345, 0.29, 0.16, 0.069, false)
    pillow.rotation.set(0.17, 0, roll)
  }
  // Warm floor lamp beside sofa
  addCyl(root, surfaces.frame, 3.25, 0.02, 9.4, 0.18, 0.18, 0.03, 16, false)
  addCyl(root, surfaces.frame, 3.25, 0.81, 9.4, 0.017, 0.017, 1.55, 12, false)
  addCyl(root, surfaces.fabricWarm, 3.25, 1.69, 9.4, 0.17, 0.23, 0.27, 20, false)
  addCyl(root, surfaces.lightStrip, 3.25, 1.553, 9.4, 0.202, 0.202, 0.007, 20, false)
  blockWalk(3.65, 6.55, 8.75, 9.8, 0)

  const bridgePrint = canvasTexture(840, 504, (ctx, w, h) => {
    ctx.fillStyle = '#e7decd'
    ctx.fillRect(0, 0, w, h)
    ctx.fillStyle = '#b9c2ad'
    ctx.fillRect(0, 341, w, h - 341)
    ctx.fillStyle = '#758c7c'
    ctx.beginPath()
    ctx.moveTo(0, 367)
    ctx.quadraticCurveTo(174, 320, 382, 388)
    ctx.quadraticCurveTo(620, 440, 840, 371)
    ctx.lineTo(w, h)
    ctx.lineTo(0, h)
    ctx.fill()
    ctx.fillStyle = '#c8ad7c'
    ctx.beginPath()
    ctx.arc(687, 147, 51, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = '#30463f'
    ctx.lineCap = 'round'
    ctx.lineWidth = 9
    ctx.beginPath()
    ctx.moveTo(62, 325)
    ctx.lineTo(778, 325)
    ctx.moveTo(420, 405)
    ctx.bezierCurveTo(420, 311, 414, 209, 481, 127)
    ctx.stroke()
    ctx.lineWidth = 2.6
    for (let i = 0; i < 9; i++) {
      ctx.beginPath()
      ctx.moveTo(478 - i * 5.4, 131 + i * 16)
      ctx.lineTo(165 + i * 26, 320)
      ctx.stroke()
    }
    for (let i = 0; i < 7; i++) {
      ctx.beginPath()
      ctx.moveTo(478 - i * 6.6, 131 + i * 19)
      ctx.lineTo(709 - i * 31, 320)
      ctx.stroke()
    }
    ctx.fillStyle = '#30463f'
    ctx.font = '700 38px Manrope'
    ctx.fillText('Cầu Ba Son', 56, 79)
  })
  addBox(root, surfaces.walnut, 5.10, 1.81, 10.435, 1.50, 0.91, 0.041, 0.012, false)
  const loungePrint = addPlane(root, new THREE.MeshBasicMaterial({ map: bridgePrint.texture, toneMapped: false }), 5.10, 1.81, 10.411, 1.45, 0.87)
  loungePrint.rotation.y = Math.PI

  // Warm pendant lamps over Pantry bar
  for (const pz of [6.2, 7.8]) {
    addCyl(root, surfaces.frame, -12.1, 2.95, pz, 0.01, 0.01, 1.35, 8, false)
    addCyl(root, surfaces.brass, -12.1, 2.25, pz, 0.16, 0.22, 0.18, 16, false)
    addCyl(root, surfaces.lightStrip, -12.1, 2.15, pz, 0.1, 0.1, 0.03, 12, false)
  }

  addBox(root, surfaces.walnut, 5.1, 0.36, 7.9, 1.35, 0.06, 0.72, 0.030)
  for (const x of [4.58, 5.62]) {
    for (const z of [7.66, 8.14]) addBox(root, surfaces.frame, x, 0.167, z, 0.045, 0.33, 0.043, 0.007, false)
    addBox(root, surfaces.frame, x, 0.089, 7.9, 0.045, 0.035, 0.50, 0.006, false)
  }
  addBox(root, surfaces.rugLounge, 5.1, 0.128, 7.9, 1.09, 0.025, 0.51, 0.008, false)
  const books = new THREE.Group()
  books.position.set(4.84, 0.39, 7.84)
  books.rotation.y = 0.22
  root.add(books)
  addBox(books, surfaces.sageWall, 0, 0.013, 0, 0.25, 0.027, 0.202, 0.004, false)
  addBox(books, surfaces.terrazzo, 0.008, 0.033, 0.006, 0.223, 0.012, 0.184, 0.004, false)
  addBox(books, surfaces.fabricWarm, 0.009, 0.045, 0.007, 0.23, 0.011, 0.188, 0.004, false)
  addCyl(root, surfaces.terrazzo, 5.41, 0.398, 8.02, 0.069, 0.058, 0.016, 16, false)
  addCyl(root, surfaces.chrome, 5.41, 0.451, 8.02, 0.043, 0.035, 0.092, 16, false)
  addCyl(root, surfaces.graphite, 5.41, 0.498, 8.02, 0.043, 0.043, 0.013, 16, false)
  const controller = new THREE.Group()
  controller.name = 'lounge-controller'
  controller.position.set(5.36, 0.391, 7.74)
  controller.rotation.y = -0.21
  root.add(controller)
  addBox(controller, surfaces.graphite, 0, 0.019, 0, 0.150, 0.037, 0.065, 0.015, false)
  for (const side of [-1, 1]) {
    addBox(controller, surfaces.graphite, side * 0.059, 0.017, 0.034, 0.043, 0.033, 0.068, 0.014, false).rotation.y = side * 0.24
    addCyl(controller, surfaces.leatherDark, side * 0.029, 0.042, 0.009, 0.008, 0.008, 0.014, 8, false)
  }
  for (const [x, z] of [[0.052, -0.017], [0.073, -0.017], [0.0625, -0.025], [0.0625, -0.009]]) {
    addCyl(controller, loungeLed, x, 0.039, z, 0.0038, 0.0038, 0.004, 6, false)
  }
  addBox(controller, surfaces.frame, -0.056, 0.04, -0.016, 0.028, 0.005, 0.009, 0, false)
  addBox(controller, surfaces.frame, -0.056, 0.040, -0.016, 0.009, 0.006, 0.026, 0, false)

  const beanBagShape = new THREE.SphereGeometry(1, 22, 12)
  const bagVertices = beanBagShape.attributes.position
  for (let i = 0; i < bagVertices.count; i++) {
    const x = bagVertices.getX(i)
    const y = bagVertices.getY(i)
    const z = bagVertices.getZ(i)
    const lobes = 1 + 0.035 * Math.cos(Math.atan2(z, x) * 5)
    const height = Math.max(0.01, (y + 0.78) * 0.31 - 0.16 * Math.max(z, 0) * Math.max(y, 0))
    bagVertices.setXYZ(i, x * 0.40 * lobes, height, z * 0.42 * lobes - y * 0.13)
  }
  beanBagShape.computeVertexNormals()
  const beanBag = new THREE.Mesh(beanBagShape, pillowGold)
  beanBag.name = 'lounge-beanbag'
  beanBag.position.set(2.94, 0.005, 8.99)
  beanBag.rotation.y = -0.57
  beanBag.castShadow = beanBag.receiveShadow = true
  root.add(beanBag)
  blockWalk(2.57, 3.24, 8.63, 9.33, 0)
  blockWalk(4.4, 5.8, 7.5, 8.3, 0)

  const movieSeats = [
    { pos: vec(4.5, 0, 9.14), rotY: Math.PI, standPos: vec(4.03, 0, 8.4) },
    { pos: vec(5.7, 0, 9.14), rotY: Math.PI, standPos: vec(6.18, 0, 8.4) },
  ]
  interactables.push({
    id: 'lounge-sofa',
    type: 'sit',
    seatPos: movieSeats[0].pos.clone(),
    seatRotY: movieSeats[0].rotY,
    standPos: movieSeats[0].standPos,
    seatPose: 'sit_movie',
    label: 'Ngồi sofa xem màn hình giải trí',
    pos: vec(5.1, 0, 8.9),
    floor: 0,
    radius: 2.2,
  })

  // Gaming Corner at Southeast corner (x: 7.7, z: 8.1, facing East wall/monitor)
  addBox(root, surfaces.walnut, 8.25, 0.725, 8.2, 0.74, 0.050, 1.45, 0.013)
  for (const z of [7.57, 8.83]) {
    for (const x of [8.01, 8.52]) addBox(root, surfaces.frame, x, 0.35, z, 0.054, 0.70, 0.053, 0.006)
    addBox(root, surfaces.frame, 8.26, 0.12, z, 0.55, 0.041, 0.053, 0.006, false)
  }
  blockWalk(7.85, 8.65, 7.45, 8.95, 0)
  addBox(root, surfaces.graphite, 8.43, 0.78, 8.2, 0.26, 0.051, 0.37, 0.007, false)
  addBox(root, surfaces.graphite, 8.49, 0.926, 8.2, 0.054, 0.29, 0.095, 0.012, false)
  addBox(root, surfaces.graphite, 8.35, 1.15, 8.2, 0.06, 0.62, 1.12, 0.02)
  const gameCanvas = canvasTexture(400, 225)
  const gamePlane = addPlane(root, new THREE.MeshBasicMaterial({ map: gameCanvas.texture, toneMapped: false }), 8.312, 1.15, 8.2, 1.04, 0.54)
  gamePlane.rotation.y = -Math.PI / 2

  addBox(root, surfaces.sofaFabric, 8.118, 0.755, 8.2, 0.332, 0.010, 0.637, 0.015, false)
  addBox(root, surfaces.graphite, 8.10, 0.771, 8.12, 0.164, 0.024, 0.347, 0.005, false)
  const key = geo.box(0.024, 0.007, 0.019, 0.001)
  const gameKeys = new THREE.InstancedMesh(key, surfaces.frame, 4 * 14 + 8)
  const keyMatrix = new THREE.Matrix4()
  for (let i = 0; i < 4 * 14; i++) {
    keyMatrix.makeTranslation(8.07 + Math.floor(i / 14) * 0.026, 0.786, 7.974 + (i % 14) * 0.022)
    gameKeys.setMatrixAt(i, keyMatrix)
  }
  for (let i = 0; i < 8; i++) {
    keyMatrix.makeTranslation(8.04, 0.786, 7.974 + (i < 4 ? i : i + 6) * 0.022)
    gameKeys.setMatrixAt(4 * 14 + i, keyMatrix)
  }
  addBox(root, surfaces.frame, 8.04, 0.786, 8.117, 0.024, 0.007, 0.126, 0.001, false)
  root.add(gameKeys)
  addBox(root, surfaces.graphite, 8.10, 0.786, 8.45, 0.109, 0.041, 0.065, 0.019, false)
  addBox(root, surfaces.brass, 8.116, 0.810, 8.45, 0.029, 0.008, 0.007, 0.003, false)
  const headset = new THREE.Group()
  headset.name = 'gaming-headphones'
  headset.position.set(8.38, 0.751, 8.85)
  headset.rotation.y = -Math.PI / 2
  root.add(headset)
  addCyl(headset, surfaces.graphite, 0, 0.012, 0, 0.065, 0.068, 0.024, 14, false)
  addCyl(headset, surfaces.chrome, 0, 0.134, 0, 0.010, 0.010, 0.23, 10, false)
  addBox(headset, surfaces.graphite, 0, 0.249, 0, 0.105, 0.023, 0.037, 0.009, false)
  const gamingBand = new THREE.Mesh(headsetBand, surfaces.graphite)
  gamingBand.position.y = 0.214
  gamingBand.scale.setScalar(1.34)
  headset.add(gamingBand)
  for (const side of [-1, 1]) addBox(headset, surfaces.leatherDark, side * 0.064, 0.19, 0, 0.033, 0.074, 0.056, 0.014, false).rotation.z = side * 0.10

  addBox(root, surfaces.graphite, 8.41, 0.27, 7.79, 0.32, 0.47, 0.22, 0.018)
  addBox(root, surfaces.frame, 8.235, 0.28, 7.79, 0.035, 0.43, 0.18, 0.010, false)
  for (const y of [0.15, 0.19, 0.23, 0.27, 0.31]) addBox(root, surfaces.graphite, 8.216, y, 7.79, 0.006, 0.009, 0.123, 0.002, false)
  addBox(root, loungeLed, 8.216, 0.432, 7.755, 0.006, 0.010, 0.033, 0.002, false)
  addCyl(root, surfaces.sageWall, 8.09, 0.851, 7.66, 0.035, 0.038, 0.20, 14, false)
  addCyl(root, surfaces.graphite, 8.09, 0.966, 7.66, 0.031, 0.031, 0.028, 14, false)
  addBox(root, surfaces.terrazzo, 8.41, 0.762, 7.72, 0.125, 0.024, 0.16, 0.004, false).rotation.y = -0.10
  addBox(root, surfaces.graphite, 8.50, 0.766, 8.575, 0.071, 0.032, 0.145, 0.008, false)
  for (const z of [8.535, 8.576, 8.616]) addBox(root, surfaces.chrome, 8.461, 0.768, z, 0.008, 0.010, 0.02, 0, false)

  const gameChair = createWorkChair('gaming')
  gameChair.position.set(7.45, 0, 8.2)
  gameChair.rotation.y = Math.PI / 2
  root.add(gameChair)
  const gameSeat = { pos: vec(7.45, 0, 8.2), rotY: Math.PI / 2, standPos: vec(6.7, 0, 8.2), chair: gameChair }
  chairSpots.push({
    id: 'game-chair',
    label: 'Ngồi ở góc trò chơi',
    pos: gameSeat.pos.clone(),
    rotY: gameSeat.rotY,
    chair: gameChair,
    floor: 0,
    radius: 1.5,
  })

  const plantLeaves = new THREE.MeshStandardMaterial({ color: 0x668062, roughness: 0.74 })
  const leafTints = [0x617b5d, 0x7c9474, 0x49644e, 0x91a382].map(color => new THREE.Color(color))
  const leafTransform = new THREE.Object3D()
  const petioleTransform = new THREE.Object3D()
  const branchDirection = new THREE.Vector3()
  const plantUp = new THREE.Vector3(0, 1, 0)
  function addFloorPlant(parent, x, z, yaw, scale, tint, floorLevel = 0) {
    const plant = new THREE.Group()
    plant.name = 'floor-plant'
    plant.position.set(x, 0.006, z)
    plant.scale.setScalar(scale)
    plant.rotation.y = yaw
    parent.add(plant)
    addCyl(plant, tint, 0, 0.196, 0, 0.224, 0.168, 0.392, 18)
    addCyl(plant, tint, 0, 0.379, 0, 0.229, 0.222, 0.041, 18, false)
    addCyl(plant, surfaces.leatherDark, 0, 0.402, 0, 0.207, 0.207, 0.010, 18, false)
    const leaves = new THREE.InstancedMesh(leafShape, plantLeaves, 28)
    leaves.name = 'floor-plant-canopy'
    const petioles = new THREE.InstancedMesh(geo.cyl(0.005, 0.009, 1, 5), surfaces.walnut, leaves.count)
    for (const [i, [tx, height, tz]] of [[-0.12, 1.58, 0.015], [0.14, 1.82, 0.03], [0.01, 1.43, -0.09], [-0.04, 1.30, 0.12]].entries()) {
      const stem = addCyl(plant, surfaces.walnut, tx / 2, (height + 0.38) / 2, tz / 2, 0.008, 0.015, Math.hypot(tx, height - 0.38, tz), 8, false)
      stem.quaternion.setFromUnitVectors(plantUp, branchDirection.set(tx, height - 0.38, tz).normalize())
      for (let j = 0; j < 7; j++) {
        const bearing = i * 1.8 + j * 2.4
        const reach = 0.14 + (j % 3) * 0.039
        leafTransform.position.set(tx + Math.sin(bearing) * reach, height - j * 0.108, tz + Math.cos(bearing) * reach)
        leafTransform.rotation.set(0.24 + (j % 3) * 0.22, bearing, -0.48 + (i % 3) * 0.25)
        leafTransform.scale.set(0.098 + (j % 3) * 0.02, 0.018, 0.22 - (j % 2) * 0.04)
        leafTransform.updateMatrix()
        leaves.setMatrixAt(i * 7 + j, leafTransform.matrix)
        leaves.setColorAt(i * 7 + j, leafTints[(i + j * 3) % leafTints.length])
        const t = (leafTransform.position.y - 0.38) / (height - 0.38)
        petioleTransform.position.set(tx * t, leafTransform.position.y - 0.046, tz * t)
        branchDirection.subVectors(leafTransform.position, petioleTransform.position)
        petioleTransform.position.addScaledVector(branchDirection, 0.5)
        petioleTransform.scale.y = branchDirection.length()
        petioleTransform.quaternion.setFromUnitVectors(plantUp, branchDirection.normalize())
        petioleTransform.updateMatrix()
        petioles.setMatrixAt(i * 7 + j, petioleTransform.matrix)
      }
    }
    plant.add(leaves, petioles)
    const radius = 0.23 * scale
    blockWalk(x - radius, x + radius, z - radius, z + radius, floorLevel)
  }

  function addWallPrint(parent, name, x, y, z, yaw, w, h, paint) {
    const print = new THREE.Group()
    print.name = name
    print.position.set(x, y, z)
    print.rotation.y = yaw
    parent.add(print)
    addBox(print, surfaces.walnut, 0, 0, 0, w, h, 0.029, 0.007, false)
    const { texture } = canvasTexture(960, Math.round(960 * h / w), paint)
    addPlane(print, new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }), 0, 0, 0.017, w - 0.04, h - 0.04)
  }

  function paintRiverPrint(ctx, w, h) {
    ctx.fillStyle = '#e5dbc8'
    ctx.fillRect(0, 0, w, h)
    ctx.save()
    ctx.scale(w / 960, h / 420)
    ctx.strokeStyle = '#af9e83'
    ctx.lineWidth = 1.3
    for (let y = 60; y <= 360; y += 24) {
      ctx.beginPath()
      ctx.moveTo(55, y)
      ctx.bezierCurveTo(288, y - 83, 495, y + 99, 912, y - 27)
      ctx.stroke()
    }
    ctx.fillStyle = '#506d60'
    ctx.beginPath()
    ctx.moveTo(0, 286)
    ctx.bezierCurveTo(261, 286, 270, 66, 564, 130)
    ctx.bezierCurveTo(725, 164, 835, 187, 960, 76)
    ctx.lineTo(960, 163)
    ctx.bezierCurveTo(805, 293, 667, 254, 543, 223)
    ctx.bezierCurveTo(290, 159, 263, 384, 0, 376)
    ctx.fill()
    ctx.strokeStyle = '#f3e7c8'
    ctx.lineWidth = 7
    ctx.beginPath()
    ctx.moveTo(440, 92)
    ctx.lineTo(520, 269)
    ctx.stroke()
    ctx.fillStyle = '#354e43'
    ctx.font = '700 28px Manrope'
    ctx.fillText('Sông Sài Gòn', 58, 78)
    ctx.restore()
  }

  // Lockers and print supplies stay out of the main walking aisles.
  cloneModel(assets.work, '035-locker-bank-12', root, -12.75, 0, 1.2, Math.PI / 2, 1)
  blockWalk(-13.3, -12.1, -0.1, 2.5, 0)
  cloneModel(assets.work, '036-printer-multifunction', root, -12.6, 0, -0.5, Math.PI / 2, 1)
  addFloorPlant(root, 7.51, -6.48, 0.30, 1.13, surfaces.terrazzo)
  addFloorPlant(root, 8.24, 5.24, -0.60, 1.03, surfaces.terrazzo)
  addFloorPlant(root, -3.28, 9.76, 0.80, 1.05, surfaces.warmWall)
  addFloorPlant(root, -12.57, -6.88, 0.40, 0.86, surfaces.terrazzo)
  addWallPrint(root, 'entry-river-print', -7.85, 2.29, front - 0.026, Math.PI, 2.63, 1.11, paintRiverPrint)
  addBox(root, surfaces.warmWall, -13.456, 1.53, 0.76, 0.047, 2.94, 3.53, 0.014, false)
  addWallPrint(root, 'west-material-print', -13.400, 2.33, 0.85, Math.PI / 2, 1.78, 0.52, (ctx, w, h) => {
    ctx.fillStyle = '#e9e2d3'
    ctx.fillRect(0, 0, w, h)
    const tones = ['#b19b7d', '#728070', '#4c6256', '#3a4841', '#ccb28a']
    for (const [i, color] of tones.entries()) {
      ctx.fillStyle = color
      ctx.fillRect(101 + i * 150, 45, 126, h - 90)
      ctx.fillStyle = 'rgba(255,255,255,0.21)'
      for (let line = 1; line < 6; line++) ctx.fillRect(101 + i * 150 + 18 * line, 58, 1, h - 116)
    }
  })

  // ================= 8. DIRECTOR'S MEZZANINE SUITE (UPPER FLOOR y = 3.7) =================
  const upperGroup = new THREE.Group()
  upperGroup.position.set(0, upperY, 0)
  root.add(upperGroup)

  // Glass partition separating Stair Landing (z: 1.5..4.3) and Director's Suite (z: -7.8..1.5)
  // Door opening at x: -5.4..-4.1, z = 1.5
  const dirWallL = -5.4 - left
  addPlane(upperGroup, surfaces.partitionGlass, left + dirWallL / 2, 1.68, 1.5, dirWallL, 3.36)
  addBox(upperGroup, surfaces.frame, left + dirWallL / 2, 3.38, 1.5, dirWallL, 0.09, 0.08)
  addBox(upperGroup, surfaces.frame, left + dirWallL / 2, 0.06, 1.5, dirWallL, 0.12, 0.08)
  blockWalk(left, -5.4, 1.38, 1.62, 1)

  const dirWallR = mezzRight - -4.1
  addPlane(upperGroup, surfaces.partitionGlass, -4.1 + dirWallR / 2, 1.68, 1.5, dirWallR, 3.36)
  addBox(upperGroup, surfaces.frame, -4.1 + dirWallR / 2, 3.38, 1.5, dirWallR, 0.09, 0.08)
  addBox(upperGroup, surfaces.frame, -4.1 + dirWallR / 2, 0.06, 1.5, dirWallR, 0.12, 0.08)
  blockWalk(-4.1, mezzRight, 1.38, 1.62, 1)
  addBox(upperGroup, surfaces.frame, -4.75, 3.38, 1.5, 1.3, 0.09, 0.08)
  addBox(upperGroup, surfaces.frame, -5.4, 1.7, 1.5, 0.08, 3.4, 0.08)
  addBox(upperGroup, surfaces.frame, -4.1, 1.7, 1.5, 0.08, 3.4, 0.08)
  addPartitionTransom(upperGroup, -4.75, 1.5)

  // Director Interactive Glass Door
  const dirDoorPivot = addPartitionLeaf(upperGroup, -5.36, 1.5)

  const dirDoorEntry = {
    id: 'director-door',
    pivot: dirDoorPivot,
    open: true,
    openAngle: -Math.PI * 0.48,
    closedAngle: 0,
    pos: vec(-4.75, upperY, 1.5),
    floor: 1,
    collider: { minX: -5.4, maxX: -4.1, minZ: 1.38, maxZ: 1.62, floor: 1, disabled: true },
  }
  dirDoorPivot.rotation.y = dirDoorEntry.openAngle
  colliders.push(dirDoorEntry.collider)
  doors.push(dirDoorEntry)
  interactables.push({
    id: 'director-door',
    type: 'door',
    door: dirDoorEntry,
    label: 'Mở cửa phòng giám đốc',
    altLabel: 'Đóng cửa phòng giám đốc',
    pos: vec(-4.75, upperY, 1.5),
    floor: 1,
    radius: 2.0,
  })

  // Mount the sign at eye level on the clear bay to the right of the entrance.
  addBox(upperGroup, surfaces.walnut, -3.65, 1.67, 1.5, 0.87, 3.30, 0.07, 0.009, true)
  const drawDirectorSigns = [
    mountRoomSign(upperGroup, -3.65, 1.72, 1.54, 0, 0.80, 0.27, 'PHÒNG GIÁM ĐỐC'),
    mountRoomSign(upperGroup, -3.65, 1.72, 1.46, Math.PI, 0.80, 0.27, 'PHÒNG GIÁM ĐỐC'),
  ]

  // Place the long edge perpendicular to the chair's forward axis (+Z) and leave open knee space.
  const executiveDesk = new THREE.Group()
  executiveDesk.name = 'executive-desk'
  executiveDesk.position.set(-8.3, 0, -4.30)
  upperGroup.add(executiveDesk)
  const deskWidth = 1.98
  const deskDepth = 0.96
  const desktopHeight = 0.752
  const top = addBox(executiveDesk, surfaces.walnut, 0, desktopHeight - 0.029, 0, deskWidth, 0.058, deskDepth, 0.023)
  top.name = 'executive-desktop'
  for (const x of [-0.84, 0.84]) {
    for (const z of [-0.35, 0.35]) addBox(executiveDesk, surfaces.graphite, x, 0.345, z, 0.046, 0.69, 0.046, 0.007)
    addBox(executiveDesk, surfaces.graphite, x, 0.655, 0, 0.040, 0.045, 0.74, 0.006)
  }
  addBox(executiveDesk, surfaces.graphite, 0, 0.651, 0.33, 1.63, 0.06, 0.12, 0.012)
  addBox(executiveDesk, surfaces.walnut, -0.67, 0.543, 0.015, 0.32, 0.19, 0.57, 0.013)
  addBox(executiveDesk, surfaces.brass, -0.67, 0.543, -0.274, 0.10, 0.012, 0.015, 0.004, false)
  addBox(executiveDesk, surfaces.graphite, 0.02, desktopHeight + 0.016, 0.23, 0.29, 0.032, 0.195, 0.012, false)
  addBox(executiveDesk, surfaces.frame, 0.02, desktopHeight + 0.15, 0.27, 0.051, 0.26, 0.041, 0.006, false)
  addBox(executiveDesk, surfaces.graphite, 0.02, desktopHeight + 0.335, 0.235, 0.63, 0.354, 0.035, 0.013, false)
  const deskDisplay = new THREE.MeshStandardMaterial({ color: 0x182723, roughness: 0.71, metalness: 0.11 })
  const monitorFace = addPlane(executiveDesk, deskDisplay, 0.02, desktopHeight + 0.341, 0.215, 0.607, 0.325)
  monitorFace.rotation.y = Math.PI
  cloneModel(assets.work, '006-keyboard-full-size', executiveDesk, -0.08, desktopHeight, -0.375, Math.PI, 0.96, false, false)
  cloneModel(assets.work, '008-mouse-office', executiveDesk, -0.33, desktopHeight, -0.345, Math.PI, 0.90, false, false)
  cloneModel(assets.work, '029-task-light', executiveDesk, 0.73, desktopHeight, 0.23, -2.4, 0.92, false, false)
  cloneModel(assets.work, '030-mug-and-coaster-set', executiveDesk, -0.72, desktopHeight, 0.16, 0, 0.85, false, false)
  const laptop = new THREE.Group()
  laptop.name = 'executive-laptop'
  laptop.position.set(0.58, desktopHeight, -0.065)
  laptop.rotation.y = -0.21
  executiveDesk.add(laptop)
  addBox(laptop, surfaces.chrome, 0, 0.009, 0, 0.321, 0.018, 0.224, 0.010, false)
  addBox(laptop, surfaces.graphite, 0, 0.020, 0.022, 0.265, 0.004, 0.10, 0.003, false)
  addBox(laptop, surfaces.warmWall, 0, 0.019, -0.070, 0.081, 0.003, 0.055, 0.004, false)
  const laptopLid = new THREE.Group()
  laptopLid.position.set(0, 0.015, 0.108)
  laptopLid.rotation.x = 0.24
  laptop.add(laptopLid)
  addBox(laptopLid, surfaces.chrome, 0, 0.106, 0, 0.322, 0.211, 0.012, 0.006, false)
  addPlane(laptopLid, deskDisplay, 0, 0.110, -0.007, 0.302, 0.186).rotation.y = Math.PI
  addBox(executiveDesk, surfaces.fabricWarm, 0.62, desktopHeight + 0.006, -0.333, 0.244, 0.012, 0.185, 0.004, false).rotation.y = -0.08
  addBox(executiveDesk, surfaces.terrazzo, 0.62, desktopHeight + 0.015, -0.335, 0.213, 0.006, 0.158, 0.003, false).rotation.y = -0.12
  addBox(executiveDesk, surfaces.brass, 0.67, desktopHeight + 0.024, -0.323, 0.012, 0.01, 0.130, 0.003, false).rotation.y = 0.31
  addBox(executiveDesk, surfaces.brass, -0.55, desktopHeight + 0.012, 0.251, 0.10, 0.024, 0.072, 0.009, false)
  const deskClock = addCyl(executiveDesk, surfaces.brass, -0.55, desktopHeight + 0.072, 0.245, 0.058, 0.058, 0.024, 20, false)
  deskClock.rotation.x = Math.PI / 2
  const clockCanvas = canvasTexture(128, 128, (ctx, w, h) => {
    ctx.fillStyle = '#e2d9c4'
    ctx.beginPath()
    ctx.arc(w / 2, h / 2, 60, 0, Math.PI * 2)
    ctx.fill()
    ctx.translate(w / 2, h / 2)
    ctx.fillStyle = '#30423b'
    for (let i = 0; i < 12; i++) {
      ctx.fillRect(-1.5, -53, 3, i % 3 ? 5 : 10)
      ctx.rotate(Math.PI / 6)
    }
    ctx.strokeStyle = '#30423b'
    ctx.lineWidth = 4
    ctx.beginPath()
    ctx.moveTo(-27, -16)
    ctx.lineTo(0, 0)
    ctx.lineTo(37, -30)
    ctx.stroke()
  })
  const clockFace = addPlane(executiveDesk, new THREE.MeshBasicMaterial({ map: clockCanvas.texture, transparent: true }), -0.55, desktopHeight + 0.072, 0.232, 0.111, 0.111)
  clockFace.rotation.y = Math.PI
  const { x: deskX, z: deskZ } = executiveDesk.position
  addFootShadow(upperGroup, deskX, deskZ, 2.1, 1.15)
  blockWalk(deskX - deskWidth / 2, deskX + deskWidth / 2, deskZ - deskDepth / 2, deskZ + deskDepth / 2, 1)
  const executiveChair = createWorkChair('executive')
  executiveChair.position.set(deskX, 0, deskZ - 0.82)
  upperGroup.add(executiveChair)
  chairSpots.push({
    id: 'director-desk-chair',
    label: 'Ngồi vào bàn làm việc giám đốc',
    pos: vec(deskX, upperY, deskZ - 0.82),
    rotY: 0,
    seatPose: 'sit_work',
    standPos: vec(-7.72, upperY, -5.57),
    chair: executiveChair,
    floor: 1,
    radius: 1.8,
  })

  // Credenza & Warm Slatted Oak Feature Wall behind Executive Desk (West wall) with LED cove strip
  addBox(upperGroup, surfaces.walnut, -12.85, 0.44, -3.6, 0.62, 0.88, 3.8, 0.015)
  addBox(upperGroup, surfaces.lightWood, -12.85, 0.9, -3.6, 0.66, 0.04, 3.86, 0.01)
  addBox(upperGroup, surfaces.sageWall, -12.525, 0.46, -3.6, 0.043, 0.695, 3.58, 0.012, false)
  addEnamel(upperGroup, -12.495, 0.775, -3.6, 0.017, 0.015, 3.47)
  for (let i = 0; i < 6; i++) {
    addBox(upperGroup, [surfaces.terrazzo, surfaces.sageWall, surfaces.graphite][i % 3], -12.85, 1.03, -4.7 + i * 0.06, 0.16, 0.24, 0.045, 0.003, false)
  }
  blockWalk(-13.35, -12.45, -5.6, -1.6, 1)
  addBox(upperGroup, surfaces.walnut, -13.3, 2.05, -3.6, 0.06, 1.6, 3.4, 0.01)
  const dirSlatInst = new THREE.InstancedMesh(geo.box(0.04, 1.56, 0.055), surfaces.lightWood, 28)
  for (let i = 0; i < 28; i++) {
    tmpObj.position.set(-13.25, 2.05, -5.22 + i * 0.12)
    tmpObj.updateMatrix()
    dirSlatInst.setMatrixAt(i, tmpObj.matrix)
  }
  upperGroup.add(dirSlatInst)
  addBox(upperGroup, surfaces.lightStrip, -13.22, 1.24, -3.6, 0.02, 0.02, 3.4, 0, false)

  // Guest Reception Lounge inside Director's Office (x: -10.5..-6.2, z: -1.4..0.8)
  addBox(upperGroup, surfaces.rugExec, -8.98, 0.009, -0.30, 4.96, 0.018, 2.80, 0.015, false).receiveShadow = true
  const receptionFabric = new THREE.MeshStandardMaterial({ color: 0x9e937d, roughness: 0.96 })
  const receptionSeat = new THREE.MeshStandardMaterial({ color: 0xb1a58e, roughness: 0.93 })
  function addReceptionSeat(name, x, z, yaw, seats) {
    const chair = new THREE.Group()
    chair.name = name
    chair.position.set(x, 0.018, z)
    chair.rotation.y = yaw
    upperGroup.add(chair)
    const span = seats * 0.53
    for (const dx of [-1, 1]) {
      for (const dz of [-0.27, 0.27]) addBox(chair, surfaces.walnut, dx * (span / 2 - 0.018), 0.084, dz, 0.050, 0.164, 0.050, 0.006)
      addBox(chair, receptionFabric, dx * (span / 2 + 0.057), 0.43, 0.03, 0.126, 0.329, 0.74, 0.036)
    }
    addBox(chair, surfaces.walnut, 0, 0.158, 0.01, span + 0.15, 0.074, 0.66, 0.011)
    addBox(chair, receptionFabric, 0, 0.264, 0.02, span + 0.12, 0.193, 0.68, 0.037)
    addBox(chair, receptionFabric, 0, 0.575, -0.308, span + 0.12, 0.413, 0.167, 0.039).rotation.x = -0.12
    for (let i = 0; i < seats; i++) {
      const dx = (i - (seats - 1) / 2) * 0.53
      addBox(chair, receptionSeat, dx, 0.381, 0.072, 0.514, 0.122, 0.58, 0.044)
      addBox(chair, receptionSeat, dx, 0.598, -0.211, 0.514, 0.36, 0.128, 0.047).rotation.x = -0.13
    }
    if (seats > 1) {
      addBox(chair, surfaces.sofaFabric, -0.43, 0.552, -0.119, 0.29, 0.266, 0.125, 0.052, false).rotation.z = -0.22
      addBox(chair, surfaces.sofaFabric, 0.44, 0.550, -0.110, 0.25, 0.245, 0.119, 0.045, false).rotation.z = 0.18
    }
  }
  addReceptionSeat('executive-guest-sofa', -10.41, -0.3, Math.PI / 2, 3)
  blockWalk(-11.36, -9.7, -1.5, 0.9, 1)
  addReceptionSeat('executive-guest-chair', -6.77, -1.03, -Math.PI * 0.38, 1)
  addReceptionSeat('executive-guest-chair', -6.77, 0.19, -Math.PI * 0.64, 1)
  blockWalk(-7.23, -6.31, -1.49, -0.57, 1)
  blockWalk(-7.23, -6.31, -0.27, 0.65, 1)
  // Round walnut guest table
  addCyl(upperGroup, surfaces.graphite, -8.7, 0.04, -0.3, 0.32, 0.32, 0.03, 20, false)
  addCyl(upperGroup, surfaces.frame, -8.7, 0.22, -0.3, 0.08, 0.08, 0.36, 16, false)
  addCyl(upperGroup, surfaces.walnut, -8.7, 0.42, -0.3, 0.54, 0.54, 0.05, 24, true)
  const tea = new THREE.Group()
  tea.name = 'executive-tea-set'
  tea.position.set(-8.70, 0.447, -0.30)
  upperGroup.add(tea)
  addBox(tea, surfaces.graphite, 0, 0.008, 0, 0.39, 0.016, 0.26, 0.018, false)
  const teapot = new THREE.Mesh(leafShape, surfaces.sageWall)
  teapot.position.set(-0.065, 0.074, -0.023)
  teapot.scale.set(0.074, 0.054, 0.062)
  tea.add(teapot)
  addCyl(tea, surfaces.sageWall, -0.065, 0.119, -0.023, 0.058, 0.062, 0.015, 16, false)
  addCyl(tea, surfaces.brass, -0.065, 0.133, -0.023, 0.014, 0.018, 0.020, 12, false)
  const spoutShape = new THREE.CatmullRomCurve3([vec(-0.111, 0.057, -0.018), vec(-0.148, 0.074, -0.017), vec(-0.173, 0.113, -0.017)])
  tea.add(new THREE.Mesh(new THREE.TubeGeometry(spoutShape, 8, 0.014, 8, false), surfaces.sageWall))
  const handle = new THREE.Mesh(new THREE.TorusGeometry(0.032, 0.006, 7, 16), surfaces.sageWall)
  handle.position.set(-0.013, 0.079, -0.023)
  tea.add(handle)
  for (const z of [-0.068, 0.064]) {
    addCyl(tea, surfaces.terrazzo, 0.112, 0.021, z, 0.045, 0.040, 0.01, 16, false)
    addCyl(tea, surfaces.terrazzo, 0.112, 0.047, z, 0.029, 0.021, 0.044, 16, false)
    addCyl(tea, surfaces.walnut, 0.112, 0.069, z, 0.023, 0.023, 0.002, 12, false)
  }
  addCyl(upperGroup, surfaces.frame, -11.17, 0.020, -1.21, 0.18, 0.18, 0.036, 18, false)
  addCyl(upperGroup, surfaces.brass, -11.17, 0.775, -1.21, 0.017, 0.017, 1.48, 12, false)
  addCyl(upperGroup, surfaces.fabricWarm, -11.17, 1.565, -1.21, 0.175, 0.229, 0.282, 20, false)
  addCyl(upperGroup, surfaces.lightStrip, -11.17, 1.419, -1.21, 0.202, 0.202, 0.008, 20, false)
  blockWalk(-9.28, -8.12, -0.88, 0.28, 1)
  chairSpots.push({
    id: 'director-guest-sofa',
    label: 'Ngồi ghế tiếp khách phòng giám đốc',
    pos: vec(-10.1, upperY, -0.3),
    rotY: Math.PI / 2,
    standPos: vec(-9.34, upperY, 0.7),
    seatPose: 'sit_movie',
    floor: 1,
    radius: 1.8,
  })

  // Plants in Director's Office
  addFloorPlant(upperGroup, -4.12, -6.91, 0.40, 1.02, surfaces.warmWall, 1)
  addWallPrint(upperGroup, 'director-river-print', -7.62, 1.97, -7.965, 0, 2.70, 1.19, paintRiverPrint)

  const library = new THREE.Group()
  library.name = 'director-library'
  library.position.set(-11.35, 0, -7.65)
  upperGroup.add(library)
  addBox(library, surfaces.sageWall, 0, 0.978, -0.174, 2.23, 1.957, 0.040, 0.008, false)
  for (const x of [-1.105, 0, 1.105]) addBox(library, surfaces.walnut, x, 0.992, 0, 0.048, 1.965, 0.382, 0.007)
  for (const y of [0.095, 0.49, 0.98, 1.47, 1.962]) addBox(library, surfaces.walnut, 0, y, 0, 2.245, 0.048, 0.390, 0.007)
  const bookTints = [surfaces.sageWall, surfaces.fabricWarm, surfaces.terrazzo, surfaces.graphite, surfaces.walnut]
  const bookSizes = bookTints.map(() => [])
  for (const [row, [x, y, count]] of [[-0.982, 0.514, 8], [0.172, 1.004, 7], [-0.938, 1.494, 9], [0.23, 0.119, 6]].entries()) {
    for (let i = 0; i < count; i++) {
      const height = 0.17 + (i * 7 % 4) * 0.027
      bookSizes[(i + row * 2) % bookTints.length].push([x + i * 0.065, y + height / 2, height])
    }
  }
  const spineMatrix = new THREE.Matrix4()
  for (const [i, sizes] of bookSizes.entries()) {
    const books = new THREE.InstancedMesh(unitBox, bookTints[i], sizes.length)
    for (const [n, [x, y, height]] of sizes.entries()) books.setMatrixAt(n, spineMatrix.makeScale(0.053, height, 0.164).setPosition(x, y, 0.07))
    library.add(books)
  }
  addCyl(library, surfaces.terrazzo, 0.69, 1.572, 0.035, 0.065, 0.085, 0.152, 16, false)
  addCyl(library, surfaces.brass, 0.69, 1.660, 0.035, 0.046, 0.051, 0.029, 16, false)
  addBox(library, surfaces.fabricWarm, -0.61, 1.027, 0.027, 0.35, 0.044, 0.193, 0.004, false)
  addBox(library, surfaces.terrazzo, -0.58, 1.060, 0.039, 0.27, 0.024, 0.161, 0.003, false)
  blockWalk(-12.49, -10.22, -7.90, -7.43, 1)
  cloneModel(assets.executive, 'Plant', upperGroup, -12.4, 0.006, -6.8, -0.4, 1.55, true)

  // Register chair interactables
  for (const cs of chairSpots) {
    interactables.push({
      id: cs.id,
      type: 'sit',
      seatPos: cs.pos,
      seatRotY: cs.rotY,
      standPos: cs.standPos,
      chair: cs.chair,
      seatPose: cs.seatPose,
      label: cs.label,
      pos: cs.pos,
      floor: cs.floor,
      radius: cs.radius,
    })
  }

  // ================= 9. LIGHTING =================
  const hemi = new THREE.HemisphereLight(0xf2f7ff, 0xd8cec0, 1.15)
  root.add(hemi)

  const sun = new THREE.DirectionalLight(0xffe0b4, 2.72)
  sun.position.set(16, 10.7, -7.45)
  sun.target.position.set(-2.5, 0, 0)
  sun.castShadow = true
  sun.shadow.mapSize.set(1536, 1536)
  Object.assign(sun.shadow.camera, { left: -16, right: 16, top: 14, bottom: -14, near: 1, far: 42 })
  sun.shadow.bias = -0.00018
  sun.shadow.normalBias = 0.024
  sun.shadow.radius = 2.5
  root.add(sun, sun.target)

  const sunlightDirection = sun.position.clone().sub(sun.target.position).normalize()
  function daylightTexture(w, h) {
    const texture = new THREE.DataTexture(new Uint8Array(w * h * 4), w, h)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.flipY = true
    texture.minFilter = texture.magFilter = THREE.LinearFilter
    return texture
  }
  const daylightMap = daylightTexture(320, 264)
  const eastCurtains = Array.from({ length: eastBays }, (_, i) => blinds.get(`east-${i + 1}`))
  const northCurtains = Array.from({ length: 3 }, (_, i) => blinds.get(`north-${i + 1}`))
  const meetingBlind = blinds.get('meeting')
  const tableLight = daylightTexture(96, 40)
  const pendantLight = canvasTexture(96, 40, (ctx, w, h) => {
    ctx.translate(w / 2, h / 2)
    ctx.scale(w * 0.73, h * 0.91)
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
    glow.addColorStop(0, '#ffcc87')
    glow.addColorStop(1, '#ffcc8700')
    ctx.fillStyle = glow
    ctx.fillRect(-1, -1, 2, 2)
  })
  const tableWash = new THREE.Mesh(new THREE.ShapeGeometry(tabletop), new THREE.MeshBasicMaterial({
    map: tableLight, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, opacity: 0.23,
  }))
  const washUv = tableWash.geometry.attributes.uv
  for (let i = 0; i < washUv.count; i++) washUv.setXY(i, washUv.getX(i) / 3.2 + 0.5, washUv.getY(i) / 1.35 + 0.5)
  tableWash.position.z = 0.062
  meetingTable.add(tableWash)

  function interiorBand(value, start, end, softness) {
    return THREE.MathUtils.smoothstep(value, start, start + softness) * (1 - THREE.MathUtils.smoothstep(value, end - softness, end))
  }
  function clearOfFrame(value, start, pitch, softness) {
    const fraction = THREE.MathUtils.euclideanModulo((value - start) / pitch, 1)
    return THREE.MathUtils.smoothstep(Math.min(fraction, 1 - fraction) * pitch, 0.045, 0.045 + softness)
  }
  const facadeCurtains = [...eastCurtains, ...northCurtains]
  function windowLight(x, z, elevation, cache, pixel) {
    const eastTime = sunlightDirection.x > 0 ? (right - x) / sunlightDirection.x : Infinity
    const northTime = sunlightDirection.z < 0 ? (back - z) / sunlightDirection.z : Infinity
    const east = eastTime < northTime
    const distance = Math.min(eastTime, northTime)
    const paneHeight = elevation + distance * sunlightDirection.y
    if (paneHeight > roofY) return 0
    const lateral = east ? z + distance * sunlightDirection.z : x + distance * sunlightDirection.x
    const softness = 0.078 + 0.01 * distance
    const opening = east
      ? interiorBand(lateral, back + 0.08, front - 0.08, softness)
      : interiorBand(lateral, 2.08, right - 0.08, softness)
    if (!opening) return 0
    const bay = east ? Math.floor((lateral - back) / eastBayW) : eastBays + Math.floor((lateral - 2) / neBayW)
    const curtain = facadeCurtains[bay]
    const panel = curtain.panels[paneHeight < upperY ? 0 : 1]
    const edge = panel.cloth.parent.position.y - 0.063
    let meetingHeight = -1
    let frame = 1
    if (elevation < upperY && x < mezzRight && z < mezzFront) {
      const slabTime = (upperY - 0.24 - elevation) / sunlightDirection.y
      if (x + slabTime * sunlightDirection.x < mezzRight && z + slabTime * sunlightDirection.z < mezzFront) return 0
    }
    if (elevation < upperY && x < -6.8 && z < -1.73 && sunlightDirection.x > 0) {
      const crossing = (-6.8 - x) / sunlightDirection.x
      const hitZ = z + crossing * sunlightDirection.z
      const hitY = elevation + crossing * sunlightDirection.y
      if (hitZ >= -7.8 && hitZ <= -1.73) {
        meetingHeight = hitY
        frame = clearOfFrame(hitZ, -7.8, 3.1, 0.08)
      }
    }
    const rails = clearOfFrame(lateral, east ? back : 2.0, east ? eastBayW : neBayW, softness)
    const sash = interiorBand(paneHeight, 0.18, roofY - 0.14, 0.26) * THREE.MathUtils.smoothstep(Math.abs(paneHeight - upperY), 0.05, 0.22)
    const strength = frame * opening * rails * sash * Math.exp(-distance * 0.048)
    if (cache && strength > 0) {
      cache.bay[pixel] = bay
      cache.scale[pixel] = panel.drop / softness
      cache.offset[pixel] = (paneHeight - edge) / softness
      cache.meetingHeight[pixel] = meetingHeight
      cache.strength[pixel] = strength
      return strength
    }
    return strength * transmission((paneHeight - edge + panel.drop * curtain.travel) / softness, meetingHeight)
  }
  function transmission(distanceFromHem, meetingHeight) {
    const exterior = 1 - 0.87 * THREE.MathUtils.smoothstep(distanceFromHem, -1, 1)
    if (meetingHeight < 0) return exterior
    const hem = 3.192 - meetingBlind.travel * 3.06
    return exterior * (1 - 0.89 * THREE.MathUtils.smoothstep(meetingHeight, hem - 0.12, hem + 0.12))
  }

  // Sample the same window paths as the floor, only when sunlight or blinds change.
  const motes = new THREE.BufferGeometry()
  const positions = new THREE.Float32BufferAttribute(new Float32Array(96 * 3), 3)
  motes.setAttribute('position', positions)
  motes.boundingSphere = new THREE.Sphere(new THREE.Vector3(-10, 1.6, -4.8), 5)
  const dustSprite = canvasTexture(16, 16, ctx => {
    const fade = ctx.createRadialGradient(8, 8, 0, 8, 8, 8)
    fade.addColorStop(0, '#ffffff')
    fade.addColorStop(1, '#ffffff00')
    ctx.fillStyle = fade
    ctx.fillRect(0, 0, 16, 16)
  })
  const dust = new THREE.Points(motes, new THREE.PointsMaterial({
    map: dustSprite.texture, color: 0xffdfa9, size: 0.018, transparent: true, opacity: 0.45,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  }))
  dust.name = 'meeting-sun-dust'
  root.add(dust)
  function updateMeetingLight() {
    // Without shadow maps the sun's specular highlight would pass through the shade.
    meetingTable.material.roughness = !hasShadowMap && !officeNight
      ? 0.69 + meetingBlind.travel * 0.24 : surfaces.walnut.roughness
    dust.visible = false
    if (!allowDust || officeNight || sunlightDirection.x <= 0) return
    let count = 0
    for (let i = 1; i <= positions.count; i++) {
      const x = -12.9 + 5.8 * ((i * 0.754877666) % 1)
      const y = 0.9 + 1.84 * ((i * 0.569840291) % 1)
      const z = -7.35 + 5.15 * ((i * 0.438579021) % 1)
      if (windowLight(x, z, y) > 0.17) positions.setXYZ(count++, x, y, z)
    }
    motes.setDrawRange(0, count)
    positions.needsUpdate = true
    dust.visible = count > 0
  }

  function paintSurface(target, startX, startZ, spanX, spanZ, elevation) {
    const image = target.image
    const { width: w, height: h } = image
    // Only the two hem positions change during travel. Recast rays once per solar minute.
    const count = w * h
    const cache = target.rays ??= {
      bay: new Uint8Array(count), scale: new Float32Array(count), offset: new Float32Array(count),
      meetingHeight: new Float32Array(count), strength: new Float32Array(count),
    }
    if (cache.minute !== solarMinute) {
      cache.minute = solarMinute
      cache.strength.fill(0)
      image.data.fill(0)
      for (let py = 0; py < h; py++) {
        const z = startZ + spanZ * (py + 0.5) / h
        for (let px = 0; px < w; px++) {
          const x = startX + spanX * (px + 0.5) / w
          const pixel = py * w + px
          if (!windowLight(x, z, elevation, cache, pixel)) continue
          image.data[pixel * 4] = 255
          image.data[pixel * 4 + 1] = 208
          image.data[pixel * 4 + 2] = 150
        }
      }
    }
    for (let i = 0; i < count; i++) {
      if (!cache.strength[i]) continue
      const distance = cache.offset[i] + cache.scale[i] * facadeCurtains[cache.bay[i]].travel
      image.data[i * 4 + 3] = Math.round(202 * cache.strength[i] * transmission(distance, cache.meetingHeight[i]))
    }
    target.needsUpdate = true
  }
  function paintDaylight() {
    paintSurface(daylightMap, left, back, width, depth, 0)
    paintSurface(tableLight, -11.8, -5.475, 3.2, 1.35, 0.77)
    // Even the closest upper floor point must see a window below the roof.
    const firstGlassX = sunlightDirection.z < 0 ? 2 : right
    mezzWash.visible = (firstGlassX - mezzRight) * sunlightDirection.y < (roofY - upperY) * sunlightDirection.x
    if (mezzWash.visible) paintSurface(mezzMap, left, back, mezzW, mezzD, upperY)
  }
  const daylightWash = addPlane(root, new THREE.MeshBasicMaterial({ map: daylightMap, opacity: 0.18, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, alphaTest: 0.003 }), cx, 0.016, cz, width, depth)
  daylightWash.name = 'shadowless-window-light'
  daylightWash.rotation.x = -Math.PI / 2
  daylightWash.visible = false
  const mezzMap = daylightTexture(144, 172)
  const mezzMaterial = daylightWash.material.clone()
  mezzMaterial.map = mezzMap
  const mezzWash = addPlane(root, mezzMaterial, mezzCx, upperY + 0.020, mezzCz, mezzW, mezzD)
  mezzWash.name = 'shadowless-mezzanine-light'
  mezzWash.rotation.x = -Math.PI / 2
  mezzWash.visible = false
  let officeNight = false
  let nightBlend = 0
  let hasShadowMap = true
  let allowDust = true
  let solarMinute = -1
  let daylightStrength = 1
  let afternoonWarmth = 0
  let lastShadowRefresh = -Infinity

  function updateSun(timestamp) {
    const minute = Math.floor(timestamp / 60000)
    if (minute === solarMinute) return false
    solarMinute = minute
    let direction = officeSun(timestamp)
    // Manual day view outside daylight hours uses 09:00 on the same local date.
    if (direction.up <= 0.05) {
      const localDay = Math.floor((timestamp + 7 * 3600000) / 86400000)
      direction = officeSun(localDay * 86400000 + 2 * 3600000)
    }
    sunlightDirection.set(direction.east, direction.up, -direction.north)
    sun.position.copy(sun.target.position).addScaledVector(sunlightDirection, 23)
    daylightStrength = 0.6 + 0.55 * direction.up
    afternoonWarmth = THREE.MathUtils.smoothstep(-direction.east, 0.15, 0.95)
    updateIndirectLight()
    sun.color.setHex(0xffbc79).lerp(new THREE.Color(0xfff1d7), direction.up)
    updateDirectLight()
    return !officeNight
  }

  function updateSunIntensity() {
    // At grazing angles the floor receives very little direct light relative to
    // the indoor fill. Keep the real shadow silhouettes clear until mid-morning.
    const lowSun = 1 - THREE.MathUtils.smoothstep(0.1, 0.54, sunlightDirection.y)
    const windowFacing = Math.max(0, sunlightDirection.x, -sunlightDirection.z)
    const direct = hasShadowMap ? 2.72 + 5.2 * lowSun * windowFacing : 1.68
    sun.intensity = THREE.MathUtils.lerp(daylightStrength * direct, 0.11, nightBlend)
    daylightWash.material.opacity = mezzMaterial.opacity = 0.18 * (1 - nightBlend)
    dust.material.opacity = 0.45 * (1 - nightBlend)
  }

  function updateDirectLight() {
    updateSunIntensity()
    daylightWash.visible = !officeNight && !hasShadowMap
    mezzWash.visible = false
    updateMeetingLight()
    updateTableWash()
    if (daylightWash.visible) paintDaylight()
  }

  const fillLight = new THREE.DirectionalLight(0xfff1dc, 0.45)
  fillLight.position.set(-10, 5.2, 8.0)
  root.add(fillLight)

  const bounceLight = new THREE.DirectionalLight(0xf0e9e0, 0.35)
  bounceLight.position.set(-2, -4, 2)
  root.add(bounceLight)

  // Soft architectural RectAreaLights (window daylight + warm Director suite lighting)
  const windowArea = new THREE.RectAreaLight(0xdff0ff, 2.4, 16.0, 5.2)
  windowArea.position.set(8.6, 3.6, 1.2)
  windowArea.lookAt(0, 1.2, 1.2)
  root.add(windowArea)

  const directorArea = new THREE.RectAreaLight(0xffe7c6, 2.2, 5.6, 4.4)
  directorArea.position.set(-8.3, upperY + 3.1, -2.4)
  directorArea.lookAt(-8.3, upperY, -2.4)
  root.add(directorArea)

  const pantryArea = new THREE.RectAreaLight(0xffdfb2, 1.5, 3.8, 2.8)
  pantryArea.position.set(-10.5, 3.2, 7.0)
  pantryArea.lookAt(-10.5, 0.5, 7.0)
  root.add(pantryArea)

  const lobbyArea = new THREE.RectAreaLight(0xffecd3, 2.65, 4.75, 0.8)
  lobbyArea.position.set(0, 3.30, front + 2.15)
  lobbyArea.lookAt(0, 0.50, front + 2.9)
  root.add(lobbyArea)

  // ================= 10. DYNAMIC TEXTURES & ANIMATED SCREENS =================
  let lastBoardKey = ''
  function updateBoard(boardData) {
    const key = JSON.stringify(boardData)
    if (key === lastBoardKey) return
    lastBoardKey = key
    const { context: ctx, texture } = ledCanvas
    const { width, height } = ctx.canvas
    const signal = boardData.connectionLabel || {
      ready: 'Git đã cập nhật',
      error: 'Có kho mã chưa đọc được',
      paused: 'Theo dõi đã tạm dừng',
      empty: 'Chưa có dữ liệu Git',
    }[boardData.gitReadState] || 'Đang tải dữ liệu'
    const signalColor = boardData.connectionLabel || boardData.gitReadState === 'error' ? '#edcb8b'
      : boardData.gitReadState === 'ready' ? '#7ee0c2' : '#b4c5c1'
    ledIndicator.color.set(signalColor)

    ctx.fillStyle = '#101618'
    ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = '#182123'
    ctx.fillRect(0, height - 74, width, 74)
    ctx.fillStyle = '#343f41'
    ctx.fillRect(34, 79, width - 68, 1)
    ctx.fillRect(553, 112, 1, 226)

    ctx.textBaseline = 'middle'
    ctx.drawImage(assets.crewDeckLogo, 32, 21, 42, 42)
    ctx.fillStyle = '#eeeae3'
    ctx.font = '700 34px Manrope'
    ctx.fillText(fitText(ctx, boardData.scopeTitle || 'Tổng quan mục tiêu', 377, ctx.font), 89, 42)

    ctx.fillStyle = signalColor
    ctx.font = '650 25px Manrope'
    const signalText = fitText(ctx, signal, 365, ctx.font)
    const signalX = width - 34
    ctx.textAlign = 'right'
    ctx.fillText(signalText, signalX, 41)
    ctx.beginPath()
    ctx.arc(signalX - ctx.measureText(signalText).width - 14, 41, 4, 0, Math.PI * 2)
    ctx.fill()
    ctx.textAlign = 'left'

    ctx.fillStyle = '#bac9c6'
    ctx.font = '600 25px Manrope'
    ctx.fillText('Thay đổi gần nhất', 34, 129)
    const latest = boardData.fileText || 'Chưa có dữ liệu'
    const pathBreak = boardData.fileSource ? latest.lastIndexOf('/') + 1 : 0
    ctx.fillStyle = '#eeeae3'
    ctx.font = boardData.fileSource ? '600 44px Consolas, monospace' : '700 40px Manrope'
    ctx.fillText(fitText(ctx, latest.slice(pathBreak), 490, ctx.font), 34, 200)
    if (pathBreak) {
      ctx.fillStyle = '#b4c5c1'
      ctx.font = '24px Consolas, monospace'
      ctx.fillText(fitText(ctx, latest.slice(0, pathBreak), 490, ctx.font), 34, 245)
    }
    ctx.fillStyle = boardData.fileAttribution === 'agent' ? '#7ee0c2' : '#ddc18b'
    ctx.font = '550 24px Manrope'
    ctx.fillText(fitText(ctx, boardData.fileSource || '', 490, ctx.font), 34, pathBreak ? 291 : 250)

    const detailsX = 584
    ctx.fillStyle = '#bac9c6'
    ctx.font = '600 25px Manrope'
    ctx.fillText('Nhánh', detailsX, 129)
    ctx.fillText('Commit gần nhất', detailsX, 244)
    ctx.fillStyle = '#eeeae3'
    ctx.font = '650 32px Manrope'
    ctx.fillText(fitText(ctx, boardData.branch || '—', 278, ctx.font), detailsX, 172)
    ctx.fillText(fitText(ctx, boardData.commitText || '—', 278, ctx.font), detailsX, 287)

    ctx.fillStyle = '#b4c5c1'
    ctx.font = '550 24px Manrope'
    ctx.fillText(fitText(ctx, boardData.countText || '', 519, ctx.font), 34, height - 36)
    ctx.strokeStyle = '#637a75'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.roundRect(detailsX, height - 52, 31, 31, 5)
    ctx.stroke()
    ctx.fillStyle = '#eeeae3'
    ctx.font = '650 23px Manrope'
    ctx.fillText('E', detailsX + 9, height - 36)
    ctx.fillText('Đọc bảng LED', detailsX + 43, height - 36)
    texture.needsUpdate = true
  }

  let lastDirectorTitle = ''
  function updateDirectorName(name) {
    const label = name || 'Giám đốc'
    if (label === lastDirectorTitle) return
    lastDirectorTitle = label
    for (const drawSign of drawDirectorSigns) drawSign(label)
  }

  let lastGameFrame = ''
  function updateAmbientScreens(seconds, gameActive, coffeeActive, reduceMotion = false) {
    if (reduceMotion) seconds = 0
    if (dust.visible) dust.position.set(0.045 * Math.sin(seconds * 0.46), 0.036 * Math.sin(seconds * 0.72), 0)
    // Steam animation at coffee machine
    for (let i = 0; i < steamPuffs.length; i++) {
      const p = steamPuffs[i]
      p.visible = !reduceMotion
      if (reduceMotion) continue
      const phase = ((seconds * (coffeeActive ? 1.4 : 0.5) + i * 0.25) % 1)
      p.position.y = phase * 0.34
      p.position.x = Math.sin(seconds * 2 + i) * 0.02
      p.scale.setScalar(0.6 + phase * 1.1)
    }
    steamMat.opacity = coffeeActive ? 0.55 : 0.16
    coffeeLed.color.setHex(coffeeActive ? 0x5be3bd : 0xffb95e)

    const frame = `${Math.floor(seconds * 4)}:${gameActive}`
    if (frame === lastGameFrame) return
    lastGameFrame = frame

    // Gaming Corner Screen
    {
      const { context: ctx, texture } = gameCanvas
      const { width, height } = ctx.canvas
      ctx.fillStyle = '#11161d'
      ctx.fillRect(0, 0, width, height)
      if (gameActive) {
        ctx.strokeStyle = '#49d6b7'
        ctx.lineWidth = 2
        ctx.strokeRect(14, 14, width - 28, height - 28)
        const bx = width / 2 + Math.sin(seconds * 3.1) * 120
        const by = height / 2 + Math.cos(seconds * 4.3) * 55
        ctx.fillStyle = '#eb8b7d'
        ctx.beginPath()
        ctx.arc(bx, by, 10, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = '#e6c380'
        ctx.fillRect(34, height / 2 + Math.sin(seconds * 2.7) * 45 - 24, 10, 48)
        ctx.fillStyle = '#49d6b7'
        ctx.fillRect(width - 44, height / 2 + Math.cos(seconds * 2.5) * 45 - 24, 10, 48)
        ctx.fillStyle = '#dce7e1'
        ctx.font = '600 16px Manrope'
        ctx.fillText('ĐANG CHƠI', 24, 34)
      } else {
        ctx.fillStyle = '#7c8d84'
        ctx.font = '600 18px Manrope'
        ctx.fillText('Góc trò chơi · Chờ người chơi', 32, height / 2)
      }
      texture.needsUpdate = true
    }
  }

  for (const item of interactables.filter(item => item.type === 'door')) {
    const { x, y, z } = item.pos
    const height = y + (item.door.pairedPivot ? 2.305 : partitionDoorHeight + 0.044)
    const sensor = addBox(root, surfaces.graphite, x, height, z, 0.25, 0.073, 0.128, 0.012, false)
    const indicator = new THREE.MeshBasicMaterial({ color: item.door.open ? 0x59e3c5 : 0xffb456, toneMapped: false })
    addBox(sensor, indicator, 0, 0, 0, 0.072, 0.012, 0.131, 0.003, false)
    item.door.indicator = indicator
  }

  function toggleDoor(doorEntry) {
    doorEntry.open = !doorEntry.open
    doorEntry.indicator.color.setHex(doorEntry.open ? 0x59e3c5 : 0xffb456)
    if (doorEntry.collider) {
      if (doorEntry.open) {
        doorEntry.collider.disabled = true
      } else {
        doorEntry.collider.disabled = false
      }
    }
    return doorEntry.open
  }

  function updateDoors(dt, immediate = false) {
    for (const d of doors) {
      const target = d.open ? d.openAngle : d.closedAngle
      d.pivot.rotation.y = immediate ? target : THREE.MathUtils.lerp(d.pivot.rotation.y, target, Math.min(1, dt * 8))
      if (d.pairedPivot) d.pairedPivot.rotation.y = -d.pivot.rotation.y
    }
  }

  let ceilingOn = true
  function updateTableWash() {
    const pendant = nightBlend > 0.5
    tableWash.visible = pendant ? ceilingOn : daylightWash.visible
    tableWash.material.map = pendant ? pendantLight.texture : tableLight
    tableWash.material.opacity = pendant ? 0.16 * (2 * nightBlend - 1) : 0.23 * (1 - 2 * nightBlend)
  }
  const nightColor = new THREE.Color()
  function tint(color, day, night) {
    color.setHex(day).lerp(nightColor.setHex(night), nightBlend)
  }
  function updateCeiling() {
    updateTableWash()
    const mix = THREE.MathUtils.lerp
    lightSwitch.label = ceilingOn ? 'Tắt đèn trần' : 'Bật đèn trần'
    rocker.rotation.x = ceilingOn ? 0.12 : -0.12
    switchIndicator.color.setHex(ceilingOn ? 0x59e3c5 : 0xffb456)
    surfaces.ceiling.emissiveIntensity = ceilingOn ? mix(0.22, 0.14, nightBlend) : 0.025
    if (ceilingOn) tint(ceilingDiffuser.color, 0xfff1d7, 0xffdda9)
    else tint(ceilingDiffuser.color, 0x91918c, 0x42474d)
    hemi.intensity = ceilingOn ? mix(0.91, 0.67, nightBlend) : mix(0.68, 0.24, nightBlend)
    fillLight.intensity = ceilingOn ? mix(0.57, 1.28, nightBlend) : 0.09
    bounceLight.intensity = ceilingOn ? mix(0.35, 0.32, nightBlend) : 0.12
    directorArea.intensity = ceilingOn ? mix(2.2, 4.2, nightBlend) : 0
    pantryArea.intensity = ceilingOn ? mix(1.5, 2.6, nightBlend) : 0
  }

  function updateIndirectLight() {
    // The west wall blocks direct afternoon sun. Warm the indirect light only.
    const warmth = afternoonWarmth * (1 - nightBlend)
    tint(hemi.color, 0xf2f7ff, 0xd2dcf8)
    hemi.color.lerp(nightColor.setHex(0xffdab0), warmth)
    tint(fillLight.color, 0xfff1dc, 0xffdfb4)
    fillLight.color.lerp(nightColor.setHex(0xffbd79), warmth)
    tint(windowArea.color, 0xdff0ff, 0x6c8cc2)
    windowArea.color.lerp(nightColor.setHex(0xffdfbd), warmth)
    windowArea.intensity = THREE.MathUtils.lerp(1.58 + 0.65 * sunlightDirection.y, 0.68, nightBlend)
  }

  function setNight(value) {
    nightBlend = Number(value)
    const dark = nightBlend === 1
    // Only rebuild the baked floor light and dust when entering/leaving full night.
    if (dark !== officeNight) {
      officeNight = dark
      updateDirectLight()
    } else updateSunIntensity()
    updateCeiling()
    updateIndirectLight()
  }

  updateDirectorName('')
  updateSun(Date.now())
  updateCeiling()
  updateAmbientScreens(0, false, false)

  const agentFurniture = [
    ...stations.map(station => station.seatPos), gameSeat.pos,
    vec(3.1, 0, 8.2), ...[6.1, 7.2, 8.3].map(z => vec(-11.35, 0, z)),
  ].map(pos => ({ floor: 0, minX: pos.x - 0.19, maxX: pos.x + 0.19, minZ: pos.z - 0.19, maxZ: pos.z + 0.19 }))

  return {
    root,
    stations,
    colliders,
    agentFurniture,
    interactables,
    doors,
    walkSurfaces,
    coffeeSpot,
    movieSeats,
    gameSeat,
    ledBoardTarget: ledBezel,
    ledScreenMesh: ledScreen,
    tvScreenMesh: tvPlane,
    setTvVideo,
    setTvEmbedVisible,
    updateBoard,
    updateDirectorName,
    updateAmbientScreens,
    toggleDoor,
    updateDoors,
    setBlind,
    setMeetingBookings,
    updateMeetingDisplay,
    meetingBookingScreen,
    updateBlinds,
    prepareBlindMaterial(renderer, camera) {
      renderer.initTexture(rollerWeave)
      renderer.compile(blinds.get('east-1').panels[0].cloth, camera, scene)
    },
    updateSun,
    sunlightDirection,
    getBlindLevel: id => blinds.get(id)?.target ?? 0,
    getBlindLevels: () => Object.fromEntries([...blinds].map(([id, blind]) => [id, { target: blind.target, travel: blind.travel }])),
    hasMovingBlinds: () => [...blinds.values()].some(blind => blind.travel !== blind.target),
    setNight,
    toggleCeiling() {
      ceilingOn = !ceilingOn
      updateCeiling()
      return ceilingOn
    },
    setGraphics(quality, shadowSize) {
      allowDust = quality !== 'performance'
      hasShadowMap = Boolean(shadowSize)
      updateDirectLight()
      for (const details of deskDetails) details.visible = quality !== 'performance'
      ceilingDetails.visible = quality !== 'performance'
      windowArea.visible = quality !== 'performance'
      directorArea.visible = pantryArea.visible = quality === 'high'
      if (sun.shadow.mapSize.x === shadowSize) return
      sun.shadow.map?.dispose()
      sun.shadow.map = null
      if (shadowSize) sun.shadow.mapSize.setScalar(shadowSize)
    },
  }
}
