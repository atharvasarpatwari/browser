/**
 * @file src/browser/service-worker/cache-strategies.ts
 *
 * Cache Strategy Interface — route-based caching strategies for the Nova PWA.
 * Three primary strategies: cache-first, network-first, stale-while-revalidate.
 * Each strategy returns a `Response` or `Promise<Response>` that the SW
 * handler can use to serve the request.
 *
 * OOP PRINCIPLES
 * ─────────────────────
 *  Single-Resp.     Only decides how to serve a request from cache/network.
 *  Strategy Pattern   Swappable strategies per route without modifying
 *                     the SW handler core.
 * ─────────────────────────────────────────────────────────────────────────────
 */

/** Cached response metadata. */
interface CacheMeta {
  /** TTL in minutes before the cache entry expires. */
  readonly ttl: number;
  /** Whether the entry is restricted to same-origin requests. */
  readonly sameOriginOnly: boolean;
}

/** Strategy result returned by all caching strategies. */
type StrategyResult = Response | Promise<Response>;

/** Cache-first strategy: return cache entry if available, otherwise fetch from network. */
export function cacheFirst(
  request: Request,
  cacheName: string,
  meta: CacheMeta
): StrategyResult {
  return caches.match(request).then((cached) => {
    if (cached) return cached;
    return fetch(request).then((network) => {
      // Cache the network response for future requests
      const cache = caches.open(cacheName).then((c) => c.put(request, network.clone()));
      return network;
    });
  });
}

/** Network-first strategy: fetch from network first, fall back to cache. */
export function networkFirst(
  request: Request,
  cacheName: string,
  meta: CacheMeta
): StrategyResult {
  return fetch(request).then((network) => {
    // Cache the network response for future requests
    const cache = caches.open(cacheName).then((c) => c.put(request, network.clone()));
    return network;
  }).catch(() => {
    // Fall back to cache if network fails
    return caches.match(request);
  });
}

/** Stale-while-revalidate strategy: serve cache entry immediately, fetch update in background. */
export function staleWhileRevalidate(
  request: Request,
  cacheName: string,
  meta: CacheMeta
): StrategyResult {
  return caches.match(request).then((cached) => {
    const serving = cached || fetch(request);
    // Always fetch a fresh version in the background
    fetch(request).then((fresh) => {
      const cache = caches.open(cacheName).then((c) => c.put(request, fresh.clone()));
      // If the fresh response is valid, use it for future requests
      if (fresh.ok) {
        // already cached above
      }
    });
    return serving;
  });
}

/** Expiration check for a cached response. */
export function isExpired(meta: CacheMeta, timestamp: number): boolean {
  return timestamp + meta.ttl * 60 * 1000 < Date.now();
}