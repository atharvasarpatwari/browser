/**
 * 2.21: Bing adds `?toWww=1&redig=<random>` to its home page on every visit, so Nova Search listed it once per visit.
 * One page under several query strings (same address up to the query, same title) is now one index entry and one result.
 */
import { describe, expect, it } from 'vitest';
import { Bm25Index } from '../src/browser/search/bm25-index';
import type { IndexableDocument, SearchHit } from '../src/browser/search/bm25-index';
import { mergeResults } from '../src/browser/search/nova-results';
import { samePageKey } from '../src/browser/omnibox/omnibox';

const doc = (url: string, title: string, body = 'a smart search engine for the forever curious'): IndexableDocument =>
  ({ url, title, headings: [], description: '', body, visitedAt: 1_000 });
const hit = (url: string, title: string): SearchHit =>
  ({ url, title, snippet: '', highlights: [], score: 1, visitedAt: 1 } as unknown as SearchHit);

describe('one page under several query strings', () => {
  it('a later visit replaces the earlier one in the index', () => {
    const idx = new Bm25Index();
    idx.upsert(doc('https://www.bing.com/?toWww=1&redig=D38D9E8D', 'Search - Microsoft Bing'));
    idx.upsert(doc('https://www.bing.com/?toWww=1&redig=757F50D3', 'Search - Microsoft Bing'));
    expect(idx.size).toBe(1);
    expect(idx.search('engine').map((h) => h.url)).toEqual(['https://www.bing.com/?toWww=1&redig=757F50D3']);
  });

  it('keeps pages whose query picks different content (different titles) or that have no title', () => {
    const idx = new Bm25Index();
    idx.upsert(doc('https://www.bing.com/search?q=cats', 'cats - Search'));
    idx.upsert(doc('https://www.bing.com/search?q=dogs', 'dogs - Search'));
    idx.upsert(doc('https://x.example/p?id=1', ''));
    idx.upsert(doc('https://x.example/p?id=2', ''));
    expect(idx.size).toBe(4);
  });

  it('shows once in the results, also for duplicates stored before (history visits)', () => {
    const out = mergeResults([hit('https://www.bing.com/?toWww=1&redig=A', 'Search - Microsoft Bing')], {
      bookmarks: [],
      history: [
        { url: 'https://www.bing.com/?toWww=1&redig=B', title: 'Search - Microsoft Bing', visitedAt: 2 },
        { url: 'https://bing.com/', title: 'Search - Microsoft Bing', visitedAt: 3 },
        { url: 'https://www.bing.com/maps', title: 'Bing Maps', visitedAt: 4 },
      ],
    }, 'all');
    expect(out.map((r) => r.url)).toEqual(['https://www.bing.com/?toWww=1&redig=A', 'https://www.bing.com/maps']);
  });

  it('samePageKey ignores www, the query and title case; null without a title', () => {
    expect(samePageKey('https://www.bing.com/?redig=1', 'Search - Bing')).toBe(samePageKey('https://bing.com/?x=2', 'search - bing'));
    expect(samePageKey('https://bing.com/a', 'T')).not.toBe(samePageKey('https://bing.com/b', 'T'));
    expect(samePageKey('https://bing.com/', '  ')).toBeNull();
  });
});
