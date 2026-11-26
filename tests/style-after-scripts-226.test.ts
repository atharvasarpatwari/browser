/**
 * The style pass after scripts: a sheet a script adds restyles only what it matches, and a <style> in a shadow root is
 * not page CSS. On GitHub (Turbo's progress-bar sheet, a tool-tip's shadow `:host` sheet) the whole page was restyled
 * after every load: 7-9 s. See doc/2026-11-26-nova-style-after-scripts.md.
 */
import { describe, expect, it, vi } from 'vitest';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';

async function render(body: string): Promise<{ domTree: DomTree; r: PageRenderer; full: ReturnType<typeof vi.spyOn> }> {
  const domTree = new DomTree();
  const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: new LayoutEngine(), paintEngine: new PaintEngine(), svgDecode: async () => null,
    resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn(async () => ''), loadScript: vi.fn(async () => ''), loadImage: vi.fn(async () => ({ bodyBinary: null, error: 'x' })) },
    prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
  const full = vi.spyOn(r as never as { applyComputedStyles: () => void }, 'applyComputedStyles');
  r.setViewport(800, 600, 1);
  await r.render({ url: 'https://site.test/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0, body } as never, new AbortController().signal);
  return { domTree, r, full };
}

const color = (domTree: DomTree, id: string): string | undefined => domTree.getElementById(id)!.computedStyle?.get('color');

describe('style pass after scripts', () => {
  it('a <style> a script adds restyles the elements it matches, without a second full pass', async () => {
    const filler = Array.from({ length: 1500 }, (_, i) => `<div class="f${i % 7}"><span>row ${i}</span></div>`).join('');
    const { domTree, r, full } = await render(`<html><head><style>.f1 span { color: rgb(1, 2, 3) }</style></head><body>${filler}` +
      '<p id="x" class="bar">x</p><p id="y">y</p>' +
      '<script>var s = document.createElement("style"); s.textContent = ".bar { color: rgb(0, 0, 255) }"; document.head.appendChild(s);</script></body></html>');
    expect(color(domTree, 'x')).toBe('rgb(0, 0, 255)');
    expect(color(domTree, 'y')).not.toBe('rgb(0, 0, 255)');
    expect(full).toHaveBeenCalledTimes(1); // the first style pass only
    r.dispose();
  });

  it('CSS in a shadow root does not style the page', async () => {
    const { domTree, r } = await render('<html><head></head><body><div id="host"></div><p id="p">text</p>' +
      '<script>var root = document.getElementById("host").attachShadow({ mode: "open" }); var s = document.createElement("style");' +
      's.textContent = "p { color: rgb(255, 0, 0) }"; root.appendChild(s);</script></body></html>');
    expect(color(domTree, 'p')).not.toBe('rgb(255, 0, 0)');
    r.dispose();
  });
});
