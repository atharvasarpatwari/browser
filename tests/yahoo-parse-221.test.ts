/**
 * Three parser gaps that stopped 8 of Yahoo's Next.js chunks: `?.` before a digit, keyword and
 * string keys with defaults in destructuring, and `for await`.
 * See doc/2026-11-21-nova-android-yahoo-parser-gaps.md.
 */
import { describe, expect, it } from 'vitest';
import { runJS, createGlobalEnv } from '../src/browser/js/index';
import { EventLoop } from '../src/browser/js/event-loop';
import { toString } from '../src/browser/js/values';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';

const blankDoc = () => {
  const domTree = new DomTree();
  const doc = domTree.buildFromHtml((new HtmlParser().parse('<html><body></body></html>') as unknown as { document: never }).document);
  return { domTree, doc };
};
const run = (src: string) => {
  const { domTree, doc } = blankDoc();
  const r = runJS(src, { document: doc, domTree } as never);
  if (r.error) throw new Error('script error: ' + r.error.message);
  return toString(r.value as never);
};
/** Run, then pump timers and microtasks until idle; returns String(out). */
const runAsync = (src: string) => {
  const { domTree, doc } = blankDoc();
  const eventLoop = new EventLoop();
  const env = createGlobalEnv(doc as never, domTree as never, eventLoop);
  const r = runJS('var out = []; ' + src, { document: doc, domTree, eventLoop, globalEnv: env } as never);
  if (r.error) throw new Error('script error: ' + r.error.message);
  for (let i = 0; i < 20; i++) eventLoop.runWithInterpreter(() => eventLoop.runAll());
  return toString(env.get('out'));
};

describe('`?.` before a digit is a conditional, not optional chaining', () => {
  it('Yahoo: `"prod"===env?.1:1`', () => {
    expect(run('var env = "prod"; ("prod" === env ?.1 : 1) + "," + (false?.5:2)')).toBe('0.1,2');
    expect(run('var o = { a: 1 }; var n = null; o?.a + "," + n?.a + "," + o?.["a"]')).toBe('1,undefined,1');
  });
});

describe('destructuring keys that are keywords or strings keep their defaults', () => {
  it('`{ async: t = !0 }`, `{ default: { … } = {} }`, `{ "a-b": q = 3 }`', () => {
    expect(run('let { async: t = !0, defer: d = !1 } = {}; t + "," + d')).toBe('true,false');
    expect(run('let { schema: { default: { name: a = "x" } = {} } = {} } = {}; a')).toBe('x');
    expect(run('let { "a-b": q = 3, 7: s = 4 } = {}; q + s')).toBe('7');
    expect(run('function f({ async: t = 1, default: u } = {}) { return t + ":" + u; } f({ default: 2 })')).toBe('1:2');
  });
});

describe('for await', () => {
  it('awaits each value of an array of promises', () => {
    expect(runAsync('(async function () { for await (const v of [Promise.resolve(1), 2, Promise.resolve(3)]) out.push(v); out.push("end"); })()')).toBe('1,2,3,end');
  });
  it('uses [Symbol.asyncIterator], with break', () => {
    expect(runAsync(`
      var src = { [Symbol.asyncIterator]() { var i = 0; return { next() { i++; return Promise.resolve({ value: i * 10, done: i > 5 }); } }; } };
      (async function () { for await (let v of src) { if (v > 30) break; out.push(v); } out.push("done"); })();`)).toBe('10,20,30,done');
  });
});
