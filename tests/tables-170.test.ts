/**
 * 1.70: a 20-case probe of table layout (11 passed) plus the parser's column groups. Fixes:
 * <colgroup>/<col>/<caption> parsing, border-collapse default, explicit and % cell widths, rowspan
 * placement and heights, header/footer group order, <col> widths, vertical-align in cells.
 */
import { describe, expect, it, vi } from 'vitest';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';
import { overflowClipRect } from '../src/browser/rendering/clip';

type B = { x: number; y: number; width: number; height: number };
const CASES: Array<[string, string, (b: (id: string) => B) => unknown]> = [
  ['width 100% table', '<table id="t" style="width:100%;border-spacing:0"><tr><td>a</td></tr></table>', (b) => b('t').width === 600],
  ['two equal cells in fixed-width table', '<table style="width:400px;border-spacing:0;table-layout:fixed"><tr><td id="a">a</td><td id="c">b</td></tr></table>', (b) => b('a').width === 200 && b('c').x === 200],
  ['explicit cell width', '<table style="width:400px;border-spacing:0"><tr><td id="a" style="width:100px">a</td><td id="c">b</td></tr></table>', (b) => b('a').width === 100 && b('c').width === 300],
  ['% cell width', '<table style="width:400px;border-spacing:0"><tr><td id="a" style="width:25%">a</td><td>b</td></tr></table>', (b) => b('a').width === 100],
  ['colspan', '<table style="width:300px;border-spacing:0;table-layout:fixed"><tr><td>a</td><td>b</td><td>c</td></tr><tr><td id="s" colspan="2">x</td><td>y</td></tr></table>', (b) => b('s').width === 200],
  ['rowspan', '<table style="border-spacing:0"><tr><td id="r" rowspan="2" style="height:10px">a</td><td style="height:30px">b</td></tr><tr><td style="height:30px">c</td></tr></table>', (b) => b('r').height >= 60],
  ['rowspan pushes next row cell right', '<table style="border-spacing:0;table-layout:fixed;width:200px"><tr><td rowspan="2">a</td><td>b</td></tr><tr><td id="c">c</td></tr></table>', (b) => b('c').x === 100],
  ['row height = tallest cell', '<table style="border-spacing:0"><tr><td id="a">a</td><td style="height:50px">b</td></tr></table>', (b) => b('a').height === 50],
  ['border-spacing', '<table style="border-spacing:10px;table-layout:fixed;width:230px"><tr><td id="a">a</td><td id="c">b</td></tr></table>', (b) => b('a').x === 10 && b('c').x === 120],
  ['border-collapse no spacing', '<table style="border-collapse:collapse;width:200px;table-layout:fixed"><tr><td id="a">a</td><td id="c">b</td></tr></table>', (b) => b('c').x === 100],
  ['cell padding', '<table style="border-spacing:0"><tr><td id="a" style="padding:10px;line-height:20px">a</td></tr></table>', (b) => b('a').height === 40],
  ['caption above', '<table style="border-spacing:0"><caption id="cap" style="line-height:20px">C</caption><tr><td id="a">a</td></tr></table>', (b) => b('a').y >= 20],
  ['thead/tbody/tfoot order', '<table style="border-spacing:0"><tfoot><tr><td id="f" style="line-height:20px">f</td></tr></tfoot><tbody><tr><td id="m" style="line-height:20px">m</td></tr></tbody><thead><tr><td id="h" style="line-height:20px">h</td></tr></thead></table>', (b) => b('h').y < b('m').y && b('m').y < b('f').y],
  ['auto layout: wide content gets more', '<table style="width:400px;border-spacing:0"><tr><td id="a">a</td><td id="c">a much longer cell with many words in it</td></tr></table>', (b) => b('c').width > b('a').width],
  ['table shrinks to content', '<table id="t" style="border-spacing:0"><tr><td>ab</td></tr></table>', (b) => b('t').width < 100],
  ['margin auto centres table', '<table id="t" style="width:200px;margin:0 auto;border-spacing:0"><tr><td>a</td></tr></table>', (b) => b('t').x === 200],
  ['display:table on divs', '<div style="display:table;width:200px"><div style="display:table-row"><div id="a" style="display:table-cell">a</div><div id="c" style="display:table-cell">b</div></div></div>', (b) => b('c').x > 0 && b('c').y === b('a').y],
  ['vertical-align middle cell', '<table style="border-spacing:0"><tr><td style="height:100px;vertical-align:middle"><span id="s" style="display:inline-block;height:20px;width:5px"></span></td></tr></table>', (b) => b('s').y >= 35 && b('s').y <= 45],
  ['margins don\'t apply to cells', '<table id="t" style="border-spacing:0;line-height:20px"><tr><td id="a" style="margin:12px 0">a</td></tr></table>', (b) => b('a').y === 0 && b('t').height === 20],
  ['empty cells still take width', '<table style="width:300px;border-spacing:0;table-layout:fixed"><tr><td></td><td id="c">x</td><td></td></tr></table>', (b) => b('c').x === 100],
  // Collapsed borders: one line an edge. Every cell drew its own, so tables had double lines, and rows drew none.
  ['border-collapse: lines count once', '<table id="t" style="border-collapse:collapse;line-height:20px"><tr><td id="a" style="border:1px solid">a</td><td id="c" style="border:1px solid">b</td></tr><tr><td id="d" style="border:1px solid">c</td><td style="border:1px solid">d</td></tr></table>', (b) => b('t').height === 43 && b('d').y === 21 && b('c').x === b('a').width],
  ['border-collapse: the table\'s own border is one of them', '<table id="t" style="border:1px solid;border-collapse:collapse;line-height:20px"><tr><td id="a" style="border:3px solid">a</td></tr></table>', (b) => b('t').height === 26 && b('a').x === 0],
  ['border-collapse: a row\'s line takes room', '<table id="t" style="border-collapse:collapse;line-height:20px"><tr style="border-bottom:2px solid"><td>a</td></tr><tr style="border-bottom:2px solid"><td id="d">b</td></tr></table>', (b) => b('t').height === 44 && b('d').y === 20],
  ['separate borders: rows have none', '<table id="t" style="border-spacing:0;line-height:20px"><tr style="border-bottom:2px solid"><td>a</td></tr></table>', (b) => b('t').height === 20],
  ['rows and row groups have a box', '<table style="border-spacing:2px;line-height:20px"><tbody id="g"><tr><td>a</td><td>b</td></tr><tr id="r"><td id="a" style="width:20px">c</td><td id="c" style="width:30px">d</td></tr></tbody></table>', (b) => b('r').x === 2 && b('r').y === 24 && b('r').height === 20 && b('r').width === b('a').width + 2 + b('c').width && b('g').y === 2 && b('g').height === 42],
  ['cells Nova adds itself: each table has its own', '<div id="t" style="display:table">ab</div><div id="u" style="display:table">a much longer text than that</div>', (b) => b('u').width > 3 * b('t').width],
  ['col width', '<table style="border-spacing:0;table-layout:fixed;width:300px"><colgroup><col style="width:200px"><col></colgroup><tr><td id="a">a</td><td>b</td></tr></table>', (b) => b('a').width === 200],
];

describe('table layout', () => {
  it.each(CASES)('%s', async (_name, html, check) => {
    const domTree = new DomTree(); const layout = new LayoutEngine();
    const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: layout, paintEngine: new PaintEngine(), svgDecode: async () => null,
      resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''), loadImage: vi.fn(), getPriority: vi.fn(), setMaxConcurrent: vi.fn(), on: vi.fn(), off: vi.fn(), dispose: vi.fn() },
      prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
    r.setViewport(600, 760, 1);
    await r.render({ url: 'http://t.local/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0,
      body: `<html><head><style>td,th{padding:0}</style></head><body style="margin:0;font:16px sans-serif">${html}</body></html>` } as never, new AbortController().signal);
    const b = (id: string): B => { const x = layout.getLayoutBox(domTree.getElementById(id)!.domId)!; return { x: Math.round(x.x), y: Math.round(x.y), width: Math.round(x.width), height: Math.round(x.height) }; };
    expect(check(b)).toBeTruthy();
    r.dispose();
  });
});

/** Boxes [x, y, width, height] as Chrome lays them out in a page 600 px wide (measured 2026-12-25). <i> is 30×10 and <b> 90×10, so no font counts. */
const AS_IN_CHROME: Array<[string, string, Record<string, number[]>]> = [
  ['auto margins centre a table without a width', '<table id="t" style="margin:0 auto"><tr><td id="a"><b></b></td></tr></table>', { t: [252, 0, 96, 16], a: [254, 2, 92, 12] }],
  ['margin-left: auto puts it at the right', '<table id="t" style="margin-left:auto"><tr><td id="a"><b></b></td></tr></table>', { t: [504, 0, 96, 16], a: [506, 2, 92, 12] }],
  ['auto margins: wider than the page it starts at the left', '<table id="t" style="margin:0 auto"><tr><td id="a"><div style="width:700px;height:10px"></div></td></tr></table>', { t: [0, 0, 706, 16], a: [2, 2, 702, 12] }],
  ['<center> centres a table', '<center><table id="t"><tr><td id="a"><b></b></td></tr></table></center>', { t: [252, 0, 96, 16], a: [254, 2, 92, 12] }],
  ['a centred table takes its captions and positioned boxes along', '<table id="t" style="margin:0 auto"><caption id="k"><i></i></caption><tr><td id="a"><b></b><div id="s" style="position:absolute;width:5px;height:5px"></div></td></tr></table>', { t: [252, 0, 96, 26], k: [252, 0, 96, 10], a: [254, 12, 92, 12], s: [255, 23, 5, 5] }],
  ['position: absolute keeps the rows', '<div style="position:relative;width:400px;height:200px"><table id="t" style="position:absolute;right:10px;top:20px"><tr id="r"><td id="a"><b></b></td><td id="c"><i></i></td></tr><tr id="q"><td id="d"><i></i></td></tr></table></div>', { t: [260, 20, 130, 30], r: [262, 22, 126, 12], a: [262, 22, 92, 12], c: [356, 22, 32, 12], q: [262, 36, 126, 12], d: [262, 36, 92, 12] }],
  ['position: fixed keeps the rows', '<table id="t" style="position:fixed;right:0;top:0"><tr id="r"><td id="a"><b></b></td></tr><tr id="q"><td id="d"><i></i></td></tr></table>', { t: [504, 0, 96, 30], r: [506, 2, 92, 12], a: [506, 2, 92, 12], q: [506, 16, 92, 12], d: [506, 16, 92, 12] }],
  ['between two insets a table is as wide as its cells, and auto margins centre it', '<div style="position:relative;width:400px;height:200px"><table id="t" style="position:absolute;left:0;right:0;top:0;bottom:0;margin:0 auto"><tr><td id="a"><b></b></td></tr></table></div>', { t: [152, 0, 96, 16], a: [154, 2, 92, 12] }],
  ['a positioned table has the room beside its offset', '<div style="position:relative;width:300px;height:100px"><table id="t" style="position:absolute;left:20px"><tr><td id="a" style="width:100%"><i></i></td><td id="c"><i></i></td></tr></table></div>', { t: [20, 0, 280, 16], a: [22, 2, 242, 12], c: [266, 2, 32, 12] }],
  ['and is never narrower than its cells', '<div style="position:relative;width:300px;height:100px"><table id="t" style="position:absolute;right:0;width:20px"><tr><td id="a"><b></b></td></tr></table></div>', { t: [204, 0, 96, 16], a: [206, 2, 92, 12] }],
  ['height: 100% of a positioned table goes to its rows', '<div style="position:relative;width:300px;height:100px"><table id="t" style="position:absolute;left:0;height:100%"><tr><td id="a"><b></b></td></tr></table></div>', { t: [0, 0, 96, 100], a: [2, 2, 92, 96] }],
  ['flex row: a table with a caption is as wide as its cells', '<div style="display:flex"><table id="t"><caption id="k"><i></i></caption><tr><td id="a"><b></b></td></tr></table><div id="n"><i></i></div></div>', { t: [0, 0, 96, 26], k: [0, 0, 96, 10], a: [2, 12, 92, 12], n: [96, 0, 30, 26] }],
  ['flex row: display: table with one cell', '<div style="display:flex"><div id="t" style="display:table"><div id="a" style="display:table-cell"><b></b></div></div><div id="n"><i></i></div></div>', { t: [0, 0, 90, 10], a: [0, 0, 90, 10], n: [90, 0, 30, 10] }],
  ['flex row: loose content in display: table', '<div style="display:flex"><div id="t" style="display:table"><b></b><div id="a" style="display:table-cell"><i></i></div></div><div id="n"><i></i></div></div>', { t: [0, 0, 120, 10], a: [90, 0, 30, 10], n: [120, 0, 30, 10] }],
  ['flex row: a table is never narrower than its cells', '<div style="display:flex"><table id="t" style="width:20px;margin:0 auto"><tr><td id="a"><b></b></td></tr></table><div id="n"><i></i></div></div>', { t: [237, 0, 96, 16], a: [239, 2, 92, 12], n: [570, 0, 30, 16] }],
  ['flex column: stretched, a table is as wide as the column', '<div style="display:flex;flex-direction:column"><table id="t"><tr><td id="a"><b></b></td></tr></table><div id="n"><i></i></div></div>', { t: [0, 0, 600, 16], a: [2, 2, 596, 12], n: [0, 16, 600, 10] }],
  ['flex column: centred, a table is as wide as its cells', '<div style="display:flex;flex-direction:column;align-items:center"><table id="t"><tr><td id="a"><b></b></td></tr></table><div id="n"><i></i></div></div>', { t: [252, 0, 96, 16], a: [254, 2, 92, 12], n: [285, 16, 30, 10] }],
  ['flex column: a percentage in an item counts for its height', '<div style="display:flex;flex-direction:column"><div id="o"><p id="p" style="width:50%;margin:0;aspect-ratio:3"></p></div><div id="n"><i></i></div></div>', { o: [0, 0, 600, 100], p: [0, 0, 300, 100], n: [0, 100, 600, 10] }],
  ['grid: auto margins count once', '<div style="display:grid"><table id="t" style="margin:0 auto"><tr><td id="a"><b></b></td></tr></table></div>', { t: [252, 0, 96, 16], a: [254, 2, 92, 12] }],
  ['min-width: 100% does not widen the box around a table', '<div id="o" style="display:inline-block"><table id="t" style="min-width:100%"><tr><td id="a"><b></b></td></tr></table></div>', { o: [0, 0, 96, 16], t: [0, 0, 96, 16], a: [2, 2, 92, 12] }],
  ['fixed layout: a width: 100% table takes all the room there is', '<div id="o" style="float:left"><table id="t" style="width:100%;table-layout:fixed"><tr><td id="a"><b></b></td><td id="c"><i></i></td></tr></table></div>', { o: [0, 0, 600, 16], t: [0, 0, 600, 16], a: [2, 2, 297, 12], c: [301, 2, 297, 12] }],
  ['content of a row that is not a cell gets one', '<div id="t" style="display:table"><div id="r" style="display:table-row"><i id="x"></i><div id="c" style="display:table-cell"><b></b></div><b id="y"></b></div></div>', { t: [0, 0, 210, 10], r: [0, 0, 210, 10], x: [0, 0, 30, 10], c: [30, 0, 90, 10], y: [120, 0, 90, 10] }],
  ['content of a table that is not a row gets one', '<div id="t" style="display:table"><i id="x"></i><b id="y"></b><div id="r" style="display:table-row"><div id="a" style="display:table-cell"><i></i></div></div><i id="z"></i></div>', { t: [0, 0, 90, 40], x: [0, 0, 30, 10], y: [0, 10, 90, 10], r: [0, 20, 90, 10], a: [0, 20, 90, 10], z: [0, 30, 30, 10] }],
  ['cells without a row share one', '<div id="t" style="display:table"><div id="a" style="display:table-cell"><b></b></div><div id="c" style="display:table-cell"><i></i></div></div>', { t: [0, 0, 120, 10], a: [0, 0, 90, 10], c: [90, 0, 30, 10] }],
  ['width and height of a cell leave out its padding and border', '<table id="t"><tr><td id="a" style="width:100px;height:50px;padding:10px"><i></i></td><td id="c" style="width:100px;height:40px;padding:10px;border:5px solid"><i></i></td></tr></table>', { t: [0, 0, 256, 74], a: [2, 2, 120, 70], c: [124, 2, 130, 70] }],
  ['box-sizing: border-box counts them in', '<table id="t"><tr><td id="a" style="width:100px;height:50px;padding:10px;box-sizing:border-box"><i></i></td></tr></table>', { t: [0, 0, 104, 54], a: [2, 2, 100, 50] }],
  ['two specified widths share the spare room in proportion', '<table id="t" style="width:600px;border-spacing:0"><tr><td id="a" style="width:98px"><i></i></td><td id="c" style="width:198px"><i></i></td></tr></table>', { t: [0, 0, 600, 12], a: [0, 0, 200, 12], c: [200, 0, 400, 12] }],
  ['too little room: both shrink towards their contents', '<table id="t" style="width:300px;border-spacing:0"><tr><td id="a" style="width:198px"><i></i></td><td id="c" style="width:298px"><i></i></td></tr></table>', { t: [0, 0, 300, 12], a: [0, 0, 123, 12], c: [123, 0, 177, 12] }],
  ['an auto column takes the spare room, even an empty one', '<table id="t" style="width:100%;border-spacing:0"><tr><td id="a" style="width:98px"><i></i></td><td id="c" style="padding:0"></td><td id="d" style="width:98px"><i></i></td></tr></table>', { t: [0, 0, 600, 12], a: [0, 0, 100, 12], c: [100, 0, 400, 12], d: [500, 0, 100, 12] }],
  ['the height of a table is shared by its rows in proportion', '<table id="t" style="height:206px;border-spacing:2px"><tr id="r"><td><div style="height:48px"></div></td></tr><tr id="q"><td><div style="height:98px"></div></td></tr></table>', { t: [0, 0, 6, 206], r: [2, 2, 2, 67], q: [2, 71, 2, 133] }],
  ['min-width of a cell', '<table id="t"><tr><td id="a" style="min-width:60px"><i></i></td><td id="c"><i></i></td></tr></table>', { t: [0, 0, 100, 16], a: [2, 2, 62, 12], c: [66, 2, 32, 12] }],
  ['a width: 100% field counts with its own width', '<table id="t"><tr><td id="a"><input type="checkbox" style="width:100%;margin:0;vertical-align:top"></td><td id="c"><b></b></td></tr></table>', { t: [0, 0, 113, 26], a: [2, 2, 15, 22], c: [19, 2, 92, 22] }],
  ['a caption wraps to the table, outside its border', '<table id="t" style="border:5px solid"><caption id="k"><i></i></caption><tr><td id="a"><b></b></td></tr></table>', { t: [0, 0, 106, 36], k: [0, 0, 106, 10], a: [7, 17, 92, 12] }],
  ['a rowspan ends with its row group', '<table id="t"><thead><tr><td id="a" rowspan="2"><b></b></td><td id="c"><i></i></td></tr></thead><tbody><tr><td id="d"><i></i></td><td id="e"><i></i></td></tr></tbody></table>', { t: [0, 0, 130, 30], a: [2, 2, 92, 12], c: [96, 2, 32, 12], d: [2, 16, 92, 12], e: [96, 16, 32, 12] }],
  ['rowspan="0" goes on to the end of its row group', '<table id="t"><tbody><tr><td id="a" rowspan="0"><b></b></td><td id="c"><i></i></td></tr><tr><td id="d"><i></i></td></tr></tbody><tbody><tr><td id="e"><i></i></td></tr></tbody></table>', { t: [0, 0, 130, 44], a: [2, 2, 92, 26], c: [96, 2, 32, 12], d: [96, 16, 32, 12], e: [2, 30, 92, 12] }],
  ['a colspan wider than the table adds no columns', '<table id="t"><tr><td id="a" colspan="999999999"><b></b></td></tr><tr><td id="c"><i></i></td><td id="d"><i></i></td></tr></table>', { t: [0, 0, 96, 30], a: [2, 2, 92, 12], c: [2, 16, 45, 12], d: [49, 16, 45, 12] }],
  ['a <col> with a width is a column without any cell', '<table id="t"><col style="width:100px"><col style="width:50px"><tr><td id="a"><i></i></td></tr></table>', { t: [0, 0, 156, 16], a: [2, 2, 100, 12] }],
  ['a table in a cell of a collapsed table has its own spacing', '<table id="t" style="border-collapse:collapse"><tr><td id="a"><table id="u"><tr><td id="c"><i></i></td><td id="d"><i></i></td></tr></table></td></tr></table>', { t: [0, 0, 72, 18], a: [0, 0, 72, 18], u: [1, 1, 70, 16], c: [3, 3, 32, 12], d: [37, 3, 32, 12] }],
  ['collapsed: half of each line belongs to the cell', '<table id="t" style="border-collapse:collapse"><tr><td id="a" style="width:100px;height:40px;padding:10px;border:4px solid"><i></i></td></tr></table>', { t: [0, 0, 128, 68] }],
  ['a positioned box has the room beside its offset', '<div style="position:relative;width:300px;height:100px"><div id="t" style="position:absolute;left:100px"><div id="a" style="float:left;width:120px;height:10px"></div><div id="c" style="float:left;width:120px;height:10px"></div></div></div>', { c: [100, 10, 120, 10] }],
  ['a popup in a flexbox is not in it: a percentage widens its table', '<div style="display:flex"><div id="o" style="position:absolute"><table id="t"><tr><td id="a" style="width:20%"><i></i></td><td id="c"><b></b></td></tr></table></div></div>', { o: [0, 0, 166, 16], t: [0, 0, 166, 16], a: [2, 2, 32, 12], c: [36, 2, 128, 12] }],
];

describe('tables lie where Chrome puts them', () => {
  it.each(AS_IN_CHROME)('%s', async (_name, html, want) => {
    const domTree = new DomTree(); const layout = new LayoutEngine();
    const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: layout, paintEngine: new PaintEngine(), svgDecode: async () => null,
      resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''), loadImage: vi.fn(), getPriority: vi.fn(), setMaxConcurrent: vi.fn(), on: vi.fn(), off: vi.fn(), dispose: vi.fn() },
      prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
    r.setViewport(600, 760, 1);
    await r.render({ url: 'http://t.local/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0,
      body: `<!DOCTYPE html><html><head><style>i{display:block;width:30px;height:10px}b{display:block;width:90px;height:10px}</style></head><body style="margin:0;font:16px/20px sans-serif">${html}</body></html>` } as never, new AbortController().signal);
    const box = (id: string) => { const b = layout.getLayoutBox(domTree.getElementById(id)!.domId); return b && [b.x, b.y, b.width, b.height].map(Math.round); };
    expect(Object.fromEntries(Object.keys(want).map((id) => [id, box(id)]))).toEqual(want);
    r.dispose();
  });

  it('a table asks for less in a flexbox: its kept width goes when the element around it becomes one', async () => {
    const domTree = new DomTree(); const layout = new LayoutEngine({ viewportWidth: 600, viewportHeight: 760, defaultFontSize: 16 });
    const doc = domTree.buildFromHtml(new HtmlParser().parse('<html><body><div id="w"><div id="o"><table id="t"><tbody id="g"><tr id="r"><td id="a"><i id="i"></i></td><td id="c"><i id="b"></i></td></tr></tbody></table></div></div></body></html>').document);
    const style = (id: string, s: Record<string, string>) => domTree.setComputedStyle(domTree.getElementById(id)!, new Map(Object.entries(s)));
    style('w', { display: 'block' }); style('o', { display: 'block', float: 'left' }); style('t', { display: 'table' }); style('g', { display: 'table-row-group' }); style('r', { display: 'table-row' });
    style('a', { display: 'table-cell', width: '20%' }); style('c', { display: 'table-cell' });
    style('i', { display: 'block', width: '30px', height: '10px' }); style('b', { display: 'block', width: '90px', height: '10px' });
    layout.layout(doc, domTree); domTree.clearMutations();
    const width = () => layout.getLayoutBox(domTree.getElementById('t')!.domId)!.width;
    expect(width()).toBe(150);
    style('w', { display: 'flex' });
    layout.layoutIncremental(doc, domTree);
    expect(width()).toBe(120);
  });

  it.each(['table', 'table-row', 'flex'])('a tap on text directly in display: %s is for that element, not for the box made up around it', (display) => {
    const domTree = new DomTree(); const layout = new LayoutEngine({ viewportWidth: 600, viewportHeight: 760, defaultFontSize: 16 });
    const doc = domTree.buildFromHtml(new HtmlParser().parse('<html><body><div id="t">some text</div></body></html>').document);
    domTree.setComputedStyle(domTree.getElementById('t')!, new Map([['display', display]]));
    layout.layout(doc, domTree);
    expect(layout.getElementAtPoint(5, 5)?.attributes.get('id')).toBe('t');
  });

  it('a made-up cell draws the frame of its table in the new colour', () => {
    const domTree = new DomTree(); const layout = new LayoutEngine({ viewportWidth: 600, viewportHeight: 760, defaultFontSize: 16 }); const paint = new PaintEngine();
    const doc = domTree.buildFromHtml(new HtmlParser().parse('<html><body><div id="t"><p id="p"></p></div></body></html>').document);
    const frame = (color: string) => domTree.setComputedStyle(domTree.getElementById('t')!, new Map([['display', 'table'], ['border-collapse', 'collapse'],
      ...['top', 'right', 'bottom', 'left'].flatMap((s) => [[`border-${s}-width`, '4px'], [`border-${s}-style`, 'solid'], [`border-${s}-color`, color]] as Array<[string, string]>)]));
    frame('rgb(255, 0, 0)'); domTree.setComputedStyle(domTree.getElementById('p')!, new Map([['display', 'block'], ['width', '30px'], ['height', '10px']]));
    layout.layout(doc, domTree); paint.paint(doc); domTree.clearMutations();
    const painted = () => JSON.stringify(paint.compositeFrame());
    expect(painted()).toContain('255,0,0');
    frame('rgb(0, 0, 255)');
    paint.paintIncremental(doc, layout.layoutIncremental(doc, domTree));
    expect(painted()).toContain('0,0,255'); expect(painted()).not.toContain('255,0,0');
  });

  it('a row group that lost its last row keeps no box to paint', () => {
    const domTree = new DomTree(); const layout = new LayoutEngine({ viewportWidth: 600, viewportHeight: 760, defaultFontSize: 16 });
    const doc = domTree.buildFromHtml(new HtmlParser().parse('<html><body><table id="t"><tbody id="g"><tr id="r"><td>a</td></tr></tbody></table></body></html>').document);
    for (const [id, display] of [['t', 'table'], ['g', 'table-row-group'], ['r', 'table-row']]) domTree.setComputedStyle(domTree.getElementById(id!)!, new Map([['display', display!]]));
    domTree.setComputedStyle(domTree.getElementById('r')!.children[0] as never, new Map([['display', 'table-cell']]));
    layout.layout(doc, domTree);
    const g = domTree.getElementById('g')!;
    expect(layout.getLayoutBox(g.domId)!.height).toBeGreaterThan(0);
    domTree.removeChild(g, domTree.getElementById('r')!);
    layout.layoutIncremental(doc, domTree);
    expect(layout.getLayoutBox(g.domId)!.height).toBe(0);
  });
});

describe('table rows on the page', () => {
  const draw = async (html: string) => {
    const domTree = new DomTree(); const layout = new LayoutEngine(); const paint = new PaintEngine();
    const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: layout, paintEngine: paint, svgDecode: async () => null,
      resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''), loadImage: vi.fn(), getPriority: vi.fn(), setMaxConcurrent: vi.fn(), on: vi.fn(), off: vi.fn(), dispose: vi.fn() },
      prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
    r.setViewport(600, 760, 1);
    await r.render({ url: 'http://t.local/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0,
      body: `<html><head><style>td{padding:0;width:50px}table{line-height:20px}</style></head><body style="margin:0;font:16px sans-serif">${html}</body></html>` } as never, new AbortController().signal);
    r.dispose();
    let fill = '';
    return paint.compositeFrame().flatMap((c) => {
      if (c.type === 'setFillStyle') fill = String(c.params[0]).replace(/\s/g, '');
      return c.type === 'fillRect' ? [[fill, ...c.params.slice(0, 4).map((v) => Math.round(Number(v)))].join(' ')] : [];
    }).slice(1); // after the page's own background
  };

  it('a striped row is painted behind its cells, not in the spacing between them', async () => {
    expect(await draw('<table style="border-spacing:4px"><tr><td>a</td><td>b</td></tr><tr style="background:#ff0000"><td>c</td><td>d</td></tr></table>'))
      .toEqual(['#ff0000 4 28 50 20', '#ff0000 58 28 50 20']);
  });

  it('a cell over two rows keeps the colour of the first, and a group\'s colour is under its rows\'', async () => {
    expect(await draw('<table style="border-spacing:0"><tbody style="background:#0000ff"><tr style="background:#ff0000"><td rowspan="2">a</td><td>b</td></tr><tr><td>c</td></tr></tbody></table>'))
      .toEqual(['#0000ff 0 0 50 40', '#0000ff 50 0 50 20', '#0000ff 50 20 50 20', '#ff0000 0 0 50 40', '#ff0000 50 0 50 20']);
  });

  it('collapsed: the line of a row or a row group is drawn once, over the cells\' own backgrounds', async () => {
    const lines = await draw('<table style="border-collapse:collapse"><thead style="border-bottom:2px solid #ff0000"><tr><td style="background:#eeeeee">a</td></tr></thead><tbody><tr><td style="border-top:1px solid #0000ff">b</td></tr></tbody></table>');
    expect(lines).toEqual(['#eeeeee 0 0 50 20', 'rgba(255,0,0,1) 0 20 50 2']);
  });

  it('collapsed, without cells of its own: the table draws its frame', async () => {
    expect(await draw('<div style="display:table;border-collapse:collapse;border:2px solid #ff0000"><div style="width:40px;height:20px;background:#0000ff"></div></div>'))
      .toEqual(['rgba(255,0,0,1) 0 0 44 2', 'rgba(255,0,0,1) 0 22 44 2', 'rgba(255,0,0,1) 0 2 2 20', 'rgba(255,0,0,1) 42 2 2 20', '#0000ff 2 2 40 20']);
  });

  it('a row or a row group never clips what sticks out of it', () => {
    const clip = (display: string) => overflowClipRect({ tagName: 'tr', computedStyle: new Map([['display', display], ['overflow', 'hidden']]), layoutBox: { x: 0, y: 0, width: 50, height: 20, borderTop: 0, borderRight: 0, borderBottom: 0, borderLeft: 0 } } as never);
    expect(['table-row', 'table-row-group', 'table-header-group', 'table-footer-group'].map(clip)).toEqual([null, null, null, null]);
    expect(clip('table-cell')).toMatchObject({ w: 50, h: 20 });
  });
});

describe('table parsing', () => {
  const tree = (html: string, doctype = ''): string => {
    const doc = new HtmlParser().parse(`${doctype}<html><body>${html}</body></html>`).document as unknown as { children: { tagName?: string; children: unknown[] }[] };
    const walk = (n: { tagName?: string; children?: unknown[] }): string => (n.tagName ? `${n.tagName}(${(n.children ?? []).map((c) => walk(c as never)).filter(Boolean).join(',')})` : '');
    const body = doc.children.find((c) => c.tagName === 'html')!.children.find((c) => (c as { tagName?: string }).tagName === 'body') as { children: unknown[] };
    return body.children.map((c) => walk(c as never)).filter(Boolean).join(',');
  };
  it('<colgroup> stays inside the table, before its rows', () => {
    expect(tree('<table><colgroup><col><col></colgroup><tr><td>a</td></tr></table><p>x</p>')).toBe('table(colgroup(col(),col()),tbody(tr(td()))),p()');
  });
  it('line breaks between the tags: every row is one of the table\'s', () => {
    expect(tree('<table>\n<tr>\n<td>a</td>\n<td>b</td>\n</tr>\n<tr>\n<td>c</td>\n</tr>\n</table>\n<p>x</p>')).toBe('table(tbody(tr(td(),td()),tr(td()))),p()');
    expect(tree('<table><tr><td>a</td><script>1</script></tr><tr><td>b</td></tr></table>')).toBe('table(tbody(tr(td(),script()),tr(td())))');
  });
  it('a bare <col> gets an implicit <colgroup>', () => {
    expect(tree('<table><col><tr><td>a</td></tr></table>')).toBe('table(colgroup(col()),tbody(tr(td())))');
  });
  it('<table> closes an open <p> in a page with a doctype, and stays in it without one', () => {
    const html = '<p>a<table><tr><td>b</td></tr></table>c';
    expect(tree(html, '<!DOCTYPE html>')).toBe('p(),table(tbody(tr(td())))');
    expect(tree(html)).toBe('p(table(tbody(tr(td()))))');
  });
  it('closing a paragraph closes what is open in it, and that goes on after the table or block', () => {
    expect(tree('<p>a <b>b<table><tr><td>c</td></tr></table>d</b></p>', '<!DOCTYPE html>')).toBe('p(b()),table(tbody(tr(td()))),b(),p()');
    expect(tree('<p><b>a<div>b</div>c</b></p>', '<!DOCTYPE html>')).toBe('p(b()),div(b()),b(),p()');
  });
  it('<caption> is the table\'s first child', () => {
    expect(tree('<table><caption>c</caption><tr><td>a</td></tr></table>')).toBe('table(caption(),tbody(tr(td())))');
  });
});
