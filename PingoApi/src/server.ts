import { createApp } from './app.ts'
import { connect, migrate } from './db.ts'

const url = process.env.DATABASE_URL
if (!url) {
  console.error('DATABASE_URL tanımlı değil. .env.example dosyasını .env olarak kopyala.')
  process.exit(1)
}
const db = connect(url)
const applied = await migrate(db)
if (applied.length) console.log('Uygulanan migration:', applied.join(', '))

const host = process.env.HOST ?? '127.0.0.1'
const port = Number(process.env.PORT ?? 4000)
const server = createApp(db, { trustProxy: Number(process.env.TRUST_PROXY ?? 0) }).listen(port, host, (error?: Error) => {
  if (error) { console.error(error.message); process.exit(1) }
  console.log(`Pingo API: http://${host}:${port}`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close(() => void db.end().then(() => process.exit(0))))
}
