/**
 * A replaced element measures as its intrinsic width in shrink-to-fit layout (DuckDuckGo's centred logo).
 * See doc/2026-11-22-nova-android-replaced-elements-shrink-to-fit.md.
 */
import { describe, expect, it, vi } from 'vitest';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';

async function boxes(html: string, ids: string[]) {
  const domTree = new DomTree();
  const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: new LayoutEngine(), paintEngine: new PaintEngine(), svgDecode: async () => null,
    resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''), loadImage: vi.fn().mockResolvedValue({ bodyBinary: null, error: 'offline' }) },
    prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
  r.setViewport(412, 800, 1);
  await r.render({ url: 'https://t.test/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0, body: html } as never, new AbortController().signal);
  const out = ids.map((id) => {
    const b = domTree.getElementById(id)?.layoutBox as unknown as { x: number; width: number; height: number } | undefined;
    return b ? { x: Math.round(b.x), w: Math.round(b.width), h: Math.round(b.height) } : null;
  });
  r.dispose();
  return out;
}

describe('replaced elements in shrink-to-fit layout', () => {
  it('an svg with an auto width, a CSS height and a viewBox, centred in a flex column (DuckDuckGo logo)', async () => {
    const [logo] = await boxes(`<html><body style="margin:0">
      <div style="display:flex;flex-direction:column;align-items:center">
        <svg id="logo" viewBox="0 0 184 148" style="width:auto;height:124px;margin:0 auto;display:block"><path d="M0 0h10v10z"/></svg>
      </div></body></html>`, ['logo']);
    expect(logo!.w).toBe(154); // 124 × 184 / 148
    expect(logo!.h).toBe(124);
    expect(logo!.x).toBe(129); // centred in 412
  });

  it('an img with a width attribute, centred in a flex column', async () => {
    const [img] = await boxes(`<html><body style="margin:0">
      <div style="display:flex;flex-direction:column;align-items:center"><img id="pic" width="120" height="60" alt=""></div>
    </body></html>`, ['pic']);
    expect(img!.w).toBe(120);
    expect(img!.x).toBe(146);
  });

  it('a float holding only an svg icon is as wide as the icon', async () => {
    const [box] = await boxes(`<html><body style="margin:0">
      <div id="f" style="float:left"><svg viewBox="0 0 24 24" style="height:48px;display:block"></svg></div>
    </body></html>`, ['f']);
    expect(box!.w).toBe(48);
  });

  it("an svg a script makes keeps the shape of its viewBox (the Guardian's logo)", async () => {
    const [logo, ok] = await boxes(`<html><body style="margin:0"><div id="nav" style="display:flex"></div><svg id="old" viewBox="0 0 24 24" width="24"></svg><script>
      var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), old = document.getElementById('old');
      s.setAttribute('id', 'logo'); s.setAttribute('viewBox', '0 -3 300 100'); s.style.width = '291px'; document.getElementById('nav').appendChild(s);
      if (s.getAttribute('viewBox') === '0 -3 300 100' && old.getAttribute('viewBox') === '0 0 24 24' && old.hasAttribute('viewBox')) { var d = document.createElement('div'); d.id = 'ok'; document.body.appendChild(d); }
    </script></body></html>`, ['logo', 'ok']);
    expect(logo).toMatchObject({ w: 291, h: 97 });
    expect(ok).not.toBeNull(); // scripts read it back in either case
  });
});
