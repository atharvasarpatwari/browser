import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import { PageRenderer } from '../src/browser/engine/page-renderer';
import { CssParser } from '../src/browser/rendering/css-parser';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { DomTree } from '../src/browser/rendering/dom-tree';
import type { DomDocument, DomElement } from '../src/browser/rendering/dom-tree';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';

const VIEWPORT = { width: 400, height: 300 };

function buildDoc(spacerHeight: number): { doc: DomDocument; tree: DomTree } {
  const tree = new DomTree();
  const doc: DomDocument = tree.buildFromHtml(new HtmlParser().parse('<html><body><div id="spacer"></div><div id="bar"></div></body></html>').document);
  const style = (id: string, entries: Record<string, string>): void => {
    const el = tree.getElementById(id) as DomElement;
    tree.setComputedStyle(el, new Map([...(el.computedStyle ?? []), ...Object.entries(entries)]));
  };
  if (doc.bodyElement) tree.setComputedStyle(doc.bodyElement, new Map([...(doc.bodyElement.computedStyle ?? []), ['margin', '0'], ['display', 'block']]));
  style('spacer', { display: 'block', height: `${spacerHeight}px` });
  style('bar', { display: 'block', height: '100px', 'background-color': '#ff0000' });
  new LayoutEngine({ viewportWidth: VIEWPORT.width, viewportHeight: VIEWPORT.height, defaultFontSize: 16 }).layout(doc, tree);
  return { doc, tree };
}

/** A page `spacerHeight + 100` px tall: empty space, then a 100 px red bar at its bottom. */
function paintPage(spacerHeight = 1000): PaintEngine {
  const paint = new PaintEngine(VIEWPORT);
  paint.paint(buildDoc(spacerHeight).doc);
  return paint;
}

const pixel = (img: ImageData, x: number, y: number): [number, number, number] => {
  const i = (y * img.width + x) * 4;
  return [img.data[i]!, img.data[i + 1]!, img.data[i + 2]!];
};
const WHITE: [number, number, number] = [255, 255, 255];
const RED: [number, number, number] = [255, 0, 0];

describe('PaintEngine scrolling', () => {
  it('knows how tall the document is and how far it can scroll', () => {
    const scroll = paintPage().getScroll();
    expect(scroll.documentHeight).toBeGreaterThanOrEqual(1100);
    expect(scroll.viewportHeight).toBe(VIEWPORT.height);
    expect(scroll.max).toBe(Math.ceil(scroll.documentHeight) - VIEWPORT.height);
    expect(scroll.y).toBe(0);
  });

  it('says which page was painted last, and where it was put when that page is too short for it', () => {
    const paint = new PaintEngine(VIEWPORT);
    expect(paint.getScroll().document).toBeNull();
    const [tall, short] = [buildDoc(2000).doc, buildDoc(10).doc];
    paint.paint(tall);
    expect(paint.getScroll().document).toBe(tall);
    paint.setScroll(500);
    expect(paint.getScroll()).toMatchObject({ y: 500, setTo: 500 });
    paint.paint(short);
    expect(paint.getScroll().document).toBe(short);
    expect(paint.getScroll()).toMatchObject({ y: 0, setTo: 500 });
  });

  it('keeps the offset inside the document, whole pixels, and ignores nonsense', () => {
    const paint = paintPage();
    const { max } = paint.getScroll();
    expect(paint.setScroll(250.4)).toBe(250);
    expect(paint.setScroll(-40)).toBe(0);
    expect(paint.setScroll(1e9)).toBe(max);
    expect(paint.setScroll(Number.NaN)).toBe(0);
    expect(paint.setScroll(Infinity)).toBe(0);
  });

  it('a page that fits the viewport cannot scroll, and is painted exactly as before', () => {
    const paint = paintPage(100); // 200 px tall
    expect(paint.getScroll().max).toBe(0);
    expect(paint.setScroll(500)).toBe(0);
    const frame = paint.rasterize();
    expect([frame.width, frame.height]).toEqual([VIEWPORT.width, VIEWPORT.height]);
    expect(pixel(frame, 10, 150)).toEqual(RED);
  });

  it('shows one viewport of the page: the bar below the fold appears once scrolled to it', () => {
    const paint = paintPage();
    const top = paint.rasterize();
    expect([top.width, top.height]).toEqual([VIEWPORT.width, VIEWPORT.height]);
    expect(pixel(top, 10, 250)).toEqual(WHITE);

    paint.setScroll(paint.getScroll().max); // 1100 − 300 = 800: the bar (y 1000-1100) sits at 200-300
    const bottom = paint.rasterize();
    expect([bottom.width, bottom.height]).toEqual([VIEWPORT.width, VIEWPORT.height]);
    expect(pixel(bottom, 10, 250)).toEqual(RED);
    expect(pixel(bottom, 10, 100)).toEqual(WHITE);
  });

  it('scrolls by exactly the offset', () => {
    const paint = paintPage();
    paint.setScroll(850); // clamps to 800, the bar starts at row 200
    const frame = paint.rasterize();
    expect(pixel(frame, 10, 199)).toEqual(WHITE);
    expect(pixel(frame, 10, 200)).toEqual(RED);
    paint.setScroll(700); // the bar starts at row 300: just out of view
    expect(pixel(paint.rasterize(), 10, 299)).toEqual(WHITE);
  });

  it('rasterises the page once, not at every scroll position, until it changes', () => {
    const { doc } = buildDoc(1000);
    const paint = new PaintEngine(VIEWPORT);
    paint.paint(doc);
    const composite = vi.spyOn(paint, 'compositeFrame');
    paint.rasterize();
    for (const y of [100, 300, 500, 800]) { paint.setScroll(y); paint.rasterize(); }
    expect(composite).toHaveBeenCalledTimes(1);
    paint.paint(doc); // the page changed
    paint.rasterize();
    expect(composite).toHaveBeenCalledTimes(2);
  });

  it('hands out a copy of the window: drawing the next frame does not alter an earlier one', () => {
    const paint = paintPage();
    const first = paint.rasterize();
    const before = pixel(first, 10, 250);
    paint.setScroll(800);
    paint.rasterize();
    expect(pixel(first, 10, 250)).toEqual(before);
  });

  it('clamps an offset that no longer fits after a repaint of a shorter page', () => {
    const paint = paintPage();
    paint.setScroll(800);
    paint.paint(buildDoc(100).doc);
    expect(paint.getScroll()).toMatchObject({ y: 0, max: 0 });
    expect(paint.rasterize().height).toBe(VIEWPORT.height);
  });

  it('stops at a maximum page height rather than allocating without limit', () => {
    const paint = new PaintEngine(VIEWPORT);
    paint.paint(buildDoc(30_000).doc);
    const scroll = paint.getScroll();
    expect(scroll.documentHeight).toBeGreaterThan(30_000);
    expect(scroll.max).toBe(16_384 - VIEWPORT.height);
  });
});

/** The page through the whole pipeline (cascade, scripts, layout, paint). */
async function open(html: string, css: (url: string) => string = () => '', size = VIEWPORT) {
  const paint = new PaintEngine();
  const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree: new DomTree(), cssParser: new CssParser(), layoutEngine: new LayoutEngine(), paintEngine: paint, svgDecode: async () => null,
    resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn(async (u: string) => css(u)), loadScript: vi.fn().mockResolvedValue(''), loadImage: vi.fn(), getPriority: vi.fn(), setMaxConcurrent: vi.fn(), on: vi.fn(), off: vi.fn(), dispose: vi.fn() },
    prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
  r.setViewport(size.width, size.height, 1);
  await r.render({ url: 'http://t.local/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0, body: html } as never, new AbortController().signal);
  return { paint, r };
}

// `html, body { height: 100% }` with `overflow-y: scroll` on body holds both boxes at one viewport (every Wikipedia
// article on a phone). The page height was theirs alone, so there was nothing to scroll.
describe('page height: what sticks out of html and body', () => {
  /** 1,100 px of content (its last 100 px red) in a body pinned to the 300 px viewport, plus `more`. */
  const pinned = (more = '', css = '') => `<html><head><style>html,body{height:100%}body{margin:0;overflow-y:scroll}${css}</style></head><body>`
    + `<div style="height:1000px"></div><div style="height:100px;background:#f00"></div>${more}</body></html>`;
  const heightOf = async (html: string): Promise<number> => {
    const { paint, r } = await open(html);
    const { documentHeight } = paint.getScroll();
    r.dispose();
    return documentHeight;
  };

  it('a page pinned to the viewport height scrolls to the end of its content', async () => {
    const { paint, r } = await open(pinned());
    expect(paint.getScroll()).toMatchObject({ documentHeight: 1100, max: 800 });
    paint.setScroll(800);
    expect(pixel(paint.rasterize(), 10, 250)).toEqual(RED);
    r.dispose();
  });

  const abs = (css: string, inner = '') => `<div style="position:absolute;top:0;left:0;width:50px;${css}">${inner}</div>`;

  it.each([
    ['an absolute box below the content', abs('top:2000px;height:50px'), 2050],
    ['one that escapes a clipping box which is not its containing block', `<div style="height:0;overflow:hidden">${abs('top:2000px;height:50px')}</div>`, 2050],
    ['a visible child of a hidden box', abs('top:2000px;visibility:hidden', '<p style="visibility:visible;height:50px;margin:0"></p>'), 2050],
    ['a fixed box inside a transformed one, which scrolls with the page', abs('top:2000px;height:9px;transform:scale(1)', '<p style="position:fixed;top:0;height:50px;width:50px;margin:0"></p>'), 2050],
  ])('counts %s', async (_what, more, height) => {
    expect(await heightOf(pinned(more))).toBe(height);
  });

  it('counts bare text in the body', async () => {
    const text = await heightOf(`<html><head><style>html,body{height:100%}body{margin:0;overflow-y:scroll;font:16px/20px sans-serif}</style></head><body>${'line<br>'.repeat(99)}line</body></html>`);
    expect(text).toBeGreaterThan(1990);
    expect(text).toBeLessThanOrEqual(2000);
  });

  it.each([
    ['content past a box that clips it (hidden)', '<div style="height:50px;overflow:hidden"><div style="height:5000px"></div></div>', 1150],
    ['content past a box that clips it (auto)', '<div style="height:50px;overflow:auto"><div style="height:5000px"></div></div>', 1150],
    ['content past a box that clips it (scroll)', '<div style="height:50px;overflow-y:scroll">' + 'text<br>'.repeat(200) + '</div>', 1150],
    ['screen-reader text cut to nothing', abs('top:5000px;height:9px;clip:rect(0,0,0,0)'), 1100],
    ['a fixed box, nor anything in it', '<div style="position:fixed;top:0;width:50px;height:5000px"><p style="position:absolute;top:10000px;height:50px;width:50px"></p></div>', 1100],
    ['a visibility: hidden box', abs('top:5000px;height:50px;visibility:hidden'), 1100],
    ['a closed menu left of the page', abs('left:-50px;height:5000px'), 1100],
    ['a box with no height', abs('top:5000px;height:0'), 1100],
    ['a display: none box that was laid out before', '<div id="m"><p style="height:5000px"></p></div><script>document.getElementById("m").style.display = "none"</script>', 1100],
  ])('does not count %s', async (_what, more, height) => {
    expect(await heightOf(pinned(more))).toBe(height);
  });

  it('does not count where table rows were as blocks, before the phone was turned', async () => {
    const { paint, r } = await open('<html><head><style>body{margin:0}td{height:60px}@media (max-width:600px){table,tbody,tr,td{display:block}}</style></head>'
      + `<body><table><tbody>${'<tr><td>a</td><td>b</td><td>c</td></tr>'.repeat(20)}</tbody></table></body></html>`);
    expect(paint.getScroll().documentHeight).toBeGreaterThan(3600);
    r.setViewport(900, 400);
    expect(paint.getScroll().documentHeight).toBeLessThan(1400);
    r.dispose();
  });

  it.each(['html', 'body'])('overflow: hidden on %s (a dialog is open) still stops the scrolling', async (tag) => {
    expect(await heightOf(pinned('', `${tag}{overflow:hidden}`))).toBe(VIEWPORT.height);
  });

  it('a Wikipedia article at phone size ends where its content does, not at its hidden banner 10,000 px down', async () => {
    const dir = 'tests/fixtures/wikipedia-article-2026/';
    const { paint, r } = await open(readFileSync(dir + 'index.html', 'utf8'),
      (u) => readFileSync(dir + (u.includes('site.styles') ? 'style2.css' : 'style1.css'), 'utf8'), { width: 412, height: 781 });
    const content = r.getDomTree().getElementById('mw-mf-viewport')!.layoutBox!;
    expect(content.height).toBeGreaterThan(1500);
    expect(paint.getScroll().documentHeight).toBe(content.y + content.height);
    r.dispose();
  });
});
