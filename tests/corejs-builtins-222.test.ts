/**
 * Built-in behaviour core-js checks or relies on. Each gap made core-js replace a Nova built-in or stop part-way
 * ("Incorrect invocation" on Yahoo and BBC). See doc/2026-11-22-nova-android-corejs-builtins-ddg-logo.md.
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

describe('Object.defineProperty keeps the attributes a descriptor leaves out', () => {
  it('value, getter and enumerability survive a partial redefinition', () => {
    expect(run('var o = { a: 1 }; Object.defineProperty(o, "a", { writable: false }); o.a')).toBe('1');
    expect(run('var o = { a: 1 }; Object.defineProperty(o, "a", { enumerable: false }); o.a + "," + Object.keys(o).length')).toBe('1,0');
    expect(run('var o = {}; Object.defineProperty(o, "g", { get: function () { return 7; }, configurable: true }); Object.defineProperty(o, "g", { enumerable: true }); o.g')).toBe('7');
  });
  it("Babel's _createClass: methods stay on the prototype after `prototype` is made read-only", () => {
    expect(run(`
      function _defineProperties(t, p) { for (var i = 0; i < p.length; i++) { var d = p[i]; d.enumerable = false; d.configurable = true; d.writable = true; Object.defineProperty(t, d.key, d); } }
      function _createClass(C, p) { _defineProperties(C.prototype, p); Object.defineProperty(C, "prototype", { writable: false }); return C; }
      var Greeter = _createClass(function Greeter() {}, [{ key: "hi", value: function () { return "hi"; } }]);
      new Greeter().hi()`)).toBe('hi');
  });
});

describe('the in operator', () => {
  it('looks along the prototype chain and handles functions', () => {
    expect(run('var p = { x: 1 }; var o = Object.create(p); ("x" in o) + "," + ("y" in o)')).toBe('true,false');
    expect(run('function f() {} ("prototype" in f) + "," + ("name" in f) + "," + ("nope" in f)')).toBe('true,true,false');
    expect(run('"has" in Map.prototype')).toBe('true');
  });
});

describe('Symbol', () => {
  it('has a prototype, so Object(symbol) is an instance', () => {
    expect(run('[typeof Symbol.prototype, Object(Symbol("x")) instanceof Symbol, Symbol.prototype.constructor === Symbol].join()')).toBe('object,true,true');
  });
});

describe('regex literals', () => {
  it('are built with the built-in RegExp, even when the global or a local name is replaced', () => {
    expect(run('RegExp = function () { return 1; }; typeof /a/ + "," + /b+/.test("abb")')).toBe('object,true');
    expect(run('(function () { var RegExp = null; return /x/.test("x"); })()')).toBe('true');
  });
});

describe('Object.prototype.toString and String()', () => {
  it('name the built-in kinds and follow Symbol.toStringTag', () => {
    expect(run('[/a/, new Date(0), new Map(), new Set(), Symbol("s")].map(function (v) { return Object.prototype.toString.call(v); }).join(" ")'))
      .toBe('[object RegExp] [object Date] [object Map] [object Set] [object Symbol]');
    expect(run('var t = {}; t[Symbol.toStringTag] = "z"; String(t) + " " + Object.prototype.toString.call(t)')).toBe('[object z] [object z]');
  });
});

describe('members of a string primitive', () => {
  it('take `this`, come from String.prototype, and see what is added there', () => {
    expect(run('var slice = "".slice; slice.call("[object RegExp]", 8, -1)')).toBe('RegExp');
    expect(run('String.prototype.shout = function () { return this + "!"; }; "hi".shout()')).toBe('hi!');
    expect(run('["x".constructor === String, "".slice === String.prototype.slice, "abc".toUpperCase()].join()')).toBe('true,true,ABC');
  });
});

describe('Headers, Request and Response prototypes', () => {
  it('exist, instances belong to them, and Headers methods run on any Headers', () => {
    expect(run('var h = new Headers({ a: "1" }); [h instanceof Headers, Headers.prototype.has.call(h, "a"), Headers.prototype.get.call(h, "a"), typeof Request.prototype, typeof Response.prototype].join()'))
      .toBe('true,true,1,object,object');
  });
});
