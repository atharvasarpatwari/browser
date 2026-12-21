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

async function size(html: string): Promise<string> {
  const domTree = new DomTree(); const layout = new LayoutEngine(); const paint = new PaintEngine();
  const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: layout, paintEngine: paint, svgDecode: async () => null,
    resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''), loadImage: vi.fn().mockRejectedValue(new Error('none')), getPriority: vi.fn(), setMaxConcurrent: vi.fn(), on: vi.fn(), off: vi.fn(), dispose: vi.fn() },
    prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
  r.setViewport(600, 760, 1);
  await r.render({ url: 'http://t.local/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0,
    body: `<html><body style="margin:0">${html}</body></html>` } as never, new AbortController().signal);
  const b = layout.getLayoutBox(domTree.getElementById('v')!.domId)!;
  r.dispose();
  return `${Math.round(b.width)}x${Math.round(b.height)}`;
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
