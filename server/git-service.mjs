import { execFile } from 'node:child_process'
import { lstat, open, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const DIFF_LIMIT = 40_000
const PRIVATE_FILE_RE = /(?:^|[/\\])(?:\.env(?:\.|$)|\.npmrc$|\.git|credentials|secrets?)[^/\\]*|\.(?:key|pem|pfx|p12)$/i

export function isPrivatePath(filePath) {
  return PRIVATE_FILE_RE.test(filePath || '')
}

export function normalizeRepoPath(p) {
  if (!p || typeof p !== 'string') return ''
  return resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

async function git(args, cwd, options = {}) {
  const { stdout } = await exec('git', ['--no-optional-locks', ...args], {
    cwd,
    windowsHide: true,
    maxBuffer: 2_500_000,
    timeout: 6500,
    ...options,
  })
  return stdout
}

export function ignoredRepoFiles(cwd, paths) {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['--no-optional-locks', 'check-ignore', '--stdin', '-z'], {
      cwd, windowsHide: true, timeout: 3500, maxBuffer: 256_000,
    }, (err, stdout) => {
      if (err && err.code !== 1) reject(err)
      else resolve(new Set(stdout.split('\0').filter(Boolean)))
    })
    child.stdin.on('error', () => {})
    child.stdin.end(paths.join('\0') + '\0')
  })
}

export async function validateGitRepo(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') {
    return { ok: false, error: 'Đường dẫn thư mục không hợp lệ.' }
  }
  const target = resolve(dirPath.trim())
  const info = await stat(target).catch(() => null)
  if (!info?.isDirectory()) {
    return { ok: false, error: `Không tìm thấy thư mục: ${target}` }
  }
  try {
    const top = (await git(['rev-parse', '--show-toplevel'], target)).trim()
    const branch = (await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], top).catch(() => '')).trim() || 'HEAD'
    return {
      ok: true,
      repoPath: resolve(top),
      name: basename(resolve(top)),
      branch,
    }
  } catch (err) {
    return {
      ok: false,
      error: err.code === 'ENOENT' ? 'Không tìm thấy lệnh Git. Kiểm tra Git đã được cài và có trong PATH.'
        : `Không nhận diện được kho Git tại "${target}". Chọn thư mục chứa kho Git trên máy.`,
    }
  }
}

export async function readRepoState(repoPath) {
  const cwd = resolve(repoPath)
  const info = await stat(cwd).catch(() => null)
  if (!info?.isDirectory()) {
    return { ok: false, path: cwd, error: 'Thư mục kho mã không tồn tại hoặc đã bị di chuyển.' }
  }
  try {
    const [rawBranch, rawFiles, rawCommits, rawHead] = await Promise.all([
      git(['symbolic-ref', '--quiet', '--short', 'HEAD'], cwd).catch(() => ''),
      git(['status', '--porcelain=v1', '-z', '--untracked-files=normal'], cwd),
      git(['log', '-15', '--format=%h%x09%cI%x09%s'], cwd).catch(() => ''),
      git(['log', '-1', '--format=%h%x09%cI%x09%s', 'HEAD'], cwd).catch(() => ''),
    ])

    const entries = rawFiles.split('\0').filter(Boolean)
    const files = []
    for (let i = 0; i < entries.length; i++) {
      const code = entries[i].slice(0, 2)
      const filePath = entries[i].slice(3).replace(/\\/g, '/')
      files.push({
        status: code.trim() || 'M',
        path: filePath,
        protected: isPrivatePath(filePath),
      })
      if (/[RC]/.test(code)) i++
    }

    const timestamps = await Promise.all(
      files.slice(0, 60).map(async file => {
        const st = await lstat(join(cwd, file.path)).catch(() => null)
        return st?.isFile() ? { ...file, at: st.mtime.toISOString() } : { ...file, at: null }
      }),
    )
    const restFiles = files.slice(60).map(f => ({ ...f, at: null }))
    const allFiles = [...timestamps, ...restFiles]
    const latestFile = [...allFiles]
      .filter(f => f.at)
      .sort((a, b) => b.at.localeCompare(a.at))[0] ?? null

    const parseCommit = line => {
      const [hash, at, ...msg] = line.split('\t')
      return { hash, at, title: msg.join(' ') }
    }
    const commits = rawCommits.split(/\r?\n/).filter(Boolean).map(parseCommit)
    const head = rawHead.trim() ? parseCommit(rawHead.trim()) : null

    return {
      ok: true,
      path: cwd,
      name: basename(cwd),
      branch: rawBranch.trim() || 'HEAD',
      files: allFiles,
      latestFile,
      commits,
      head,
      at: latestFile?.at || head?.at || null,
    }
  } catch (err) {
    return {
      ok: false,
      path: cwd,
      name: basename(cwd),
      error: `Không đọc được Git local: ${err.message.split('\n')[0]}`,
    }
  }
}

export async function readRepoDiff(repoPath, filePath) {
  if (!filePath || isPrivatePath(filePath)) {
    return { ok: false, status: 403, error: 'Tệp này được bảo vệ, không hiển thị nội dung diff.' }
  }
  const cwd = resolve(repoPath)
  const repo = await stat(cwd).catch(() => null)
  if (!repo?.isDirectory()) {
    return { ok: false, status: 404, error: 'Không tìm thấy thư mục kho mã. Kiểm tra lại đường dẫn trong Cài đặt.' }
  }
  const cleanRel = filePath.replace(/\\/g, '/')
  const fullPath = resolve(cwd, cleanRel)
  const relativePath = relative(cwd, fullPath)
  const outside = path => path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)
  if (!relativePath || isAbsolute(cleanRel) || outside(relativePath) || isPrivatePath(relativePath)) {
    return { ok: false, status: 403, error: 'Đường dẫn tệp không nằm trong phạm vi được theo dõi.' }
  }
  try {
    const rawStatus = await git(['--literal-pathspecs', 'status', '--porcelain=v1', '--untracked-files=all', '--', relativePath], cwd)
    const code = rawStatus.slice(0, 2).trim()
    if (!code) {
      return { ok: true, diff: '', truncated: false, untracked: false }
    }
    if (code === '??') {
      const info = await lstat(fullPath).catch(() => null)
      if (!info?.isFile()) return { ok: false, status: 422, error: 'Chọn một tệp thường để xem nội dung mới.' }
      const resolvedPath = await realpath(fullPath)
      const resolvedRelative = relative(await realpath(cwd), resolvedPath)
      if (outside(resolvedRelative) || isPrivatePath(resolvedRelative)) {
        return { ok: false, status: 403, error: 'Tệp đích nằm ngoài phạm vi được theo dõi.' }
      }
      const handle = await open(resolvedPath, 'r')
      const preview = Buffer.alloc(DIFF_LIMIT + 1)
      let buf
      try {
        const { bytesRead } = await handle.read(preview, 0, preview.length, 0)
        buf = preview.subarray(0, bytesRead)
      } finally {
        await handle.close()
      }
      if (buf.includes(0)) {
        return { ok: true, diff: '', binary: true, truncated: false, untracked: true }
      }
      const text = buf.toString('utf8')
      const lines = text ? text.replace(/\r?\n$/, '').split(/\r?\n/) : []
      const synthetic = [
        `--- /dev/null`,
        `+++ b/${cleanRel}`,
        `@@ -0,0 +1,${lines.length} @@ (tệp mới chưa stage)`,
        ...lines.map(l => `+${l}`),
      ].join('\n')
      return { ok: true, diff: synthetic.slice(0, DIFF_LIMIT), truncated: buf.length > DIFF_LIMIT || synthetic.length > DIFF_LIMIT, untracked: true }
    }
    let diff
    let truncated = false
    const hasHead = Boolean(await git(['rev-parse', '--verify', '--quiet', 'HEAD'], cwd).catch(() => ''))
    const comparison = hasHead ? ['HEAD'] : ['--cached']
    try {
      diff = await git(['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', ...comparison, '--', relativePath], cwd, { maxBuffer: DIFF_LIMIT })
    } catch (err) {
      if (err.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || !err.message.startsWith('stdout')) throw err
      diff = err.stdout
      truncated = true
    }
    const binary = /^Binary files .+ differ\r?$/m.test(diff)
    return {
      ok: true,
      diff: binary ? '' : diff,
      binary,
      truncated,
      untracked: false,
    }
  } catch (err) {
    return { ok: false, status: 500, error: `Lỗi đọc Git diff: ${err.message.split('\n')[0]}` }
  }
}
