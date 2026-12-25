/**
 * 2.21: Bing's logo and its image of the day in the Windows app.
 * - Stylesheets a script adds after load were ignored (and the images they name never loaded): Bing applies the
 *   picture with a `<style>` once it has loaded.
 * - Off-page images (`new Image().src = …`) were never fetched and fired no load / error; on-page images never told
 *   the page's listeners either.
 * - Missing APIs stopped Bing's start-up scripts: PerformanceObserver.supportedEntryTypes, performance.timing,
 *   Date#toGMTString / toUTCString, Node#replaceChild.
 * (The logo itself was the Windows app's CSP refusing blob: images, electron/main.cjs.)
 */
import { describe, expect, it, vi } from 'vitest';
import * as zlib from 'node:zlib';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';
import { ReflowRepaintController } from '../src/browser/rendering/reflow-repaint-controller';

/** A valid 1×1 PNG (so the image decoder succeeds). */
function png1x1(): Uint8Array {
  const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (t: string, d: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])), chunk('IDAT', zlib.deflateSync(Buffer.from([0, 200, 30, 30]))), chunk('IEND', Buffer.alloc(0))]));
}

async function run(script: string, opts: { image?: (url: string) => Uint8Array | null | Promise<Uint8Array | null>; wait?: number } = {}) {
  const domTree = new DomTree();
  const fetched: string[] = [];
  const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: new LayoutEngine(), paintEngine: new PaintEngine(), svgDecode: async () => null,
    resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''),
      loadImage: vi.fn(async (u: string) => {
        fetched.push(u);
        const bytes = opts.image ? await opts.image(u) : png1x1();
        return bytes ? { bodyBinary: bytes, statusCode: 200, contentType: 'image/png' } : { bodyBinary: null, error: 'not found' };
      }) },
    prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
  r.setViewport(800, 600, 1);
  const body = `<html><head></head><body><p id="o"></p><div id="cover" style="height:40px"></div><script>
    var o = document.getElementById('o'); function note(s) { o.setAttribute('data-log', (o.getAttribute('data-log') || '') + s + ';'); }
    ${script}
  </script></body></html>`;
  await r.render({ url: 'https://www.bing.com/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0, body } as never, new AbortController().signal);
  await new Promise((res) => setTimeout(res, opts.wait ?? 800));
  const log = domTree.getElementById('o')!.attributes.get('data-log') ?? '';
  const cs = (id: string, p: string) => domTree.getElementById(id)?.computedStyle?.get(p);
  r.dispose();
  return { log, cs, fetched };
}

describe("Bing's image of the day", () => {
  it('a <style> a script adds after load applies, and the image it names is loaded', async () => {
    const { cs, fetched } = await run(`setTimeout(function () {
      var t = document.createElement('style'); t.id = 'iotd-lite-bg';
      t.textContent = '#cover { background-image: url("/th?id=OHR.Whale_1920x1080.webp") !important; color: rgb(0, 0, 255); }';
      document.head.appendChild(t); }, 200);`);
    expect(cs('cover', 'color')).toBe('rgb(0, 0, 255)');
    expect(cs('cover', 'background-image')).toContain('OHR.Whale');
    expect(fetched).toContain('https://www.bing.com/th?id=OHR.Whale_1920x1080.webp');
  });

  it('an off-page image loads and fires load; a missing one fires error', async () => {
    const { log, fetched } = await run(`
      var a = new Image(); a.onload = function () { note('a-load'); }; a.onerror = function () { note('a-error'); }; a.src = '/ok.png';
      var b = new Image(); b.onload = function () { note('b-load'); }; b.onerror = function () { note('b-error'); }; b.src = '/missing.png';`,
    { image: (u) => (u.endsWith('/ok.png') ? png1x1() : null) });
    expect(fetched).toEqual(expect.arrayContaining(['https://www.bing.com/ok.png', 'https://www.bing.com/missing.png']));
    expect(log).toContain('a-load');
    expect(log).toContain('b-error');
  });
});

// NPR on the OnePlus Pad: every photo stayed blank. Its script sets each <img>'s src after load, and images were
// loaded by one scan after the first layout (an <img> without a src failed there and was never retried; one a script
// inserted later was never requested).
describe('images a script points or inserts after load', () => {
  it("an on-page image's src set after load loads, and an image inserted after load loads", async () => {
    const { log, fetched } = await run(`
      var p = document.createElement('img'); p.onload = function () { note('p-load'); }; document.body.appendChild(p);
      setTimeout(function () {
        p.src = '/photo.webp';
        var q = document.createElement('img'); q.onload = function () { note('q-load'); }; q.src = '/later.png';
        document.body.appendChild(q);
      }, 200);`);
    expect(fetched).toEqual(expect.arrayContaining(['https://www.bing.com/photo.webp', 'https://www.bing.com/later.png']));
    expect(log).toContain('p-load');
    expect(log).toContain('q-load');
  });

  // The page was only followed once its frames, icons and CSS pictures had answered: 10 s on NPR.
  it('what loads or changes while the page still waits for a CSS picture counts too', async () => {
    const { log, fetched, cs } = await run(`
      var s = document.createElement('style'); s.textContent = '#cover { background-image: url("/slow.png"); }'; document.head.appendChild(s);
      var i = document.createElement('img'); i.style.display = 'block'; i.style.width = '30px'; i.src = '/small.png'; document.body.appendChild(i);
      setTimeout(function () {
        note('h:' + i.getBoundingClientRect().height);
        i.src = '/sharp.png';
        s.textContent += ' #cover { color: rgb(0, 0, 255); }';
      }, 300);`,
    { image: async (u) => { if (u.endsWith('/slow.png')) await new Promise((res) => setTimeout(res, 700)); return png1x1(); } });
    expect(log).toBe('h:30;');
    expect(fetched).toContain('https://www.bing.com/sharp.png');
    expect(cs('cover', 'color')).toBe('rgb(0, 0, 255)');
  });

  it('a block image laid out with no size (0 px tall) takes its size once it loads', async () => {
    const { log } = await run(`
      var i = document.createElement('img'); i.style.display = 'block'; i.style.width = '30px'; document.body.appendChild(i);
      note('before:' + i.getBoundingClientRect().height);
      i.onload = function () { setTimeout(function () { note('h:' + i.getBoundingClientRect().height); }, 300); };
      i.src = '/square.png';`);
    expect(log).toBe('before:0;h:30;');
  });

  it('a picture in a wrapper with a fixed shape has that shape before it loads: its arrival moves nothing', async () => {
    const layouts = vi.spyOn(ReflowRepaintController.prototype, 'invalidateLayout');
    const { log } = await run(`
      var w = document.createElement('div'); w.style.cssText = 'width:60px;aspect-ratio:1/1'; document.body.appendChild(w);
      w.innerHTML = '<a style="display:block"><picture><img id="photo" style="display:block;width:100%"></picture></a><img id="icon" style="display:block;width:20px">';
      var i = document.getElementById('photo'), h = function (id) { return document.getElementById(id).getBoundingClientRect().height; };
      i.onload = function () { setTimeout(function () { note('h:' + h('photo')); }, 300); };
      setTimeout(function () { note('before:' + h('photo') + ',' + h('icon')); i.src = '/square.png'; }, 300);`);
    expect(log).toBe('before:60,0;h:60;');
    expect(layouts.mock.calls.filter(([n]) => n.nodeType === 'element')).toEqual([]);
    layouts.mockRestore();
  });

  it('an inline image laid out one line tall takes its own shape once it loads', async () => {
    const { log } = await run(`
      var i = document.createElement('img'); i.style.width = '30px'; document.body.appendChild(i);
      i.onload = function () { setTimeout(function () { note('h:' + i.getBoundingClientRect().height); }, 300); };
      i.src = '/square.png';`);
    expect(log).toBe('h:30;');
  });

  // Google's account bar: its scripts add hidden absolute panels to a right-floated group; once laid out, their boxes
  // (page coordinates, far right) were counted when the group was measured again, and it took the whole header.
  it('absolute children laid out once do not widen a shrink-to-fit parent on the next layout', async () => {
    const { log } = await run(`
      var h = document.createElement('div'); h.style.cssText = 'display:flex;width:780px';
      h.innerHTML = '<div style="flex:1 0 auto"></div><div id="gb" style="flex:0 0 auto;position:relative"><div id="oe" style="float:right"><span style="display:inline-block;width:60px;height:5px"></span></div></div>';
      document.body.appendChild(h);
      setTimeout(function () {
        var p = document.createElement('div'); p.style.cssText = 'position:absolute;right:0;top:0;width:370px;height:0;visibility:hidden';
        document.getElementById('oe').appendChild(p);
        setTimeout(function () { document.getElementById('oe').appendChild(document.createElement('i')); setTimeout(function () { note('w:' + document.getElementById('gb').getBoundingClientRect().width); }, 200); }, 200);
      }, 100);`);
    expect(log).toBe('w:60;');
  });
});

describe("APIs NPR's scripts use", () => {
  it('createEvent + initEvent / initCustomEvent, createAttribute + setAttributeNode', async () => {
    const { log } = await run(`
      o.addEventListener('ping', function (ev) { note('ping:' + ev.bubbles + ':' + ev.cancelable); });
      var e = document.createEvent('Event'); e.initEvent('ping', true, false); o.dispatchEvent(e);
      o.addEventListener('pong', function (ev) { note('pong:' + ev.detail); });
      var c = document.createEvent('CustomEvent'); c.initCustomEvent('pong', false, true, 7); o.dispatchEvent(c);
      var a = document.createAttribute('data-X'); a.value = 'v'; o.setAttributeNode(a); note(a.name + '=' + o.getAttribute('data-x'));`);
    expect(log).toBe('ping:true:false;pong:7;data-x=v;');
  });
});

describe('APIs Bing start-up scripts use', () => {
  it('PerformanceObserver.supportedEntryTypes, performance.timing / timeOrigin / navigation', async () => {
    const { log } = await run(`
      note('types:' + Array.isArray(PerformanceObserver.supportedEntryTypes) + ':' + PerformanceObserver.supportedEntryTypes.indexOf('element'));
      note('start:' + (performance.timing.navigationStart > 0) + ':' + (typeof performance.timeOrigin) + ':' + performance.navigation.type);`);
    expect(log).toContain('types:true:-1');
    expect(log).toContain('start:true:number:0');
  });

  it('Date#toGMTString and #toUTCString', async () => {
    const { log } = await run(`var d = new Date(Date.UTC(2026, 10, 20, 12, 0, 0)); note(d.toGMTString()); note(d.toUTCString());`);
    expect(log).toBe('Fri, 20 Nov 2026 12:00:00 GMT;Fri, 20 Nov 2026 12:00:00 GMT;');
  });

  it('Node#replaceChild puts the new node in the old one\'s place and returns the old one', async () => {
    const { log } = await run(`
      var p = document.createElement('div'); var a = document.createElement('i'); var b = document.createElement('b'); var c = document.createElement('u');
      p.appendChild(a); p.appendChild(c);
      var r = p.replaceChild(b, a);
      note((r === a) + ':' + p.firstChild.tagName + ':' + p.childNodes.length + ':' + (a.parentNode === null));`);
    expect(log).toBe('true:B:2:true;');
  });
});
