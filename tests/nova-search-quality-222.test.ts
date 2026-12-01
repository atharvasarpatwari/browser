/**
 * Nova Search result quality, from a test of the real index on the OnePlus Pad: weak matches dropped, one site's page
 * under two addresses shown once, and "Showing results for" when a typo was matched.
 * See doc/2026-11-22-nova-search-quality-weak-matches-duplicates-correction.md.
 */
import { describe, expect, it } from 'vitest';
import { Bm25Index } from '../src/browser/search/bm25-index';
import { searchArchive, mergeResults, correctedQuery, relevant } from '../src/browser/search/nova-results';
import type { SearchHit } from '../src/browser/search/bm25-index';

const page = (url: string, title: string, body: string) => ({ url, title, description: '', headings: [], body, visitedAt: 1 });
function index(): Bm25Index {
  const ix = new Bm25Index();
  ix.upsert(page('https://www.bbc.com/', 'BBC Home | Breaking News, World News', 'Visit BBC for trusted reporting on the latest world news'));
  ix.upsert(page('https://www.apple.com/', 'Apple', 'Best Songs of 2026 New Music Daily'));
  ix.upsert(page('https://www.netflix.com/in/', 'Netflix India', 'There is always something new to discover'));
  ix.upsert(page('https://en.wikipedia.org/wiki/Main_Page', 'Wikipedia, the free encyclopedia', 'Welcome to Wikipedia, the free encyclopedia that anyone can edit'));
  ix.upsert(page('https://github.com/', 'GitHub', 'Join the world developer platform, free for open source'));
  return ix;
}

describe('weak matches', () => {
  it('"bbc news" lists BBC, not every page with "new"', () => {
    const urls = searchArchive(index(), 'bbc news').hits.map((h) => h.url);
    expect(urls).toEqual(['https://www.bbc.com/']);
  });
  it('a question keeps the page with all its words and drops pages with one', () => {
    const urls = searchArchive(index(), 'what is the free encyclopedia').hits.map((h) => h.url);
    expect(urls).toEqual(['https://en.wikipedia.org/wiki/Main_Page']);
  });
  it('nothing is dropped when no page has every word, or for one-word queries', () => {
    const h = (m: number, t: number) => ({ matchedTerms: m, totalTerms: t }) as SearchHit;
    expect(relevant([h(2, 3), h(1, 3)])).toHaveLength(2);
    expect(searchArchive(index(), 'free').hits.length).toBe(2);
  });
});

describe('one site, two addresses, one title', () => {
  it('shows once', () => {
    const hit = (url: string, title: string) => ({ url, title, snippet: '', highlights: [], score: 1, visitedAt: 1, matchedTerms: 1, totalTerms: 1 });
    const out = mergeResults([hit('https://microsoft.com/', 'Microsoft – AI, Cloud'), hit('https://www.microsoft.com/en-in', 'Microsoft – AI, Cloud'), hit('https://www.microsoft.com/surface', 'Surface')], null, 'all');
    expect(out.map((r) => r.url)).toEqual(['https://microsoft.com/', 'https://www.microsoft.com/surface']);
  });
});

describe('"Showing results for"', () => {
  it('names the word the archive matched for a typo, and nothing when the query was spelt right', () => {
    const ix = index();
    expect(correctedQuery('wikipeda', searchArchive(ix, 'wikipeda').hits)).toBe('wikipedia');
    expect(correctedQuery('wikipedia', searchArchive(ix, 'wikipedia').hits)).toBeNull();
    expect(correctedQuery('bbc nwes', searchArchive(ix, 'bbc nwes').hits)).toBe('bbc news');
  });
});

describe('"Showing results for" leaves stop words alone', () => {
  it('"what is the free encyclopedia" is not corrected to "that is …"', () => {
    const ix = index();
    expect(correctedQuery('what is the free encyclopedia', searchArchive(ix, 'what is the free encyclopedia').hits)).toBeNull();
  });
});
