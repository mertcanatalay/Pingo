import { z } from 'zod'

const email = z.string().trim().toLowerCase().max(254).pipe(z.email('Geçerli bir e-posta gir.'))
const newPassword = z.string().min(10, 'Parola en az 10 karakter olmalı.').max(200)
const password = z.string().min(1).max(200)
const name = z.string().trim().min(1, 'Ad boş olamaz.').max(100)

export const registerBody = z.object({ email, name, password: newPassword })
export const loginBody = z.object({ email, password })
export const passwordBody = z.object({ currentPassword: password, newPassword })
export const deleteAccountBody = z.object({ password })
export const workspaceBody = z.object({ name })
export const idParam = z.object({ id: z.uuid() })
export const changesQuery = z.object({ since: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0) })

export const ENV_PATH = '.pingo/environments.json'
// Masaüstü uygulamasıyla aynı kural: en fazla bir alt klasör, gizli dosya ve üst dizin yok.
const segment = '[^./\\\\\\x00-\\x1f][^/\\\\\\x00-\\x1f]{0,119}'
const itemPath = z.string().max(250).refine((p) => p === ENV_PATH || (p.endsWith('.json') && new RegExp(`^(${segment}/)?${segment}$`).test(p)), 'Geçersiz dosya yolu.')

const requestData = z.looseObject({ name: z.string(), method: z.string(), url: z.string() })
const environmentData = z.object({
  environments: z.array(z.object({
    id: z.string(), name: z.string(),
    variables: z.array(z.object({ id: z.string(), key: z.string(), value: z.string(), secret: z.boolean() })
      .refine((v) => !v.secret || v.value === '', 'Gizli değişkenin değeri sunucuya gönderilemez.'))
  }))
})

const change = z.object({
  path: itemPath,
  /** İstemcinin bildiği son sürüm; dosyayı hiç eşitlemediyse 0. */
  baseVersion: z.number().int().min(0),
  /** null: dosya silindi. */
  data: z.unknown()
}).superRefine((c, ctx) => {
  if (c.data === null) return
  const result = (c.path === ENV_PATH ? environmentData : requestData).safeParse(c.data)
  for (const i of result.error?.issues ?? []) ctx.addIssue({ code: 'custom', message: i.message, path: ['data', ...i.path] })
})

export const pushBody = z.object({
  changes: z.array(change).min(1).max(500).refine((c) => new Set(c.map((x) => x.path)).size === c.length, 'Aynı dosya iki kez gönderilemez.')
})
export type Change = z.infer<typeof change>
