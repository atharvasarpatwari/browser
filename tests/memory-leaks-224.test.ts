/**
 * GPU memory: the full-page bitmap of a tall page is drawn by the software rasteriser, and a replaced
 * GpuRasterizer is disposed. On the OnePlus Pad a tall GpuRasterizer held ~800 MB of GL memory per page
 * and replaced ones were never freed. See doc/2026-11-22-nova-android-memory-leaks-gpu-and-page-scripts.md.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { Rasterizer } from '../src/browser/rendering/rasterizer';
import { GpuRasterizer } from '../src/browser/rendering/gpu/gpu-rasterizer';

afterEach(() => vi.restoreAllMocks());

describe('paint engine GPU memory', () => {
  it('a page taller than the viewport is rasterised in software even with hardware acceleration on', () => {
    const engine = new PaintEngine({ width: 100, height: 50, hardwareAcceleration: true });
    (engine as unknown as { documentHeight: number }).documentHeight = 400;
    const frame = engine.rasterize();
    const tall = (engine as unknown as { tall: { rasterizer: unknown; height: number } }).tall;
    expect(frame.height).toBe(50);
    expect(tall.height).toBe(400);
    expect(tall.rasterizer).toBeInstanceOf(Rasterizer);
    expect(tall.rasterizer).not.toBeInstanceOf(GpuRasterizer);
  });

  it('sync rasterize() does no GPU work (its result was thrown away)', () => {
    const r = new GpuRasterizer({ width: 20, height: 10 });
    const createCommandEncoder = vi.fn(() => { throw new Error('GPU used'); });
    Object.assign(r as object, { useGpu: true, device: { createCommandEncoder }, computeOps: {}, doubleBuffer: { getCurrentBuffer: () => ({}) } });
    const frame = r.rasterize([]);
    expect(createCommandEncoder).not.toHaveBeenCalled();
    expect(frame.width).toBe(20);
    expect(r.isGpuActive()).toBe(true);
  });

  it('resize and config changes dispose the GpuRasterizer they replace', () => {
    const dispose = vi.spyOn(GpuRasterizer.prototype, 'dispose');
    const engine = new PaintEngine({ width: 100, height: 50, hardwareAcceleration: true });
    engine.rasterize(); // it is made when first used
    engine.resize(200, 100);
    expect(dispose).toHaveBeenCalledTimes(1);
    engine.rasterize();
    engine.updateConfig({ width: 300 });
    expect(dispose).toHaveBeenCalledTimes(2);
  });
});

describe('a replaced page lets its scripts go', () => {
  it('the DomTree keeps one mutation listener per page script world, not one per page ever shown', async () => {
    const { DomTree } = await import('../src/browser/rendering/dom-tree');
    const { HtmlParser } = await import('../src/browser/rendering/html-parser');
    const { CssParser } = await import('../src/browser/rendering/css-parser');
    const { LayoutEngine } = await import('../src/browser/rendering/layout-engine');
    const { PageRenderer } = await import('../src/browser/engine/page-renderer');
    const domTree = new DomTree();
    const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: new LayoutEngine(), paintEngine: new PaintEngine(), svgDecode: async () => null,
      resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''), loadImage: vi.fn(async () => ({ bodyBinary: null, error: 'x' })) },
      prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
    r.setViewport(400, 300, 1);
    const listeners = () => (domTree as unknown as { changeListeners: Set<unknown> }).changeListeners.size;
    const body = '<html><body><p id="p">x</p><script>var big = new Array(1000).fill(1); document.getElementById("p").textContent = "y";</script></body></html>';
    const counts: number[] = [];
    for (let i = 0; i < 4; i++) {
      await r.render({ url: 'https://example.com/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0, body } as never, new AbortController().signal);
      counts.push(listeners());
    }
    expect(new Set(counts).size).toBe(1);
    r.dispose();
    expect(listeners()).toBe(0);
  });
});

describe('shared built-in prototypes and the navigation controller', () => {
  const makePage = async (controller?: unknown) => {
    const { runJS, createGlobalEnv } = await import('../src/browser/js/index');
    const { EventLoop } = await import('../src/browser/js/event-loop');
    const { DomTree } = await import('../src/browser/rendering/dom-tree');
    const { HtmlParser } = await import('../src/browser/rendering/html-parser');
    const domTree = new DomTree();
    const doc = domTree.buildFromHtml((new HtmlParser().parse('<html><body></body></html>') as unknown as { document: never }).document);
    const env = createGlobalEnv(doc as never, domTree as never, new EventLoop(), controller as never);
    const run = (src: string) => {
      const r = runJS(src, { document: doc, domTree, globalEnv: env } as never);
      if (r.error) throw new Error(r.error.message);
      return String((r.value as { value?: unknown })?.value ?? r.value);
    };
    return { env, run };
  };

  it("a page's polyfills on Array/Object/Element prototypes go with the page, and the next page does not see them", async () => {
    const a = await makePage();
    a.run('Array.prototype.novaLeak = function () { return 1; }; Object.prototype.novaLeak2 = 2; HTMLElement.prototype.novaLeak3 = 3; Array.prototype.push = null;');
    expect(a.run('typeof [].novaLeak + typeof ({}).novaLeak2')).toBe('functionnumber');
    a.env.dispose!();
    const b = await makePage();
    expect(b.run('typeof [].novaLeak + "," + typeof ({}).novaLeak2 + "," + typeof HTMLElement.prototype.novaLeak3 + "," + typeof Array.prototype.push')).toBe('undefined,undefined,undefined,function');
    expect(b.run('var x = [1]; x.push(2); x.length')).toBe('2');
  });

  it('the page stops listening to the tab\'s navigation controller when disposed', async () => {
    const handlers = new Map<string, Set<unknown>>();
    const controller = {
      on: (t: string, h: unknown) => { if (!handlers.has(t)) handlers.set(t, new Set()); handlers.get(t)!.add(h); },
      off: (t: string, h: unknown) => { handlers.get(t)?.delete(h); },
      getCurrentEntry: () => null, pushState: vi.fn(), replaceState: vi.fn(), back: vi.fn(), forward: vi.fn(), go: vi.fn(), navigate: vi.fn(), reload: vi.fn(),
      getEntries: () => [], getCurrentIndex: () => 0, canGoBack: () => false, canGoForward: () => false,
    };
    const count = () => [...handlers.values()].reduce((n, s) => n + s.size, 0);
    const page = await makePage(controller);
    expect(count()).toBeGreaterThan(0);
    page.env.dispose!();
    expect(count()).toBe(0);
  });
});

describe('the DevTools console sink', () => {
  it('receives text, not the page\'s objects', async () => {
    const { runJS, setPageConsoleSink } = await import('../src/browser/js/index');
    const { DomTree } = await import('../src/browser/rendering/dom-tree');
    const { HtmlParser } = await import('../src/browser/rendering/html-parser');
    const got: unknown[][] = [];
    setPageConsoleSink((_l, args) => got.push(args));
    try {
      const domTree = new DomTree();
      const doc = domTree.buildFromHtml((new HtmlParser().parse('<html><body></body></html>') as unknown as { document: never }).document);
      runJS('console.log("n", 1, { a: 1 }, document.body); console.error(new TypeError("bad"));', { document: doc, domTree } as never);
    } finally { setPageConsoleSink(null); }
    expect(got[0]!.slice(0, 2)).toEqual(['n', 1]);
    expect(got.flat().every((a) => a === null || typeof a !== 'object')).toBe(true);
    expect(String(got[1]![0])).toContain('bad');
  });
});

describe('more page state that outlived the page', () => {
  const page = async () => {
    const { runJS, createGlobalEnv } = await import('../src/browser/js/index');
    const { EventLoop } = await import('../src/browser/js/event-loop');
    const { DomTree } = await import('../src/browser/rendering/dom-tree');
    const { HtmlParser } = await import('../src/browser/rendering/html-parser');
    const domTree = new DomTree();
    const doc = domTree.buildFromHtml((new HtmlParser().parse('<html><body></body></html>') as unknown as { document: never }).document);
    const env = createGlobalEnv(doc as never, domTree as never, new EventLoop());
    const run = (src: string) => { const r = runJS(src, { document: doc, domTree, globalEnv: env } as never); if (r.error) throw new Error(r.error.message); return String((r.value as { value?: unknown })?.value ?? r.value); };
    return { env, run };
  };

  it("a replaced page's BroadcastChannel is closed: it no longer gets messages", async () => {
    const a = await page();
    a.run('var got = 0; var ch = new BroadcastChannel("nova-leak-test"); ch.onmessage = function () { got++; };');
    const b = await page();
    b.run('var out = new BroadcastChannel("nova-leak-test"); out.postMessage(1);');
    expect(a.run('got')).toBe('1');
    a.env.dispose();
    b.run('out.postMessage(2);');
    expect(a.run('got')).toBe('1');
    b.env.dispose();
  });

  it('console.assert reaches the DevTools console (it went into a list nothing read)', async () => {
    const { setPageConsoleSink } = await import('../src/browser/js/index');
    const got: unknown[][] = [];
    setPageConsoleSink((l, args) => got.push([l, ...args]));
    try {
      const p = await page();
      p.run('console.assert(1 === 2, "math broke"); console.assert(true, "fine");');
      p.env.dispose();
    } finally { setPageConsoleSink(null); }
    expect(got).toEqual([['error', 'Assertion failed:', 'math broke']]);
  });
});
