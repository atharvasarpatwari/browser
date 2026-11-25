/**
 * Page APIs that failed on live sites (sweep 2026-11-22): `new XMLHttpRequest()` gave an empty object, document.fonts
 * was missing (both Google), and parse errors named no script (CNN). See doc/2026-11-24-nova-xhr-fonts-parse-error-url.md.
 */
import { describe, expect, it, vi } from 'vitest';
import { runJS, createGlobalEnv } from '../src/browser/js/index';
import { EventLoop } from '../src/browser/js/event-loop';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';

function page() {
  const domTree = new DomTree();
  const doc = domTree.buildFromHtml((new HtmlParser().parse('<html><body></body></html>') as unknown as { document: never }).document);
  const loop = new EventLoop();
  const env = createGlobalEnv(doc as never, domTree as never, loop);
  const run = (src: string) => {
    const r = runJS(src, { document: doc, domTree, globalEnv: env, eventLoop: loop } as never);
    if (r.error) throw new Error(r.error.message);
    return String((r.value as { value?: unknown })?.value ?? r.value);
  };
  return { run, loop };
}

describe('XMLHttpRequest from page scripts', () => {
  it('new XMLHttpRequest (with or without parentheses) has its methods, events and constants', () => {
    const { run } = page();
    expect(run('var a = {}; a.req = new XMLHttpRequest; [typeof a.req.open, typeof a.req.send, typeof a.req.addEventListener, a.req.readyState].join()'))
      .toBe('function,function,function,0');
    expect(run('var x = new XMLHttpRequest(); [x instanceof XMLHttpRequest, XMLHttpRequest.DONE, x.UNSENT].join()')).toBe('true,4,0');
    expect(run('var y = new XMLHttpRequest(); y.open("GET", "https://example.com/"); y.readyState')).toBe('1');
  });

  it('two requests are separate objects', () => {
    const { run } = page();
    expect(run('var p = new XMLHttpRequest(), q = new XMLHttpRequest(); p.open("GET", "/a"); [p.readyState, q.readyState, p === q].join()')).toBe('1,0,false');
  });
});

describe('document.fonts', () => {
  it('exists, is loaded, and load() resolves', async () => {
    const { run, loop } = page();
    expect(run('[document.fonts.status, document.fonts.check("10pt Arial"), typeof document.fonts.ready.then].join()')).toBe('loaded,true,function');
    run('var done = ""; document.fonts.load("10pt Noto Color Emoji", "x").then(function (list) { done = "ok:" + list.length; });');
    loop.drainMicrotasks();
    expect(run('done')).toBe('ok:0');
  });
});

describe('script errors name the script', () => {
  it('a parse error in an external script logs its address', async () => {
    const errors: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ')); });
    try {
      const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree: new DomTree(), cssParser: new CssParser(), layoutEngine: new LayoutEngine(), paintEngine: new PaintEngine(), svgDecode: async () => null,
        resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue('var a = (1 subscribe 2);'), loadImage: vi.fn(async () => ({ bodyBinary: null, error: 'x' })) },
        prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
      r.setViewport(400, 300, 1);
      await r.render({ url: 'https://news.example/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0,
        body: '<html><body><script src="/broken.js"></script></body></html>' } as never, new AbortController().signal);
      r.dispose();
    } finally { spy.mockRestore(); }
    const line = errors.find((e) => e.includes('Error executing'));
    expect(line).toContain('https://news.example/broken.js');
  });
});

describe('a regex right after ${ in a template literal', () => {
  it('lexes as a regex, not division (CNN: "Expected RParen, got Identifier (subscribe)")', () => {
    const { run } = page();
    expect(run('var t = "Subscribe now"; `/${/subscribe/i.test(t) ? "subscription" : "watch"}`')).toBe('/subscription');
    expect(run('var n = 2; `${n}:${/x/.source}:${n / 2}`')).toBe('2:x:1');
  });
});

describe('customElements', () => {
  it('define() takes a class; whenDefined() is a real promise that settles on define; a name is defined once', () => {
    const { run, loop } = page();
    run('var log = []; customElements.whenDefined("x-late").then(function (c) { log.push("late:" + (c === XLate)); });');
    run('class XEl extends HTMLElement {} customElements.define("x-el", XEl); customElements.whenDefined("x-el").then(function (c) { log.push("now:" + (c === XEl)); });');
    run('class XLate extends HTMLElement {} customElements.define("x-late", XLate); var dup; try { customElements.define("x-el", XEl); } catch (e) { dup = "dup"; }');
    loop.drainMicrotasks();
    expect(run('[customElements.get("x-el") === XEl, log.sort().join(), dup].join("|")')).toBe('true|late:true,now:true|dup');
  });
});

describe('ownerDocument and defaultView', () => {
  it('every node has its document; the document has none; document.defaultView is the window', () => {
    const { run } = page();
    expect(run('[document.body.ownerDocument === document, document.createElement("div").ownerDocument === document, document.createTextNode("t").ownerDocument === document, document.ownerDocument === null, document.defaultView === window, document.body.ownerDocument.defaultView === window, document.documentElement.ownerDocument.readyState, document.nodeType, document.nodeName].join()'))
      .toBe('true,true,true,true,true,true,complete,9,#document');
  });
});

describe('constructable stylesheets and reportError', () => {
  it('new CSSStyleSheet() with replaceSync/insertRule, document.adoptedStyleSheets, and reportError do not throw', () => {
    const { run } = page();
    expect(run('var s = new CSSStyleSheet(); s.replaceSync("a{color:red} b{color:blue}"); s.insertRule("i{x:y}", 0); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; reportError(new Error("x")); [s.cssRules.length, s.cssRules[0].cssText, document.adoptedStyleSheets.length].join()'))
      .toBe('3,i{x:y},1');
  });
});

describe('document.domain', () => {
  it('is the page host (empty without one)', () => {
    const { run } = page();
    expect(run('typeof document.domain')).toBe('string');
  });
});
