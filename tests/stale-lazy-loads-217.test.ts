/**
 * 2.17: a page's lazy image loader kept running after the next navigation committed, so the left page's images
 * queued ahead of the new page's document fetch (BBC then GitHub: GitHub never loaded on the Pad).
 * stopPageScripts() (called on commit) must dispose that loader.
 */
import { expect, it, vi } from 'vitest';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';
import { LazyLoader } from '../src/browser/rendering/lazy-loader';
import { BrowserEngine } from '../src/browser/engine/browser-engine';
import { DEFAULT_CONFIG } from '../src/app/app-shell';
import { NavigationController } from '../src/browser/navigation/navigation-controller';
import { Router } from '../src/browser/navigation/router';
import { UrlParser } from '../src/browser/navigation/url-parser';
import { NavigationFetcher } from '../src/ui/components/navigation-fetcher';

it('stopping the page disposes its lazy loader, so a left page loads no more images', async () => {
  const dispose = vi.spyOn(LazyLoader.prototype, 'dispose');
  const domTree = new DomTree();
  const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: new LayoutEngine(), paintEngine: new PaintEngine(), svgDecode: async () => null,
    resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''), loadImage: vi.fn(), getPriority: vi.fn(), setMaxConcurrent: vi.fn(), on: vi.fn(), off: vi.fn(), dispose: vi.fn() },
    prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() },
    userStylesheet: () => '' } as never);
  r.setViewport(400, 600, 1);
  const imgs = Array.from({ length: 5 }, (_, i) => `<img src="/p${i}.png" width="10" height="10">`).join('');
  await r.render({ url: 'http://t.local/a', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0,
    body: `<html><body>${imgs}</body></html>` } as never, new AbortController().signal);
  expect((r as unknown as { lazyLoader: unknown }).lazyLoader).not.toBeNull();
  dispose.mockClear();
  r.stopPageScripts();
  expect(dispose).toHaveBeenCalled();
  expect((r as unknown as { lazyLoader: unknown }).lazyLoader).toBeNull();
  r.dispose();
  dispose.mockRestore();
});

it('a lazy picture further down loads when the reader gets there: by scrolling, or by going back to that place', async () => {
  const nav = new NavigationController(new UrlParser());
  const engine = new BrowserEngine(nav, new Router(), DEFAULT_CONFIG);
  const paint = new PaintEngine();
  let far = 0; // how often the picture was asked for
  let opened = 0;
  const loadImage = async (url: string) => {
    if (url.endsWith('/far.png')) far++;
    else await new Promise((res) => setTimeout(res, 100));
    return { bodyBinary: null, error: 'not found' };
  };
  const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree: new DomTree(), cssParser: new CssParser(), layoutEngine: new LayoutEngine(), paintEngine: paint, svgDecode: async () => null,
    resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn(), loadScript: vi.fn(), loadImage, getPriority: vi.fn(), setMaxConcurrent: vi.fn(), on: vi.fn(), off: vi.fn(), dispose: vi.fn() },
    prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() },
    onFrameRendered: () => engine.notifyPageRepainted() } as never);
  r.setViewport(400, 600, 1);
  engine.setPageLoader({ load: async (url) => ({ url, statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0,
    // Tall only once its script has run, and then it waits for a CSS picture: going back shows it at its old place when it is ready, with no redraw after that.
    body: `<html><body><div id="d" style="background:url(/slow${++opened}.png)"></div>${url.endsWith('/a') ? '<img src="/far.png" loading="lazy" style="display:block;width:30px">' : ''}<script>document.getElementById('d').style.height = '5000px';</script></body></html>` }) });
  engine.setPageRenderer(r);
  await engine.initialize();
  let loads = 0;
  new NavigationFetcher(engine, { renderFromImageData: vi.fn(), renderLoading: vi.fn() } as never, paint, nav).start();
  engine.on('pageLoadReady', () => { loads++; });

  await nav.navigate('https://t.example/a');
  await vi.waitFor(() => expect(loads).toBe(1), 9000);
  await new Promise((res) => setTimeout(res, 100));
  expect(far).toBe(0);
  paint.setScroll(4300); engine.notifyPageRepainted(); // what every scroll in the app ends in
  expect(far).toBe(1);

  await nav.navigate('https://t.example/b');
  await vi.waitFor(() => expect(loads).toBe(2), 9000);
  nav.back();
  await vi.waitFor(() => expect(loads).toBe(3), 9000);
  expect(paint.getScroll().y).toBe(4300);
  expect(far).toBe(2);
  r.dispose();
  await engine.shutdown();
});
