import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createCrewDeckServer } from './server/app-server.mjs'

const execFileAsync = promisify(execFile)
const port = Number(process.env.ANTI_MONITOR_PORT ?? 5186)

async function pickFolderWindows() {
  if (process.platform !== 'win32') return { canceled: true, path: '' }
  const psScript = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
    "$dlg.Description = 'Chọn thư mục Git'",
    '$dlg.ShowNewFolderButton = $false',
    'if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }',
  ].join('; ')
  const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], {
    windowsHide: true,
    timeout: 120_000,
  }).catch(() => ({ stdout: '' }))
  const path = String(stdout || '').trim()
  return path ? { canceled: false, path } : { canceled: true, path: '' }
}

if (process.argv.includes('--once')) {
  const app = await createCrewDeckServer({ port: 0 })
  const res = await fetch(`${app.url}/api/state`)
  console.log(await res.text())
  await app.close()
} else {
  const pickFolderHandler = process.platform === 'win32' ? pickFolderWindows : null
  const app = await createCrewDeckServer({ port, pickFolderHandler })
  console.log(`CrewDeck · http://localhost:${app.port} (storage: ${app.store.engine})`)
}
