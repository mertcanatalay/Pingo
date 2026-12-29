import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto'
import type { RequestHandler } from 'express'
import type { Db } from './db.ts'
import { ApiError } from './errors.ts'

const SESSION_DAYS = 90
const PARAMS = { N: 2 ** 16, r: 8, p: 2 }

const derive = (password: string, salt: Buffer, o: ScryptOptions) => new Promise<Buffer>((resolve, reject) =>
  scrypt(password.normalize('NFKC'), salt, 32, { ...o, maxmem: 256 * 1024 * 1024 }, (e, key) => (e ? reject(e) : resolve(key))))

/** Parametreler özetin içinde durur; ileride güçlendirilince eski parolalar çalışmaya devam eder. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await derive(password, salt, PARAMS)
  return ['scrypt', PARAMS.N, PARAMS.r, PARAMS.p, salt.toString('base64'), key.toString('base64')].join('$')
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [, N, r, p, salt, key] = stored.split('$')
  const expected = Buffer.from(key!, 'base64')
  return timingSafeEqual(await derive(password, Buffer.from(salt!, 'base64'), { N: +N!, r: +r!, p: +p! }), expected)
}

// Kayıtlı olmayan e-postada da aynı süre harcansın; yanıt süresinden hesap varlığı anlaşılmasın.
const dummy = hashPassword(randomBytes(16).toString('hex'))

export async function checkLogin(db: Db, email: string, password: string) {
  const user = (await db.query('SELECT id, email, name, password_hash FROM users WHERE email = $1', [email])).rows[0]
  const valid = await verifyPassword(password, user?.password_hash ?? (await dummy))
  if (!user || !valid) throw new ApiError(401, 'invalid_credentials', 'E-posta veya parola hatalı.')
  return { id: user.id as string, email: user.email as string, name: user.name as string }
}

const tokenHash = (token: string) => createHash('sha256').update(token).digest()

export async function createSession(db: Db, userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url')
  await db.query('DELETE FROM sessions WHERE expires_at < now()')
  await db.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))',
    [tokenHash(token), userId, SESSION_DAYS])
  return token
}

export interface Session { userId: string; tokenHash: Buffer }

export const requireSession = (db: Db): RequestHandler => async (req, res, next) => {
  const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1]
  const hash = token ? tokenHash(token) : null
  const row = hash && (await db.query('SELECT user_id FROM sessions WHERE token_hash = $1 AND expires_at > now()', [hash])).rows[0]
  if (!row) throw new ApiError(401, 'unauthorized', 'Oturum geçersiz veya süresi dolmuş.')
  res.locals.session = { userId: row.user_id, tokenHash: hash } satisfies Session
  next()
}
