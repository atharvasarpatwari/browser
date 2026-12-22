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
