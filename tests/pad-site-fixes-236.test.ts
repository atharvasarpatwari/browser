/**
 * Script errors from the 2026-12-11 Pad run (Microsoft's /echo page, CNN): named function expressions, constructor
 * throws, new.target, function toString, RegExp(x, undefined), document.implementation, URLSearchParams forEach,
 * crypto.getRandomValues on typed arrays, Intl.Segmenter. See doc/2026-12-11-nova-pad-site-errors-microsoft-cnn.md.
 */
import { describe, expect, it } from 'vitest';
import { runJS, createGlobalEnv } from '../src/browser/js/index';
import { EventLoop } from '../src/browser/js/event-loop';
import { toString } from '../src/browser/js/values';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';

const run = (src: string) => {
  const domTree = new DomTree();
  const doc = domTree.buildFromHtml((new HtmlParser().parse('<html><body></body></html>') as unknown as { document: never }).document);
  const env = createGlobalEnv(doc as never, domTree as never, new EventLoop());
  const r = runJS(src, { document: doc, domTree, globalEnv: env } as never);
  if (r.error) throw new Error('script error: ' + r.error.message);
  return toString(r.value as never);
};

describe('functions and constructors', () => {
  it('a named function expression sees its own name (Babel class check, recursion)', () => {
    expect(run('var G = function q() { return [typeof q, q === G].join(); }; G()')).toBe('function,true');
    expect(run('var f = function fact(n) { return n < 2 ? 1 : n * fact(n - 1); }; f(5)')).toBe('120');
    expect(run('var a; var e = function () { return a = function r() { if (!(this instanceof r)) throw new TypeError("call"); this.k = 1; }, a; }(); new e().k')).toBe('1');
    expect(run('var q = 1; (function q() {})(); typeof q')).toBe('number'); // the name doesn't leak out
  });
  it('a throw inside a constructor reaches the caller (function, class, super)', () => {
    expect(run('function F() { throw new TypeError("f"); } var r; try { new F(); r = "no"; } catch (e) { r = e.message; } r')).toBe('f');
    expect(run('class X { constructor() { throw new Error("x"); } } var r; try { new X(); r = "no"; } catch (e) { r = e.message; } r')).toBe('x');
    expect(run('class A { constructor() { throw new Error("a"); } } class B extends A { constructor() { super(); } } var r; try { new B(); r = "no"; } catch (e) { r = e.message; } r')).toBe('a');
  });
  it('new.target: the constructor under new, undefined in a call, inherited by arrows', () => {
    expect(run('function F() { return new.target === F; } [new F() instanceof F, F()].join()')).toBe('true,false');
    expect(run('class A { constructor() { this.t = new.target === B; } } class B extends A {} [new B().t, new A().t].join()')).toBe('true,false');
    expect(run('function G() { this.g = (() => new.target === G)(); this.h = (function () { return new.target; })(); } var g = new G(); [g.g, g.h].join()')).toBe('true,');
    expect(run('class P { constructor() { if (new.target === P) throw new TypeError("abstract"); } } class Q extends P {} var r; try { new Q(); new P(); r = "no"; } catch (e) { r = e.message; } r')).toBe('abstract');
    expect(run('var o = { new: 1, target: 2 }; o.new + o.target')).toBe('3');
  });
  it('fn.toString exists as a value, so jQuery can compare constructors', () => {
    expect(run('var h = {}.hasOwnProperty; [typeof h.toString, h.toString.call(Object) === Function.prototype.toString.call(Object)].join()')).toBe('function,true');
    expect(run('function f() {} f.toString()')).toBe('function f() { [native code] }');
  });
  it('a function used as a prototype does not crash the property walk', () => {
    expect(run('function A() {} function B() {} Object.setPrototypeOf(B, A); String(B.sham)')).toBe('undefined');
  });
});

describe('built-ins', () => {
  it('RegExp: undefined flags mean none, a regexp pattern keeps its source and flags', () => {
    expect(run('[new RegExp("a", undefined), new RegExp(/a/g), new RegExp(/a/g, "i"), new RegExp()].map(String).join(" ")')).toBe('/a/ /a/g /a/i /(?:)/');
  });
  it('document.implementation: hasFeature and a detached createHTMLDocument', () => {
    expect(run('var d = document.implementation.createHTMLDocument(""); d.body.innerHTML = "<form></form><form></form>"; [document.implementation.hasFeature("x", "1"), d.body.childNodes.length, d.createElement("div").tagName, document.body.childNodes.length].join()'))
      .toBe('true,2,DIV,0');
  });
  it('URLSearchParams.forEach is live: a delete in the callback skips the entry (core-js keeps the native URL)', () => {
    expect(run('var sp = new URL("b?a=1&b=2&c=3", "http://a").searchParams; var r = ""; sp.forEach(function (v, k) { sp["delete"]("b"); r += k + v; }); r')).toBe('a1c3');
  });
  it('crypto.getRandomValues fills a typed array', () => {
    expect(run('var a = new Uint32Array(4); var same = crypto.getRandomValues(a) === a; var nz = 0; for (var i = 0; i < 4; i++) if (a[i] !== 0) nz++; same && nz > 0')).toBe('true');
  });
  it('Intl.Segmenter splits words and finds the segment containing an index', () => {
    expect(run('var s = new Intl.Segmenter("en", { granularity: "word" }); var out = []; for (var x of s.segment("Hi there!")) out.push(x.segment + (x.isWordLike ? "*" : "")); [out.join("|"), s.segment("Hi there").containing(4).segment].join(" ")'))
      .toBe('Hi*| |there*|! there');
  });
});
