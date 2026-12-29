import { openAsBlob } from 'node:fs'
import path from 'node:path'
import { FormData } from 'undici'

const TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf', '.json': 'application/json', '.xml': 'application/xml', '.zip': 'application/zip', '.txt': 'text/plain',
  '.csv': 'text/csv', '.html': 'text/html', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
}

export interface FormPart { key: string; value: string; file: boolean }

/** Dosyalar belleğe alınmaz, gönderilirken diskten akar. */
export async function buildFormData(parts: FormPart[]): Promise<FormData> {
  const form = new FormData()
  for (const p of parts) {
    if (!p.file) { form.append(p.key, p.value); continue }
    const name = path.basename(p.value)
    try {
      form.append(p.key, await openAsBlob(p.value, { type: TYPES[path.extname(name).toLowerCase()] ?? 'application/octet-stream' }), name)
    } catch { throw new Error(`Dosya okunamadı: ${name}`) }
  }
  return form
}
