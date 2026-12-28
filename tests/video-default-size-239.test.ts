/**
 * <video> and <canvas> default object size (300×150 and its 2:1 ratio, HTML §15.4.1 / §4.12.5), and percentage widths on
 * replaced elements: an inline one's auto height follows its ratio, and a column flex item's basis does too. Nova gave a
 * bare <video> 600×24 and kept a `width: 100%` video or unloaded <img> at its intrinsic size.
 * See doc/2026-12-21-nova-video-default-size.md.
 */
import { describe, expect, it, vi } from 'vitest';
import { DomTree, type DomElement } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';
import { isShown, videoAt, videoSources } from '../src/browser/rendering/form-controls';

async function load(html: string, loadImage = vi.fn().mockRejectedValue(new Error('none'))) {
  const domTree = new DomTree(); const layout = new LayoutEngine(); const paint = new PaintEngine();
  const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: layout, paintEngine: paint, svgDecode: async () => null,
    resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''), loadImage, getPriority: vi.fn(), setMaxConcurrent: vi.fn(), on: vi.fn(), off: vi.fn(), dispose: vi.fn() },
    prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
  r.setViewport(600, 760, 1);
  await r.render({ url: 'http://t.local/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0,
    body: `<html><body style="margin:0">${html}</body></html>` } as never, new AbortController().signal);
  return { r, domTree, layout };
}

async function size(html: string, loadImage?: Parameters<typeof load>[1]): Promise<string> {
  const { r, domTree, layout } = await load(html, loadImage);
  const b = layout.getLayoutBox(domTree.getElementById('v')!.domId);
  r.dispose();
  return !b ? 'not shown' : `${Math.round(b.width)}x${Math.round(b.height)}`;
}

// [name, html, Chrome's size]
const CASES: Array<[string, string, string]> = [
  ['bare video is 300x150', '<video id="v"></video>', '300x150'],
  ['bare video in a line', '<p style="margin:0">a<video id="v"></video></p>', '300x150'],
  ['video width attribute keeps the 2:1 ratio', '<video id="v" width="600"></video>', '600x300'],
  ['video width and height attributes', '<video id="v" width="640" height="360"></video>', '640x360'],
  ['video CSS height sets the width by ratio', '<video id="v" style="height:75px"></video>', '150x75'],
  ['video width:100% in a block', '<div style="width:442px"><video id="v" style="width:100%"></video></div>', '442x221'],
  ['video width:100% in a flex row', '<div style="width:442px;display:flex"><video id="v" style="width:100%"></video></div>', '442x221'],
  ['video width:100% height:100% in an auto column (CNN lead video)', '<div style="width:442px;display:flex;flex-direction:column"><video id="v" style="width:100%;height:100%"></video></div>', '442x221'],
  ['bare canvas is 300x150', '<canvas id="v"></canvas>', '300x150'],
  ['canvas ratio comes from its attributes', '<canvas id="v" width="100" height="100" style="width:50px"></canvas>', '50x50'],
  ['canvas width:100%', '<div style="width:442px"><canvas id="v" style="width:100%"></canvas></div>', '442x221'],
  ['unloaded img width:100% follows its attributes', '<div style="width:442px"><img id="v" width="300" height="150" style="width:100%"></div>', '442x221'],
  ['unloaded img width:100% in a column', '<div style="width:442px;display:flex;flex-direction:column"><img id="v" width="300" height="150" style="width:100%"></div>', '442x221'],
  // A box that is as wide as its text is laid out twice: to find its width, where a percentage counts as auto (150 px tall), and for real.
  // With the first height kept for the second layout, the text lay over the video.
  ...['float:left', 'display:inline-block', 'position:absolute', 'display:table-cell'].flatMap((box) => ['flex;flex-direction:column', 'grid'].flatMap((kind) => [
    ['video', '<video style="width:100%"></video>'], ['box around a video', '<div><video style="width:100%;display:block"></video></div>'],
  ].map(([what, item]): [string, string, string] => [`width:100%, above a text: a ${what} in a ${kind.split(';')[0]} in a box with ${box}`,
    `<div style="width:400px;position:relative"><div style="${box}"><div id="v" style="display:${kind}">${item}<p style="margin:0;height:20px;overflow:hidden">${'a long text '.repeat(12)}</p></div></div></div>`, '400x220']))),
];

// Tap-to-play (doc/2026-12-22-nova-tap-to-play-video.md): a tap finds its <video> and media URL; the poster is drawn.
describe('tap-to-play video', () => {
  const el = (tag: string, attrs: Record<string, string> = {}, children: unknown[] = [], y = 0): never => {
    const e = { nodeType: 'element', tagName: tag, attributes: new Map(Object.entries(attrs)), children, parent: null, layoutBox: { x: 0, y, width: 300, height: 150 } } as { children: Array<{ parent: unknown }> };
    for (const c of e.children) c.parent = e;
    return e as never;
  };
  it('plays its src, else every <source src> in order; nothing for a script-fed player', () => {
    const own = el('video', { src: 'a.mp4' }, [el('source', { src: 'b.mp4' })]);
    expect(videoSources(own)).toEqual([own]);
    const dash = el('source', { src: 'c.mpd', type: 'application/dash+xml' }), webm = el('source', { src: 'c.webm' });
    expect(videoSources(el('video', {}, [el('source', { src: ' ' }), dash, webm]))).toEqual([dash, webm]);
    expect(videoSources(el('video', { src: 'blob:https://t.local/1' }))).toEqual([]);
    expect(videoSources(el('video', { poster: 'p.jpg' }))).toEqual([]);
  });
  it.each([
    ['the video', '<video src="m.mp4"></video>', 'm.mp4'],
    ['an autoplaying video itself', '<video autoplay src="m.mp4"></video>', 'm.mp4'],
    ['a custom player\'s button over it', '<div style="position:relative"><video src="m.mp4"></video><a style="position:absolute;left:0;top:0;width:300px;height:150px"></a></div><p style="height:3000px"></p>', 'm.mp4'],
    ['a video floated beside text', '<div style="float:left"><video src="m.mp4"></video></div><p style="margin:0;height:3000px">Text</p>', 'm.mp4'],
    ['a page header that covers it', '<header style="position:absolute;left:0;top:0;width:300px;height:150px"></header><video src="m.mp4"></video><p style="height:3000px"></p>', undefined],
    ['a heading over a backdrop', '<div style="position:relative"><video autoplay src="m.mp4"></video><h1 style="position:absolute;left:0;top:0;width:300px;height:150px">Hi</h1></div>', undefined],
    ['a player its scripts feed', '<video src="blob:http://t.local/1"></video>', undefined],
    ['beside it', '<video src="m.mp4" style="margin-left:100px"></video>', undefined],
  ])('tapping %s', async (_name, html, plays) => {
    const { r, layout } = await load(html);
    expect(videoAt(layout.getElementAtPoint(20, 60)!, 20, 60)?.attributes.get('src')).toBe(plays);
    r.dispose();
  });
  it('is gone once a script hides or removes what it is in', async () => {
    const { r, domTree } = await load('<div id="v"><video src="m.mp4"></video></div>');
    const popup = domTree.getElementById('v')!, video = popup.children[0] as DomElement;
    expect(isShown(video)).toBe(true);
    (popup.computedStyle as Map<string, string>).set('display', 'none');
    expect(isShown(video)).toBe(false);
    (popup.computedStyle as Map<string, string>).set('display', 'block');
    domTree.removeChild(popup.parent as DomElement, popup);
    expect(isShown(video)).toBe(false);
    r.dispose();
  });
  it('does not show what is inside it for browsers without video', async () => {
    expect(await size('<video src="m.mp4">No video here. <a id="v" href="m.mp4">Link to it</a></video>')).toBe('not shown');
    expect(await size('<video id="v" src="m.mp4">No video here. <p>Link to it</p></video>')).toBe('300x150');
  });
  it('loads the poster as its picture', async () => {
    const loadImage = vi.fn().mockRejectedValue(new Error('none'));
    expect(await size('<video id="v" src="m.mp4" poster="p.jpg"></video>', loadImage)).toBe('300x150');
    expect(loadImage).toHaveBeenCalledWith('http://t.local/p.jpg');
  });
});

describe('video and canvas default size, percentage widths on replaced elements', () => {
  it.each(CASES)('%s', async (_name, html, chrome) => {
    expect(await size(html)).toBe(chrome);
  });
});

// Floated itself, a replaced element took its height from its children: 100×0. doc/2026-12-22-nova-floated-replaced-elements.md
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAHgAAABQCAAAAAD38O5VAAAAPElEQVR42u3NMQEAAAwCIHPaP4jvGuyBAqRPIhaLxWKxWCwWi8VisVgsFovFYrFYLBaLxWKxWCwWi8Xia1lxL8RJOLMqAAAAAElFTkSuQmCC', 'base64')); // 120×80
const BIG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAPAAAACgCAAAAAAXsL65AAAAPElEQVR42u3BMQEAAADCoPVPbQwfoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB4GJagAAGNHKPaAAAAAElFTkSuQmCC', 'base64')); // 240×160
const png = () => vi.fn().mockResolvedValue({ bodyBinary: PNG, statusCode: 200, contentType: 'image/png' });
const IMG = '<img id="v" src="p.png"', TEXT = `<p id="t" style="margin:0;line-height:20px">${'word '.repeat(80)}</p>`;
const at = (w: number, html: string) => `<div style="width:${w}px">${html}</div>`;

// [name, html, size measured in Chromium 149 and Firefox 151]
const FLOATS: Array<[string, string, string]> = [
  ['img, both attributes', '<img id="v" width="100" height="50" style="float:left">', '100x50'],
  ['video, both attributes', '<video id="v" width="320" height="180" style="float:left"></video>', '320x180'],
  ['canvas, both attributes', '<canvas id="v" width="100" height="60" style="float:left"></canvas>', '100x60'],
  ['iframe, both attributes', '<iframe id="v" width="200" height="100" style="float:left;border:0"></iframe>', '200x100'],
  ['svg, both attributes', '<svg id="v" width="100" height="50" style="float:left"><path d="M0 0"/></svg>', '100x50'],
  ['img, width attribute only', `${IMG} width="60" style="float:left">`, '60x40'],
  ['img, height attribute only', `${IMG} height="40" style="float:left">`, '60x40'],
  ['svg, width attribute and viewBox', '<svg id="v" viewBox="0 0 200 100" width="100" style="float:left"></svg>', '100x50'],
  ['iframe, width attribute only', '<iframe id="v" width="200" style="float:left;border:0"></iframe>', '200x150'],
  ['img, CSS width in px', `${IMG} style="float:left;width:60px">`, '60x40'],
  ['img, CSS width in %', at(400, `${IMG} style="float:left;width:50%">`), '200x133'],
  ['video, attributes and width:100%', at(400, '<video id="v" width="640" height="360" style="float:left;width:100%;height:auto"></video>'), '400x225'],
  ['iframe, attributes and width:100%', at(400, '<iframe id="v" width="560" height="315" style="float:left;border:0;width:100%"></iframe>'), '400x315'],
  ['img, width:100% in a shrink-to-fit box', `<div style="float:left">${IMG} style="float:left;width:100%"></div>`, '120x80'],
  ['img, its loaded size', `${IMG} style="float:left">`, '120x80'],
  ['img, its loaded size in a narrower box', at(50, `${IMG} style="float:left">`), '120x80'],
  ['video, no size', '<video id="v" style="float:left"></video>', '300x150'],
  ['iframe, no size', '<iframe id="v" style="float:left;border:0"></iframe>', '300x150'],
  ['img, max-width', `${IMG} style="float:left;max-width:60px">`, '60x40'],
  ['img, attributes and max-width:100%', '<img id="v" width="1200" height="800" style="float:left;max-width:100%;height:auto">', '600x400'],
  ['img, min-width', `${IMG} style="float:left;min-width:240px">`, '240x160'],
  ['img, max-height', `${IMG} style="float:left;max-height:40px">`, '60x40'],
  ['img, padding and border', '<img id="v" width="100" height="50" style="float:left;padding:5px;border:2px solid">', '114x64'],
];

describe('replaced elements that are floated themselves', () => {
  it.each(FLOATS)('%s', async (_name, html, browser) => {
    const { r, domTree, layout } = await load(html, png());
    // An image is laid out again once it has loaded.
    await vi.waitFor(() => { const b = layout.getLayoutBox(domTree.getElementById('v')!.domId)!; expect(`${Math.round(b.width)}x${Math.round(b.height)}`).toBe(browser); }, 3000);
    r.dispose();
  });
  it.each(['<input id="v"', '<input id="v" type="checkbox"', '<textarea id="v" rows="4"', '<select id="v"'])('%s> is as big as in the flow', async (tag) => {
    const end = tag.startsWith('<input') ? '>' : tag.startsWith('<select') ? '><option>One</option><option>Two</option></select>' : '>a\nb\nc\nd\ne\nf</textarea>';
    expect(await size(`${tag} style="float:left"${end}`)).toBe(await size(tag + end));
  });
  it('a video in the flow keeps the ratio of its attributes too', async () => {
    expect(await size(at(400, '<video id="v" width="640" height="360" style="width:100%"></video>'))).toBe('400x225');
  });
  const lines = async (html: string) => {
    const { r, domTree, layout } = await load(html);
    const box = (id: string) => layout.getLayoutBox(domTree.getElementById(id)!.domId)!;
    const starts = new Map<number, number>();
    for (const run of domTree.getElementById('t') ? box('t').textRuns ?? [] : []) { const y = Math.round((run.y - 10) / 20) * 20; if (!starts.has(y)) starts.set(y, Math.round(run.x)); }
    r.dispose();
    return { starts: [...starts].slice(0, 5).map(([y, x]) => `${x}@${y}`).join(' '), box };
  };
  it('text wraps along its real height; clear goes below it', async () => {
    expect((await lines(`<img width="100" height="50" style="float:left">${TEXT}`)).starts).toBe('100@0 100@20 100@40 0@60');
    expect((await lines('<img width="100" height="50" style="float:left"><p style="margin:0;height:20px">x</p><div id="v" style="clear:left"></div>')).box('v').y).toBe(50);
  });
  it('a line with no room beside it starts below it, not past the edge of the page', async () => {
    const img = (w: number, side = 'left') => `<img width="${w}" height="60" style="float:${side}">`;
    for (const html of [img(600), img(600, 'right'), img(590), img(300) + img(300, 'right')]) expect((await lines(html + TEXT)).starts).toBe('0@60 0@80 0@100 0@120');
    expect((await lines(img(600) + TEXT.replace('margin:0', 'margin:0;overflow-wrap:break-word'))).starts).toBe('0@60 0@80 0@100 0@120');
    const { box } = await lines(`${img(500)}<div style="line-height:20px"><span id="v" style="display:inline-block;width:150px;height:20px"></span></div><div id="c"></div>`);
    expect([box('v').x, box('v').y, box('c').y]).toEqual([0, 60, 80]);
    // It stays where white-space forbids wrapping, and where less than a pixel of float reaches into its column.
    expect((await lines(img(600) + TEXT.replace('margin:0', 'margin:0;white-space:nowrap'))).starts).toBe('600@0');
    expect((await lines(`<div style="float:left;width:200.4px;height:500px"></div><div style="margin-left:200px;width:100px">${TEXT.replace(/(word )+/, 'w'.repeat(40))}</div>`)).starts).toBe('200@0');
  });
  it('one wider than its box stays where it is in the page; a hidden one takes no room', async () => {
    expect((await lines('<div style="height:300px"></div><img id="v" width="700" height="350" style="float:left">')).box('v').y).toBe(300);
    expect((await lines(`<img width="100" height="50" style="float:left;display:none">${TEXT}`)).starts).toBe('0@0 0@20 0@40 0@60');
  });
});

// Without a size of its own a loaded image filled its line, or was 0 px wide as a flex item or an inline-block; positioned, it was 0 px
// tall whatever its attributes said. doc/2026-12-23-nova-unsized-images.md
const rel = (html: string) => `<div style="position:relative;width:400px;height:300px">${html}</div>`;
const flex = (css: string, html: string) => `<div style="display:flex;width:400px;${css}">${html}</div>`;
const grid = (html: string) => `<div style="display:grid;width:400px;grid-template-columns:1fr 1fr">${html}</div>`;

// [name, html, size measured in Chromium 149 and Firefox 151 (the fit-content one: Firefox's in standards mode)]
const UNSIZED: Array<[string, string, string]> = [
  ['in a line', `${IMG}>`, '120x80'],
  ['block', `${IMG} style="display:block">`, '120x80'],
  ['inline-block', `${IMG} style="display:inline-block">`, '120x80'],
  ['in a table cell', `<table><tr><td>${IMG}></td></tr></table>`, '120x80'],
  ['in a flex row', flex('', `${IMG}>`), '120x80'],
  ['in a flex row with a height', flex('height:40px', `${IMG}>`), '60x40'],
  ['in a flex column', flex('flex-direction:column', `${IMG}>`), '400x267'],
  ['in a flex column, centred', flex('flex-direction:column;align-items:center', `${IMG}>`), '120x80'],
  ['in a flex column, centred, max-width:15%', flex('flex-direction:column;align-items:center', `${IMG} style="max-width:15%">`), '60x40'],
  ['in a grid', grid(`${IMG}>`), '120x80'],
  ['in a grid, width:100% of its column', grid(`${IMG} style="width:100%">`), '200x133'],
  ['a float that shrinks to it', '<div id="v" style="float:left"><img src="p.png"></div>', '120x80'],
  ['max-width:100%', at(60, `${IMG} style="max-width:100%">`), '60x40'],
  ['max-height', `${IMG} style="max-height:40px">`, '60x40'],
  ['max-height:50% of a known height', `<div style="height:80px">${IMG} style="max-height:50%"></div>`, '60x40'],
  ['min-width', `${IMG} style="min-width:240px">`, '240x160'],
  ['CSS width only', `${IMG} style="width:60px">`, '60x40'],
  ['CSS height only', `${IMG} style="height:40px">`, '60x40'],
  ['width attribute only', `${IMG} width="60">`, '60x40'],
  ['height attribute only', `${IMG} height="40">`, '60x40'],
  ['width="50%"', at(400, `${IMG} width="50%">`), '200x133'],
  ['width="100%" height="1", a spacer line', at(400, `${IMG} width="100%" height="1">`), '400x1'],
  ['padding, border and max-width:100%', at(80, `${IMG} style="box-sizing:border-box;padding:5px;border:5px solid;max-width:100%">`), '80x60'],
  ['round(), which Nova does not know', `${IMG} width="60" height="40" style="width:round(60px * 1,10px);height:auto">`, '60x40'],
  ['height:100% of an unknown height', `<div style="height:fit-content">${IMG} style="height:100%"></div>`, '120x80'],
  ['positioned', rel(`${IMG} style="position:absolute">`), '120x80'],
  ['positioned, pinned on all sides', rel(`${IMG} style="position:absolute;top:0;right:0;bottom:0;left:0">`), '120x80'],
  ['positioned, both attributes', rel(`${IMG} width="60" height="40" style="position:absolute">`), '60x40'],
  ['positioned, width:100%', rel(`${IMG} style="position:absolute;width:100%">`), '400x267'],
  ['positioned, height:50%', rel(`${IMG} style="position:absolute;height:50%">`), '225x150'],
  ['positioned svg icon', rel('<svg id="v" width="24" height="24" viewBox="0 0 24 24" style="position:absolute"></svg>'), '24x24'],
];

describe('images without a size of their own', () => {
  const loaded = async (html: string, loadImage = png()) => {
    const page = await load(html, loadImage), img = page.domTree.getElementsByTagName('img')[0];
    if (img) await vi.waitFor(() => expect(img.loadingState).toBe('loaded'), 3000);
    return { ...page, box: (id = 'v') => page.layout.getLayoutBox(page.domTree.getElementById(id)!.domId)! };
  };
  const now = (b: { width: number; height: number }) => `${Math.round(b.width)}x${Math.round(b.height)}`;

  it.each(UNSIZED)('%s', async (_name, html, browser) => {
    const { r, box } = await loaded(html);
    await vi.waitFor(() => expect(now(box())).toBe(browser), 3000);
    r.dispose();
  });
  it('insets and auto margins place a positioned one', async () => {
    for (const [css, x, y] of [['right:0;bottom:0', 280, 220], ['top:0;right:0;bottom:0;left:0;margin:auto', 140, 110]] as const) {
      const { r, box } = await loaded(rel(`${IMG} style="position:absolute;${css}">`));
      await vi.waitFor(() => expect([box().x, box().y]).toEqual([x, y]), 3000);
      r.dispose();
    }
  });
  it('a flex column leaves room for a full-width one inside an item', async () => {
    const { r, box } = await loaded(flex('flex-direction:column', '<div><img src="p.png" width="120" height="80" style="display:block;width:100%;height:auto"></div><div id="v">x</div>'));
    await vi.waitFor(() => expect(Math.round(box().y)).toBe(267), 3000);
    r.dispose();
  });
  it('is 0x0 until it has loaded, and follows a picture swapped in later', async () => {
    expect(await size(`${IMG}>`)).toBe('0x0');
    const page = await loaded(`${IMG}>`, vi.fn(async (url: string) => ({ bodyBinary: url.includes('big') ? BIG : PNG, statusCode: 200, contentType: 'image/png' })) as never);
    await vi.waitFor(() => expect(now(page.box())).toBe('120x80'), 3000);
    page.domTree.setAttribute(page.domTree.getElementById('v')!, 'src', 'big.png');
    await vi.waitFor(() => expect(now(page.box())).toBe('240x160'), 3000);
    page.r.dispose();
  });
  it('takes its size too when it loads before the CSS pictures, icons and frames of the page', async () => {
    const later = vi.fn(async (url: string) => {
      if (url.includes('slow')) await new Promise((done) => setTimeout(done, 300));
      return { bodyBinary: PNG, statusCode: 200, contentType: 'image/png' };
    });
    const { r, box } = await loaded(`<div style="width:9px;height:9px;background-image:url(slow.png)"></div>${IMG}>`, later as never);
    await vi.waitFor(() => expect(now(box())).toBe('120x80'), 2000);
    r.dispose();
  });
  // Nova can't scroll sideways, so what a browser lets run off the screen would be cut off.
  it('one wider than the screen fits it; a size given by the page stays', async () => {
    for (const [html, size] of [[`${IMG}>`, '100x67'], [`${IMG} width="120" height="80">`, '120x80']] as const) {
      const { r, box } = await loaded(html);
      await vi.waitFor(() => expect(now(box())).toBe('120x80'), 3000);
      r.setViewport(100, 760, 1);
      expect(now(box())).toBe(size);
      r.dispose();
    }
  });
  it('an SVG picture with only a shape fills the room', async () => {
    const { r, domTree, box } = await loaded(at(400, `${IMG}>`));
    domTree.getElementById('v')!.ratioOnly = true;
    r.setViewport(601, 760, 1); // lays the page out again
    expect(now(box())).toBe('400x267');
    r.dispose();
  });
});
