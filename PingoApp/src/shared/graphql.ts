import type { ApiRequest } from './types'

/** GraphQL gövdesini HTTP üzerinden gönderilecek JSON'a çevirir. */
export function graphqlPayload(body: ApiRequest['body'], resolve: (s: string) => string): string {
  const raw = resolve(body.variables ?? '').trim()
  let variables: unknown
  if (raw) {
    try { variables = JSON.parse(raw) } catch { throw new Error('GraphQL değişkenleri geçerli JSON değil.') }
    if (!variables || typeof variables !== 'object' || Array.isArray(variables)) throw new Error('GraphQL değişkenleri bir JSON nesnesi olmalı.')
  }
  const operationName = resolve(body.operationName ?? '').trim()
  return JSON.stringify({ query: resolve(body.content), ...(variables ? { variables } : {}), ...(operationName ? { operationName } : {}) })
}

/** GraphQL hataları çoğunlukla 200 koduyla döner; gözden kaçmasın. */
export function graphqlErrors(response: string): string[] {
  try {
    const { errors } = JSON.parse(response)
    return Array.isArray(errors) ? errors.map((e) => String(e?.message ?? 'Bilinmeyen hata')) : []
  } catch { return [] }
}

/** Düz JSON gövdesi GraphQL isteğiyse alanlarına ayırır (cURL içe aktarma için). */
export function graphqlFromJson(json: string): ApiRequest['body'] | null {
  try {
    const o = JSON.parse(json)
    if (typeof o?.query !== 'string' || !o.query.includes('{')) return null
    if (Object.keys(o).some((k) => !['query', 'variables', 'operationName'].includes(k))) return null
    return {
      type: 'graphql', content: o.query, fields: [],
      ...(o.variables && Object.keys(o.variables).length ? { variables: JSON.stringify(o.variables, null, 2) } : {}),
      ...(o.operationName ? { operationName: String(o.operationName) } : {})
    }
  } catch { return null }
}
