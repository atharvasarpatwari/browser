/**
 * Engine gaps found by rendering Google, CNN and Microsoft offline with their real scripts
 * (see doc/2026-12-06-nova-offline-site-fixes-google-cnn-microsoft.md):
 * - Google: destructuring assignment assigned nothing (`({g:_.ei,…} = …)`); no `CSS` global.
 * - Microsoft: jQuery 1.9 died in its support test (no `element.attributes`, no `on*` handlers on window), then on
 *   `for (r in e);` (an empty body parsed as null).
 * - CNN: querySelector missed elements inserted after an earlier query (stale selector tree); no
 *   `document.removeEventListener`.
 */
import { describe, expect, it } from 'vitest';
import { runJS, createGlobalEnv } from '../src/browser/js/index';
import { EventLoop } from '../src/browser/js/event-loop';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';

function page(html = '<html><head></head><body></body></html>') {
  const domTree = new DomTree();
  const doc = domTree.buildFromHtml((new HtmlParser().parse(html) as unknown as { document: never }).document);
  const loop = new EventLoop();
  const env = createGlobalEnv(doc as never, domTree as never, loop);
  const run = (src: string) => {
    const r = runJS(src, { document: doc, domTree, globalEnv: env, eventLoop: loop } as never);
    if (r.error) throw new Error(r.error.message);
    return String((r.value as { value?: unknown })?.value ?? r.value);
  };
  return { run, loop };
}

describe('destructuring assignment', () => {
  it("assigns object-pattern members (Google xjs's `({g:_.ei,…} = …)`)", () => {
    expect(page().run('var _ = {}; ({g:_.ei,h:_.Gta,e:_.Hta}=(()=>({g:new Map([[1,2]]),h:{},e:new Set}))()); [_.ei instanceof Map, _.ei.get(1), typeof _.Gta, _.Hta instanceof Set].join()'))
      .toBe('true,2,object,true');
  });

  it('handles names, nesting, defaults, rest, computed/string keys, swaps, getters, and evaluates to the right side', () => {
    expect(page().run(`
      var a, b, c, d, x, y, r, z, k = 'kk', o = {};
      ({a, b: [c, d = 4]} = {a: 1, b: [3]});
      [x = 9, ...y] = [undefined, 7, 8];
      ({p: o.p, ...r} = {p: 1, q: 2, s: 3});
      ({[k]: o.k, 'q-r': o.qr, z = 5} = {kk: 'K', 'q-r': 'QR'});
      var sw = [1, 2]; [sw[0], sw[1]] = [sw[1], sw[0]];
      ({v: o.v} = Object.create({get v() { return 'gv'; }}));
      var ev = ({a} = {a: 1, t: 2}).t;
      [a, c, d, x, y.join('+'), o.p, Object.keys(r).join('+'), o.k, o.qr, z, sw.join(''), o.v, ev].join()`))
      .toBe('1,3,4,9,7+8,1,q+s,K,QR,5,21,gv,2');
  });

  it('binds pattern and member targets in for-of / for-in heads', () => {
    expect(page().run(`
      var o = {}, out = [], k, v;
      for ([k, v] of new Map([['a', 1], ['b', 2]])) out.push(k + v);
      for ({n: o.n} of [{n: 'x'}, {n: 'y'}]) out.push(o.n);
      for (o.key in {p: 1, q: 2}) out.push(o.key);
      out.join()`)).toBe('a1,b2,x,y,p,q');
  });

  it('works after an await (resumable executor)', () => {
    const { run, loop } = page();
    run('var o = {}; (async () => { ({a: o.a, b: [o.b]} = await Promise.resolve({a: 5, b: [6]})); })();');
    loop.drainMicrotasks();
    expect(run('[o.a, o.b].join()')).toBe('5,6');
  });
});

describe('CSS namespace', () => {
  it('CSS.supports answers like @supports (one- and two-argument forms); CSS.escape escapes identifiers', () => {
    expect(page().run('[window.CSS === CSS, CSS.supports("display: grid"), CSS.supports("position", "sticky"), CSS.supports("(display: flex) and (not (display: nonsense))"), CSS.supports("animation-timeline: scroll()"), CSS.escape("md:flex"), CSS.escape("1a")].join()'))
      .toBe('true,true,true,true,false,md\\:flex,\\31 a');
  });
});

describe('jQuery 1.x support checks', () => {
  it("window has on* handler properties (null until set), so jQuery's event-bubbling test passes; touch stays undetected", () => {
    expect(page().run(`
      var d = document.createElement("div"), t = {}, c;
      for (f in {submit: !0, change: !0, focusin: !0}) d.setAttribute(c = "on" + f, "t"), t[f + "Bubbles"] = c in window || d.attributes[c].expando === !1;
      [t.submitBubbles, t.changeBubbles, t.focusinBubbles, "onhashchange" in window, "ontouchstart" in window, window.onload === null].join()`))
      .toBe('true,true,true,true,false,true');
  });

  it('element.attributes lists attributes by index and by name, with item/getNamedItem and iteration', () => {
    expect(page('<html><body><div id="x" a="1" b="2"></div></body></html>').run(`
      var x = document.getElementById('x');
      [x.attributes.length, x.attributes[0].name, x.attributes.b.value, x.attributes.item(2).value, x.attributes.getNamedItem('A').value,
       Array.from(x.attributes, (a) => a.name + '=' + a.value).join('+'), x.attributes[1].ownerElement === x].join()`))
      .toBe('3,id,2,2,1,id=x+a=1+b=2,true');
  });
});

describe('empty statement bodies', () => {
  it('`for (k in o);`, `for (x of xs);`, `if (x);` and `label: ;` run (they crashed: the body was null)', () => {
    expect(page().run(`
      function isPlainLast(e) { var r; for (r in e); return r; }
      var o = {}, s, n = 0; for (o.k in {p: 1}); for (s of [1, 2]); for (var q in {z: 1}); if (1); while (n < 2) n++; l: ;
      [isPlainLast({x: 1, y: 2}), o.k, s, q, n].join()`)).toBe('y,p,2,z,2');
  });
});

describe('querySelector after DOM changes', () => {
  it('sees elements inserted, removed or replaced after an earlier query walked their parent', () => {
    expect(page('<html><head><script src="a.js"></script></head><body><div id="d"><p>1</p></div></body></html>').run(`
      var out = [document.querySelectorAll('head script[src]').length];
      var s = document.createElement('script'); s.src = 'https://x/otSDKStub.js'; document.head.appendChild(s);
      out.push(!!document.querySelector("script[src*='otSDKStub']"), document.head.querySelectorAll('script[src]').length);
      var d = document.getElementById('d'); out.push(document.querySelectorAll('#d p').length);
      d.appendChild(document.createElement('p')); out.push(document.querySelectorAll('#d p').length, d.querySelectorAll('p').length);
      d.removeChild(d.firstChild); out.push(document.querySelectorAll('#d p').length);
      d.textContent = 'gone'; out.push(document.querySelectorAll('#d p').length, d.querySelectorAll('p').length);
      var q = document.createElement('p'); document.body.appendChild(q); out.push(q.closest('body') !== null, document.querySelectorAll('body > p').length);
      out.join()`)).toBe('1,true,2,1,2,2,1,0,0,true,1');
  });
});

describe('removeEventListener', () => {
  it('exists on document, and removes capture listeners added with {capture: true}', () => {
    expect(page('<html><body><div id="x"></div></body></html>').run(`
      var n = 0, h = function () { n++; };
      document.addEventListener('x', h); document.addEventListener('x', function () { n += 10; });
      document.removeEventListener('x', h); document.dispatchEvent(new Event('x'));
      var d = document.getElementById('x');
      d.addEventListener('z', h, {capture: true}); d.addEventListener('z', function () { n += 100; });
      d.removeEventListener('z', h, {capture: true}); d.dispatchEvent(new Event('z'));
      n`)).toBe('110');
  });
});
