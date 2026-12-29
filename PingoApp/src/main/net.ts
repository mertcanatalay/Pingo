import { Agent, interceptors, Pool, type Dispatcher } from 'undici'

/** Kendinden imzalı sertifika yalnızca bu bilgisayardaki sunucular için kabul edilir. */
export function isLoopback(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return h === 'localhost' || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h)
}

export const agent = new Agent({
  // Köken başına çağrılır; localhost'tan dışarı yönlendirmede doğrulama yeniden devreye girer.
  factory: (origin, opts) => new Pool(origin, isLoopback(new URL(origin).hostname)
    ? { ...(opts as Pool.Options), connect: { rejectUnauthorized: false } } : (opts as Pool.Options))
})

export const dispatcher: Dispatcher = agent.compose(interceptors.redirect({ maxRedirections: 10 }))
