import * as THREE from 'three'
import { Water } from 'three/addons/objects/Water.js'

const RIVER = -82
const point = (x, y, z) => new THREE.Vector3(x, y, z)
const boxGeometry = new THREE.BoxGeometry()
const up = point(0, 1, 0)
const daylight = new THREE.Color(0xd9e7eb)
const nightfall = new THREE.Color(0x111f38)

function standard(color, roughness = 0.85, extra = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness, ...extra })
}

function randomSource(seed) {
  return () => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
}

function place(parent, shape, material, x, y, z) {
  const m = new THREE.Mesh(shape, material)
  m.position.set(x, y, z)
  parent.add(m)
  return m
}

function cube(parent, material, x, y, z, width, height, depth) {
  const m = place(parent, boxGeometry, material, x, y, z)
  m.scale.set(width, height, depth)
  return m
}

function instances(parent, geometry, material, items) {
  if (!items.length) return null
  const m = new THREE.InstancedMesh(geometry, material, items.length)
  const transform = new THREE.Object3D()
  for (const [index, item] of items.entries()) {
    const [x, y, z, sx, sy, sz, color] = item
    transform.position.set(x, y, z)
    transform.scale.set(sx, sy, sz)
    transform.updateMatrix()
    m.setMatrixAt(index, transform.matrix)
    if (color) m.setColorAt(index, new THREE.Color(color))
  }
  m.computeBoundingSphere()
  parent.add(m)
  return m
}

function skyDome(scene, sunlightDirection) {
  const uniforms = { night: { value: 0 }, sunDir: { value: sunlightDirection } }
  const material = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    toneMapped: false,
    vertexShader: `
      varying vec3 ray;
      void main() {
        ray = (modelMatrix * vec4(position, 1.0)).xyz - cameraPosition;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float night;
      uniform vec3 sunDir;
      varying vec3 ray;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x),
                   mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
      }
      void main() {
        vec3 dir = normalize(ray);
        float above = max(dir.y, 0.0);
        float horizon = exp(-above * 6.5);
        float fade = 1.0 - exp(-above * 3.8);
        vec3 daySky = mix(vec3(.78, .86, .91), vec3(.16, .42, .74), fade);
        float sunDot = clamp(dot(dir, sunDir), 0.0, 1.0);
        float lowSun = 1.0 - smoothstep(.08, .62, sunDir.y);
        vec3 sunlight = mix(vec3(1., .93, .78), vec3(1., .55, .24), lowSun);
        daySky = mix(daySky, vec3(1., .58, .32), lowSun * horizon * .36);
        float glow = pow(sunDot, 16.0) * .17 + pow(sunDot, 320.0) * .62;
        daySky = mix(daySky, sunlight, glow);
        daySky = mix(daySky, vec3(.92, .91, .86), horizon * .45);

        vec3 nightSky = mix(vec3(.048, .075, .145), vec3(.008, .015, .052), fade);
        nightSky += vec3(.14, .11, .08) * horizon * .32;

        vec2 uv = dir.xz / max(dir.y + .18, .19);
        float cloud = (noise(uv * 2.8) * .55 + noise(uv * 6.4) * .28 + noise(uv * 15.0) * .17);
        float mass = smoothstep(.52, .78, cloud) * smoothstep(.012, .09, above);
        daySky = mix(daySky, vec3(.95, .96, .98), mass * .82);
        daySky += sunlight * smoothstep(.99992, .99998, sunDot) * (1.0 - mass);
        nightSky = mix(nightSky, vec3(.09, .12, .21), mass * .42);

        float starSeed = hash(floor(dir.xy * 420.0 + dir.yz * 280.0));
        float stars = step(0.9965, starSeed) * smoothstep(.08, .35, above) * night;
        nightSky += vec3(.82, .88, 1.0) * stars * .7;

        gl_FragColor = vec4(mix(daySky, nightSky, night), 1.0);
        #include <colorspace_fragment>
      }
    `,
  })
  const sphere = place(scene, new THREE.SphereGeometry(1780, 32, 20), material, 0, 0, 0)
  sphere.renderOrder = 90
  return uniforms.night
}

function waterNormals() {
  const size = 128
  const data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const a = (x * Math.PI * 2) / size
      const b = (y * Math.PI * 2) / size
      const i = (y * size + x) * 4
      const drift = 1.8 * Math.sin(a * 3 + b) + 0.9 * Math.cos(b * 7 - a)
      data[i] = 128 + 8 * Math.cos(a * 9 + b * 4 + drift) + 6 * Math.sin(a * 21 - b * 13)
      data[i + 1] = 128 + 9 * Math.sin(b * 14 - a * 3 + drift) + 6 * Math.cos(b * 29 + a * 9)
      data[i + 2] = 246
      data[i + 3] = 255
    }
  }
  const normals = new THREE.DataTexture(data, size, size)
  normals.wrapS = normals.wrapT = THREE.RepeatWrapping
  normals.magFilter = THREE.LinearFilter
  normals.minFilter = THREE.LinearMipmapLinearFilter
  normals.generateMipmaps = true
  normals.needsUpdate = true
  return normals
}

function makeRiver(city, sunlightDirection, skyMode) {
  const geometry = new THREE.PlaneGeometry(2100, 1500)
  const surface = new THREE.MeshBasicMaterial({ color: 0x4f7174 })
  const waves = surface.clone()
  const time = { value: 0 }
  function shadeRiver(shader) {
    shader.uniforms.crewWaterTime = time
    shader.uniforms.crewSun = { value: sunlightDirection }
    shader.uniforms.crewNight = skyMode
    shader.vertexShader = 'varying vec3 riverPoint;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\nriverPoint = (modelMatrix * vec4(position, 1.)).xyz;',
    )
    shader.fragmentShader = 'uniform float crewWaterTime, crewNight; uniform vec3 crewSun; varying vec3 riverPoint;\n' + shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      float ripple = 0.0;
      #ifdef CREW_WAVES
        ripple = sin(riverPoint.z * 2.8 + sin(riverPoint.x * 0.8) - crewWaterTime * 3.0);
        diffuseColor.rgb *= 1.0 + 0.08 * ripple;
      #endif
      vec3 reflected = vec3(crewSun.x, -crewSun.y, crewSun.z);
      float alignment = clamp(dot(normalize(riverPoint - cameraPosition), reflected), 0.0, 1.0);
      vec3 glint = mix(vec3(1., .59, .26), vec3(1., .94, .8), crewSun.y);
      diffuseColor.rgb += glint * pow(alignment, 96.) * (.32 + .21 * ripple) * (1.0 - crewNight);`,
    )
  }
  waves.defines = { CREW_WAVES: 1 }
  surface.onBeforeCompile = waves.onBeforeCompile = shadeRiver
  const flat = new THREE.Mesh(geometry, surface)
  flat.rotation.x = -Math.PI / 2
  flat.position.set(0, RIVER, -340)
  city.add(flat)
  let reflective
  const darkWater = new THREE.Color(0x112737)
  const moonlight = new THREE.Color(0x264480)
  let night = 0
  let secondsNow = 0
  let reflectedAt = -Infinity
  let updatingShadows = false

  function setNight(value) {
    if (night !== value) reflectedAt = -Infinity
    night = value
    surface.color.setHex(0x4f7174).lerp(darkWater, night)
    waves.color.copy(surface.color)
    if (reflective) {
      reflective.material.uniforms.waterColor.value.copy(surface.color)
      reflective.material.uniforms.sunColor.value.setHex(0xc8dde6).lerp(moonlight, night)
    }
  }

  return {
    frame(seconds, shadowRefresh) {
      secondsNow = seconds
      updatingShadows = shadowRefresh
      time.value = seconds * 0.42
      if (reflective?.visible) reflective.material.uniforms.time.value = time.value
    },
    setNight,
    invalidateReflection() { reflectedAt = -Infinity },
    setMode(mode) {
      if (mode === 'reflections' && !reflective) {
        reflective = new Water(geometry, {
          textureWidth: 384,
          textureHeight: 256,
          waterNormals: waterNormals(),
          sunDirection: sunlightDirection,
          distortionScale: 1.6,
          fog: true,
        })
        reflective.position.copy(flat.position)
        reflective.rotation.copy(flat.rotation)
        reflective.material.uniforms.size.value = 1.7
        // Avoid stacking the two offscreen passes when the camera is stationary.
        // A moving camera, projection change or new sun direction always wins.
        const reflect = reflective.onBeforeRender
        const lastView = new THREE.Matrix4()
        const lastProjection = new THREE.Matrix4()
        const lastSun = new THREE.Vector3()
        reflective.onBeforeRender = function (renderer, scene, camera, ...args) {
          const age = secondsNow - reflectedAt
          if (age >= 0 && age < (updatingShadows ? 1 / 15 : 1 / 24) && lastView.equals(camera.matrixWorld)
            && lastProjection.equals(camera.projectionMatrix) && lastSun.equals(sunlightDirection)) return
          // The main render already updated the scene's transforms this frame.
          const autoUpdate = scene.matrixWorldAutoUpdate
          scene.matrixWorldAutoUpdate = false
          try {
            reflect.call(this, renderer, scene, camera, ...args)
          } finally {
            scene.matrixWorldAutoUpdate = autoUpdate
          }
          lastView.copy(camera.matrixWorld)
          lastProjection.copy(camera.projectionMatrix)
          lastSun.copy(sunlightDirection)
          reflectedAt = secondsNow
        }
        city.add(reflective)
        setNight(night)
      }
      if (reflective) {
        if (!reflective.visible) reflectedAt = -Infinity
        reflective.visible = mode === 'reflections'
      }
      flat.visible = mode !== 'reflections'
      flat.material = mode === 'waves' ? waves : surface
    },
  }
}

function land(parent, material, polygon, height) {
  const shape = new THREE.Shape()
  polygon.forEach(([x, z], index) => (index ? shape.lineTo(x, -z) : shape.moveTo(x, -z)))
  shape.closePath()
  const m = place(parent, new THREE.ShapeGeometry(shape), material, 0, height, 0)
  m.rotation.x = -Math.PI / 2
}

function edgeWalls(parent, material, edge, top) {
  for (let i = 1; i < edge.length; i++) {
    const [x, z] = edge[i]
    const [px, pz] = edge[i - 1]
    const wall = cube(
      parent,
      material,
      (x + px) / 2,
      (top + RIVER) / 2,
      (z + pz) / 2,
      Math.hypot(x - px, z - pz),
      top - RIVER,
      2.6,
    )
    wall.rotation.y = -Math.atan2(z - pz, x - px)
  }
}

function facade(panel, frame, seed) {
  const day = document.createElement('canvas')
  day.width = 160
  day.height = 384
  const lit = day.cloneNode()
  const color = day.getContext('2d')
  const emission = lit.getContext('2d')
  color.fillStyle = frame
  color.fillRect(0, 0, day.width, day.height)
  emission.fillStyle = '#000'
  emission.fillRect(0, 0, day.width, day.height)
  const random = randomSource(seed)
  for (let level = 0; level < 24; level++) {
    for (let bay = 0; bay < 8; bay++) {
      const x = bay * 20 + 2
      const y = level * 16 + 2
      color.fillStyle = panel[Math.floor(random() * panel.length)]
      color.fillRect(x, y, 16, 12)
      color.fillStyle = '#c8ecf02b'
      color.fillRect(x, y + 1, 16, 2)
      color.fillStyle = '#09192044'
      color.fillRect(x + 10, y + 3, 1, 9)
      if (random() > 0.72) {
        emission.fillStyle = ['#ffd98c', '#ffeed0', '#a8d4fc', '#90e2ce'][Math.floor(random() * 4)]
        emission.fillRect(x + 1, y + 2, 14, 9)
        emission.fillStyle = '#10131296'
        emission.fillRect(x + 10, y + 2, 1, 9)
      }
    }
  }
  const textures = [day, lit].map(canvas => {
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.anisotropy = 4
    return texture
  })
  return standard(0xf4f7fa, 0.52, { map: textures[0], emissiveMap: textures[1], emissive: 0xffffff, emissiveIntensity: 0 })
}

function buildSkyline(city, lamps) {
  const random = randomSource(48893)
  const walls = [
    facade(['#627785', '#829dad', '#425c6c', '#9ba9ab'], '#a1a6a2', 274),
    facade(['#72949d', '#416171', '#577886', '#9db5b7'], '#667d85', 985),
    facade(['#405966', '#466b7c', '#234452', '#617a83'], '#424b4b', 416),
    facade(['#788488', '#959e99', '#51636b', '#8e9eaa'], '#bfbbb3', 326),
  ]
  const roofs = standard(0xbbc0bd)
  const crown = standard(0x98adb5, 0.55, { metalness: 0.25 })
  const champagne = standard(0xcab693, 0.38, { metalness: 0.45 })
  const beaconMat = standard(0xff6b57, 0.4, { emissive: 0xff4c3b, emissiveIntensity: 0 })
  const piles = walls.map(() => [])
  const tops = []
  const crowns = []
  const beacons = []

  // 1. THE METROPOLE THU THIEM (left/center of Thu Thiem bridgehead: Galleria, Crest, Opera)
  const metropole = [
    [-132, -432, 36, 98, 30, 1],
    [-176, -448, 42, 86, 36, 0],
    [-86, -468, 32, 128, 36, 2],
    [-40, -502, 44, 102, 40, 1],
    [-108, -512, 38, 114, 34, 3],
  ]
  // 2. EMPIRE CITY THU THIEM (downriver right side of Thu Thiem)
  const empireCity = [
    [168, -532, 46, 94, 42, 2],
    [224, -568, 38, 132, 38, 0],
    [268, -588, 28, 106, 28, 0],
    [306, -630, 40, 152, 38, 1],
    [358, -674, 44, 122, 38, 2],
    [252, -482, 74, 30, 48, 1],
  ]
  // 3. THU THIEM AN KHANH WATERFRONT & GRAND MARINA / DISTRICT 1 NEAR BANK
  const extraFeatured = [
    [98, -468, 34, 112, 34, 0],
    [134, -492, 30, 138, 30, 1],
    [-245, -478, 44, 146, 38, 2],
    // Grand Marina Saigon towers (near District 1 bank on the left)
    [-168, -18, 36, 134, 34, 1],
    [-218, -32, 38, 148, 36, 3],
    [-122, 14, 34, 118, 32, 0],
  ]

  for (const [x, z, w, h, d, skin] of [...metropole, ...empireCity, ...extraFeatured]) {
    piles[skin].push([x, RIVER + 5 + h / 2, z, w, h, d])
    tops.push([x, RIVER + 5 + h, z, w * 1.015, 0.8, d * 1.015])
    crowns.push([x + w * 0.1, RIVER + 7 + h, z, w * 0.62, 3.2, d * 0.62])
    piles[(skin + 2) % walls.length].push([x, RIVER + 11, z, w * 1.24, 11, d * 1.28])
  }

  // 4. LANDMARK 81 (Upriver Binh Thanh — stepped bundled-tube silhouette + spire)
  const lmx = -355
  const lmz = -515
  for (const [tw, th, td, ox, oz] of [
    [40, 112, 40, 0, 0],
    [32, 162, 32, 2, -2],
    [23, 212, 23, 3, -3],
    [14, 258, 14, 4, -4],
    [8, 286, 8, 4, -4],
  ]) {
    piles[1].push([lmx + ox, RIVER + 5 + th / 2, lmz + oz, tw, th, td])
    tops.push([lmx + ox, RIVER + 5 + th, lmz + oz, tw * 1.02, 0.9, td * 1.02])
  }
  crowns.push([lmx + 4, RIVER + 5 + 305, lmz - 4, 2.2, 36, 2.2])
  beacons.push([lmx + 4, RIVER + 5 + 324, lmz - 4, 2.6, 2.6, 2.6])

  // 5. BITEXCO FINANCIAL TOWER (Downriver District 1 bank — tapered oval + cantilevered helipad)
  const btx = 225
  const btz = -28
  for (let tier = 0; tier < 6; tier++) {
    const scale = 1 - tier * 0.11
    const hTier = 30
    piles[0].push([btx, RIVER + 5 + tier * 29 + hTier / 2, btz, 30 * scale, hTier, 24 * scale])
  }
  cube(city, champagne, btx + 17, RIVER + 146, btz - 4, 18, 2.4, 18)
  beacons.push([btx, RIVER + 190, btz, 2.2, 2.2, 2.2])

  // 6. Background Urban Massing (Thu Thiem / An Khanh + District 1 depth)
  for (let row = 0; row < 6; row++) {
    for (let col = 0; col < 29; col++) {
      const x = -760 + col * 56 + random() * 26
      const z = -610 - row * 106 - random() * 44
      const h = 20 + random() ** 1.45 * (row > 3 ? 68 : 112)
      const w = 18 + random() * 28
      const d = 16 + random() * 30
      piles[Math.floor(random() * walls.length)].push([x, RIVER + 5 + h / 2, z, w, h, d])
      tops.push([x, RIVER + 5 + h, z, w * 1.02, 0.7, d * 1.02])
    }
  }
  // District 1 background buildings on West side
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 14; col++) {
      const x = -480 + col * 68 + random() * 24
      const z = 55 + row * 72 + random() * 24
      if (x > -55 && x < 75 && z < 110) continue
      const h = 24 + random() ** 1.4 * 96
      const w = 22 + random() * 24
      const d = 20 + random() * 24
      piles[Math.floor(random() * walls.length)].push([x, RIVER + 5 + h / 2, z, w, h, d])
      tops.push([x, RIVER + 5 + h, z, w * 1.02, 0.7, d * 1.02])
    }
  }

  walls.forEach((surface, i) => {
    instances(city, boxGeometry, [surface, surface, roofs, roofs, surface, surface], piles[i])
  })
  instances(city, boxGeometry, roofs, tops)
  instances(city, boxGeometry, crown, crowns)
  instances(city, boxGeometry, beaconMat, beacons)
  return { walls, beaconMat }
}

function waterfront(city, lamps) {
  const lawn = standard(0x647858)
  const park = standard(0x7c9071)
  const walkway = standard(0xc9c4b4)
  const streets = standard(0x555e62)
  const woodPier = standard(0xa6896b, 0.75)
  const yachtHull = standard(0xf3f1ec, 0.4)
  const yachtGlass = standard(0x304954, 0.25)

  // Thu Thiem Shoreline (East Bank)
  const wall = [
    [-930, -306], [-459, -329], [-271, -352], [-118, -379], [67, -391],
    [264, -387], [395, -356], [577, -299], [753, -196], [1000, -140],
  ]
  land(city, lawn, [...wall, [1170, -1420], [-1160, -1420]], RIVER + 4.6)
  edgeWalls(city, walkway, wall, RIVER + 4.6)
  const walk = wall.map(([x, z]) => [x, z - 9])
  land(city, walkway, [...wall, ...walk.reverse()], RIVER + 4.66)

  // Saigon Riverfront Park (Thu Thiem)
  land(
    city,
    park,
    [
      [-700, -336], [-267, -364], [-108, -391], [74, -403], [271, -399],
      [367, -376], [456, -411], [270, -476], [88, -440], [-200, -493], [-710, -447],
    ],
    RIVER + 4.72,
  )

  // Golden Sunflower Field in Thu Thiem Riverfront Park (signature visual landmark!)
  const sunflowerPatch = standard(0xd8b136, 0.72)
  const sunflowers = []
  const sfRand = randomSource(9031)
  for (let i = 0; i < 320; i++) {
    const sx = -18 + sfRand() * 140
    const sz = -408 - sfRand() * 42
    const szSize = 1.6 + sfRand() * 1.4
    sunflowers.push([sx, RIVER + 5.1, sz, szSize, 0.9, szSize, ['#e9be32', '#f3cb3e', '#d9a426'][i % 3]])
  }
  instances(city, boxGeometry, sunflowerPatch, sunflowers)

  // Thu Thiem Park Pier jutting slightly into Saigon River
  cube(city, woodPier, 108, RIVER + 4.8, -378, 12, 0.7, 26)

  // District 1 Bank (West Bank: Ton Duc Thang + Bach Dang + Grand Marina)
  land(
    city,
    lawn,
    [[-900, 440], [-900, -56], [-244, -69], [126, -67], [330, -58], [730, -103], [950, -156], [1050, 510]],
    RIVER + 4.8,
  )
  // Ton Duc Thang boulevard along District 1 riverfront
  cube(city, walkway, 40, RIVER + 4.95, -59, 440, 0.35, 11)
  cube(city, streets, 40, RIVER + 4.9, -45, 520, 0.25, 16)

  // Grand Marina Yacht Pier & Moored Yachts right below Saigon Marina IFC
  const yachts = []
  cube(city, woodPier, 46, RIVER + 2.2, -78, 36, 0.5, 5.2)
  for (const [fx, fz] of [[24, -84], [46, -84], [64, -84]]) {
    cube(city, woodPier, fx, RIVER + 2.2, fz, 2.4, 0.45, 12)
    const yGroup = new THREE.Group()
    yGroup.position.set(fx + 5.2, RIVER + 1.1, fz - 2)
    cube(yGroup, yachtHull, 0, 0, 0, 3.6, 1.8, 12.5)
    cube(yGroup, yachtHull, 0, 1.3, 0.5, 2.7, 1.1, 7.2)
    cube(yGroup, yachtGlass, 0, 1.35, 0.4, 2.8, 0.55, 5.4)
    city.add(yGroup)
    yachts.push(yGroup)
  }

  // Vong Cung Avenue & streets in Thu Thiem
  cube(city, streets, -46, RIVER + 4.76, -518, 23, 0.19, 220).rotation.y = -0.12
  for (const z of [-541, -657, -775]) cube(city, streets, 0, RIVER + 4.75, z, 1250, 0.19, 12)

  // Waterfront Promenade Lamps (both banks)
  const roadLights = []
  for (let i = 0; i < wall.length - 1; i++) {
    const [x, z] = wall[i]
    const [nextX, nextZ] = wall[i + 1]
    const count = Math.floor((nextX - x) / 18)
    for (let j = 0; j < count; j++) {
      const f = (j + 0.5) / count
      roadLights.push([THREE.MathUtils.lerp(x, nextX, f), RIVER + 8.2, THREE.MathUtils.lerp(z, nextZ, f) - 7, 0.95, 1.15, 0.9])
    }
  }
  for (let x = -150; x <= 220; x += 22) {
    roadLights.push([x, RIVER + 8.4, -58, 0.95, 1.15, 0.9])
  }
  instances(city, boxGeometry, lamps, roadLights)

  // Lush multi-tone trees with real trunks & layered canopies along Thu Thiem Riverfront Park
  const random = randomSource(2189)
  const treeCanopies = []
  const treeTrunks = []
  for (let i = 0; i < 260; i++) {
    const x = random() * 1600 - 800
    const z = -400 - random() * 174
    if (x > -71 && x < 31 && z > -510) continue
    if (x > -20 && x < 125 && z > -452 && z < -405) continue
    const size = 2.2 + random() * 5.2
    const trunkH = size * 0.9
    treeTrunks.push([x, RIVER + 4.7 + trunkH / 2, z, size * 0.18, trunkH, size * 0.18])
    const shade = ['#5c7f53', '#496d51', '#698d59', '#7d925c'][i % 4]
    treeCanopies.push([x, RIVER + 4.7 + trunkH + size * 0.55, z, size * 1.15, size * 0.92, size * 1.05, shade])
    if (i % 2 === 0) {
      treeCanopies.push([x + size * 0.42, RIVER + 4.7 + trunkH + size * 0.35, z + size * 0.25, size * 0.75, size * 0.65, size * 0.75, shade])
    }
  }
  instances(city, new THREE.CylinderGeometry(0.6, 0.85, 1, 6), standard(0x524438, 0.92), treeTrunks)
  instances(city, new THREE.IcosahedronGeometry(1, 2), standard(0xdde8d7, 0.85), treeCanopies)
  return yachts
}

function beam(parent, surface, from, to, radius, sides = 7) {
  const delta = to.clone().sub(from)
  const rod = place(
    parent,
    new THREE.CylinderGeometry(radius, radius, delta.length(), sides, 1, true),
    surface,
    (from.x + to.x) / 2,
    (from.y + to.y) / 2,
    (from.z + to.z) / 2,
  )
  rod.quaternion.setFromUnitVectors(up, delta.normalize())
  return rod
}

function deckPoint(curve, t, side = 0, vertical = 0) {
  const center = curve.getPointAt(t)
  const tangent = curve.getTangentAt(t)
  return center.add(point(-tangent.z * side, vertical, tangent.x * side))
}

function strip(parent, surface, curve, a, b, lift = 0) {
  const points = []
  const triangles = []
  for (let i = 0; i <= 100; i++) {
    for (const offset of [a, b]) points.push(...deckPoint(curve, i / 100, offset, lift).toArray())
    const start = i * 2
    if (i) triangles.push(start - 2, start - 1, start, start - 1, start + 1, start)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
  geometry.setIndex(triangles)
  geometry.computeVertexNormals()
  return place(parent, geometry, surface, 0, 0, 0)
}

function pylon(parent, concrete, path) {
  const positions = []
  const indices = []
  for (let i = 0; i <= 30; i++) {
    const t = i / 30
    const middle = path.getPoint(t)
    const halfWidth = THREE.MathUtils.lerp(5, 1.45, t)
    const halfDepth = THREE.MathUtils.lerp(6, 1.9, t)
    for (const [x, z] of [
      [-0.82, -1], [0.82, -1], [1, -0.79], [1, 0.79],
      [0.82, 1], [-0.82, 1], [-1, 0.79], [-1, -0.79],
    ]) {
      positions.push(middle.x + x * halfWidth, middle.y, middle.z + z * halfDepth)
    }
    if (!i) continue
    for (let corner = 0; corner < 8; corner++) {
      const a = (i - 1) * 8 + corner
      const b = (i - 1) * 8 + ((corner + 1) % 8)
      indices.push(a, a + 8, b, b, a + 8, b + 8)
    }
  }
  for (let i = 1; i < 7; i++) indices.push(240, 240 + i + 1, 240 + i)
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return place(parent, geometry, concrete, 0, 0, 0)
}

function bridge(city, lamps) {
  const concrete = standard(0xe4dfd4, 0.8, { side: THREE.DoubleSide, emissive: 0xffc882, emissiveIntensity: 0 })
  const deck = standard(0x636b71, 0.9, { side: THREE.DoubleSide })
  const shoulder = standard(0xb5b8b6, 0.82, { side: THREE.DoubleSide })
  const marking = standard(0xe2dfd2, 0.96, { side: THREE.DoubleSide })
  const cable = standard(0xc7d3d4, 0.44, { metalness: 0.18, emissive: 0xffd0a8, emissiveIntensity: 0 })
  const road = new THREE.CatmullRomCurve3([
    point(155, -76.7, 10),
    point(115, -68.5, -68),
    point(61, -66.3, -160),
    point(19, -65.3, -246),
    point(-28, -68.8, -365),
    point(-77, -76.4, -502),
    point(-111, -77.2, -598),
  ])
  strip(city, shoulder, road, -14.5, 14.5)
  strip(city, deck, road, -12.75, 12.75, 0.16)
  strip(city, marking, road, -0.19, 0.19, 0.19)
  for (const side of [-13.95, 13.95]) {
    const line = new THREE.CatmullRomCurve3(Array.from({ length: 75 }, (_, i) => deckPoint(road, i / 74, side, 0.53)))
    place(city, new THREE.TubeGeometry(line, 90, 0.44, 5, false), shoulder, 0, 0, 0)
    const spans = []
    const lanterns = []
    for (let t = 0.135; t < 0.83; t += 0.022) {
      const base = deckPoint(road, t, side, 0.15)
      spans.push([base.x, base.y + 3.7, base.z, 0.22, 7.4, 0.22])
      const lamp = deckPoint(road, t, side * 0.89, 7.5)
      beam(city, shoulder, base.clone().add(point(0, 7.12, 0)), lamp, 0.19)
      lanterns.push([lamp.x, lamp.y + 0.14, lamp.z, 0.95, 0.23, 0.42])
    }
    instances(city, boxGeometry, shoulder, spans)
    instances(city, boxGeometry, lamps, lanterns)
  }
  const divider = new THREE.CatmullRomCurve3(Array.from({ length: 60 }, (_, i) => deckPoint(road, i / 59, 0, 0.55)))
  place(city, new THREE.TubeGeometry(divider, 90, 0.33, 5, false), shoulder, 0, 0, 0)

  const tower = new THREE.CatmullRomCurve3([
    point(29, RIVER - 0.5, -226),
    point(27, -52, -229),
    point(21, -15, -241),
    point(6, 12, -263),
    point(-3.2, 25, -278),
  ])
  pylon(city, concrete, tower)
  cube(city, shoulder, 29, RIVER + 0.54, -226, 13.5, 3, 19)
  for (const side of [-1, 1]) {
    for (let n = 0; n < 15; n++) {
      const top = tower.getPoint(0.54 + n * 0.029)
      top.x += side * 1.24
      beam(city, cable, top, deckPoint(road, 0.394 - n * 0.012, side * 12.2, 0.62), 0.145)
      beam(city, cable, top, deckPoint(road, 0.464 + n * 0.019, side * 12.2, 0.62), 0.145)
    }
  }
  for (const t of [0.16, 0.26, 0.65, 0.75]) {
    const foot = deckPoint(road, t)
    cube(city, concrete, foot.x, (RIVER + foot.y) / 2 - 0.28, foot.z, 7.5, foot.y - RIVER, 5.8)
    cube(city, shoulder, foot.x, foot.y - 0.74, foot.z, 22, 1.45, 8)
  }

  const traffic = []
  const shades = [0xeee8db, 0xc65549, 0x617d98, 0xafb0a9, 0x292e34]
  const carMaterials = shades.map(c => standard(c, 0.46))
  const carGlassMat = standard(0x89a4b2, 0.31)
  const tailLampMat = standard(0xff5b4d, 0.4, { emissive: 0xff3b2d, emissiveIntensity: 0 })
  for (let i = 0; i < 35; i++) {
    const moving = new THREE.Group()
    const lane = [-8.9, -5.2, 5.2, 8.9][i % 4]
    cube(moving, carMaterials[i % carMaterials.length], 0, 0.72, 0, 1.82, 1.15, 4.4)
    cube(moving, carGlassMat, 0, 1.4, -0.24, 1.48, 0.54, 2.48)
    for (const x of [-0.59, 0.59]) {
      cube(moving, lamps, x, 0.82, 2.22, 0.22, 0.16, 0.11)
      cube(moving, tailLampMat, x, 0.82, -2.22, 0.22, 0.14, 0.11)
    }
    city.add(moving)
    traffic.push({ moving, lane, offset: i / 35 })
  }

  const LUT_COUNT = 240
  const roadLut = Array.from({ length: LUT_COUNT + 1 }, (_, i) => {
    const t = i / LUT_COUNT
    const p = road.getPointAt(t)
    const tan = road.getTangentAt(t)
    return { x: p.x, y: p.y, z: p.z, tx: tan.x, tz: tan.z }
  })
  return { roadLut, concrete, cable, traffic, tailLampMat }
}

export function buildSaigon(scene, sunlightDirection) {
  const city = new THREE.Group()
  city.rotation.y = -0.73
  scene.add(city)
  scene.fog = new THREE.FogExp2(daylight, 0.00072)
  const skyMode = skyDome(scene, sunlightDirection)
  const river = makeRiver(city, sunlightDirection, skyMode)
  const lamps = standard(0xffeacc, 0.47, { emissive: 0xffcc78, emissiveIntensity: 0 })
  const { walls, beaconMat } = buildSkyline(city, lamps)
  const yachts = waterfront(city, lamps)
  const { roadLut, concrete, cable, traffic, tailLampMat } = bridge(city, lamps)

  // Saigon River Dinner Cruise Boat
  const boat = new THREE.Group()
  const hull = standard(0x4f6b7a)
  const cabin = standard(0xf1eee7)
  cube(boat, hull, 0, 0.62, 0, 26, 1.6, 6.2)
  cube(boat, cabin, 1.1, 2.05, 0, 18.5, 1.6, 5.0)
  cube(boat, hull, 1.1, 2.25, 0, 17.2, 0.66, 5.06)
  cube(boat, lamps, 1.1, 2.25, 0, 17.0, 0.4, 5.14)
  city.add(boat)

  const surfaces = new Map()
  city.traverse(node => {
    if (!node.isMesh) return
    for (const surface of [node.material].flat()) {
      if (surface.color && !surfaces.has(surface)) surfaces.set(surface, surface.color.clone())
    }
  })

  function frame(seconds, shadowRefresh = false) {
    river.frame(seconds, shadowRefresh)
    const maxIdx = roadLut.length - 1
    for (const { moving, lane, offset } of traffic) {
      const moment = (offset + seconds * 0.013) % 1
      const t = lane > 0 ? moment : 1 - moment
      const scaled = t * maxIdx
      const i0 = Math.min(maxIdx - 1, Math.floor(scaled))
      const f = scaled - i0
      const a = roadLut[i0]
      const b = roadLut[i0 + 1]
      const tx = a.tx + (b.tx - a.tx) * f
      const tz = a.tz + (b.tz - a.tz) * f
      moving.position.set(
        a.x + (b.x - a.x) * f - tz * lane,
        a.y + (b.y - a.y) * f + 0.19,
        a.z + (b.z - a.z) * f + tx * lane,
      )
      moving.rotation.y = Math.atan2(tx, tz) + (lane < 0 ? Math.PI : 0)
    }
    boat.position.set(-245 + ((seconds * 3.8) % 540), RIVER + 0.1, -172)
    boat.rotation.y = -0.09
    for (let i = 0; i < yachts.length; i++) {
      yachts[i].position.y = RIVER + 1.05 + Math.sin(seconds * 1.4 + i * 1.5) * 0.12
    }
  }

  frame(0)
  return {
    frame,
    setWaterMode: river.setMode,
    invalidateReflection: river.invalidateReflection,
    setNight(value) {
      const night = Number(value)
      skyMode.value = night
      scene.fog.color.copy(daylight).lerp(nightfall, night)
      river.setNight(night)
      for (const [surface, color] of surfaces) surface.color.copy(color).multiplyScalar(THREE.MathUtils.lerp(0.88, 0.2, night))
      lamps.emissiveIntensity = 3.5 * night
      tailLampMat.emissiveIntensity = 2.4 * night
      beaconMat.emissiveIntensity = 3.2 * night
      concrete.emissiveIntensity = 0.48 * night
      cable.emissiveIntensity = 0.58 * night
      for (const f of walls) f.emissiveIntensity = 1.35 * night
    },
  }
}
