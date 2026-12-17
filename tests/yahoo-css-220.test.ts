/**
 * 2.20: three CSS bugs behind Yahoo's broken layout on the OnePlus Pad.
 * 1. An escaped quote in a class name (`\'`, Tailwind's `bg-[url('…')]`) was taken for a string start and
 *    swallowed the rest of the stylesheet: Yahoo lost 2,269 of 4,745 rules, `md:hidden` among them.
 * 2. Tailwind v3's `translate(x,y) rotate(0) skewX(0) skewY(0) scaleX(1) scaleY(1)` was not "only
 *    translations", so no `translate-*` class moved anything: the slide-out menu stayed open.
 * 3. CSS nesting: `.p { @media (q) { … } }` was joined into the selector (dropped since 2.19, an endless
 *    loop before), and selector lists were joined as text (`.a, .b { .c {} }` styled `.a` itself).
 * Runs through PageRenderer, the engine's real style and layout path.
 */
import { describe, expect, it, vi } from 'vitest';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';

async function page(css: string, body: string, width = 800) {
  const domTree = new DomTree();
  const layout = new LayoutEngine();
  const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: layout, paintEngine: new PaintEngine(), svgDecode: async () => null,
    resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''), loadImage: vi.fn(), getPriority: vi.fn(), setMaxConcurrent: vi.fn(), on: vi.fn(), off: vi.fn(), dispose: vi.fn() },
    prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
  r.setViewport(width, 700, 1);
  await r.render({ url: 'http://t.local/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0, body: `<html><head><style>${css}</style></head><body style="margin:0">${body}</body></html>` } as never, new AbortController().signal);
  const el = (id: string) => domTree.getElementById(id)!;
  return {
    color: (id: string) => {
      const v = (el(id).computedStyle?.get('color') ?? '').replace(/\s+/g, '').toLowerCase();
      return v === '#ff0000' || v === 'red' || v === 'rgb(255,0,0)' ? 'red' : v;
    },
    display: (id: string) => el(id).computedStyle?.get('display'),
    x: (id: string) => layout.getLayoutBox(el(id).domId)!.x,
  };
}
const colors = async (css: string, body: string, width = 800) => (await page(css, body, width)).color;

describe('an escaped quote, brace or semicolon in a selector', () => {
  it("Yahoo's shape: the rules after an escaped quote are still read", async () => {
    const css = ".bg-\\[url\\(\\'https\\:\\/\\/s\\.yimg\\.com\\/x\\.png\\'\\)\\]{color:red}"
      + '.b{color:red}@media (min-width:768px){.md\\:hidden{display:none}}';
    const p = await page(css, `<p id="u" class="bg-[url('https://s.yimg.com/x.png')]">x</p><p id="b" class="b">x</p><p id="h" class="md:hidden">x</p>`);
    expect(p.color('u')).toBe('red');
    expect(p.color('b')).toBe('red');
    expect(p.display('h')).toBe('none');
  });

  it('escaped double quote, braces and semicolon', () => {
    const rules = new CssParser().parseStylesheet('.x\\"y{color:red}.c\\{d\\}{color:red}.e\\;f{color:red}.z{color:blue}').rules;
    expect(rules).toHaveLength(4);
  });

  it('quotes inside strings and an escaped backslash before a real quote still work', () => {
    const rules = new CssParser().parseStylesheet(".q::before{content:'it\\'s'}.w{font-family:\"a\\\"b\"}.v\\\\{color:red}.u{color:blue}").rules;
    expect(rules.map((r) => r.selector)).toEqual(['*.q::before', '*.w', '*.v\\\\', '*.u']);
    expect(rules[0]!.declarations.get('content')).toBe("'it\\'s'");
  });
});

describe("Tailwind v3's translate chain moves the box", () => {
  const TW = '*{--tw-translate-x:0;--tw-translate-y:0;--tw-rotate:0;--tw-skew-x:0;--tw-skew-y:0;--tw-scale-x:1;--tw-scale-y:1}'
    + '.-translate-x-full{transform:translate(var(--tw-translate-x),var(--tw-translate-y)) rotate(var(--tw-rotate)) skewX(var(--tw-skew-x)) skewY(var(--tw-skew-y)) scaleX(var(--tw-scale-x)) scaleY(var(--tw-scale-y))}'
    + '.-translate-x-full{--tw-translate-x:-100%}';

  it("Yahoo's slide-out menu sits off screen", async () => {
    const p = await page(TW, '<nav id="n" class="-translate-x-full" style="position:fixed;left:0;top:0;width:320px;height:100px"></nav>');
    expect(p.x('n')).toBe(-320);
  });

  it('a real rotation or scale still blocks the shortcut (not drawn)', async () => {
    const p = await page('', '<div id="r" style="width:100px;height:10px;transform:translate(50px,0) rotate(10deg)"></div><div id="s" style="width:100px;height:10px;transform:translateX(50px) scale(1.5)"></div>');
    expect(p.x('r')).toBe(0);
    expect(p.x('s')).toBe(0);
  });
});

describe('CSS nesting: an at-rule nested in a style rule wraps the rule', () => {
  it('@media inside a rule applies only when the query matches', async () => {
    const css = '.card { color: black; @media (min-width: 768px) { color: red; } }';
    expect((await colors(css, '<div id="c" class="card">x</div>', 1000))('c')).toBe('red');
    expect((await colors(css, '<div id="c" class="card">x</div>', 500))('c')).not.toBe('red');
  });

  it("Yahoo's shape: @media inside a nested rule", async () => {
    const css = '#home [class*="stream-"] .cube { color: blue; .t { color: black; @media (min-width:640px) { color: red; } } }';
    const html = '<div id="home"><div class="stream-x"><div class="cube"><span id="t" class="t">x</span></div></div></div>';
    expect((await colors(css, html, 1000))('t')).toBe('red');
    expect((await colors(css, html, 500))('t')).not.toBe('red');
  });

  it('@supports inside a rule', async () => {
    expect((await colors('.a { color: black; @supports (display: grid) { color: red; } }', '<p id="a" class="a">x</p>'))('a')).toBe('red');
  });

  it('a rule inside a nested @media', async () => {
    const css = '.p { @media (min-width: 100px) { .c { color: red; } } }';
    expect((await colors(css, '<div class="p"><span id="c" class="c">x</span></div>'))('c')).toBe('red');
  });
});

describe('CSS nesting: selector lists multiply out', () => {
  it('a parent list does not style the parent itself', async () => {
    const get = await colors('.a, .b { .c { color: red; } }',
      '<div id="a" class="a"><span id="c1" class="c">x</span></div><div class="b"><span id="c2" class="c">x</span></div>');
    expect(get('a')).not.toBe('red');
    expect(get('c1')).toBe('red');
    expect(get('c2')).toBe('red');
  });

  it('a nested list nests every item', async () => {
    const get = await colors('.p { .x, .y { color: red; } }', '<span id="out" class="y">x</span><div class="p"><span id="in" class="y">x</span></div>');
    expect(get('out')).not.toBe('red');
    expect(get('in')).toBe('red');
  });

  it('& with a parent list', async () => {
    const get = await colors('.a, .b { &.on { color: red; } }', '<p id="bon" class="b on">x</p><p id="on" class="on">x</p>');
    expect(get('bon')).toBe('red');
    expect(get('on')).not.toBe('red');
  });
});
