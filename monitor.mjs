import { createCrewDeckServer } from './server/app-server.mjs'

const port = Number(process.env.ANTI_MONITOR_PORT ?? 5186)

if (process.argv.includes('--once')) {
  const app = await createCrewDeckServer({ port: 0 })
  const res = await fetch(`${app.url}/api/state`)
  console.log(await res.text())
  await app.close()
} else {
  const app = await createCrewDeckServer({ port })
  console.log(`CrewDeck · http://localhost:${app.port} (storage: ${app.store.engine})`)
}
