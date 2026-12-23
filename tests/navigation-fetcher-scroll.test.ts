import { describe, it, expect, vi } from 'vitest';
import { NavigationFetcher } from '../src/ui/components/navigation-fetcher';
import { Router, RouteType } from '../src/browser/navigation/router';
import { BrowserEngine } from '../src/browser/engine/browser-engine';
import type { IBrowserEngine } from '../src/browser/engine/browser-engine';
import type { IContentRenderer } from '../src/ui/components/content-renderer/content-renderer';
import type { IPaintEngine } from '../src/browser/rendering/paint-engine';
import { NavigationController } from '../src/browser/navigation/navigation-controller';
import type { INavigationController } from '../src/browser/navigation/navigation-controller';
import { UrlParser } from '../src/browser/navigation/url-parser';
import { DEFAULT_CONFIG } from '../src/app/app-shell';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';
import { TabManager } from '../src/browser/tabs/tab-manager';
import { NavigationBridge } from '../src/ui/components/navigation-bridge';
import { AddressBar } from '../src/ui/components/address-bar/address-bar';
import { Toolbar } from '../src/ui/components/toolbar/toolbar';

type Handler = (event: unknown) => void;

/** A fetcher over a paint engine that remembers its scroll offset, and a way to play engine / navigation events at it. */
function setup() {
  const handlers: Record<string, Handler[]> = {};
  const on = (type: string, h: Handler) => { (handlers[type] ??= []).push(h); };
  const off = (type: string, h: Handler) => { handlers[type] = (handlers[type] ?? []).filter((x) => x !== h); };
  let y = 0;
  const setScroll = vi.fn((to: number) => { y = to; return to; });
  const paint = {
    rasterize: () => ({ width: 4, height: 4, data: new Uint8ClampedArray(64) }),
    setScroll,
    getScroll: () => ({ y, setTo: y, max: 5000, viewportHeight: 1080, documentHeight: 6080 }),
  } as unknown as IPaintEngine;
  const fetcher = new NavigationFetcher(
    { on, off } as unknown as IBrowserEngine,
    { renderFromImageData: vi.fn(), renderHtml: vi.fn(), renderError: vi.fn(), renderLoading: vi.fn() } as unknown as IContentRenderer,
    paint,
    { on, off } as unknown as INavigationController,
  );
  fetcher.start();
  const emit = (kind: string, payload: Record<string, unknown>) => { for (const h of handlers[kind] ?? []) h({ kind, ...payload }); };
  const repaint = (id: string) => emit('pageRepainted', { session: { entry: { id, url: `https://example.com/${id}` }, routeResult: { type: RouteType.WebContent, pageId: 'x', title: 't' } } });
  return {
    fetcher,
    setScroll,
    /** The user scrolls the page on screen (scrollPageTo in browser-window.ts). */
    scrollTo: (to: number) => { y = to; repaint('x'); },
    /** A navigation starts (the page on screen is about to be left). */
    leave: () => emit('navigationStarted', { request: { url: 'https://example.com/next' } }),
    /** A page is ready: its history entry has this id. */
    show: (id: string, type = RouteType.WebContent) => emit('pageLoadReady', { session: { entry: { id, url: `https://example.com/${id}` }, routeResult: { type, pageId: 'x', title: 't' } }, elapsedMs: 1 }),
    repaint,
  };
}

describe('NavigationFetcher scroll position', () => {
  it('a new page starts at the top', () => {
    const t = setup();
    t.show('a');
    expect(t.setScroll).toHaveBeenLastCalledWith(0);
  });

  it('Back returns to where the page was left, and a page not seen before still starts at the top', () => {
    const t = setup();
    t.show('a');
    t.scrollTo(1200);
    t.leave();
    t.show('b');
    expect(t.setScroll).toHaveBeenLastCalledWith(0);
    t.scrollTo(300);
    t.leave();
    t.show('a'); // Back
    expect(t.setScroll).toHaveBeenLastCalledWith(1200);
    t.leave();
    t.show('b'); // Forward
    expect(t.setScroll).toHaveBeenLastCalledWith(300);
  });

  it('a repaint of the page on screen leaves the scroll alone', () => {
    const t = setup();
    t.show('a');
    t.setScroll.mockClear();
    t.repaint('a');
    expect(t.setScroll).not.toHaveBeenCalled();
  });

  it('a built-in page is not a bitmap page: nothing is saved or restored for it', () => {
    const t = setup();
    t.show('a');
    t.scrollTo(900);
    t.show('settings', RouteType.InternalPage);
    expect(t.setScroll).toHaveBeenCalledTimes(1); // only the first page's reset
  });
});

/**
 * The real controller and engine, so every navigation sends the events it sends in the app: Back and Forward only commit,
 * a reload is a new entry, and a repaint carries the newest session whichever page is on screen. Painting is faked.
 */
async function browse() {
  let document: object | null = null;
  let setTo = 0;
  let max = 0;
  let shown = -1;
  let endLoad = (): void => {};
  const getScroll = () => ({ document, y: Math.min(setTo, max), setTo, max, viewportHeight: 1080, documentHeight: max + 1080 });
  const setScroll = (to: number): number => (setTo = Math.max(0, Math.min(to, max)));
  const nav = new NavigationController(new UrlParser());
  const engine = new BrowserEngine(nav, new Router(), DEFAULT_CONFIG);
  engine.setPageLoader({ load: async (url) => ({ url, statusCode: 200, contentType: 'text/html', body: '', headers: new Map(), loadedAt: 0 }) });
  engine.setPageRenderer({ render: () => new Promise<void>((done) => { endLoad = done; }), getLayoutEngine: () => null });
  await engine.initialize();
  /** The scrollbar: the window listens before the fetcher does. */
  let thumb = -1;
  engine.on('pageRepainted', () => { thumb = getScroll().y; });
  new NavigationFetcher(
    engine,
    { renderFromImageData: vi.fn(), renderLoading: vi.fn() } as unknown as IContentRenderer,
    { rasterize: () => { shown = getScroll().y; return { width: 4, height: 4, data: new Uint8ClampedArray(64) }; }, setScroll, getScroll } as unknown as IPaintEngine,
    nav,
  ).start();
  const tabs = new TabManager();
  const bridge = new NavigationBridge(nav, tabs, new AddressBar(), new Toolbar());
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
  const t = {
    nav,
    /** Navigates; the page is downloaded but not painted yet. */
    open: async (path: string) => { await nav.navigate(`https://example.com${path}`); await settle(); },
    back: async () => { nav.back(); await settle(); },
    forward: async () => { nav.forward(); await settle(); },
    reload: async () => { nav.reload(); await settle(); },
    /** location.replace(). */
    replace: async (path: string) => { await nav.replace(`https://example.com${path}`); await settle(); },
    /** The same as `open`, in a new tab. */
    openTab: async (path: string) => { const { id } = tabs.createTab(`https://example.com${path}`); await settle(); return id; },
    /** Brings a tab back on screen. The window syncs once more after activating it (activateTabExternal). */
    switchTo: async (id: string) => { tabs.activateTab(id); bridge.syncFromActiveTab(); await settle(); },
    tabUrl: () => tabs.activeTab?.url,
    /** The page being loaded is painted for the first time, and can scroll this far. */
    firstPaint: (scrollable = 5000) => { document = {}; max = scrollable; engine.notifyPageRepainted(); },
    /** The page on screen repaints: an animation, the frame every tap asks for, or a script that changed its height. */
    frame: (scrollable = max) => { max = scrollable; engine.notifyPageRepainted(); },
    /** The reader scrolls the page on screen (scrollPageTo in browser-window.ts). */
    scrollTo: (to: number) => { setScroll(to); engine.notifyPageRepainted(); },
    end: async (scrollable = max) => { max = scrollable; endLoad(); await settle(); },
    /** The rest of a load, then the reader scrolls to `to`. */
    finish: async (to: number) => { t.firstPaint(); await t.end(); t.scrollTo(to); },
    /** A whole load, then the reader scrolls to `to`. */
    read: async (path: string, to: number) => { await t.open(path); await t.finish(to); },
    /** The offset of the last bitmap drawn. */
    shown: () => shown,
    thumb: () => thumb,
  };
  return t;
}

describe('NavigationFetcher scroll position while a page loads', () => {
  it('a new page is at the top from its first bitmap, and stays where the reader scrolls it during the load', async () => {
    const t = await browse();
    await t.read('/a', 1200);
    await t.open('/b');
    t.firstPaint();
    expect(t.shown()).toBe(0);
    expect(t.thumb()).toBe(0);
    t.scrollTo(700);
    await t.end();
    expect(t.shown()).toBe(700);
  });

  it('until that bitmap the previous page stays where it is, though its repaints already carry the new session', async () => {
    const t = await browse();
    await t.read('/a', 1200);
    await t.open('/b');
    t.frame();
    expect(t.shown()).toBe(1200);
    t.scrollTo(1300);
    expect(t.shown()).toBe(1300);
    t.firstPaint();
    expect(t.shown()).toBe(0);
    await t.back();
    t.firstPaint();
    expect(t.shown()).toBe(1300);
  });

  it('Back and Forward return from the first bitmap on', async () => {
    const t = await browse();
    await t.read('/a', 1200);
    await t.read('/b', 300);
    await t.back();
    t.firstPaint();
    expect(t.shown()).toBe(1200);
    await t.end();
    expect(t.shown()).toBe(1200);
    await t.forward();
    t.firstPaint();
    expect(t.shown()).toBe(300);
  });

  it('a page too short for its offset at first gets it at the end of the load, unless the reader has moved', async () => {
    const t = await browse();
    await t.read('/a', 3000);
    await t.read('/b', 0);
    await t.back();
    t.firstPaint(400);
    expect(t.shown()).toBe(400);
    t.frame(100); // even shorter: it moves up, but not because of the reader
    expect(t.shown()).toBe(100);
    await t.end(5000);
    expect(t.shown()).toBe(3000);

    await t.forward();
    t.firstPaint();
    await t.back();
    t.firstPaint(400);
    t.scrollTo(100);
    await t.end(5000);
    expect(t.shown()).toBe(100);
  });

  it('a dialog that locks the page to one screen while the load ends does not cost the reader the place', async () => {
    const t = await browse();
    await t.read('/a', 1200);
    await t.open('/b');
    t.firstPaint();
    t.scrollTo(700);
    t.frame(0);
    await t.end();
    t.frame(5000); // the dialog is closed
    expect(t.shown()).toBe(700);
  });

  it('a page left during its load keeps its own offset, and the one before it too', async () => {
    const t = await browse();
    await t.read('/a', 1200);
    await t.open('/b');
    t.firstPaint();
    t.scrollTo(700);
    await t.read('/c', 0);
    await t.back();
    t.firstPaint(400); // Back again before /b is tall enough: 400 is not where the reader left it
    await t.back();
    t.firstPaint();
    expect(t.shown()).toBe(1200);
    await t.forward();
    t.firstPaint();
    expect(t.shown()).toBe(700);
  });

  it('a reload keeps the place, also when going back to the reloaded page', async () => {
    const t = await browse();
    await t.read('/a', 1200);
    await t.reload();
    t.firstPaint();
    expect(t.shown()).toBe(1200);
    await t.end();
    expect(t.shown()).toBe(1200);
    await t.reload();
    t.scrollTo(1300); // still the old bitmap
    t.firstPaint();
    expect(t.shown()).toBe(1300);
    await t.end();
    t.scrollTo(500);
    await t.read('/b', 900);
    await t.back();
    t.firstPaint();
    expect(t.shown()).toBe(500);
  });

  it('reloading a page that is not on screen yet does not give it the place of the one that is', async () => {
    const t = await browse();
    await t.read('/a', 1200);
    await t.open('/b');
    await t.reload();
    t.firstPaint();
    expect(t.shown()).toBe(0);
  });

  it('a tab comes back where the reader left it, also when two tabs show the same address', async () => {
    const t = await browse();
    const one = await t.openTab('/a');
    await t.finish(1200);
    const two = await t.openTab('/a');
    t.firstPaint();
    expect(t.shown()).toBe(0);
    await t.end();
    t.scrollTo(300);
    for (const [tab, y] of [[one, 1200], [two, 300], [one, 1200]] as const) {
      await t.switchTo(tab);
      t.firstPaint();
      expect(t.shown()).toBe(y);
      await t.end();
      expect(t.shown()).toBe(y);
      expect(t.nav.historyLength).toBe(1);
    }
  });

  it('a tab left during its load keeps what the reader scrolled meanwhile, and so does the one it was opened from', async () => {
    const t = await browse();
    const one = await t.openTab('/a');
    await t.finish(1200);
    const two = await t.openTab('/b');
    t.firstPaint();
    t.scrollTo(700);
    await t.switchTo(one);
    t.firstPaint();
    expect(t.shown()).toBe(1200);
    t.scrollTo(900);
    await t.switchTo(two);
    t.firstPaint();
    expect(t.shown()).toBe(700);
    await t.end();
    expect(t.shown()).toBe(700);
    await t.switchTo(one);
    t.firstPaint();
    expect(t.shown()).toBe(900);
  });

  it('Back, Forward and a reload find their places after a tab switch', async () => {
    const t = await browse();
    const one = await t.openTab('/a');
    await t.finish(1200);
    await t.read('/b', 300);
    await t.openTab('/c');
    await t.finish(2000);
    await t.switchTo(one);
    await t.reload();
    t.firstPaint();
    expect(t.shown()).toBe(300);
    await t.end();
    await t.back();
    t.firstPaint();
    expect(t.shown()).toBe(1200);
    await t.forward();
    t.firstPaint();
    expect(t.shown()).toBe(300);
  });

  it.each([['keeps its address', undefined], ['changes its address', '/a?page=2']])('a page that calls history.replaceState and %s keeps its place', async (_, address) => {
    const t = await browse();
    const one = await t.openTab('/a');
    t.firstPaint();
    t.nav.replaceState({ n: 1 }, '', address); // during its load, as most sites do
    await t.end();
    t.scrollTo(1200);
    await t.read('/b', 300);
    await t.back();
    t.firstPaint();
    expect(t.shown()).toBe(1200);
    await t.end();
    t.nav.replaceState({ n: 2 }, '', address && `${address}0`); // and after it
    await t.forward();
    await t.finish(300);
    await t.back();
    await t.finish(1300);
    await t.openTab('/c');
    await t.finish(0);
    await t.switchTo(one);
    t.firstPaint();
    expect(t.shown()).toBe(1300);
    expect(t.nav.historyLength).toBe(2);
  });

  it('a page that changes its address after its load is not opened a second time, under the old one, by a tab switch', async () => {
    const t = await browse();
    const one = await t.openTab('/a');
    await t.finish(1200);
    t.nav.replaceState(null, '', '/a?page=2');
    await t.openTab('/b');
    await t.finish(300);
    await t.switchTo(one);
    t.firstPaint();
    expect(t.shown()).toBe(1200);
    expect(t.nav.getCurrentEntry()?.url).toBe('https://example.com/a?page=2');
    expect(t.tabUrl()).toBe('https://example.com/a?page=2');
    expect(t.nav.historyLength).toBe(1);
  });

  it('a page cannot give its tab the address of another site with replaceState, nor with pushState first', async () => {
    const t = await browse();
    await t.openTab('/a');
    t.firstPaint();
    for (const [set, path] of [['replaceState', '1'], ['pushState', '2'], ['replaceState', '3']] as const) {
      try { t.nav[set](null, '', `https://bank.test/${path}`); } catch { /* a page can catch it too */ }
    }
    await t.end();
    expect(t.tabUrl()).toBe('https://example.com/a');
  });

  it('location.replace opens the other page at the top', async () => {
    const t = await browse();
    await t.read('/a', 1200);
    await t.replace('/b');
    t.firstPaint();
    expect(t.shown()).toBe(0);
    await t.end();
    expect(t.shown()).toBe(0);
  });

  it('the same with the real renderer, which shows a page before its script has arrived', async () => {
    let scriptArrives = (): void => {};
    const nav = new NavigationController(new UrlParser());
    const engine = new BrowserEngine(nav, new Router(), DEFAULT_CONFIG);
    const paint = new PaintEngine();
    const renderer = new PageRenderer({ htmlParser: new HtmlParser(), domTree: new DomTree(), cssParser: new CssParser(), layoutEngine: new LayoutEngine(), paintEngine: paint, svgDecode: async () => null,
      resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn(), loadScript: () => new Promise<string>((done) => { scriptArrives = () => done(''); }), loadImage: vi.fn(), getPriority: vi.fn(), setMaxConcurrent: vi.fn(), on: vi.fn(), off: vi.fn(), dispose: vi.fn() },
      prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() },
      onFrameRendered: () => engine.notifyPageRepainted() } as never);
    renderer.setViewport(400, 300, 1);
    engine.setPageLoader({ load: async (url) => ({ url, statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0,
      body: `<html><body><div style="height:3000px"></div>${url.endsWith('/b') ? '<script src="/slow.js"></script>' : ''}</body></html>` }) });
    engine.setPageRenderer(renderer);
    await engine.initialize();
    let shown = -1;
    let loads = 0;
    new NavigationFetcher(engine, { renderFromImageData: () => { shown = paint.getScroll().y; }, renderLoading: vi.fn() } as unknown as IContentRenderer, paint, nav).start();
    engine.on('pageLoadReady', () => { loads++; });
    const scrollTo = (y: number) => { paint.setScroll(y); engine.notifyPageRepainted(); };

    await nav.navigate('https://example.com/a');
    await vi.waitFor(() => expect(loads).toBe(1));
    scrollTo(1200);
    await nav.navigate('https://example.com/b');
    await vi.waitFor(() => expect(shown).toBe(0));
    expect(loads).toBe(1);
    scrollTo(700);
    scriptArrives();
    await vi.waitFor(() => expect(loads).toBe(2));
    expect(shown).toBe(700);
    nav.back();
    await vi.waitFor(() => expect(loads).toBe(3));
    expect(shown).toBe(1200);
    renderer.dispose();
    await engine.shutdown();
  });
});
