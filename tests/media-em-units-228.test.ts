/**
 * 2.17/2.18: `@media(max-width:40em)` was read as 40px (parseInt dropped the unit), so a phone never got
 * adblock.turtlecute.org's mobile rules: the gauge stayed 200px and "See the tested setups" kept its
 * desktop place (flex:0 0 auto; margin-left:auto) instead of its own indented line.
 */
import { expect, it, vi } from 'vitest';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';

async function colours(width: number): Promise<string[]> {
  const domTree = new DomTree();
  const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: new LayoutEngine(), paintEngine: new PaintEngine(), svgDecode: async () => null,
    resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn(), loadImage: vi.fn(), getPriority: vi.fn(), setMaxConcurrent: vi.fn(), on: vi.fn(), off: vi.fn(), dispose: vi.fn() },
    prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() },
    userStylesheet: () => '' } as never);
  r.setViewport(width, 800, 1);
  await r.render({ url: 'http://t.local/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0,
    body: '<html><head><style>a,b,i,u{color:blue}@media(max-width:40em){a{color:red}}@media (min-width:25rem){b{color:red}}' +
          '@media (width <= 40em){i{color:red}}@media (max-width:640px){u{color:red}}</style></head><body><a>a</a><b>b</b><i>i</i><u>u</u></body></html>' } as never,
    new AbortController().signal);
  const out = ['a', 'b', 'i', 'u'].map((t) => String((domTree.querySelector(t) as unknown as { computedStyle: Map<string, string> }).computedStyle.get('color')));
  r.dispose();
  return out;
}

it('em and rem in media queries are 16px each', async () => {
  expect(await colours(423)).toEqual(['#ff0000', '#ff0000', '#ff0000', '#ff0000']); // 423 <= 640, 423 >= 400
  expect(await colours(700)).toEqual(['#0000ff', '#ff0000', '#0000ff', '#0000ff']);
  expect(await colours(390)).toEqual(['#ff0000', '#0000ff', '#ff0000', '#ff0000']); // 390 < 400
});
