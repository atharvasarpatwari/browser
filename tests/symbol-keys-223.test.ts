/**
 * Symbol property keys: each symbol is its own key, and symbol keys stay out of string-key listings.
 * See doc/2026-11-22-nova-android-symbol-keys-yahoo-desktop.md.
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

describe('symbol property keys', () => {
  it('two symbols with one description are two properties', () => {
    expect(run('var a = Symbol("k"), b = Symbol("k"); var o = {}; o[a] = 1; o[b] = 2; o[a] + "," + o[b]')).toBe('1,2');
    expect(run('var a = Symbol("k"); var o = {}; o[a] = 1; (a in o) + "," + o.hasOwnProperty(a) + "," + ("Symbol(k)" in o)')).toBe('true,true,false');
  });
  it('well-known and registered symbols keep working', () => {
    expect(run('var o = {}; o[Symbol.iterator] = function () { var i = 0; return { next: function () { return { done: i > 1, value: i++ }; } }; }; Array.from(o).join()')).toBe('0,1');
    expect(run('var o = {}; o[Symbol.for("x")] = 5; o[Symbol.for("x")]')).toBe('5');
  });
  it('getOwnPropertySymbols lists them; keys, entries, JSON and getOwnPropertyNames do not', () => {
    expect(run('var s = Symbol("k"); var o = { a: 1 }; o[s] = 2; var syms = Object.getOwnPropertySymbols(o); [syms.length, syms[0] === s, Object.keys(o).join(), Object.getOwnPropertyNames(o).join(), JSON.stringify(o), Object.entries(o).length].join("|")'))
      .toBe('1|true|a|a|{"a":1}|1');
  });
  it('defineProperty and getOwnPropertyDescriptor take a symbol', () => {
    expect(run('var s = Symbol("p"), t = Symbol("p"); var o = {}; Object.defineProperty(o, s, { value: 3 }); Object.defineProperty(o, t, { value: 4 }); o[s] + "," + o[t] + "," + Object.getOwnPropertyDescriptor(o, t).value')).toBe('3,4,4');
  });
});

describe('script errors carry a position', () => {
  it('runJS reports the line and column of the statement that failed', () => {
    const domTree = new DomTree();
    const doc = domTree.buildFromHtml((new HtmlParser().parse('<html><body></body></html>') as unknown as { document: never }).document);
    const r = runJS('var a = 1;\nvar b = 2; null.x;', { document: doc, domTree } as never);
    expect(r.error?.message).toContain("reading 'x'");
    expect(r.error?.line).toBe(2);
    const t = runJS('function f() {\n  throw new TypeError("Incorrect invocation");\n}\nf();', { document: doc, domTree } as never);
    expect(t.error?.line).toBe(2);
  });
});
