/**
 * 跨 Context 共享的静态资源内存缓存。
 *
 * Browserless 里每个 Playwright Context 都是隔离的，HTTP 缓存不共享；多开时同一份
 * JS/CSS/图片会被每个窗口重复下载。这里只缓存明确可缓存的静态 GET 资源，
 * 动态 API / RSC 数据 / 带 Set-Cookie 的响应一律放行，避免串号或拿到过期业务数据。
 */

interface CacheEntry {
  status: number
  headers: Record<string, string>
  body: Buffer
  at: number
}

const g = globalThis as typeof globalThis & { __gameTestHttpCache?: Map<string, CacheEntry> }
if (!g.__gameTestHttpCache) g.__gameTestHttpCache = new Map()
const cache = g.__gameTestHttpCache!

const TTL_MS = 30 * 60_000
const MAX_BYTES = 64 * 1024 * 1024
const MAX_ENTRY_BYTES = 2 * 1024 * 1024

const SKIP_HEADERS = new Set([
  'content-encoding', 'content-length', 'transfer-encoding', 'connection',
  'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer',
  'upgrade', 'set-cookie',
])

const STATIC_PATH = /\.(?:js|mjs|css|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|mp3|m4a|mp4)(?:\?|$)|\/_next\/static\/|\/assets\//i

export function isCacheableUrl(url: string): boolean {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    return STATIC_PATH.test(u.pathname + u.search)
  } catch {
    return false
  }
}

/** 命中且未过期的缓存；不命中返回 undefined */
export function getHttpCache(url: string): CacheEntry | undefined {
  const entry = cache.get(url)
  if (!entry) return undefined
  if (Date.now() - entry.at > TTL_MS) {
    cache.delete(url)
    return undefined
  }
  return entry
}

/** 写入缓存并按总字节数淘汰最旧条目，保证内存有界 */
export function setHttpCache(url: string, status: number, headers: Record<string, string>, body: Buffer): void {
  if (!body.length || body.length > MAX_ENTRY_BYTES) return
  const cc = headers['cache-control'] || headers['Cache-Control'] || ''
  if (/no-store|private|max-age=0/i.test(cc)) return
  const vary = headers['vary'] || headers['Vary'] || ''
  if (/\b(cookie|authorization|origin)\b/i.test(vary)) return

  const clean: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers)) {
    if (!SKIP_HEADERS.has(k.toLowerCase())) clean[k] = v
  }

  cache.delete(url)
  cache.set(url, { status, headers: clean, body, at: Date.now() })

  let total = 0
  for (const e of cache.values()) total += e.body.byteLength
  while (total > MAX_BYTES) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    const removed = cache.get(oldest)
    cache.delete(oldest)
    if (removed) total -= removed.body.byteLength
  }
}

/** 标记刚从缓存 fulfill 的 URL，避免响应事件把同一份 body 反复写回缓存 */
const recentHits = new Map<string, number>()
export function markCacheHit(url: string): void {
  recentHits.set(url, Date.now())
  if (recentHits.size > 500) {
    const cutoff = Date.now() - 10_000
    for (const [key, at] of recentHits) if (at < cutoff) recentHits.delete(key)
  }
}
export function isRecentCacheHit(url: string): boolean {
  const at = recentHits.get(url)
  if (!at) return false
  if (Date.now() - at > 10_000) { recentHits.delete(url); return false }
  return true
}

export function clearHttpCache(): void {
  cache.clear()
  recentHits.clear()
}

export function httpCacheStats() {
  let bytes = 0
  for (const e of cache.values()) bytes += e.body.byteLength
  return { entries: cache.size, bytes }
}
