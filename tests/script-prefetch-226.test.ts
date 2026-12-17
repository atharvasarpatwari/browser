/**
 * Scripts (and the files module scripts import) are requested as soon as the HTML is parsed, while stylesheets load,
 * and each is fetched once. On the OnePlus Pad GitHub's scripts were first requested 28.7 s into the load.
 * See doc/2026-11-26-nova-script-prefetch.md.
 */
import { describe, expect, it, vi } from 'vitest';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';

describe('script prefetch', () => {
  it('requests classic scripts, module scripts and their imports before the stylesheet arrives, once each', async () => {
    const files: Record<string, string> = {
      'https://site.test/a.js': 'document.getElementById("o").setAttribute("data-a", "1");',
      'https://site.test/m/main.js': 'import { v } from "./dep.js"; import k from "kit"; document.getElementById("o").setAttribute("data-m", v + k);',
      'https://site.test/m/dep.js': 'export const v = "dep";',
      'https://site.test/vendor/kit.js': 'export default "+kit";',
    };
    const events: string[] = [];
    let releaseCss!: () => void;
    const cssGate = new Promise<void>((r) => { releaseCss = r; });
    const loadScript = vi.fn(async (u: string) => { events.push('script ' + u.replace('https://site.test', '')); return files[u] ?? ''; });
    const loadStylesheet = vi.fn(async () => { await cssGate; events.push('css done'); return 'p{color:red}'; });
    const domTree = new DomTree();
    const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: new LayoutEngine(), paintEngine: new PaintEngine(), svgDecode: async () => null,
      resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet, loadScript, loadImage: vi.fn(async () => ({ bodyBinary: null, error: 'x' })) },
      prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
    r.setViewport(400, 300, 1);
    const done = r.render({ url: 'https://site.test/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0, body:
      '<html><head><link rel="stylesheet" href="/s.css"><script type="importmap">{"imports":{"kit":"/vendor/kit.js"}}</script></head><body><p id="o" data-a="" data-m=""></p>' +
      '<script src="/a.js"></script><script type="module" src="/m/main.js"></script></body></html>' } as never, new AbortController().signal);
    await new Promise((res) => setTimeout(res, 50)); // the stylesheet is still loading
    releaseCss();
    await done;
    await new Promise((res) => setTimeout(res, 100));
    const cssAt = events.indexOf('css done');
    for (const f of ['/a.js', '/m/main.js', '/m/dep.js', '/vendor/kit.js']) {
      expect(events.indexOf('script ' + f), f).toBeGreaterThanOrEqual(0);
      expect(events.indexOf('script ' + f), f + ' before the stylesheet').toBeLessThan(cssAt);
    }
    for (const u of Object.keys(files)) expect(loadScript.mock.calls.filter(([x]) => x === u), u).toHaveLength(1);
    const o = domTree.getElementById('o')!;
    expect([o.attributes.get('data-a'), o.attributes.get('data-m')]).toEqual(['1', 'dep+kit']);
    r.dispose();
  });
});
