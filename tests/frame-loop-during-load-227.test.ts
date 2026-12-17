/**
 * While a page loads, the previous page's frame loop is stopped, and one incremental restyle builds one selector tree.
 * On the OnePlus Pad the left page's reflow frames restyled and rasterized CNN on every script change (scripts 26-36 s
 * after another page, 15 s as the first), and each dirty element rebuilt the whole document's selector tree.
 * See doc/2026-11-27-nova-frame-loop-during-load.md.
 */
import { describe, expect, it, vi } from 'vitest';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';

function makeRenderer(loadScript: (u: string) => Promise<string>): { domTree: DomTree; r: PageRenderer } {
  const domTree = new DomTree();
  const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: new LayoutEngine(), paintEngine: new PaintEngine(), svgDecode: async () => null,
    resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn(async () => ''), loadScript, loadImage: vi.fn(async () => ({ bodyBinary: null, error: 'x' })) },
    prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
  r.setViewport(800, 600, 1);
  return { domTree, r };
}
const page = (url: string, body: string) => ({ url, statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0, body }) as never;

describe('frame loop during a load', () => {
  it("stops the previous page's reflow controller before the next page's scripts are fetched", async () => {
    let disposedAtScriptFetch: number | null = null;
    let dispose: ReturnType<typeof vi.spyOn> | null = null;
    const { r } = makeRenderer(async () => { disposedAtScriptFetch ??= dispose?.mock.calls.length ?? -1; return 'document.body.setAttribute("data-ran", "1");'; });
    await r.render(page('https://a.test/', '<html><body><p>first</p></body></html>'), new AbortController().signal);
    const first = r.getReflowController()!;
    expect(first).not.toBeNull();
    dispose = vi.spyOn(first, 'dispose');
    await r.render(page('https://b.test/', '<html><body><p>second</p><script src="/s.js"></script></body></html>'), new AbortController().signal);
    expect(disposedAtScriptFetch).toBe(1);
    expect(r.getReflowController()).not.toBe(first);
    r.dispose();
  });

  it('one incremental restyle shares one selector tree across its dirty elements', async () => {
    const { domTree, r } = makeRenderer(async () => '');
    await r.render(page('https://a.test/', '<html><head><style>.on { color: rgb(1, 2, 3) }</style></head><body><ul>' + Array.from({ length: 50 }, (_, i) => `<li id="i${i}">${i}</li>`).join('') + '</ul></body></html>'), new AbortController().signal);
    const built = vi.spyOn(r as never as { buildSingleStyleable: (el: unknown, nodes?: unknown) => { parent: unknown } }, 'buildSingleStyleable');
    for (const id of ['i3', 'i30']) domTree.setAttribute(domTree.getElementById(id)!, 'class', 'on');
    (r as never as { recalcStylesIncremental: () => void }).recalcStylesIncremental();
    const parents = new Set(built.mock.results.map((x) => (x.value as { parent: unknown }).parent));
    expect(built.mock.results.length).toBeGreaterThan(1);
    expect(parents.size).toBe(1); // every <li> under the same <ul> wrapper
    r.dispose();
  });
});
