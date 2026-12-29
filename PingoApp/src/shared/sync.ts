import { normalizeRequest } from './core'

export const ENV_PATH = '.pingo/environments.json'
const text = (v: unknown) => (typeof v === 'string' ? v : '')

/** Aynı içerik her cihazda aynı metne dönüşsün diye alan sırası sabittir. Gizli değerler hiç yer almaz. */
export function normalizeSynced(path: string, data: any): unknown {
  if (path !== ENV_PATH) return normalizeRequest(data)
  const list = Array.isArray(data?.environments) ? data.environments : []
  return {
    environments: list.map((e: any) => ({
      id: text(e?.id), name: text(e?.name),
      variables: (Array.isArray(e?.variables) ? e.variables : []).map((v: any) => ({
        id: text(v?.id), key: text(v?.key), value: v?.secret === true ? '' : text(v?.value), secret: v?.secret === true
      }))
    }))
  }
}
