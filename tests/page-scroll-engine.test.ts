import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import { PageRenderer } from '../src/browser/engine/page-renderer';
import { CssParser } from '../src/browser/rendering/css-parser';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { DomTree } from '../src/browser/rendering/dom-tree';
import type { DomDocument, DomElement } from '../src/browser/rendering/dom-tree';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine, type PaintCommand } from '../src/browser/rendering/paint-engine';
import { drawList, toDrawList } from '../src/browser/rendering/canvas-painter';
import { resetTextRaster } from '../src/browser/rendering/text-raster';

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

/** A 2D context that notes what is drawn, where on the canvas, and inside which clips. */
function recorder(width: number, height: number) {
  const drawn: { what: string; at: number[]; fill: string; alpha: number; clips: number[][] }[] = [];
  const saved: number[][][] = [];
  let clips: number[][] = [], path: number[][] = [], origin: number[] = [];
  const ctx = {
    canvas: { width, height }, fillStyle: '', globalAlpha: 1, font: '', textAlign: '', filter: 'none', imageSmoothingQuality: '',
    save: () => { saved.push(clips); },
    restore: () => { clips = saved.pop() ?? []; },
    beginPath: () => { path = []; },
    rect: (...box: number[]) => { path.push(box); },
    moveTo: (...point: number[]) => { path.push(point); }, lineTo: (...point: number[]) => { path.push(point); }, closePath: () => {},
    clip: () => { clips = [...clips, ...path]; },
    setTransform: (_a: number, _b: number, _c: number, _d: number, x: number, y: number) => { origin = [x, y]; },
    fillRect: (...box: number[]) => { drawn.push({ what: 'box', at: box, fill: ctx.fillStyle, alpha: ctx.globalAlpha, clips }); },
    fill: () => { drawn.push({ what: 'shape', at: path[0]!, fill: ctx.fillStyle, alpha: ctx.globalAlpha, clips }); },
    fillText: (text: string) => { drawn.push({ what: text, at: origin, fill: ctx.fillStyle, alpha: ctx.globalAlpha, clips }); },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn };
}

// The software rasterizer paints one pixel per CSS px; a tablet has 5. drawTo() draws on the canvas that is on screen.
describe('PaintEngine.drawTo', () => {
  const show = (paint: PaintEngine, density: number) => {
    const { ctx, drawn } = recorder(VIEWPORT.width * density, VIEWPORT.height * density);
    paint.drawTo(ctx, density);
    return drawn;
  };
  const places = (drawn: ReturnType<typeof show>, fill = 'rgba(255,0,0,1)') => drawn.filter((d) => d.fill === fill).map((d) => d.at);

  it('draws what is on screen and nothing else, in the pixels of the screen', () => {
    const paint = paintPage(); // red from 1000 to 1100
    expect(places(show(paint, 2.25))).toEqual([]);
    paint.setScroll(800);
    expect(places(show(paint, 2.25))).toEqual([[0, 450, 900, 225]]);
    paint.setScroll(701); // 1 px of it is in view
    expect(places(show(paint, 2.25))).toEqual([[0, 673, 900, 225]]);
    paint.setScroll(700);
    expect(places(show(paint, 2.25))).toEqual([]);
  });

  it('works the page out once per change, not at every scroll step', () => {
    const { doc } = buildDoc(1000);
    const paint = new PaintEngine(VIEWPORT);
    paint.paint(doc);
    const composite = vi.spyOn(paint, 'compositeFrame');
    for (const y of [0, 100, 800]) { paint.setScroll(y); show(paint, 1); }
    expect(composite).toHaveBeenCalledTimes(1);
    paint.paint(doc);
    show(paint, 1);
    expect(composite).toHaveBeenCalledTimes(2);
  });

  it('a fixed bar stays where it is, over the page that scrolls', async () => {
    const { paint, r } = await open('<html><body style="margin:0"><div style="position:fixed;top:0;left:0;width:400px;height:20px;background:#00f"></div>'
      + '<div style="height:1000px"></div><div style="height:100px;background:#f00"></div></body></html>');
    paint.setScroll(800);
    const drawn = show(paint, 1);
    expect(places(drawn)).toEqual([[0, 200, 400, 100]]);
    expect(places(drawn, 'rgba(0,0,255,1)')).toEqual([[0, 0, 400, 20]]);
    expect(drawn[drawn.length - 1]?.fill).toBe('rgba(0,0,255,1)');
    r.dispose();
  });

  it('a page longer than any bitmap can be scrolls to its end', () => {
    vi.stubGlobal('OffscreenCanvas', class { getContext() { return {}; } }); // there is a canvas here
    resetTextRaster();
    try {
      const paint = paintPage(30_000);
      expect(paint.getScroll().max).toBe(Math.ceil(paint.getScroll().documentHeight) - VIEWPORT.height);
      paint.setScroll(30_100 - VIEWPORT.height);
      expect(places(show(paint, 1))).toEqual([[0, 200, 400, 100]]);
    } finally {
      vi.unstubAllGlobals();
      resetTextRaster();
    }
  });
});

describe('canvas-painter', () => {
  const cmd = (type: PaintCommand['type'], ...params: unknown[]): PaintCommand => ({ type, params });
  const draw = (commands: PaintCommand[], density = 1) => {
    const { ctx, drawn } = recorder(500, 500);
    drawList(ctx, toDrawList(commands), density, 0);
    return { ctx, drawn };
  };

  it('boxes that touch on the page touch on the screen, on whole pixels; a hairline does not vanish', () => {
    const { drawn: [a, b, line] } = draw([cmd('fillRect', 0, 10.3, 50, 20.3), cmd('fillRect', 0, 30.6, 50, 20.3), cmd('fillRect', 0, 60, 50, 0.1)], 2.25);
    expect(a!.at).toEqual([0, 23, 113, 46]);
    expect(b!.at).toEqual([0, 69, 113, 46]);
    expect(line!.at[3]).toBe(1);
  });

  it('a clip ends where it should, also one inside another; what it hides is not drawn at all', () => {
    const { drawn } = draw([
      cmd('save'), cmd('clip', 0, 0, 100, 100), cmd('fillRect', 1, 0, 9, 9), cmd('fillRect', 9, 200, 9, 9),
      cmd('save'), cmd('clip', 20, 20, 50, 50), cmd('fillRect', 2, 30, 9, 9), cmd('restore'),
      cmd('fillRect', 3, 0, 9, 9), cmd('restore'), cmd('fillRect', 4, 0, 9, 9),
    ]);
    const outer = [0, 0, 100, 100], inner = [20, 20, 50, 50];
    expect(drawn.map((d) => [d.at[0], d.clips])).toEqual([[1, [outer]], [2, [outer, inner]], [3, [outer]], [4, []]]);
  });

  it('a see-through group inside another: both count', () => {
    const box = cmd('fillRect', 0, 0, 9, 9);
    const { drawn } = draw([cmd('save'), cmd('setGlobalAlpha', 0.5), box, cmd('save'), cmd('setGlobalAlpha', 0.5), box, cmd('restore'), box, cmd('restore'), box]);
    expect(drawn.map((d) => d.alpha)).toEqual([0.5, 0.25, 0.5, 1]);
  });

  it('one side of a border whose colour changes at the corners ends at their diagonals', () => {
    const { drawn } = draw([cmd('setFillStyle', '#f00'), cmd('fillRoundedRing', null, 0, 0, 40, 30, 10, 10, 10, 10, [true, false, false, true])], 2);
    // The top's four corners and the left's, in the pixels of the screen; the diagonals meet 15 px in, half the height.
    expect(drawn[0]!.clips).toEqual([[0, 0], [80, 0], [50, 30], [30, 30], [0, 60], [0, 0], [30, 30], [30, 30]]);
    expect(drawn).toHaveLength(1);
  });

  it('text keeps the size it was measured at, and its baseline is on a whole pixel', () => {
    const { ctx, drawn } = draw([cmd('setFont', 'bold 16px serif'), cmd('fillText', 'word', 10, 20.3, 33)], 2.25);
    expect(ctx.font).toBe('bold 16px serif');
    expect(drawn[0]).toMatchObject({ what: 'word', at: [22.5, 46] });
  });

  it('what throws a shadow is itself off the screen, however wide it is', () => {
    const shadow = { offsetX: 0, offsetY: 4, blur: 6, spread: 2, color: { r: 0, g: 0, b: 0, a: 0.5 }, inset: false };
    for (const width of [50, 30_000]) {
      const { drawn: [shape] } = draw([cmd('applyBoxShadow', shadow, -10, 20, width, 40)]);
      expect(shape!.at[0]! + shape!.at[2]!).toBeLessThanOrEqual(0);
    }
  });

  it('one drawing that fails is left out and reported once; the rest of the page is there', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { ctx, drawn } = recorder(500, 500);
    const list = toDrawList([cmd('drawImage', { data: new Uint8ClampedArray(4), width: 5, height: 5 }, 0, 0, 5, 5), cmd('fillRect', 0, 0, 5, 5)]);
    drawList(ctx, list, 1, 0);
    drawList(ctx, list, 1, 0);
    expect(drawn).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
