import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const here = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(here, '..')

const tauriConf = JSON.parse(await readFile(join(rootDir, 'src-tauri', 'tauri.conf.json'), 'utf8'))
const rawTag = process.argv[2] || process.env.CREWDECK_RELEASE_TAG || `v${tauriConf.version}`
const tag = rawTag.startsWith('v') ? rawTag : `v${rawTag}`
const safeTag = tag.replace(/[^a-z0-9._-]/gi, '-')

const tauriExe = join(rootDir, 'src-tauri', 'target', 'release', 'crewdeck.exe')
if (!(await stat(tauriExe).catch(() => null))?.isFile()) {
  throw new Error(`Không tìm thấy ${tauriExe}. Hãy chạy: cargo build --release --locked --manifest-path src-tauri/Cargo.toml`)
}

const releaseDir = join(rootDir, 'release')
const stageDir = join(releaseDir, 'CrewDeck-win-x64')
const appDir = join(stageDir, 'app')
const runtimeDir = join(stageDir, 'runtime')

await mkdir(releaseDir, { recursive: true })
await rm(stageDir, { recursive: true, force: true })
await Promise.all([
  mkdir(appDir, { recursive: true }),
  mkdir(runtimeDir, { recursive: true }),
])

await cp(tauriExe, join(stageDir, 'CrewDeck.exe'))
await cp(process.execPath, join(runtimeDir, 'node.exe'))

const rootAppFiles = [
  'monitor.mjs',
  'package.json',
  'index.html',
  'style.css',
  'app.js',
  'graphics-settings.mjs',
  'office-sun.mjs',
  'device-media.mjs',
  'agent-appearance.mjs',
  'office.js',
  'office-layout.js',
  'office-characters.js',
  'saigon.js',
  'CHECKLIST.md',
]

await Promise.all([
  ...rootAppFiles.map(file => cp(join(rootDir, file), join(appDir, file))),
  cp(join(rootDir, 'server'), join(appDir, 'server'), { recursive: true }),
  cp(join(rootDir, 'assets'), join(appDir, 'assets'), { recursive: true }),
])

const threeFiles = [
  'build/three.module.min.js',
  'build/three.core.min.js',
  'examples/jsm/loaders/GLTFLoader.js',
  'examples/jsm/utils/BufferGeometryUtils.js',
  'examples/jsm/utils/SkeletonUtils.js',
  'examples/jsm/geometries/RoundedBoxGeometry.js',
  'examples/jsm/environments/RoomEnvironment.js',
  'examples/jsm/objects/Water.js',
  'examples/jsm/lights/RectAreaLightUniformsLib.js',
  'examples/jsm/lights/RectAreaLightTexturesLib.js',
]

for (const rel of threeFiles) {
  const src = join(rootDir, 'node_modules', 'three', rel)
  const dst = join(appDir, 'node_modules', 'three', rel)
  await mkdir(dirname(dst), { recursive: true })
  await cp(src, dst)
}

const zipName = `CrewDeck-${safeTag}-win-x64-portable.zip`
const zipPath = join(releaseDir, zipName)
await rm(zipPath, { force: true })
await exec(
  'powershell.exe',
  [
    '-NoProfile',
    '-Command',
    `Compress-Archive -Path '${stageDir}\\*' -DestinationPath '${zipPath}' -CompressionLevel Optimal`,
  ],
  { windowsHide: true },
)

const artifacts = [zipPath]

async function findMakeNsis() {
  for (const candidate of [
    process.env.MAKENSIS_BIN,
    'C:\\Program Files (x86)\\NSIS\\makensis.exe',
    'C:\\Program Files\\NSIS\\makensis.exe',
  ].filter(Boolean)) {
    if ((await stat(candidate).catch(() => null))?.isFile()) return candidate
  }
  const where = await exec('where.exe', ['makensis.exe'], { windowsHide: true }).catch(() => null)
  return where?.stdout.split(/\r?\n/).map(s => s.trim()).find(Boolean) || null
}

const makensis = await findMakeNsis()
if (makensis) {
  const setupName = `CrewDeck-${safeTag}-win-x64-setup.exe`
  const setupPath = join(releaseDir, setupName)
  await rm(setupPath, { force: true })
  await exec(
    makensis,
    [
      `/DAPP_VERSION=${safeTag}`,
      `/DOUT_FILE=${setupPath}`,
      join(rootDir, 'scripts', 'installer.nsi'),
    ],
    { cwd: rootDir, windowsHide: true },
  )
  artifacts.unshift(setupPath)
} else {
  console.log('makensis.exe không có trên máy — bỏ qua bước tạo bộ cài NSIS, đã tạo gói portable .zip.')
}

const checksums = []
for (const file of artifacts) {
  const buf = await readFile(file)
  const hash = createHash('sha256').update(buf).digest('hex')
  const name = file.split(/[\\/]/).pop()
  const mb = (buf.length / (1024 * 1024)).toFixed(1)
  checksums.push(`${hash} *${name}`)
  console.log(`${name} (${mb} MB)`)
}
await writeFile(join(releaseDir, 'SHA256SUMS.txt'), checksums.join('\n') + '\n', 'utf8')
