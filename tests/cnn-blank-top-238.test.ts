/**
 * CNN's home page on the tablet: the top ~400 px were blank. Two layout causes, reproduced from CNN's own CSS:
 * `height: fit-content` on the sticky header resolved to 0 (min-height 40px), so the page started under it, and
 * a column flex item's `height: 100%` resolved against the width (the lead video was a 442 px square).
 * The third cause, the blocked ad's reserved box, is in ad-blocking-network-192. See doc/2026-12-20-nova-cnn-blank-top.md.
 */
import { describe, expect, it, vi } from 'vitest';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';

async function render(html: string) {
  const domTree = new DomTree(); const layout = new LayoutEngine(); const paint = new PaintEngine();
  const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: layout, paintEngine: paint, svgDecode: async () => null,
    resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''), loadImage: vi.fn().mockRejectedValue(new Error('none')), getPriority: vi.fn(), setMaxConcurrent: vi.fn(), on: vi.fn(), off: vi.fn(), dispose: vi.fn() },
    prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
  r.setViewport(1400, 900, 1);
  await r.render({ url: 'http://t.local/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0,
    body: `<html><body style="margin:0">${html}</body></html>` } as never, new AbortController().signal);
  const box = (id: string) => { const b = layout.getLayoutBox(domTree.getElementById(id)!.domId)!; return { y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) }; };
  const style = (id: string, p: string) => domTree.getElementById(id)!.computedStyle?.get(p);
  return { box, style, dispose: () => r.dispose() };
}

describe('CNN blank top', () => {
  it('a fit-content height is the content height (CNN sticky header)', async () => {
    const p = await render('<style>.outer{position:sticky;top:0;height:auto}.inner{height:fit-content;min-height:40px;position:sticky;top:0}</style>'
      + '<header id="h" class="outer"><div id="i" class="inner"><div style="min-height:276px"></div><nav style="height:42px"></nav></div></header><main id="m">story</main>');
    expect(p.box('i').height).toBe(318);
    expect(p.box('h').height).toBe(318);
    expect(p.box('m').y).toBe(318);
    p.dispose();
  });

  it('min-content / max-content heights are auto, max-height max-content is none', async () => {
    const p = await render('<div id="a" style="height:max-content"><div style="height:50px"></div></div>'
      + '<div id="b" style="height:-webkit-fit-content;max-height:min-content"><div style="height:30px"></div></div>');
    expect(p.box('a').height).toBe(50);
    expect(p.box('b').height).toBe(30);
    expect(p.style('a', 'height')).toBe('auto');
    expect(p.style('b', 'max-height')).toBe('none');
    p.dispose();
  });

  it('a percentage height in an auto-height column is auto, not the width (CNN lead video)', async () => {
    const p = await render('<div style="width:442px;display:flex;flex-direction:column"><div id="v" style="width:100%;height:100%"><div style="height:60px"></div></div></div>');
    expect(p.box('v').height).toBe(60);
    p.dispose();
  });

  it('a percentage height in a definite-height column still resolves against it', async () => {
    const p = await render('<div style="width:442px;height:200px;display:flex;flex-direction:column"><div id="v" style="height:50%;flex-shrink:0"></div></div>');
    expect(p.box('v').height).toBe(100);
    p.dispose();
  });

  it("a percentage flex-basis in a column is a share of its height, or the content's height when that is auto (the Guardian's cards)", async () => {
    const card = '<div style="height:60px"></div>';
    const p = await render(`<div style="width:442px;display:flex;flex-direction:column"><div id="a" style="flex-basis:100%">${card}</div><div id="b" style="flex:1 1 50%">${card}</div></div>`
      + `<div style="width:442px;height:300px;display:flex;flex-direction:column"><div id="c" style="flex:0 0 50%">${card}</div></div>`);
    expect(p.box('a').height).toBe(60);
    expect(p.box('b')).toMatchObject({ y: 60, height: 60 });
    expect(p.box('c')).toMatchObject({ y: 120, height: 150 });
    p.dispose();
  });
});
