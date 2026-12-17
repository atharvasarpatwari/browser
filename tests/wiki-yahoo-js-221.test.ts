/**
 * A function expression named with a contextual keyword (Wikipedia: `set: function set(k, v) {…}`)
 * and property reads on numbers/booleans (Yahoo: "Cannot use 'in' operator … in 1").
 * See doc/2026-11-21-nova-android-function-names-primitive-members.md.
 */
import { describe, expect, it } from 'vitest';
import { runJS } from '../src/browser/js/index';
import { toString } from '../src/browser/js/values';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';

const run = (src: string) => {
  const domTree = new DomTree();
  const doc = domTree.buildFromHtml((new HtmlParser().parse('<html><body></body></html>') as unknown as { document: never }).document);
  const r = runJS(src, { document: doc, domTree } as never);
  if (r.error) throw new Error('script error: ' + r.error.message);
  return toString(r.value as never);
};

describe('function expressions named get / set / of / static / async', () => {
  it('parse and run', () => {
    expect(run('var c = { set: function set(k, v) { this[k] = v; }, get: function get(k) { return this[k]; } }; c.set("a", 3); c.get("a")')).toBe('3');
    expect(run('var f = function of() { return 1; }, g = function static() { return 2; }; f() + g()')).toBe('3');
  });
});

describe('property reads on numbers and booleans', () => {
  it('return undefined or the method, without a host error', () => {
    expect(run('var n = 1, b = true; [typeof n.type, typeof n.toFixed, typeof b.foo, n.toFixed(1)].join()')).toBe('undefined,function,undefined,1.0');
  });
});
