/**
 * Attribute invalidation: a class change restyles only when a rule can see it, an inline style restyles its element
 * (children only when an inherited value changes), and grid stretch sizes don't stay in item styles.
 * On CNN a consent class on <html> and OneTrust's inline styles on <body> each restyled the whole page.
 * See doc/2026-11-27-nova-attribute-invalidation.md.
 */
import { describe, expect, it, vi } from 'vitest';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';
import type { DomElement } from '../src/browser/rendering/dom-tree';

async function render(head: string, body: string): Promise<{ domTree: DomTree; r: PageRenderer; recalc: () => void }> {
  const domTree = new DomTree();
  const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: new LayoutEngine(), paintEngine: new PaintEngine(), svgDecode: async () => null,
    resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn(async () => ''), loadScript: vi.fn(async () => ''), loadImage: vi.fn(async () => ({ bodyBinary: null, error: 'x' })) },
    prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
  r.setViewport(800, 600, 1);
  await r.render({ url: 'https://site.test/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0, body: `<html><head><style>${head}</style></head><body id="body">${body}</body></html>` } as never, new AbortController().signal);
  return { domTree, r, recalc: () => (r as never as { recalcStylesIncremental: () => void }).recalcStylesIncremental() };
}
const byId = (t: DomTree, id: string): DomElement => t.getElementById(id)!;
const dirtyCount = (t: DomTree): number => { let n = 0; const walk = (ns: readonly unknown[]) => { for (const x of ns as DomElement[]) if (x.nodeType === 'element') { if (x._dirtyStyle) n++; walk(x.children); } }; walk(t.getDocument()!.children); return n; };

describe('attribute invalidation', () => {
  it('a class no rule names marks nothing; a named one restyles the subtree', async () => {
    const { domTree, r, recalc } = await render('.dark p { color: rgb(0, 0, 255) }', '<div id="w"><p id="p">a</p><p>b</p></div>');
    const html = domTree.getDocument()!.htmlElement!;
    domTree.setAttribute(html, 'class', 'userconsent-cntry-us');
    expect(dirtyCount(domTree)).toBe(0);
    domTree.setAttribute(html, 'class', 'userconsent-cntry-us dark');
    expect(dirtyCount(domTree)).toBeGreaterThan(3);
    recalc();
    expect(byId(domTree, 'p').computedStyle?.get('color')).toBe('rgb(0, 0, 255)');
    r.dispose();
  });

  it('an inline style restyles its element; children follow only when an inherited value changes', async () => {
    const { domTree, r, recalc } = await render('p { margin: 0 }', '<div id="w"><p id="p">a</p></div>');
    const w = byId(domTree, 'w');
    domTree.setAttribute(w, 'style', 'overflow: hidden; height: 50px');
    expect(dirtyCount(domTree)).toBe(1);
    recalc();
    expect(w.computedStyle?.get('overflow')).toBe('hidden');
    expect(byId(domTree, 'p')._dirtyStyle).toBe(false);
    domTree.setAttribute(w, 'style', 'color: rgb(10, 20, 30)');
    recalc();
    expect(byId(domTree, 'p').computedStyle?.get('color')).toBe('rgb(10, 20, 30)');
    r.dispose();
  });

  it('a [style] or [class] test the element can match restyles its subtree', async () => {
    const { domTree, r, recalc } = await render('div[style] > p { color: rgb(0, 128, 0) } body[class*="x"] p { font-weight: 700 }', '<div id="w"><p id="p">a</p></div>');
    domTree.setAttribute(byId(domTree, 'w'), 'style', 'height: 40px');
    recalc();
    expect(byId(domTree, 'p').computedStyle?.get('color')).toBe('rgb(0, 128, 0)');
    domTree.setAttribute(byId(domTree, 'body'), 'class', 'xy');
    recalc();
    expect(byId(domTree, 'p').computedStyle?.get('font-weight')).toBe('700');
    r.dispose();
  });

  it('[class…] value tests and :not() arguments are checked against the old and new class; hex escapes are decoded', async () => {
    const { domTree, r, recalc } = await render(
      '[class*="dark"] p { color: rgb(1, 1, 1) } *:not([class^="home"]) > #w { font-weight: 700 } .\\31 0 p { font-style: italic }',
      '<div id="w"><p id="p">a</p></div>');
    const html = domTree.getDocument()!.htmlElement!;
    domTree.setAttribute(html, 'class', 'userconsent-us');
    expect(dirtyCount(domTree)).toBe(0); // no test changes result: nothing to restyle
    domTree.setAttribute(html, 'class', 'userconsent-us darkmode');
    recalc();
    expect(byId(domTree, 'p').computedStyle?.get('color')).toBe('rgb(1, 1, 1)');
    domTree.setAttribute(byId(domTree, 'body'), 'class', 'homepage');
    recalc();
    expect(byId(domTree, 'w').computedStyle?.get('font-weight')).not.toBe('700');
    domTree.setAttribute(html, 'class', '10');
    recalc();
    expect(byId(domTree, 'p').computedStyle?.get('font-style')).toBe('italic');
    r.dispose();
  });

  it("an empty flex item's zero main size doesn't stay in its computed style", async () => {
    const { domTree, r } = await render('', '<div style="display:flex;width:300px"><span id="i"></span><span>x</span></div>');
    expect(byId(domTree, 'i').computedStyle?.get('width') ?? 'auto').toBe('auto');
    r.dispose();
  });

  it("grid stretch sizes don't stay in an item's computed style", async () => {
    const { domTree, r } = await render('', '<div style="display:grid;grid-template-columns:100px 100px;width:200px"><div id="a"></div><div id="b"></div></div>');
    const a = byId(domTree, 'a').computedStyle;
    expect(a?.get('width') ?? 'auto').toBe('auto');
    expect(a?.get('height') ?? 'auto').toBe('auto');
    r.dispose();
  });
});
