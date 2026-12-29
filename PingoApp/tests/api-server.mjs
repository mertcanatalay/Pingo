// Yan klasördeki PingoApi'yi geçici bir veritabanıyla açar. Önce PingoApi'de: npm install ve .env
const { createApp } = await import(new URL('../../PingoApi/src/app.ts', import.meta.url).href)
const { connect, migrate } = await import(new URL('../../PingoApi/src/db.ts', import.meta.url).href)

export async function startApi() {
  const url = process.env.DATABASE_URL
  const name = `pingo_test_app_${process.pid}_${Date.now()}`
  const admin = connect(url)
  await admin.query(`CREATE DATABASE ${name}`)
  const db = connect(Object.assign(new URL(url), { pathname: `/${name}` }).href)
  await migrate(db)
  const server = await new Promise((r) => { const s = createApp(db, { authLimit: 1000 }).listen(0, '127.0.0.1', () => r(s)) })
  return {
    url: `http://127.0.0.1:${server.address().port}`, db,
    async stop() {
      server.closeAllConnections(); server.close()
      await db.end()
      await admin.query(`DROP DATABASE ${name}`)
      await admin.end()
    }
  }
}
