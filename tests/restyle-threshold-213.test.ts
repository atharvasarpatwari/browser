/**
 * 2.13 follow-up: above 5% dirty, the incremental restyle cost 1-3 s per frame on a CNN-sized page
 * (measured), against ~0.4 s for the full pass. A frame with 10% of elements dirty must take the full pass.
 */
import { describe, expect, it, vi } from 'vitest';
import { DomTree } from '../src/browser/rendering/dom-tree';
import type { DomNode, DomElement } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';

const all = (n: DomNode, out: DomNode[] = []): DomNode[] => { out.push(n); for (const c of n.children) all(c, out); return out; };

async function page(count: number) {
  const domTree = new DomTree();
  const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: new LayoutEngine(), paintEngine: new PaintEngine(), svgDecode: async () => null,
    resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''), loadImage: vi.fn().mockResolvedValue({ bodyBinary: null, error: 'x' }) },
    prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
  r.setViewport(800, 1200, 1);
  const body = Array.from({ length: count }, (_, i) => `<div class="c"><p>item ${i}</p></div>`).join('');
  await r.render({ url: 'http://t.local/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0, body: `<html><body>${body}</body></html>` } as never, new AbortController().signal);
  return { domTree, r };
}

describe('restyle threshold (2.13 follow-up)', () => {
  it('uses the full style pass when 10% of elements are dirty, not the incremental pass', async () => {
    const { domTree, r } = await page(200);
    const nodes = all(domTree.getDocument()! as unknown as DomNode).filter((n) => n.nodeType === 'element') as DomElement[];
    nodes.forEach((n, i) => { (n as any)._dirtyStyle = i % 10 === 0; });
    const rr = r as any;
    const full = vi.spyOn(rr, 'applyComputedStyles');
    const incr = vi.spyOn(rr, 'recalcStylesIncremental');
    rr.restyleDirtyElements();
    expect(full).toHaveBeenCalledTimes(1);
    expect(incr).not.toHaveBeenCalled();
    r.dispose();
  });

  it('uses the incremental pass when only a few elements are dirty', async () => {
    const { domTree, r } = await page(200);
    const nodes = all(domTree.getDocument()! as unknown as DomNode).filter((n) => n.nodeType === 'element') as DomElement[];
    nodes.forEach((n, i) => { (n as any)._dirtyStyle = i === nodes.length - 1; });
    const rr = r as any;
    const full = vi.spyOn(rr, 'applyComputedStyles');
    const incr = vi.spyOn(rr, 'recalcStylesIncremental');
    rr.restyleDirtyElements();
    expect(incr).toHaveBeenCalledTimes(1);
    expect(full).not.toHaveBeenCalled();
    r.dispose();
  });
});
