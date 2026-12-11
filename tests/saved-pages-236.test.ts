/**
 * "Save page" for offline reading (Android): the snapshot of the page on screen, drawing it with scripts off,
 * and the novaNative.savePage / NovaSavedPages bridge.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { snapshotPage, MAX_IMAGE_BYTES, type SnapshotLoader } from '../src/browser/offline/saved-pages';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { ContentRenderer } from '../src/ui/components/content-renderer/content-renderer';
import { installAndroidNativeBridge } from '../src/app/android-native-bridge';

function docOf(html: string) {
  const tree = new DomTree();
  return tree.buildFromHtml((new HtmlParser().parse(html) as unknown as { document: never }).document);
}

const png = (n: number) => ({ contentType: 'image/png', bodyBinary: new Uint8Array(n).fill(65), error: null });

function loader(over: Partial<SnapshotLoader> = {}): SnapshotLoader & { images: string[] } {
  const images: string[] = [];
  return {
    images,
    loadStylesheet: async (url) => (url.endsWith('/site.css') ? 'body{background:url(bg.png)} p{color:red}' : Promise.reject(new Error('404'))),
    loadImage: async (url) => { images.push(url); return url.endsWith('big.png') ? png(MAX_IMAGE_BYTES + 1) : png(3); },
    ...over,
  };
}

const PAGE = `<html><head><title>News story</title><link rel="stylesheet" href="/css/site.css"><link rel="preload" href="/x.js">
<meta http-equiv="refresh" content="0;url=/elsewhere"><script>alert(1)</script></head>
<body onload="track()"><h1>Story</h1><p onclick="x()">Text &amp; more</p><a href="/next">Next</a> <a href="javascript:void 0">JS</a> <a href="#top">Top</a>
<img src="small.png" alt="s"><img src="big.png" alt="b"><img srcset="lazy.png 1x, lazy2.png 2x"><iframe src="/ad"></iframe><noscript>enable js</noscript>
<style>.a{color:blue}</style></body></html>`;

describe('snapshotPage', () => {
  it('keeps the page as drawn, without scripts, handlers, frames or refresh', async () => {
    const s = await snapshotPage(docOf(PAGE), 'https://news.example/2026/story', loader(), 0);
    expect(s.title).toBe('News story');
    expect(s.html.startsWith('<!DOCTYPE html><html>')).toBe(true);
    for (const gone of ['<script', 'alert(1)', 'onload', 'onclick', '<iframe', 'enable js', 'http-equiv', 'javascript:', 'preload']) {
      expect(s.html).not.toContain(gone);
    }
    expect(s.html).toContain('<h1>Story</h1>');
    expect(s.html).toContain('Text &amp; more');
    expect(s.html).toContain('<style>.a{color:blue}</style>');
    expect(s.html).toContain('<meta charset="utf-8">');
  });

  it('makes links absolute and inlines stylesheets with their url() made absolute', async () => {
    const s = await snapshotPage(docOf(PAGE), 'https://news.example/2026/story', loader(), 0);
    expect(s.html).toContain('href="https://news.example/next"');
    expect(s.html).toContain('href="#top"');
    expect(s.html).toContain('<style>body{background:url(https://news.example/css/bg.png)} p{color:red}</style>');
    expect(s.html).toContain('Saved page');
    expect(s.html).toContain('href="https://news.example/2026/story"');
  });

  it('inlines small images as data: URLs; a big one keeps its address; srcset gives the first candidate', async () => {
    const l = loader();
    const s = await snapshotPage(docOf(PAGE), 'https://news.example/2026/story', l, 0);
    expect(s.html).toContain(`src="data:image/png;base64,${btoa('AAA')}"`);
    expect(s.html).toContain('src="https://news.example/2026/big.png"');
    expect(s.html).toContain(`<img src="data:image/png;base64,${btoa('AAA')}">`); // the srcset-only image
    expect(s.html).not.toContain('srcset');
    expect(l.images).toEqual(expect.arrayContaining(['https://news.example/2026/small.png', 'https://news.example/2026/lazy.png']));
  });

  it('stops inlining images when the page total is used up', async () => {
    const many = '<html><body>' + Array.from({ length: 40 }, (_, i) => `<img src="i${i}.png">`).join('') + '</body></html>';
    const s = await snapshotPage(docOf(many), 'https://a.example/', loader({ loadImage: async () => png(MAX_IMAGE_BYTES) }), 0);
    const inlined = s.html.split('data:image/png').length - 1;
    expect(inlined).toBeGreaterThan(0);
    expect(inlined).toBeLessThan(40);
    expect(s.html).toContain('src="https://a.example/i39.png"');
  });
});

describe('a saved page is drawn with scripts off', () => {
  it('sandboxes without allow-scripts and sends link taps to the tab', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const r = new ContentRenderer();
    r.attach(host);
    const clicked: string[] = [];
    r.renderHtml('<html><body><a id="l" href="https://b.example/x">x</a></body></html>', { noScripts: true, onLinkClick: (u) => clicked.push(u) });
    const frame = host.querySelector('iframe')!;
    expect(frame.getAttribute('sandbox')).toBe('allow-same-origin');
    frame.contentDocument!.getElementById('l')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(clicked).toEqual(['https://b.example/x']);
    r.renderHtml('<p>other</p>');
    expect(host.querySelector('iframe')!.getAttribute('sandbox')).toContain('allow-scripts');
    host.remove();
  });
});

describe('novaNative.savePage and NovaSavedPages', () => {
  afterEach(() => {
    delete (window as { NovaStateBridge?: unknown }).NovaStateBridge;
    delete (window as { NovaSavedPages?: unknown }).NovaSavedPages;
    delete (window as { novaNative?: unknown }).novaNative;
  });

  function install(opts: { incognito?: boolean; url?: string }) {
    const saved: string[] = [];
    const failed: string[] = [];
    let source: ((id: string) => unknown) | null = null;
    (window as never as Record<string, unknown>).NovaStateBridge = {
      onStateChanged() {}, onBookmarksChanged() {}, onHistoryChanged() {}, onDownloadRequested() {}, onContextMenuRequested() {},
    };
    (window as never as Record<string, unknown>).NovaSavedPages = {
      onPageSaved: (j: string) => saved.push(j),
      onPageSaveFailed: (r: string) => failed.push(r),
      read: (id: string) => (id === 'p1' ? JSON.stringify({ url: 'https://a.example/', title: 'A', html: '<p>a</p>' }) : ''),
    };
    const url = opts.url ?? 'https://a.example/';
    const page = {
      onLibraryChanged() {}, onChromeState() {}, getChromeState: () => ({ tabs: [] }),
      listBookmarksExternal: async () => [], listHistoryExternal: async () => [],
      isIncognito: () => opts.incognito ?? false,
      savablePageExternal: () => (/^https?:/.test(url) ? { url, doc: docOf('<html><head><title>A</title></head><body><p>hi</p></body></html>') } : null),
      setSavedPageSource: (s: (id: string) => unknown) => { source = s; },
    };
    installAndroidNativeBridge(page as never, loader());
    return { saved, failed, source: (id: string) => source!(id) };
  }

  it('hands the snapshot to the app', async () => {
    const t = install({});
    window.novaNative!.savePage();
    await vi.waitFor(() => expect(t.saved).toHaveLength(1));
    const s = JSON.parse(t.saved[0]) as { url: string; title: string; html: string };
    expect(s.url).toBe('https://a.example/');
    expect(s.title).toBe('A');
    expect(s.html).toContain('<p>hi</p>');
  });

  it('refuses in incognito and on a nova:// page', () => {
    expect((() => { const t = install({ incognito: true }); window.novaNative!.savePage(); return t; })().failed).toHaveLength(1);
    expect((() => { const t = install({ url: 'nova://newtab' }); window.novaNative!.savePage(); return t; })().failed).toHaveLength(1);
  });

  it('reads saved pages back from the app for nova://saved', () => {
    const t = install({});
    expect(t.source('p1')).toEqual({ url: 'https://a.example/', title: 'A', html: '<p>a</p>' });
    expect(t.source('missing')).toBeNull();
  });
});

describe('BrowserWindowPage.savablePageExternal', () => {
  it("uses the navigation bridge's address (the page's own currentUrl field is never set)", async () => {
    const { BrowserWindowPage } = await import('../src/ui/pages/browser-window');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const page = new BrowserWindowPage({ hideChromeUI: true });
    await page.mount(host);
    const doc = docOf('<html><body><p>x</p></body></html>');
    page.setPageDocumentProvider(() => doc);
    const internals = page as unknown as { navigationBridge: { currentUrl: string } | null };
    const realBridge = internals.navigationBridge;
    internals.navigationBridge = { currentUrl: 'https://en.wikipedia.org/wiki/Lighthouse' };
    expect(page.savablePageExternal()).toEqual({ url: 'https://en.wikipedia.org/wiki/Lighthouse', doc });
    internals.navigationBridge = { currentUrl: 'nova://newtab' };
    expect(page.savablePageExternal()).toBeNull();
    internals.navigationBridge = realBridge;
    page.unmount?.();
    host.remove();
  });
});
