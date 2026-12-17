/**
 * 2.21, from Bing's phone page in the Android app:
 * - `<body id="…">` (or a `<head>` with an id) left document.body / document.head null, so scripts reading them threw;
 * - documentElement.clientWidth / clientHeight were 0 instead of the viewport's size;
 * - CSS said "mouse" and matchMedia said "touch" on every platform; both now follow the platform's pointer.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';
import { setPrimaryPointer } from '../src/browser/rendering/color-scheme';

async function run(html: string, width = 412) {
  const domTree = new DomTree();
  const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: new LayoutEngine(), paintEngine: new PaintEngine(), svgDecode: async () => null,
    resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''), loadImage: vi.fn() },
    prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
  r.setViewport(width, 800, 1);
  await r.render({ url: 'https://t.test/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0, body: html } as never, new AbortController().signal);
  const log = domTree.getElementsByTagName('html')[0]?.attributes.get('data-log') ?? '';
  const color = (id: string) => domTree.getElementById(id)?.computedStyle?.get('color');
  r.dispose();
  return { log, color };
}
const logScript = (expr: string) => `<script>document.documentElement.setAttribute('data-log', ${expr});</script>`;

describe('document.body / document.head with an id', () => {
  it('<body id="bpage"> and <head id="h"> are found', async () => {
    const { log } = await run(`<!doctype html><html><head id="h">${logScript("String(!!document.body) + ':' + (document.body && document.body.id) + ':' + (document.head && document.head.id)")}</head><body id="bpage"><p>x</p></body></html>`);
    expect(log).toBe('true:bpage:h');
  });
});

describe('the root element measures the viewport', () => {
  it('documentElement.clientWidth / clientHeight are the viewport size', async () => {
    const { log } = await run(`<html><body>${logScript("document.documentElement.clientWidth + 'x' + document.documentElement.clientHeight")}</body></html>`, 412);
    expect(log).toBe('412x800');
  });
});

describe('pointer and hover follow the platform, in CSS and matchMedia alike', () => {
  afterEach(() => setPrimaryPointer('fine'));
  const page = `<html><head><style>
      #h { color: rgb(0, 0, 0); } @media (hover: hover) { #h { color: rgb(255, 0, 0); } }
      #c { color: rgb(0, 0, 0); } @media (pointer: coarse) { #c { color: rgb(0, 0, 255); } }
    </style></head><body><p id="h">h</p><p id="c">c</p>${logScript("matchMedia('(hover: hover)').matches + ':' + matchMedia('(pointer: fine)').matches + ':' + matchMedia('(hover: none)').matches")}</body></html>`;

  it('a mouse (the Windows app): hover and a fine pointer, in both', async () => {
    const { log, color } = await run(page);
    expect(log).toBe('true:true:false');
    expect(color('h')).toBe('rgb(255, 0, 0)');
    expect(color('c')).toBe('rgb(0, 0, 0)');
  });

  it('touch (the Android app): no hover and a coarse pointer, in both', async () => {
    setPrimaryPointer('coarse');
    const { log, color } = await run(page);
    expect(log).toBe('false:false:true');
    expect(color('h')).toBe('rgb(0, 0, 0)');
    expect(color('c')).toBe('rgb(0, 0, 255)');
  });
});
