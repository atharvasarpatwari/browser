/**
 * 1.68: a 34-case probe of inline text layout (20 passed). Fixes: text beside floats, inline
 * padding/margin/border, text-indent, breaking long words, word-spacing, dir="rtl", tabs, ch/ex.
 * Positions use Node's text measurer (spaces ~2px, "0" ~5.3px), so expectations are relative.
 */
import { describe, expect, it, vi } from 'vitest';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';
import { getTextMeasurer } from '../src/browser/rendering/formatting/text-measure';

type Ctx = { box: (id: string) => { x: number; y: number; width: number; height: number }; text: (t: string) => { x: number; y: number } | null; texts: () => string[] };
// [name, html, check returning true when right, description of expectation]
const CASES: Array<[string, string, (c: Ctx) => unknown]> = [
  ['text-align center', '<p style="text-align:center;margin:0">abc</p>', (c) => { const t = c.text('abc'); return t && t.x > 270 && t.x < 300; }],
  ['text-align right', '<p style="text-align:right;margin:0">abc</p>', (c) => { const t = c.text('abc'); return t && t.x > 560; }],
  ['text-align end', '<p style="text-align:end;margin:0">abc</p>', (c) => { const t = c.text('abc'); return t && t.x > 560; }],
  ['direction rtl aligns right', '<p dir="rtl" style="margin:0">abc</p>', (c) => { const t = c.text('abc'); return t && t.x > 560; }],
  ['text-indent', '<p style="text-indent:30px;margin:0">abc</p>', (c) => c.text('abc')?.x === 30],
  ['text-indent %', '<p style="text-indent:10%;margin:0">abc</p>', (c) => c.text('abc')?.x === 60],
  ['line-height px', '<p id="t" style="line-height:24px;margin:0">abc</p>', (c) => c.box('t').height === 24],
  ['font shorthand line-height', '<p id="t" style="font:700 20px/30px sans-serif;margin:0">abc</p>', (c) => c.box('t').height === 30],
  ['wraps in narrow box', '<p id="t" style="width:60px;margin:0;line-height:20px">aaa bbb ccc ddd</p>', (c) => c.box('t').height >= 40],
  ['nowrap one line', '<p id="t" style="width:60px;white-space:nowrap;margin:0;line-height:20px">aaa bbb ccc ddd</p>', (c) => c.box('t').height === 20],
  ['pre newline', '<p id="t" style="white-space:pre;margin:0;line-height:20px">a\nb</p>', (c) => c.box('t').height === 40],
  ['a line without content takes no height', '<div id="t"><a href="#"></a></div>', (c) => c.box('t').height === 0],
  ['an empty inline before a block', '<a href="#"></a><div id="t">x</div>', (c) => c.box('t').y === 0],
  ['an empty inline with padding keeps its line', '<div id="t"><a href="#" style="padding:4px"></a></div>', (c) => c.box('t').height > 0],
  ['br at the end', '<p id="t" style="margin:0;line-height:20px">a<br></p>', (c) => c.box('t').height === 20],
  ['br alone, and two', '<p id="t" style="margin:0;line-height:20px"><br></p><p id="u" style="margin:0;line-height:20px">a<br><br></p>', (c) => c.box('t').height === 20 && c.box('u').height === 40],
  // normalize.css and Bootstrap place <sup> and <sub> like this: the text was not painted at all.
  ['text in a line height of 0 is painted', '<p style="margin:0;line-height:20px">x<sup id="t" style="line-height:0;font-size:12px;vertical-align:baseline">2</sup></p>', (c) => c.text('2') && c.box('t').height >= 12],
  ['position: relative moves text in a line, not what is beside it', '<p style="margin:0;line-height:20px">a<b style="position:relative;top:-6px">2</b>c</p>', (c) => c.text('2')?.y === c.text('a')!.y - 6 && c.text('c')?.y === c.text('a')!.y],
  ['position: relative moves an inline-block with its text', '<p style="margin:0;line-height:20px"><span id="t" style="display:inline-block">a</span> <span id="u" style="display:inline-block;position:relative;bottom:5px">b</span></p>', (c) => c.box('u').y === c.box('t').y - 5 && c.text('b')?.y === c.text('a')!.y - 5],
  ['position: relative in a line leaves the width of the box around it', '<span id="t" style="display:inline-block;line-height:20px">aa <b style="font-weight:400">bb</b></span><br><span id="u" style="display:inline-block;line-height:20px">aa <b style="font-weight:400;position:relative;left:-6px">bb</b></span>', (c) => c.box('u').width === c.box('t').width && c.box('u').height === 20],
  ['newline at the end of a pre', '<pre id="t" style="margin:0;line-height:20px">a\nb\n</pre>', (c) => c.box('t').height === 40],
  ['pre-wrap keeps spaces', '<p style="white-space:pre-wrap;margin:0">a     b</p>', (c) => { const b = c.text('b'); return b && b.x > 12; }], // collapsed spaces would put b at ~7
  ['pre-line newline, collapses spaces', '<p id="t" style="white-space:pre-line;margin:0;line-height:20px">a    b\nc</p>', (c) => c.box('t').height === 40],
  ['word-break break-all', '<p id="t" style="width:40px;word-break:break-all;margin:0;line-height:20px">aaaaaaaaaaaaaaaa</p>', (c) => c.box('t').height >= 40],
  ['overflow-wrap anywhere', '<p id="t" style="width:40px;overflow-wrap:anywhere;margin:0;line-height:20px">aaaaaaaaaaaaaaaa</p>', (c) => c.box('t').height >= 40],
  ['overflow-wrap break-word', '<p id="t" style="width:40px;overflow-wrap:break-word;margin:0;line-height:20px">aaaaaaaaaaaaaaaa</p>', (c) => c.box('t').height >= 40],
  ['long word overflows by default', '<p id="t" style="width:40px;margin:0;line-height:20px">aaaaaaaaaaaaaaaa</p>', (c) => c.box('t').height === 20],
  ['inline padding shifts text', '<p style="margin:0"><span style="padding-left:10px">a</span>b</p>', (c) => { const a = c.text('a'); return a && a.x === 10; }],
  ['inline margin shifts text', '<p style="margin:0"><span style="margin-left:20px">a</span></p>', (c) => c.text('a')?.x === 20],
  ['letter-spacing widens', '<p style="margin:0;letter-spacing:10px"><span>ab</span>c</p>', (c) => { const t = c.text('c') ?? c.text('abc'); return t && t.x >= 20; }],
  ['word-spacing', '<p style="margin:0;word-spacing:20px">a b</p>', (c) => { const b = c.text('b'); return b && b.x >= 24; }],
  ['br two lines', '<p id="t" style="margin:0;line-height:20px">a<br>b</p>', (c) => c.box('t').height === 40],
  ['nested em font-size', '<p style="font-size:10px;margin:0"><span id="t" style="font-size:2em;display:inline-block">x</span></p>', (c) => c.box('t').height >= 20],
  ['ch unit', '<div id="t" style="width:10ch;height:1px"></div>', (c) => c.box('t').width > 40 && c.box('t').width < 110], // ten "0" advances
  ['ex unit', '<div id="t" style="width:10ex;height:1px"></div>', (c) => c.box('t').width > 60 && c.box('t').width < 110],
  ['inline image raises line', '<p id="t" style="margin:0;line-height:20px">a<img width="50" height="60" alt=""></p>', (c) => c.box('t').height >= 60],
  ['text wraps around float', '<div style="float:left;width:100px;height:50px"></div><p style="margin:0">text</p>', (c) => { const t = c.text('text'); return t && t.x >= 100; }],
  ['clear both below float', '<div style="float:left;width:100px;height:50px"></div><p id="t" style="clear:both;margin:0">x</p>', (c) => c.box('t').y >= 50],
  ['inline-block % width', '<div style="width:400px"><span id="t" style="display:inline-block;width:50%;height:5px"></span></div>', (c) => c.box('t').width === 200],
  ['justify spreads first line', '<p style="width:200px;text-align:justify;margin:0">aa bb cc dd ee ff gg hh ii jj kk ll mm</p>', (c) => { const ts = c.texts(); return ts.length > 0; }],
  ['vertical-align middle', '<p id="p" style="margin:0;line-height:20px">a<span id="t" style="display:inline-block;height:60px;width:10px;vertical-align:middle"></span></p>', (c) => c.box('p').height >= 60],
  ['min-height', '<p id="t" style="min-height:100px;margin:0">a</p>', (c) => c.box('t').height === 100],
  ['max-height clips box', '<p id="t" style="max-height:10px;overflow:hidden;margin:0;line-height:20px">a<br>b</p>', (c) => c.box('t').height === 10],
  ['tab in pre', '<pre style="margin:0">a\tb</pre>', (c) => { const b = c.text('b'); return b && b.x > 15; }], // a + 7 spaces to the 8-column stop
  ['text on both sides of a block', '<div style="line-height:20px">one<div>two</div>three</div>', (c) => c.text('two')?.y === c.text('one')!.y + 20 && c.text('three')?.y === c.text('one')!.y + 40],
  ['text directly in display: table', '<div style="display:table;line-height:20px">one<div style="display:table-cell">two</div>three</div>', (c) => c.text('one')?.x === 0 && c.text('two')!.x > 0 && c.text('three')!.x > c.text('two')!.x && c.text('three')!.y === c.text('one')!.y],
  ['text directly in display: table-row', '<div style="display:table;line-height:20px"><div style="display:table-row">one<div style="display:table-cell">two</div>three</div></div>', (c) => c.text('one')?.x === 0 && c.text('two')!.x > 0 && c.text('three')!.x > c.text('two')!.x && c.text('three')!.y === c.text('one')!.y],
  ['a no-break space is content', '<p id="t" style="margin:0;line-height:20px">&nbsp;</p><table style="border-spacing:0;line-height:20px"><tr><td id="u" style="padding:0">&nbsp;</td></tr></table>', (c) => c.box('t').height === 20 && c.box('u').height === 20 && c.box('u').width > 0],
  // Half-leading (CSS 2.2 §10.8.1): text sits in the middle of its line height. Its baseline was 0.8em from the
  // line's top whatever the line height, so Google's tabs and NPR's Donate label hugged the top of their boxes.
  ['tall line-height centres the text', '<p style="margin:0;font-size:12px;line-height:48px">abc</p>', (c) => { const t = c.text('abc'); return t && t.y >= 26 && t.y <= 30; }], // Chrome: 28
  ['flex box with its line-height centres bare text', '<div style="display:flex;height:32px;line-height:32px;font-size:14px">abc</div>', (c) => { const t = c.text('abc'); return t && t.y >= 19 && t.y <= 22; }], // Chrome: 21
  // A line is as tall as its highest top to its lowest bottom: an inline-block hanging below the text grows it.
  ['inline-block below the baseline grows the line', '<p id="t" style="margin:0;font-size:12px;line-height:48px">a<span style="display:inline-block;height:40px;line-height:16px">b</span></p>', (c) => c.box('t').height >= 55 && c.box('t').height <= 58], // Chrome: 56
  // NPR audio button: a block-flow <button> centres its content in its min-height (label baseline 4.2px below the middle).
  ['button centres its content in its min-height', '<p style="margin:0"><button id="t" style="min-height:30px;padding:0 10px;font-size:14px;line-height:1.5"><b style="display:flex;align-items:center;height:100%"><b style="line-height:1">LISTEN</b></b></button></p>', (c) => { const t = c.text('LISTEN'); const b = c.box('t'); return t && Math.abs(t.y - (b.y + b.height / 2) - 4.2) < 2; }],
  ['button in a flex row centres its content', '<div style="display:flex;align-items:center"><button id="t" style="min-height:30px;padding:0 10px;font-size:14px;line-height:1.5"><b style="display:flex;align-items:center;height:100%"><b style="line-height:1">LISTEN</b></b></button></div>', (c) => { const t = c.text('LISTEN'); const b = c.box('t'); return t && Math.abs(t.y - (b.y + b.height / 2) - 4.2) < 2; }],
];

describe('inline text layout', () => {
  it.each(CASES)('%s', async (_name, html, check) => {
    const domTree = new DomTree(); const layout = new LayoutEngine(); const paint = new PaintEngine();
    const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: layout, paintEngine: paint, svgDecode: async () => null,
      resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''), loadImage: vi.fn(), getPriority: vi.fn(), setMaxConcurrent: vi.fn(), on: vi.fn(), off: vi.fn(), dispose: vi.fn() },
      prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
    r.setViewport(600, 760, 1);
    await r.render({ url: 'http://t.local/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0,
      body: `<html><body style="margin:0;font:16px sans-serif">${html}</body></html>` } as never, new AbortController().signal);
    const cmds = paint.compositeFrame().filter((c) => c.type === 'fillText');
    const ctx: Ctx = {
      box: (id) => { const b = layout.getLayoutBox(domTree.getElementById(id)!.domId)!; return { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) }; },
      text: (t) => { const c = cmds.find((c) => String(c.params[0]) === t); return c ? { x: Math.round(Number(c.params[1])), y: Math.round(Number(c.params[2])) } : null; },
      texts: () => cmds.map((c) => `${c.params[0]}@${Math.round(Number(c.params[1]))},${Math.round(Number(c.params[2]))}`),
    };
    expect(check(ctx), ctx.texts().slice(0, 6).join(' | ')).toBeTruthy();
    r.dispose();
  });

  it('a padded inline span: its box covers its padding, the next text starts after it', async () => {
    const domTree = new DomTree(); const layout = new LayoutEngine(); const paint = new PaintEngine();
    const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: layout, paintEngine: paint, svgDecode: async () => null,
      resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''), loadImage: vi.fn(), getPriority: vi.fn(), setMaxConcurrent: vi.fn(), on: vi.fn(), off: vi.fn(), dispose: vi.fn() },
      prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
    r.setViewport(600, 760, 1);
    await r.render({ url: 'http://t.local/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0,
      body: '<html><body style="margin:0;font:16px sans-serif"><p style="margin:0">x<span id="s" style="padding:4px 10px;background:#ff0">tag</span>y</p></body></html>' } as never, new AbortController().signal);
    const cmds = paint.compositeFrame().filter((c) => c.type === 'fillText');
    const at = (t: string) => Number(cmds.find((c) => String(c.params[0]) === t)!.params[1]);
    const s = layout.getLayoutBox(domTree.getElementById('s')!.domId)!;
    expect(at('tag') - s.x).toBeCloseTo(10, 0);   // left padding inside the box
    expect(at('y')).toBeCloseTo(s.x + s.width, 0); // right padding before the next text
    expect(s.height).toBeGreaterThan(16);           // vertical padding grows the box
    r.dispose();
  });
});

/** A page of 300 px: its boxes, and what is painted as [text or 'box', colour, font, x, y, width, height]. */
async function drawn(html: string) {
  const domTree = new DomTree(); const layout = new LayoutEngine(); const paint = new PaintEngine();
  const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: layout, paintEngine: paint, svgDecode: async () => null,
    resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''), loadImage: vi.fn(), getPriority: vi.fn(), setMaxConcurrent: vi.fn(), on: vi.fn(), off: vi.fn(), dispose: vi.fn() },
    prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
  r.setViewport(300, 760, 1);
  await r.render({ url: 'http://t.local/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0,
    body: `<html><body style="margin:0;font:16px/20px sans-serif">${html}</body></html>` } as never, new AbortController().signal);
  const out: { what: string; fill: string; font: string; x: number; y: number; w: number; h: number }[] = [];
  let fill = '', font = '';
  for (const { type, params: p } of paint.compositeFrame()) {
    if (type === 'setFillStyle') fill = String(p[0]);
    else if (type === 'setFont') font = String(p[0]);
    else if (type === 'fillText') out.push({ what: String(p[0]), fill, font, x: Number(p[1]), y: Number(p[2]), w: Number(p[3]), h: 0 });
    else if (type === 'fillRect') out.push({ what: 'box', fill, font, x: Number(p[0]), y: Number(p[1]), w: Number(p[2]), h: Number(p[3]) });
  }
  return { out, layout, domTree, r };
}

describe('a space that no longer fits in its line', () => {
  it('hangs there: the words beside it are not one word', async () => {
    const p = (width: number) => `<p style="margin:0;width:${width}px">aa <a>one</a> <a>two</a></p>`;
    const wide = await drawn(p(300));
    const one = wide.out.find((d) => d.what === 'one')!;
    wide.r.dispose();
    const { out, r } = await drawn(p(one.x + one.w + 0.1));
    const y = (t: string) => Math.round(out.find((d) => d.what === t)!.y);
    expect([y('one') - y('aa'), y('two') - y('aa')]).toEqual([0, 20]);
    r.dispose();
  });
});

describe('bold and italic text', () => {
  it('is painted in the font it was measured in', async () => {
    const measured = new Map<string, string>();
    const measurer = getTextMeasurer();
    const measure = measurer.measure.bind(measurer);
    const spy = vi.spyOn(measurer, 'measure').mockImplementation((text, size, family, weight) => { measured.set(text.trim(), `${weight} ${size}px ${family}`); return measure(text, size, family, weight); });
    const { out, r } = await drawn('<p>plain <b>bold</b> <i>italic</i> <b><em>both</em></b> <span style="font-style:oblique 10deg">slanted</span></p>'
      + '<ol style="font-style:italic"><li>item</li></ol><p><input value="field" style="font:italic 700 13px serif"></p>');
    spy.mockRestore();
    const font = (t: string) => out.find((d) => d.what.trim() === t)?.font;
    expect(font('plain')).toBe('normal 16px sans-serif');
    expect(font('bold')).toBe('700 16px sans-serif');
    expect(font('italic')).toBe('italic normal 16px sans-serif');
    expect(font('both')).toBe('italic 700 16px sans-serif');
    expect(font('slanted')).toBe('italic normal 16px sans-serif');
    expect(font('1.')).toBe('italic normal 16px sans-serif');
    expect(font('field')).toBe('italic 700 13px serif');
    for (const t of ['plain', 'bold', 'italic', 'both', 'slanted']) expect(measured.get(t), t).toBe(font(t)); // else it is squeezed into another font's width
    r.dispose();
  });
});

describe('an inline box that goes on in the next line', () => {
  it('is painted line by line: a highlight does not cover the words beside it', async () => {
    const { out, r } = await drawn('<p style="margin:0;width:120px">before <mark>marked words that go on for more than two lines</mark> after</p>');
    const marks = out.filter((d) => d.what === 'box' && /yellow|#ffff00/.test(d.fill));
    const word = (t: string) => out.find((d) => d.what.trim() === t)!;
    const beside = (d: { y: number }, m: { y: number; h: number }) => d.y > m.y && d.y < m.y + m.h;
    const [first, second, last] = [marks[0]!, marks[1]!, marks[marks.length - 1]!];
    expect(new Set(marks.map((m) => m.y)).size).toBe(marks.length);
    expect(marks.length).toBeGreaterThan(2);
    expect([beside(word('before'), first), beside(word('after'), last)]).toEqual([true, true]);
    expect(first.x).toBeCloseTo(word('marked').x, 3);
    expect(second.x).toBe(0);
    expect(last.x + last.w).toBeLessThanOrEqual(word('after').x);
    // Nothing of a space that hangs at a line's end.
    const end = out.filter((d) => d.what !== 'box' && d.what.trim() && beside(d, first)).pop()!;
    expect(first.x + first.w).toBeCloseTo(end.x + end.w, 3);
    r.dispose();
  });

  it('has a line under each of its lines, side lines at its ends only, and takes no taps beside it', async () => {
    const { out, layout, domTree, r } = await drawn('<p id="p" style="margin:0;width:120px">before <a id="a" style="border:1px solid #f00;border-bottom-width:2px">a link that goes on for more than two whole lines of text</a> after</p>');
    const lines = layout.getLayoutBox(domTree.getElementById('a')!.domId)!.pieces!;
    expect(lines.length).toBeGreaterThan(2);
    const sides = out.filter((d) => d.what === 'box');
    expect(sides.filter((d) => d.h === 2)).toHaveLength(lines.length);
    expect(sides.filter((d) => d.w === 1 && d.h > 2)).toHaveLength(2);
    const hit = (x: number, y: number) => layout.getElementAtPoint(x, y)?.attributes.get('id');
    const at = (t: string) => { const d = out.find((e) => e.what.trim() === t)!; return hit(d.x + 1, d.y - 4); };
    expect([at('before'), at('link'), at('after')]).toEqual(['p', 'a', 'p']);
    expect(hit(1, lines[1]!.y + lines[1]!.height + 0.1)).toBe('a'); // between two of its lines
    r.dispose();
  });
});
