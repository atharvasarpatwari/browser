/**
 * ES modules: import/export between files, cycles, live bindings, import(), import.meta, inline modules.
 * GitHub, MDN and Apple ship module bundles; their `import` lines were skipped (every imported name undefined).
 * See doc/2026-11-24-nova-es-modules.md.
 */
import { describe, expect, it } from 'vitest';
import { runJS, createGlobalEnv } from '../src/browser/js/index';
import { EventLoop } from '../src/browser/js/event-loop';
import { ModuleLoader } from '../src/browser/js/modules';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';

const BASE = 'https://site.test/app/';

function setup(files: Record<string, string>, importMap?: Record<string, string>) {
  const domTree = new DomTree();
  const doc = domTree.buildFromHtml((new HtmlParser().parse('<html><body></body></html>') as unknown as { document: never }).document);
  const loop = new EventLoop();
  const env = createGlobalEnv(doc as never, domTree as never, loop);
  const fetched: string[] = [];
  const loader = new ModuleLoader(env, loop, {
    baseUrl: BASE + 'index.html',
    fetchSource: async (u) => { fetched.push(u); return files[u] ?? ''; },
    importMap,
  });
  const read = (expr: string) => {
    const r = runJS(expr, { document: doc, domTree, globalEnv: env, eventLoop: loop } as never);
    if (r.error) throw new Error(r.error.message);
    return r.value as unknown;
  };
  const str = (expr: string) => String((read(expr) as { value?: unknown })?.value ?? read(expr));
  return { loader, str, loop, fetched };
}

const flush = async (loop: EventLoop) => { for (let i = 0; i < 5; i++) { await new Promise((r) => setTimeout(r, 0)); loop.drainMicrotasks(); } };

describe('static imports and exports', () => {
  it('named, renamed, default and namespace imports read the exporting module', async () => {
    const { loader, str } = setup({
      [BASE + 'math.js']: 'export const two = 2; export function add(a, b) { return a + b; } export default function mul(a, b) { return a * b; } let hidden = 1;',
      [BASE + 'main.js']: 'import mul, { add, two as TWO } from "./math.js"; import * as m from "./math.js"; window.out = [add(1, TWO), mul(3, 4), m.two, typeof m.hidden, Object.keys(m).join("+")].join();',
    });
    await loader.runScript(BASE + 'main.js');
    expect(str('out')).toBe('3,12,2,undefined,add+default+two');
  });

  it('re-exports, export * and export * as ns', async () => {
    const { loader, str } = setup({
      [BASE + 'a.js']: 'export const a = "A"; export default "defA";',
      [BASE + 'b.js']: 'export const b = "B";',
      [BASE + 'index.js']: 'export { a as aa, default as d } from "./a.js"; export * from "./b.js"; export * as all from "./a.js";',
      [BASE + 'main.js']: 'import { aa, d, b, all } from "./index.js"; window.out = [aa, d, b, all.a].join();',
    });
    await loader.runScript(BASE + 'main.js');
    expect(str('out')).toBe('A,defA,B,A');
  });

  it('each module runs once, dependencies first, even when imported twice', async () => {
    const { loader, str, fetched } = setup({
      [BASE + 'log.js']: 'window.order = (window.order || "") + "log;"; export const n = 1;',
      [BASE + 'x.js']: 'import { n } from "./log.js"; window.order += "x;";',
      [BASE + 'y.js']: 'import { n } from "./log.js"; window.order += "y;";',
      [BASE + 'main.js']: 'import "./x.js"; import "./y.js"; window.order += "main;";',
    });
    await loader.runScript(BASE + 'main.js');
    expect(str('order')).toBe('log;x;y;main;');
    expect(fetched.filter((u) => u.endsWith('log.js'))).toHaveLength(1);
  });

  it('bindings are live, and a module\'s var and this stay in the module', async () => {
    const { loader, str } = setup({
      [BASE + 'counter.js']: 'export let count = 0; export function inc() { count++; }',
      [BASE + 'main.js']: 'import { count, inc } from "./counter.js"; var local = 5; inc(); inc(); window.out = [count, typeof this, typeof window.local].join();',
    });
    await loader.runScript(BASE + 'main.js');
    expect(str('out')).toBe('2,undefined,undefined');
  });

  it('assigning to an import fails', async () => {
    const { loader } = setup({
      [BASE + 'c.js']: 'export let v = 1;',
      [BASE + 'main.js']: 'import { v } from "./c.js"; v = 2;',
    });
    await expect(loader.runScript(BASE + 'main.js')).rejects.toThrow(/constant/);
  });
});

describe('import cycles', () => {
  it("a module can call a function of a module that has not run yet (hoisted), but not read its let", async () => {
    const { loader, str } = setup({
      [BASE + 'a.js']: 'import { fromB } from "./b.js"; export function hello() { return "hello"; } export let late = "late"; window.out = fromB;',
      [BASE + 'b.js']: 'import { hello, late } from "./a.js"; let tdz; try { late; tdz = "no error"; } catch (e) { tdz = "tdz"; } export const fromB = hello() + "+" + tdz;',
    });
    await loader.runScript(BASE + 'a.js');
    expect(str('out')).toBe('hello+tdz');
  });
});

describe('webpack module bundles (GitHub, MDN)', () => {
  it('import{__webpack_require__ as i} then i.C(namespace) registers the chunk', async () => {
    const { loader, str } = setup({
      [BASE + 'wp-runtime.js']: 'var reg = []; var __webpack_require__ = { C: function (ns) { reg.push(Object.keys(ns).join("")); }, reg: reg }; export { __webpack_require__ };',
      [BASE + 'app-runtime.js']: 'export const x = 1; export const y = 2;',
      [BASE + 'core.js']: 'import{__webpack_require__ as i}from"./wp-runtime.js";var a=function(e){return i(i.s=e)};import*as o from"./app-runtime.js";i.C(o);window.out = i.reg.join();',
    });
    await loader.runScript(BASE + 'core.js');
    expect(str('out')).toBe('xy');
  });
});

describe('import.meta, import(), inline modules, import maps', () => {
  it('import.meta.url is the module\'s address; an inline module\'s is the page', async () => {
    const { loader, str } = setup({ [BASE + 'm.js']: 'window.u1 = import.meta.url;' });
    await loader.runScript(BASE + 'm.js');
    await loader.runScript(null, 'window.u2 = import.meta.url;');
    expect(str('u1')).toBe(BASE + 'm.js');
    expect(str('u2')).toBe(BASE + 'index.html');
  });

  it('inline modules resolve against the page and can import', async () => {
    const { loader, str } = setup({ [BASE + 'lib/util.js']: 'export default (s) => s.toUpperCase();' });
    await loader.runScript(null, 'import up from "./lib/util.js"; window.out = up("ok");');
    expect(str('out')).toBe('OK');
  });

  it('import() resolves to the namespace, relative to the importing module', async () => {
    const { loader, str, loop } = setup({
      [BASE + 'lazy/part.js']: 'export const part = "loaded";',
      [BASE + 'lazy/entry.js']: 'import("./part.js").then(function (ns) { window.out = ns.part; });',
    });
    await loader.runScript(BASE + 'lazy/entry.js');
    await flush(loop);
    expect(str('out')).toBe('loaded');
  });

  it('import() of a missing module rejects; a bare specifier needs an import map', async () => {
    const { loader, str, loop } = setup({
      [BASE + 'vendor/react.js']: 'export const name = "react";',
      [BASE + 'main.js']: 'import { name } from "react"; window.out = name; import("./nope.js").catch(function (e) { window.err = "rejected"; });',
    }, { react: BASE + 'vendor/react.js' });
    await loader.runScript(BASE + 'main.js');
    await flush(loop);
    expect(str('out')).toBe('react');
    expect(str('err')).toBe('rejected');
    const plain = setup({ [BASE + 'main.js']: 'import x from "lodash";' });
    await expect(plain.loader.runScript(BASE + 'main.js')).rejects.toThrow(/resolve module specifier/);
  });
});

describe('module scripts on a page', () => {
  it('<script type="module"> loads its imports and runs after classic scripts; nomodule is skipped; import maps apply', async () => {
    const { vi } = await import('vitest');
    const { CssParser } = await import('../src/browser/rendering/css-parser');
    const { LayoutEngine } = await import('../src/browser/rendering/layout-engine');
    const { PaintEngine } = await import('../src/browser/rendering/paint-engine');
    const { PageRenderer } = await import('../src/browser/engine/page-renderer');
    const files: Record<string, string> = {
      'https://site.test/js/main.js': 'import { label } from "./dep.js"; import kit from "kit"; document.getElementById("o").setAttribute("data-log", document.getElementById("o").getAttribute("data-log") + label + kit + ";");',
      'https://site.test/js/dep.js': 'export const label = "module";',
      'https://site.test/vendor/kit.js': 'export default "+kit";',
      'https://site.test/js/legacy.js': 'document.getElementById("o").setAttribute("data-log", "nomodule ran");',
    };
    const domTree = new DomTree();
    const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: new LayoutEngine(), paintEngine: new PaintEngine(), svgDecode: async () => null,
      resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn(async (u: string) => files[u] ?? ''), loadImage: vi.fn(async () => ({ bodyBinary: null, error: 'x' })) },
      prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
    r.setViewport(400, 300, 1);
    await r.render({ url: 'https://site.test/page.html', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0, body:
      '<html><head><script type="importmap">{"imports":{"kit":"/vendor/kit.js"}}</script></head><body><p id="o" data-log=""></p>' +
      '<script type="module" src="/js/main.js"></script><script nomodule src="/js/legacy.js"></script>' +
      '<script>document.getElementById("o").setAttribute("data-log", "classic;");</script></body></html>' } as never, new AbortController().signal);
    await new Promise((res) => setTimeout(res, 200));
    expect(domTree.getElementById('o')!.attributes.get('data-log')).toBe('classic;module+kit;');
    r.dispose();
  });
});

describe('a class named with a contextual keyword', () => {
  it('class as {…} (three.js in GitHub\'s bundle) parses and is usable', async () => {
    const { loader, str } = setup({ [BASE + 'three.js']: 'class as{constructor(e){this.v=e}} class from{} window.out = new as(7).v + typeof from;' });
    await loader.runScript(BASE + 'three.js');
    expect(str('out')).toBe('7function');
  });
});

describe('numeric property keys are canonical numbers', () => {
  it('{376e3(){}} is key "376000" (rspack module ids), 0x10 is "16", 1.50 is "1.5", in objects and classes', async () => {
    const { loader, str } = setup({ [BASE + 'n.js']: 'var o = {376e3(e){return 7}, 0x10: "h", 1.50: "f", 1_000: "s"}; class C { 1e2(){ return 1 } static 0x1F(){ return 2 } } window.out = [o[376000](), o[16], o["1.5"], o[1000], C.prototype[100](), C[31]()].join();' });
    await loader.runScript(BASE + 'n.js');
    expect(str('out')).toBe('7,h,f,s,1,2');
  });
});

describe('top-level await', () => {
  it("webpack's async entry (`await s` at the end) resumes when s settles; the script does not wait; import() does", async () => {
    const { loader, str, loop } = setup({
      [BASE + 'entry.js']: 'window.log = ["a"]; var s = window.gate; await s; log.push("b"); export const x = await Promise.resolve(5); log.push("x" + x);',
      [BASE + 'dyn.js']: 'export const y = await window.gate2;',
    });
    str('window.gate = new Promise(function (r) { window.open1 = r; }); window.gate2 = new Promise(function (r) { window.open2 = r; });');
    await loader.runScript(BASE + 'entry.js'); // the await used to escape as a raw suspend object ("[object Object]")
    expect(str('log.join()')).toBe('a');
    str('open1()');
    await flush(loop);
    expect(str('log.join()')).toBe('a,b,x5');
    str('import("./dyn.js").then(function (m) { window.y = m.y; })');
    await flush(loop);
    expect(str('String(window.y)')).toBe('undefined');
    str('open2(9)');
    await flush(loop);
    expect(str('String(window.y)')).toBe('9');
  });

  it('an error after an await goes to the late-error callback', async () => {
    const { loader, str, loop } = setup({ [BASE + 'bad.js']: 'await window.gate; throw new TypeError("late");' });
    str('window.gate = new Promise(function (r) { window.open1 = r; });');
    const late: string[] = [];
    await loader.runScript(BASE + 'bad.js', undefined, (err) => late.push(String((err as Error).message ?? err)));
    expect(late).toEqual([]);
    str('open1()');
    await flush(loop);
    expect(late.join()).toMatch(/late/);
  });
});
