import type { SearchHit, SearchOptions } from './bm25-index';
import { canonicalUrl, samePageKey } from '../omnibox/omnibox';
import { STOP_WORDS } from './tokenizer';

/**
 * Nova's own search results: what the personal archive (BM25 over the full text of pages you have visited), your bookmarks and
 * your history know about a query. No external search provider is involved. The archive part is synchronous and fast; bookmarks and
 * history are asynchronous stores, so the page paints the archive first and merges the rest in when it arrives.
 */

type ResultKind = 'page' | 'bookmark' | 'history';
type ResultTab = 'all' | 'saved';

interface NovaResult {
  readonly kind: ResultKind;
  readonly url: string;
  readonly title: string;
  /** Plain text; render it with `highlights`, never as HTML. Empty for bookmarks and history, which are not indexed by content. */
  readonly snippet: string;
  readonly highlights: ReadonlyArray<readonly [number, number]>;
  readonly visitedAt: number | null;
}

/** A bookmark or a history entry that matched. */
interface SavedMatch {
  readonly url: string;
  readonly title: string;
  readonly visitedAt?: number;
}

interface SavedMatches {
  readonly bookmarks: readonly SavedMatch[];
  readonly history: readonly SavedMatch[];
}

interface ArchiveSearchPort {
  search(query: string, options?: SearchOptions): SearchHit[];
}

/** Archive hits fetched for one query: pages of results are cut from them, so this is the most a query can show. */
const MAX_ARCHIVE_HITS = 100;
/** Bookmarks shown at the top of "All" (a Google-style "sitelink" cluster would be too much for a personal index). */
const MAX_TOP_BOOKMARKS = 3;
const PAGE_SIZE = 10;

interface LocalResults {
  readonly hits: SearchHit[];
  readonly elapsedMs: number;
}

/** The archive part of a search, timed. */
function searchArchive(archive: ArchiveSearchPort, query: string, now: () => number = () => performance.now()): LocalResults {
  const start = now();
  const hits = relevant(archive.search(query, { limit: MAX_ARCHIVE_HITS, prefix: false, fuzzy: true }));
  return { hits, elapsedMs: Math.max(0, now() - start) };
}

/**
 * When the best page matches every word of the query, pages that match too few of them are noise: "bbc news" listed
 * Apple and Netflix for "new", and "what is the free encyclopedia" every page with "free". A page then needs at least
 * two thirds of the words. ponytail: a fixed share; a score gap would adapt to the query, add if two thirds misjudges.
 */
function relevant(hits: SearchHit[]): SearchHit[] {
  const total = hits[0]?.totalTerms ?? 0;
  if (total < 2 || hits[0]!.matchedTerms < total) return hits;
  const need = Math.ceil((total * 2) / 3);
  return hits.filter((h) => h.matchedTerms >= need);
}

/** One edit (insert, delete, substitute, swap) apart. */
function oneEditApart(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/**
 * "Showing results for …": the query with each word the results do not contain replaced by a word one typo away that
 * the top results do contain ("wikipeda" → "wikipedia"). Null when nothing was corrected. The archive already finds
 * such pages (fuzzy matching) but said nothing, so the results looked unrelated to what was typed.
 */
function correctedQuery(query: string, hits: readonly SearchHit[]): string | null {
  const text = hits.slice(0, 5).map((h) => `${h.title} ${h.snippet}`).join(' ').toLowerCase();
  const vocab = new Set(text.match(/[\p{L}\p{N}]+/gu) ?? []);
  let changed = false;
  const words = query.split(/(\s+)/).map((w) => {
    const low = w.toLowerCase();
    // Stop words are not searched, so they are never typos ("what" became "that").
    if (low.length < 4 || /\s/.test(w) || vocab.has(low) || STOP_WORDS.has(low)) return w;
    for (const v of vocab) if (oneEditApart(low, v)) { changed = true; return v; }
    return w;
  });
  return changed ? words.join('') : null;
}

const fromHit = (h: SearchHit): NovaResult => ({ kind: 'page', url: h.url, title: h.title || h.url, snippet: h.snippet, highlights: h.highlights, visitedAt: h.visitedAt });
const fromSaved = (kind: 'bookmark' | 'history', s: SavedMatch): NovaResult =>
  ({ kind, url: s.url, title: s.title || s.url, snippet: '', highlights: [], visitedAt: s.visitedAt ?? null });

/**
 * One ranked list from the three sources, each page once (by canonical address):
 * - **all**: up to three matching bookmarks first (you saved them on purpose), then the archive's pages in relevance order, then
 *   history entries the archive does not hold (visited, but not indexed: the setting was off, or it has not been reached yet);
 * - **saved**: every matching bookmark, then every matching history entry.
 */
function mergeResults(hits: readonly SearchHit[], saved: SavedMatches | null, tab: ResultTab): NovaResult[] {
  const seen = new Set<string>();
  const out: NovaResult[] = [];
  const add = (r: NovaResult): void => {
    const key = canonicalUrl(r.url);
    const page = samePageKey(r.url, r.title); // one page under several query strings shows once (Bing's ?redig=)
    // One site's page under two addresses with the same title (microsoft.com and microsoft.com/en-in) shows once.
    const site = siteTitleKey(r.url, r.title);
    if (seen.has(key) || (page && seen.has(page)) || (site && seen.has(site))) return;
    seen.add(key);
    if (page) seen.add(page);
    if (site) seen.add(site);
    out.push(r);
  };
  const bookmarks = saved?.bookmarks ?? [];
  const history = saved?.history ?? [];

  if (tab === 'saved') {
    for (const b of bookmarks) add(fromSaved('bookmark', b));
    for (const h of history) add(fromSaved('history', h));
    return out;
  }
  for (const b of bookmarks.slice(0, MAX_TOP_BOOKMARKS)) add(fromSaved('bookmark', b));
  for (const h of hits) add(fromHit(h));
  for (const b of bookmarks.slice(MAX_TOP_BOOKMARKS)) add(fromSaved('bookmark', b));
  for (const h of history) add(fromSaved('history', h));
  return out;
}

/** host (without www.) + exact title, for pages with a real title; null otherwise. */
function siteTitleKey(url: string, title: string): string | null {
  if (!title || title === url) return null;
  try { return `${new URL(url).hostname.replace(/^www\./, '')}|${title.trim()}`; } catch { return null; }
}

interface ResultsPage {
  readonly items: readonly NovaResult[];
  readonly total: number;
  /** 1-based, clamped to the pages that exist. */
  readonly page: number;
  readonly pages: number;
}

function paginate(results: readonly NovaResult[], page: number, pageSize: number = PAGE_SIZE): ResultsPage {
  const pages = Math.max(1, Math.ceil(results.length / pageSize));
  const current = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  return { items: results.slice((current - 1) * pageSize, current * pageSize), total: results.length, page: current, pages };
}

export { searchArchive, mergeResults, paginate, relevant, correctedQuery, MAX_ARCHIVE_HITS, MAX_TOP_BOOKMARKS, PAGE_SIZE };
export type { NovaResult, ResultKind, ResultTab, SavedMatch, SavedMatches, ArchiveSearchPort, LocalResults, ResultsPage };
