import type { IDisposable } from '../../app/dependency-container';

/** Top search engines for DNS preconnection.
 *  These are the domains that will be pre-resolved on first page load
 *  to reduce search latency.
 */
const TOP_SEARCH_ENGINES: readonly string[] = [
  'duckduckgo.com',
  'www.google.com',
  'bing.com',
  'search.brave.com',
  'en.wikipedia.org',
];

/** Preconnect links that should be added to the document head.
 *  Call this after the page has mounted and the first navigation has occurred.
 */
export function addSearchEnginePreconnectLinks(): void {
  const head = document.querySelector('head');
  if (!head) return;

  for (const domain of TOP_SEARCH_ENGINES) {
    // Skip if already present
    if (head.querySelector(`[href*="${domain}"]`)) continue;

    const link = document.createElement('link');
    link.rel = 'preconnect';
    link.href = `https://${domain}`;
    link.crossOrigin = 'anonymous';
    link.as = 'fetch';
    head.appendChild(link);
  }
}

/** Preload DNS entries for search engines.
 *  Creates ResourceHint preconnect/preload tags for the top search engines.
 *  Should be called once per page load, ideally in the page mount lifecycle.
 */
export function preloadSearchEngines(): void {
  const head = document.querySelector('head');
  if (!head) return;

  for (const domain of TOP_SEARCH_ENGINES) {
    // Preconnect
    const preconnect = document.createElement('link');
    preconnect.rel = 'preconnect';
    preconnect.href = `https://${domain}`;
    preconnect.crossOrigin = 'anonymous';
    head.appendChild(preconnect);

    // Preload the favicon/search URL pattern
    const preload = document.createElement('link');
    preload.rel = 'preload';
    preload.as = 'fetch';
    preload.href = `https://${domain}/`;
    head.appendChild(preload);
  }
}

/** Get the list of top search engine domains for preconnection. */
export { TOP_SEARCH_ENGINES };

/** Dispose — no external resources to clean up. */
export function dispose(): void {
  // No external resources to dispose
}

// Auto-run preconnect when module is imported (for development)
// In production, this should be called explicitly from the page mount lifecycle
if (typeof document !== 'undefined') {
  addSearchEnginePreconnectLinks();
}