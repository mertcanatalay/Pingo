import express, { type ErrorRequestHandler, type Response } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { checkLogin, createSession, hashPassword, requireSession, verifyPassword, type Session } from './auth.ts'
import type { Db } from './db.ts'
import { ApiError } from './errors.ts'
import * as s from './schemas.ts'
import { pull, push } from './sync.ts'

export interface AppOptions { trustProxy?: number; authLimit?: number }

const session = (res: Response) => res.locals.session as Session

export function createApp(db: Db, { trustProxy = 0, authLimit = 20 }: AppOptions = {}) {
  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', trustProxy)
  app.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next() })

  app.get('/health', async (_req, res) => {
    await db.query('SELECT 1')
    res.json({ ok: true })
  })

  // Parola deneyen herkes aynı sayaca takılır. Sayaç bellekte; birden çok sunucuda ortak depo gerekir.
  const limited = rateLimit({
    windowMs: 15 * 60_000, limit: authLimit, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: () => { throw new ApiError(429, 'too_many_requests', 'Çok fazla deneme yapıldı. Biraz sonra tekrar dene.') }
  })
  const signedIn = requireSession(db)
  const small = express.json({ limit: '20kb' })

  app.post('/auth/register', limited, small, async (req, res) => {
    const { email, name, password } = s.registerBody.parse(req.body)
    const { rows } = await db.query(
      'INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING RETURNING id, email, name',
      [email, name, await hashPassword(password)])
    if (!rows[0]) throw new ApiError(409, 'email_taken', 'Bu e-posta zaten kayıtlı.')
    res.status(201).json({ user: rows[0], token: await createSession(db, rows[0].id) })
  })
  app.post('/auth/login', limited, small, async (req, res) => {
    const { email, password } = s.loginBody.parse(req.body)
    const user = await checkLogin(db, email, password)
    res.json({ user, token: await createSession(db, user.id) })
  })
  app.post('/auth/logout', signedIn, async (_req, res) => {
    await db.query('DELETE FROM sessions WHERE token_hash = $1', [session(res).tokenHash])
    res.status(204).end()
  })

  const checkOwnPassword = async (userId: string, password: string) => {
    const row = (await db.query('SELECT password_hash FROM users WHERE id = $1', [userId])).rows[0]
    if (!row || !(await verifyPassword(password, row.password_hash))) throw new ApiError(403, 'wrong_password', 'Parola hatalı.')
  }
  app.get('/me', signedIn, async (_req, res) => {
    res.json({ user: (await db.query('SELECT id, email, name FROM users WHERE id = $1', [session(res).userId])).rows[0] })
  })
  app.post('/me/password', limited, signedIn, small, async (req, res) => {
    const { currentPassword, newPassword } = s.passwordBody.parse(req.body)
    const { userId, tokenHash } = session(res)
    await checkOwnPassword(userId, currentPassword)
    await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [userId, await hashPassword(newPassword)])
    // Diğer cihazlardaki oturumlar kapanır.
    await db.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [userId, tokenHash])
    res.status(204).end()
  })
  app.delete('/me', limited, signedIn, small, async (req, res) => {
    const { password } = s.deleteAccountBody.parse(req.body)
    await checkOwnPassword(session(res).userId, password)
    await db.query('DELETE FROM users WHERE id = $1', [session(res).userId])
    res.status(204).end()
  })

  app.use('/workspaces', signedIn)
  app.get('/workspaces', async (_req, res) => {
    const { rows } = await db.query('SELECT id, name, revision FROM workspaces WHERE owner_id = $1 ORDER BY created_at, id', [session(res).userId])
    res.json({ workspaces: rows })
  })
  app.post('/workspaces', small, async (req, res) => {
    const { name } = s.workspaceBody.parse(req.body)
    const { rows } = await db.query('INSERT INTO workspaces (owner_id, name) VALUES ($1, $2) RETURNING id, name, revision', [session(res).userId, name])
    res.status(201).json({ workspace: rows[0] })
  })
  app.patch('/workspaces/:id', small, async (req, res) => {
    const { id } = s.idParam.parse(req.params)
    const { name } = s.workspaceBody.parse(req.body)
    const { rows } = await db.query('UPDATE workspaces SET name = $3 WHERE id = $1 AND owner_id = $2 RETURNING id, name, revision', [id, session(res).userId, name])
    if (!rows[0]) throw new ApiError(404, 'not_found', 'Çalışma alanı bulunamadı.')
    res.json({ workspace: rows[0] })
  })
  app.delete('/workspaces/:id', async (req, res) => {
    const { id } = s.idParam.parse(req.params)
    const { rowCount } = await db.query('DELETE FROM workspaces WHERE id = $1 AND owner_id = $2', [id, session(res).userId])
    if (!rowCount) throw new ApiError(404, 'not_found', 'Çalışma alanı bulunamadı.')
    res.status(204).end()
  })
  app.get('/workspaces/:id/changes', async (req, res) => {
    const { id } = s.idParam.parse(req.params)
    const { since } = s.changesQuery.parse(req.query)
    res.json(await pull(db, id, session(res).userId, since))
  })
  app.post('/workspaces/:id/changes', express.json({ limit: '10mb' }), async (req, res) => {
    const { id } = s.idParam.parse(req.params)
    const { changes } = s.pushBody.parse(req.body)
    res.json(await push(db, id, session(res).userId, changes))
  })

  app.use(() => { throw new ApiError(404, 'not_found', 'Böyle bir adres yok.') })

  const onError: ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) return next(err)
    const send = (status: number, code: string, message: string, details?: unknown) =>
      void res.status(status).json({ error: { code, message, ...(details ? { details } : {}) } })
    if (err instanceof ApiError) return send(err.status, err.code, err.message)
    if (err instanceof z.ZodError) {
      return send(400, 'invalid_input', err.issues[0]?.message ?? 'Geçersiz veri.', err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })))
    }
    if (err?.type === 'entity.too.large') return send(413, 'too_large', 'Gönderilen veri çok büyük.')
    if (err?.type === 'entity.parse.failed') return send(400, 'invalid_json', 'Geçerli bir JSON gönder.')
    // PostgreSQL metinlerde \u0000 karakterini saklayamaz.
    if (err?.code === '22P05' || err?.code === '22021') return send(400, 'invalid_input', 'Metinde desteklenmeyen bir karakter var.')
    if (typeof err?.status === 'number' && err.status >= 400 && err.status < 500) return send(err.status, 'bad_request', 'Geçersiz istek.')
    console.error(err)
    send(500, 'internal', 'Sunucuda beklenmeyen bir hata oluştu.')
  }
  app.use(onError)
  return app
}
