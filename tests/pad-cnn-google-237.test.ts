/**
 * The 2026-12-11 Pad's CNN "undefined is not a function!" and Google xjs timeout: call/apply/bind on built-in
 * constructors, String search positions, document.styleSheets, selector lists, array/string method tables.
 * See doc/2026-12-11-nova-pad-cnn-error-google-timeout.md.
 */
import { describe, expect, it } from 'vitest';
import { runJS, createGlobalEnv } from '../src/browser/js/index';
import { EventLoop } from '../src/browser/js/event-loop';
import { toString } from '../src/browser/js/values';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';

const run = (src: string, html = '<html><head></head><body></body></html>') => {
  const domTree = new DomTree();
  const doc = domTree.buildFromHtml((new HtmlParser().parse(html) as unknown as { document: never }).document);
  const env = createGlobalEnv(doc as never, domTree as never, new EventLoop());
  const r = runJS(src, { document: doc, domTree, globalEnv: env } as never);
  if (r.error) throw new Error('script error: ' + r.error.message);
  return toString(r.value as never);
};

describe('CNN: core-js 2 ctx(Function.call, fn)', () => {
  it('built-in constructors have call/apply/bind', () => {
    expect(run('[typeof Function.call, typeof Object.apply, typeof Array.bind, typeof Promise.call].join()')).toBe('function,function,function,function');
    expect(run('Array.apply(null, [3]).length + "," + String.call(null, 7)')).toBe('3,7');
  });
  it('a call/apply taken off a function and rebound calls its this', () => {
    expect(run('var slice = Function.call.bind([].slice); slice([1, 2, 3], 1).join()')).toBe('2,3');
    expect(run('var ctx = function (fn, that) { return function () { return fn.apply(that, arguments); }; }; ctx(Function.call, [].map)([1, 2], function (x) { return x * 2; }).join()')).toBe('2,4');
    expect(run('function f(a) { return this.v + a; } [f.call({ v: 1 }, 2), f.apply({ v: 2 }, [3]), f.bind({ v: 5 })(1)].join()')).toBe('3,5,6');
  });
});

describe('Google: xjs', () => {
  it('indexOf/lastIndexOf/includes/startsWith/endsWith honour the position (cka URL scan looped forever)', () => {
    expect(run('["abcabc".indexOf("b", 2), "abcabc".lastIndexOf("b", 3), "abc".includes("a", 1), "abc".startsWith("b", 1), "abc".endsWith("b", 2), "abcabc".indexOf("b")].join()')).toBe('4,1,false,true,true,1');
    expect(run('var s = "?a=1&b=2&a=3", n = 0, b = 0; while ((b = s.indexOf("a=", b)) >= 0 && n < 10) { n++; b += 2; } n')).toBe('2');
  });
  it('String.prototype methods work on alternating strings (memoised table)', () => {
    expect(run('var p = String.prototype.slice, r = []; for (var i = 0; i < 3; i++) { r.push(p.call("abc", i), "xyz".charAt(i)); } r.join()')).toBe('abc,x,bc,y,c,z');
  });
  it('document.styleSheets lists <style> and stylesheet <link>s with ownerNode', () => {
    expect(run('var n = document.styleSheets.length; var s = document.createElement("style"); document.head.appendChild(s); var l = document.createElement("link"); l.setAttribute("rel", "Stylesheet"); l.setAttribute("href", "/x.css"); document.head.appendChild(l); document.head.appendChild(document.createElement("link")); var ss = document.styleSheets; [n, ss.length, ss[0].ownerNode === s, ss[1].href, ss[0].cssRules.length].join()')).toBe('0,2,true,/x.css,0');
  });
  it('arrays share Array.prototype methods instead of own copies', () => {
    expect(run('var a = [1, 2]; [a.hasOwnProperty("map"), a.map(function (x) { return x + 1; }).join("-"), Object.getOwnPropertyNames(a).join("-")].join()')).toBe('false,2-3,0-1-length');
  });
});

describe('Microsoft: 1DS dynamicproto and storeassistant', () => {
  it('a function owns its prototype (hasOwnProperty), arrows and natives do not', () => {
    expect(run('function F() {} class C {} var h = Object.prototype.hasOwnProperty; [h.call(F, "prototype"), h.call(C, "prototype"), F.hasOwnProperty("prototype"), h.call(() => 1, "prototype"), h.call(F, "x"), F.prototype.constructor === F].join()')).toBe('true,true,true,false,false,true');
  });
  it('a regex right after an if/for/while condition lexes as a regex; (a) / b stays division', () => {
    expect(run('var o = 65, r = []; if (o < 128) /[!#$&-;=?-Z_a-z~]/.test(String.fromCharCode(o)) && r.push("if"); for (var i = 0; i < 1; i++) /x/.test("x") && r.push("for"); var a = 8, b = 2, g = 4; r.push((a) / b / g, (a + b) / 2); r.join()')).toBe('if,for,1,5');
    expect(run('var r = 0; while (r < 1) /y/.test("y") ? r++ : r--; r')).toBe('1');
  });
});

describe('selector lists', () => {
  const html = '<html><head></head><body><h1></h1><p class="a"></p><p title="x,y"></p><div><span></span><em></em></div></body></html>';
  it('querySelectorAll / matches / closest use every member of a list', () => {
    expect(run('[document.querySelectorAll("h1, p").length, document.querySelectorAll("p, h1").length, document.querySelectorAll("[title=\'x,y\'], h1").length, document.querySelectorAll(":is(h1, span)").length].join()', html)).toBe('3,3,2,2');
    expect(run('var em = document.querySelector("em"); [em.matches("span, em"), em.closest("p, div").tagName].join()', html)).toBe('true,DIV');
  });
});
