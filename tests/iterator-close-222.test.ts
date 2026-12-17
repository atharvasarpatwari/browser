/**
 * Iterators are closed when their consumer stops early; Map takes any iterable.
 * See doc/2026-11-22-nova-android-iterator-closing-map-iterables.md.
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
const closable = 'var closed = 0; function src() { var o = {}; o[Symbol.iterator] = function () { var i = 0; return { next: function () { return { done: false, value: i++ }; }, return: function () { closed++; return {}; } }; }; return o; }';

describe('iterator closing', () => {
  it('Array.from closes the iterator when its map function throws (core-js checks this)', () => {
    expect(run(closable + ' try { Array.from(src(), function () { throw 2; }); } catch (e) {} closed')).toBe('1');
  });
  it('for…of closes it on break, and not when the iterator finishes', () => {
    expect(run(closable + ' for (var v of src()) { if (v > 2) break; } closed')).toBe('1');
    expect(run('var c = 0; var o = {}; o[Symbol.iterator] = function () { var i = 0; return { next: function () { return { done: i > 2, value: i++ }; }, return: function () { c++; return {}; } }; }; for (var v of o) {} c')).toBe('0');
  });
});

describe('new Map(iterable)', () => {
  it('takes another Map, entries() and a custom iterable', () => {
    expect(run('var m = new Map([[1, "a"]]); var n = new Map(m); var e = new Map(m.entries()); n.get(1) + e.get(1)')).toBe('aa');
    expect(run('var called = false; var o = {}; o[Symbol.iterator] = function () { var done = false; return { next: function () { called = true; var r = { done: done, value: ["k", 9] }; done = true; return r; } }; }; var m = new Map(o); called + "," + m.get("k")')).toBe('true,9');
  });
});
