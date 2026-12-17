/**
 * An index write at or past an array's length grows it (§10.4.2.1). See doc/2026-12-10-nova-array-length-html-crlf.md.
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

describe('array index writes', () => {
  it('= past the end grows length and leaves holes', () => {
    expect(run('var a = []; a[2] = 1; [a.length, 1 in a, a[2]].join()')).toBe('3,false,1');
    expect(run('var a = [1]; a[a.length] = 2; a[a.length] = 3; a.join("-") + ":" + a.length')).toBe('1-2-3:3');
    expect(run('var a = []; a["4"] = 1; a.length')).toBe('5');
  });
  it('compound assignment and ++ grow it too', () => {
    expect(run('var a = []; a[1] += "x"; a[3] ||= 7; a[5]++; [a.length, a[1], a[3]].join()')).toBe('6,undefinedx,7');
  });
  it('writes inside the array and non-index keys leave length alone', () => {
    expect(run('var a = [1, 2, 3]; a[0] = 9; a.foo = 1; a["01"] = 1; a[-1] = 1; a[1.5] = 1; a.length')).toBe('3');
  });
  it('built-ins see the grown array; length = n still truncates', () => {
    expect(run('var a = []; a[1] = "b"; a[0] = "a"; a.push("c"); var s = a.map(function (x) { return x.toUpperCase(); }).join(""); a.length = 1; s + ":" + a.join() + ":" + a.length')).toBe('ABC:a:1');
  });
});
