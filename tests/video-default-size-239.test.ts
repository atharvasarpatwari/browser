/**
 * <video> and <canvas> default object size (300×150 and its 2:1 ratio, HTML §15.4.1 / §4.12.5), and percentage widths on
 * replaced elements: an inline one's auto height follows its ratio, and a column flex item's basis does too. Nova gave a
 * bare <video> 600×24 and kept a `width: 100%` video or unloaded <img> at its intrinsic size.
 * See doc/2026-12-21-nova-video-default-size.md.
 */
import { describe, expect, it, vi } from 'vitest';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';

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

describe('video and canvas default size, percentage widths on replaced elements', () => {
  it.each(CASES)('%s', async (_name, html, chrome) => {
    expect(await size(html)).toBe(chrome);
  });
});

// Floated itself, a replaced element took its height from its children: 100×0. doc/2026-12-22-nova-floated-replaced-elements.md
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAHgAAABQCAAAAAD38O5VAAAAPElEQVR42u3NMQEAAAwCIHPaP4jvGuyBAqRPIhaLxWKxWCwWi8VisVgsFovFYrFYLBaLxWKxWCwWi8Xia1lxL8RJOLMqAAAAAElFTkSuQmCC', 'base64')); // 120×80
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
