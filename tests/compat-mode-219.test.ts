/**
 * Compatibility mode on Windows (phase 2): the Android app's rules (electron/compat-sites.cjs) and the window-side
 * controller that opens, places, hides and closes the Chromium view.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { CompatController, isBotChallenge } from '../src/ui/components/compat-controller';
import type { CompatBridge, CompatState } from '../src/ui/components/compat-controller';

const sites = createRequire(import.meta.url)('../electron/compat-sites.cjs') as {
  needsCompat(url: string, on?: string[], off?: string[]): boolean;
  staysInCompat(url: string, isRedirect: boolean, on?: string[], off?: string[]): boolean;
  classify(url: string): 'ad' | 'tracker' | null;
};

describe('compat-sites.cjs (Android CompatSites / AdHosts)', () => {
  it('opens the default sites, Google results and switched-on sites; not switched-off ones', () => {
    expect(sites.needsCompat('https://mail.google.com/mail/u/0/')).toBe(true);
    expect(sites.needsCompat('https://www.youtube.com/watch?v=x')).toBe(true);
    expect(sites.needsCompat('https://m.reddit.com/r/all')).toBe(true);
    expect(sites.needsCompat('https://www.google.co.in/search?q=x')).toBe(true);
    expect(sites.needsCompat('https://www.google.com/')).toBe(false); // the home page stays in Nova
    expect(sites.needsCompat('https://en.wikipedia.org/wiki/Quasar')).toBe(false);
    expect(sites.needsCompat('https://notyoutube.com/')).toBe(false);
    expect(sites.needsCompat('https://example.com/', ['example.com'])).toBe(true);
    expect(sites.needsCompat('https://www.youtube.com/', [], ['youtube.com'])).toBe(false);
    expect(sites.needsCompat('nova://settings')).toBe(false);
  });

  it('keeps Google sign-in hops and redirects in the view; other links go back to Nova', () => {
    expect(sites.staysInCompat('https://accounts.youtube.com/x', false)).toBe(true);
    expect(sites.staysInCompat('https://ssl.gstatic.com/x', false)).toBe(true);
    expect(sites.staysInCompat('https://anything.example/', true)).toBe(true);
    expect(sites.staysInCompat('https://en.wikipedia.org/wiki/X', false)).toBe(false);
  });

  it('classifies ad and tracker requests like Android', () => {
    expect(sites.classify('https://pagead2.googlesyndication.com/pagead/js')).toBe('ad');
    expect(sites.classify('https://www.youtube.com/pagead/ads?x')).toBe('ad');
    expect(sites.classify('https://site.example/static/ads.js')).toBe('ad');
    expect(sites.classify('https://www.google-analytics.com/g/collect')).toBe('tracker');
    expect(sites.classify('https://www.facebook.com/tr?id=1')).toBe('tracker');
    expect(sites.classify('https://www.youtube.com/watch?v=x')).toBeNull();
  });
});

describe('isBotChallenge', () => {
  it('spots Cloudflare challenge responses by their cf-mitigated header, in any case', () => {
    expect(isBotChallenge(new Map([['Cf-Mitigated', 'challenge']]))).toBe(true);
    expect(isBotChallenge(new Map([['cf-mitigated', 'Challenge']]))).toBe(true);
    expect(isBotChallenge(new Map([['server', 'cloudflare'], ['cf-ray', 'x']]))).toBe(false);
    expect(isBotChallenge(new Map())).toBe(false);
  });

  it("spots DataDome's block/captcha response (NYTimes) by x-dd-b, not by its everyday headers", () => {
    expect(isBotChallenge(new Map([['server', 'DataDome'], ['x-datadome', 'protected'], ['X-DD-B', '2']]))).toBe(true);
    expect(isBotChallenge(new Map([['x-datadome', 'protected'], ['x-datadome-cid', 'abc']]))).toBe(false);
  });
});

describe('CompatController', () => {
  let bridge: { [K in keyof CompatBridge]: ReturnType<typeof vi.fn> };
  let state: ((s: CompatState) => void) | null;
  let leave: ((url: string) => void) | null;
  let activeTab: string;
  let incognito: boolean;
  let area: HTMLElement;
  const calls = { stop: vi.fn(), back: vi.fn(), navigate: vi.fn(), state: vi.fn() };
  let compat: CompatController;

  beforeEach(() => {
    state = null; leave = null; activeTab = 't1'; incognito = false;
    for (const f of Object.values(calls)) f.mockReset();
    bridge = {
      needs: vi.fn(async (url: string) => /youtube\.com/.test(url)),
      open: vi.fn(async () => true), show: vi.fn(async () => true), hide: vi.fn(async () => true),
      setBounds: vi.fn(async () => true), close: vi.fn(async () => true),
      go: vi.fn(async () => true), toggle: vi.fn(async () => true), setBlocking: vi.fn(async () => true),
      onState: vi.fn((h: (s: CompatState) => void) => { state = h; return () => { state = null; }; }),
      onLeave: vi.fn((h: (u: string) => void) => { leave = h; return () => { leave = null; }; }),
    };
    area = document.createElement('div');
    document.body.appendChild(area);
    area.getBoundingClientRect = () => ({ left: 0, top: 100, width: 800, height: 500, right: 800, bottom: 600, x: 0, y: 100, toJSON: () => ({}) });
    compat = new CompatController({
      bridge: bridge as unknown as CompatBridge,
      area: () => area,
      activeTabId: () => activeTab,
      isIncognito: () => incognito,
      stopEngine: calls.stop,
      engineBack: calls.back,
      navigateEngine: calls.navigate,
      onState: calls.state,
    });
  });
  afterEach(() => { compat.dispose(); area.remove(); });

  it('a compatibility site stops the engine and opens the view over the page area; an ordinary site closes it', async () => {
    await compat.onNavigationStarted('https://www.youtube.com/');
    expect(calls.stop).toHaveBeenCalledTimes(1);
    expect(bridge.open).toHaveBeenCalledWith('https://www.youtube.com/', { x: 0, y: 100, width: 800, height: 500 });
    expect(compat.active).toBe(true);
    await compat.onNavigationStarted('https://en.wikipedia.org/');
    expect(bridge.close).toHaveBeenCalled();
    expect(compat.active).toBe(false);
  });

  it('never opens in incognito, or for built-in pages', async () => {
    incognito = true;
    await compat.onNavigationStarted('https://www.youtube.com/');
    incognito = false;
    await compat.onNavigationStarted('nova://settings');
    expect(bridge.open).not.toHaveBeenCalled();
    expect(bridge.needs).not.toHaveBeenCalled();
  });

  it('belongs to its tab: hidden on another tab, shown again on its own, closed with it', async () => {
    await compat.onNavigationStarted('https://www.youtube.com/');
    activeTab = 't2';
    await compat.onTabsChanged(['t1', 't2']);
    expect(bridge.hide).toHaveBeenCalledTimes(1);
    expect(compat.active).toBe(false);
    activeTab = 't1';
    await compat.onTabsChanged(['t1', 't2']);
    expect(bridge.show).toHaveBeenCalledTimes(1);
    await compat.onTabsChanged(['t2']);
    expect(bridge.close).toHaveBeenCalledTimes(1);
  });

  it('Back goes back in the page, then out of it to the engine page below', async () => {
    await compat.onNavigationStarted('https://www.youtube.com/');
    await compat.back();
    expect(bridge.go).toHaveBeenCalledWith('back');
    expect(calls.back).not.toHaveBeenCalled();
    bridge.go.mockResolvedValueOnce(false);
    await compat.back();
    expect(bridge.close).toHaveBeenCalled();
    expect(calls.back).toHaveBeenCalledTimes(1);
  });

  it('page state goes to the tab it belongs to; a link to an ordinary site goes back to the engine', async () => {
    await compat.onNavigationStarted('https://www.youtube.com/');
    const s: CompatState = { url: 'https://www.youtube.com/watch?v=1', title: 'Video', loading: false, canGoBack: true, canGoForward: false, blocked: { ads: 2, trackers: 1 } };
    state!(s);
    expect(calls.state).toHaveBeenCalledWith('t1', s);
    leave!('https://en.wikipedia.org/wiki/X');
    expect(bridge.close).toHaveBeenCalled();
    expect(calls.navigate).toHaveBeenCalledWith('https://en.wikipedia.org/wiki/X');
  });

  it('the menu switch moves a site in and out of compatibility mode', async () => {
    expect(await compat.toggle('https://example.com/')).toBe(true);
    expect(bridge.open).toHaveBeenCalledWith('https://example.com/', expect.any(Object));
    bridge.toggle.mockResolvedValueOnce(false);
    expect(await compat.toggle('https://example.com/')).toBe(false);
    expect(calls.navigate).toHaveBeenCalledWith('https://example.com/');
  });

  it('steps aside while a menu of the window is open', async () => {
    // happy-dom (20.10) holds a MutationObserver's per-node listener only through a WeakRef: a GC between the menu
    // opening and closing dropped the removal, so `show` was never called. A strong ref while the observer is made
    // keeps it alive (Chromium's observer has no such gap). Run with NODE_OPTIONS=--expose-gc to force that GC.
    vi.stubGlobal('WeakRef', class<T> { constructor(private readonly v: T) {} deref(): T { return this.v; } });
    try { await compat.onNavigationStarted('https://www.youtube.com/'); } finally { vi.unstubAllGlobals(); }
    const menu = document.createElement('div');
    menu.className = 'nova-context-menu';
    menu.getClientRects = () => [{}] as unknown as DOMRectList;
    document.body.appendChild(menu);
    await vi.waitFor(() => expect(bridge.hide).toHaveBeenCalledTimes(1));
    (globalThis as { gc?: () => void }).gc?.();
    menu.remove();
    await vi.waitFor(() => expect(bridge.show).toHaveBeenCalledTimes(1));
  });
});
