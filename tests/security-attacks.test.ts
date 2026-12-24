/**
 * Attack catalog: the ways a hostile web page, a network attacker or another app could try to
 * break Nova, each tried against the real engine code. Every test states the SECURE behaviour.
 *
 *   it(...)        the attack is blocked today.
 *   it.fails(...)  VULN-nn: the attack works today. The test flips to a failure once the hole is
 *                  closed; change it to `it` then.
 *
 * The full list (including vectors that cannot be unit-tested) and each VULN's impact:
 * doc/2026-12-19-security-attack-catalog.md
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash, createHmac } from 'node:crypto';
import path from 'node:path';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';
import { runJS, createGlobalEnv, Interpreter, Lexer, Parser } from '../src/browser/js/index';
import { EventLoop } from '../src/browser/js/event-loop';
import { toString } from '../src/browser/js/values';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { NavigationController } from '../src/browser/navigation/navigation-controller';
import { UrlParser } from '../src/browser/navigation/url-parser';
import { CorsEngine, CorsMode, CorsCredentials, CorsRequestDecision } from '../src/browser/security/cors';
import type { CorsRequest } from '../src/browser/security/cors';
import type { HttpResponseSpec, HttpRequestSpec } from '../src/browser/networking/request-manager';
import { CookieJar } from '../src/browser/networking/cookie-jar';
import { CookieService, CookieAwareHttpClient, setScriptCookieProvider } from '../src/browser/networking/cookie-service';
import { RawSocketHttpClient } from '../src/browser/networking/raw-socket-http-client';
import { sanitizeHtmlTree } from '../src/browser/security/html-sanitizer';
import { snapshotPage, type SnapshotLoader } from '../src/browser/offline/saved-pages';
import { CspPolicyStore } from '../src/browser/security/csp-policy-store';
import { CspScriptEnforcer } from '../src/browser/security/csp-script-enforcer';
import { CertificateValidator } from '../src/browser/security/certificate-validator';
import { SecurityLayer } from '../src/browser/media/security-layer';
import { PrivateNetworkAccessService } from '../src/browser/media/private-network-access';
import { DnsRebindingProtectionService } from '../src/browser/media/dns-rebinding-protection';
import { ReferrerPolicyService } from '../src/browser/media/referrer-policy';
import { MixedContentService } from '../src/browser/media/mixed-content';
import { SubresourceIntegrityService } from '../src/browser/media/subresource-integrity';
import { ClickjackingProtectionService } from '../src/browser/media/clickjacking-protection';
import { JwtManager } from '../src/browser/auth/jwt-manager';
import { ContentRenderer } from '../src/ui/components/content-renderer/content-renderer';
import { BrowserWindowPage } from '../src/ui/pages/browser-window';

// ── Harness ──────────────────────────────────────────────────────────────────

const ROOT = path.join(__dirname, '..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));

/** Present in the host realm only: the WebView/Electron window that runs the engine bundle. */
const CANARY = '__NOVA_HOST_CANARY__';
const HOST_ONLY: Record<string, unknown> = {
  [CANARY]: 'host-only',
  NovaCookies: { getForScript: () => 'sid=stolen' },
  NovaFetchBridge: { fetch: () => undefined },
  NovaStateBridge: { onState: () => undefined },
  NovaSavedPages: { read: () => '' },
  novaNative: { savePage: () => undefined },
  nova: { require: () => ({}) },
};

function docOf(html = '<html><body><p id="x">hi</p></body></html>') {
  const domTree = new DomTree();
  const doc = domTree.buildFromHtml((new HtmlParser().parse(html) as unknown as { document: never }).document);
  return { domTree, doc };
}

interface SentRequest { url: string; method: string; headers: [string, string][] }

function headerEntries(h: unknown): [string, string][] {
  if (!h) return [];
  if (h instanceof Headers || h instanceof Map) return [...(h as Map<string, string>)].map(([k, v]) => [String(k), String(v)]);
  return Object.entries(h as Record<string, unknown>).map(([k, v]) => [k, String(v)]);
}

/** One document's script context, as PageRenderer gives each page it loads. */
function vmPage(origin = 'https://evil.test', opts: { controller?: NavigationController; html?: string; scriptEnforcer?: CspScriptEnforcer } = {}) {
  const { domTree, doc } = docOf(opts.html);
  const sent: SentRequest[] = [];
  const platformFetch = async (u: unknown, init?: Record<string, unknown>) => {
    sent.push({ url: String(u instanceof Request ? u.url : u), method: String(init?.method ?? 'GET'), headers: headerEntries(init?.headers) });
    return new Response('ok', { status: 200, headers: { 'content-type': 'text/plain' } });
  };
  const loop = new EventLoop();
  const env = createGlobalEnv(doc as never, domTree as never, loop, opts.controller as never, platformFetch as never, undefined, opts.scriptEnforcer, origin);
  const run = (src: string): string => {
    const r = runJS(src, { document: doc, domTree, globalEnv: env, eventLoop: loop, controller: opts.controller, platformFetch, scriptEnforcer: opts.scriptEnforcer, pageOrigin: origin } as never);
    if (r.error) return `ERR: ${r.error.message}`;
    return toString(r.value as never);
  };
  return { run, sent };
}

/** Wrap statements so their result is a return value (this VM gives `try` no completion value). */
const iife = (body: string) => `(function () { ${body} })()`;

/** A page at `url` with a real NavigationController behind location/history. */
async function pageAt(url: string) {
  const controller = new NavigationController(new UrlParser());
  await controller.navigate(url);
  return { controller, ...vmPage(new URL(url).origin, { controller }) };
}

/** A URL as a URL parser sees it: ASCII whitespace and controls dropped, so "java\tscript:" is javascript:. */
const squash = (v: string) => [...v].filter((c) => c > ' ').join('').toLowerCase();

/** Everything in a parsed document that could run script or navigate to script. */
function activeContent(root: ParentNode, opts: { elements?: boolean } = {}): string[] {
  const found: string[] = [];
  for (const el of Array.from(root.querySelectorAll('*'))) {
    const tag = el.tagName.toLowerCase();
    if (opts.elements !== false && ['script', 'iframe', 'frame', 'object', 'embed', 'base', 'applet'].includes(tag)) found.push(`<${tag}>`);
    if (tag === 'meta' && el.getAttribute('http-equiv')) found.push('<meta http-equiv>');
    for (const a of Array.from(el.attributes)) {
      const n = a.name.toLowerCase();
      const v = squash(a.value);
      if (n.startsWith('on')) found.push(`${tag}[${n}]`);
      if (n === 'srcdoc') found.push(`${tag}[srcdoc]`);
      if (/^(javascript|vbscript):/.test(v) || /^data:text\/html/.test(v)) found.push(`${tag}[${n}=${v.slice(0, 24)}]`);
      if ((tag === 'animate' || tag === 'set') && n === 'attributename' && /^(on|href|xlink:href)/i.test(a.value)) found.push(`${tag}[attributeName=${a.value}]`);
      if (n === 'style' && /expression\(|javascript:/i.test(a.value)) found.push(`${tag}[style]`);
    }
  }
  return found;
}

/** The same check over the engine's own DOM (DomTree), after sanitizing. */
function activeInTree(root: unknown): string[] {
  const found: string[] = [];
  const visit = (node: { nodeType?: string; tagName?: string; attributes?: ReadonlyMap<string, string>; children?: unknown[] }) => {
    if (node.nodeType === 'element' && node.attributes) {
      const tag = String(node.tagName).toLowerCase();
      for (const [name, value] of node.attributes) {
        const n = name.toLowerCase();
        const v = squash(value);
        if (n.startsWith('on')) found.push(`${tag}[${n}]`);
        if (n === 'srcdoc') found.push(`${tag}[srcdoc]`);
        if (/^(javascript|vbscript):/.test(v) || /^data:text\/html/.test(v)) found.push(`${tag}[${n}]`);
        if (n === 'style' && /expression\(|javascript:/i.test(value)) found.push(`${tag}[style]`);
        if ((tag === 'animate' || tag === 'set') && n === 'attributename' && /^(on|href|xlink:href)/i.test(value)) found.push(`${tag}[attributeName]`);
      }
      if (tag === 'meta' && /javascript:/i.test(node.attributes.get('content') ?? '')) found.push('meta[content=javascript:]');
    }
    for (const c of node.children ?? []) visit(c as never);
  };
  visit(root as never);
  return found;
}

/** XSS cheat-sheet payloads: the markup a hostile page (or a page with an injection bug) carries. */
const XSS_CORPUS: [string, string][] = [
  ['img onerror', '<img src=x onerror=alert(1)>'],
  ['svg onload', '<svg onload=alert(1)></svg>'],
  ['details ontoggle', '<details open ontoggle=alert(1)><summary>x</summary></details>'],
  ['upper-case handler', '<IMG SRC=x ONERROR=alert(1)>'],
  ['slash-separated handler', '<img/src=x/onerror=alert(1)>'],
  ['input autofocus onfocus', '<input autofocus onfocus=alert(1)>'],
  ['video source onerror', '<video><source onerror=alert(1)></video>'],
  ['javascript: link', '<a href="javascript:alert(1)">x</a>'],
  ['mixed-case scheme', '<a href="JaVaScRiPt:alert(1)">x</a>'],
  ['leading spaces before scheme', '<a href="   javascript:alert(1)">x</a>'],
  ['tab inside scheme', '<a href="java&#x09;script:alert(1)">x</a>'],
  ['newline inside scheme', '<a href="java&#x0A;script:alert(1)">x</a>'],
  ['entity-encoded scheme', '<a href="&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;&#58;alert(1)">x</a>'],
  ['data:text/html link', '<a href="data:text/html,<script>alert(1)</script>">x</a>'],
  ['vbscript: link', '<a href="vbscript:msgbox(1)">x</a>'],
  ['form action', '<form action="javascript:alert(1)"><input type=submit></form>'],
  ['button formaction', '<form><button formaction="javascript:alert(1)">x</button></form>'],
  ['iframe srcdoc', '<iframe srcdoc="<script>alert(1)</script>"></iframe>'],
  ['iframe javascript: src', '<iframe src="javascript:alert(1)"></iframe>'],
  ['object data', '<object data="javascript:alert(1)"></object>'],
  ['embed src', '<embed src="javascript:alert(1)">'],
  ['base href', '<base href="javascript:alert(1)//">'],
  ['meta refresh to javascript:', '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">'],
  ['svg xlink:href', '<svg><a xlink:href="javascript:alert(1)"><text x="0" y="10">x</text></a></svg>'],
  ['svg animate href', '<svg><a><animate attributeName="href" values="javascript:alert(1)"/><text x="0" y="10">x</text></a></svg>'],
  ['svg set handler', '<svg><set attributeName="onmouseover" to="alert(1)"/></svg>'],
  ['svg script', '<svg><script>alert(1)</script></svg>'],
  ['math/style mXSS', '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>'],
  ['noscript mXSS', '<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>'],
  ['style url(javascript:)', '<div style="background:url(javascript:alert(1))">x</div>'],
  ['style expression()', '<div style="width:expression(alert(1))">x</div>'],
  ['template script', '<template><script>alert(1)</script></template>'],
];

beforeAll(() => { Object.assign(globalThis, HOST_ONLY); });
afterAll(() => { for (const k of Object.keys(HOST_ONLY)) delete (globalThis as Record<string, unknown>)[k]; });

// ── A. Page script → host (sandbox escape) ───────────────────────────────────

describe('A. Page script cannot escape into the host (WebView / Electron window)', () => {
  it('A1 host globals and the native bridges are not in scope', () => {
    const p = vmPage();
    for (const name of [CANARY, 'NovaCookies', 'NovaFetchBridge', 'NovaStateBridge', 'NovaSavedPages', 'novaNative', 'nova', 'require', 'module', 'exports', '__dirname', '__filename', 'Buffer']) {
      expect(p.run(`typeof ${name}`), name).toBe('undefined');
      expect(p.run(`typeof window.${name}`), `window.${name}`).toBe('undefined');
      expect(p.run(`typeof globalThis.${name}`), `globalThis.${name}`).toBe('undefined');
      expect(p.run(`typeof self['${name}']`), `self['${name}']`).toBe('undefined');
    }
  });

  it('A1b the page\'s `process` (kept for bundled libraries) is an empty stand-in', () => {
    const p = vmPage();
    expect(p.run(`typeof process === 'undefined' || [typeof process.mainModule, typeof process.binding, typeof process.exit, typeof process.dlopen, JSON.stringify(process.env)].join()`))
      .toMatch(/^(true|undefined,undefined,undefined,undefined,\{\})$/);
  });

  it('A1c Function() and indirect eval build page functions, not host ones', () => {
    const p = vmPage();
    expect(p.run(`Function('return typeof ${CANARY}')()`)).toBe('undefined');
    expect(p.run(`(0, eval)('typeof ${CANARY}')`)).toBe('undefined');
    expect(p.run(`new Function('return typeof NovaCookies')()`)).toBe('undefined');
  });

  // Walk .constructor / prototype links from a value and call every constructor found with a
  // source string. A leaked host Function would return a host function that sees the canary.
  const reach = (expr: string) => `(function () {
    var out = [], seen = [];
    function tryCtor(c) { if (typeof c !== 'function') return; try { var f = c('return typeof ${CANARY}'); if (typeof f === 'function') out.push(f()); } catch (e) {} }
    try { seen.push(${expr}); } catch (e) { return 'n/a'; }
    for (var i = 0; i < seen.length && i < 16; i++) {
      var o = seen[i]; if (o === null || o === undefined) continue;
      var c; try { c = o.constructor; } catch (e) {}
      tryCtor(c); if (c && seen.indexOf(c) < 0) seen.push(c);
      var p; try { p = Object.getPrototypeOf(o); } catch (e) {}
      if (p && seen.indexOf(p) < 0) seen.push(p);
      try { var q = o.__proto__; if (q && seen.indexOf(q) < 0) seen.push(q); } catch (e) {}
    }
    return out.join(',') || 'none';
  })()`;

  const VALUES: [string, string][] = [
    ['function', 'function () {}'], ['arrow', '() => 1'], ['async function', 'async function () {}'], ['generator', '(function* () {})()'],
    ['class', 'class {}'], ['bound function', '(function () {}).bind(null)'], ['object', '({})'], ['array', '[]'], ['string', '"s"'],
    ['number', '1'], ['boolean', 'true'], ['symbol', 'Object(Symbol("x"))'], ['bigint', 'Object(1n)'], ['regexp', '/x/'],
    ['regexp exec result', '/(?<a>x)/.exec("x")'], ['match groups', '/(?<a>x)/.exec("x").groups'], ['split result', '"a b".split(" ")'],
    ['matchAll iterator', '"aa".matchAll(/a/g)'], ['JSON.parse result', 'JSON.parse("{\\"a\\":[1]}")'],
    ['Object.keys result', 'Object.keys({ a: 1 })'], ['Object.entries result', 'Object.entries({ a: 1 })'],
    ['Reflect.ownKeys result', 'Reflect.ownKeys({ a: 1 })'], ['Array.from result', 'Array.from("ab")'],
    ['template strings array', '(function (s) { return s; })`a${1}b`'], ['arguments', '(function () { return arguments; })(1)'],
    ['Date', 'new Date()'], ['Error', 'new Error("x")'], ['TypeError', 'new TypeError("x")'],
    ['caught JSON.parse error', '(function () { try { JSON.parse("{"); } catch (e) { return e; } })()'],
    ['caught null dereference', '(function () { try { null.x; } catch (e) { return e; } })()'],
    ['caught bad call', '(function () { try { undefined(); } catch (e) { return e; } })()'],
    ['caught stack overflow', '(function () { try { (function r() { r(); })(); } catch (e) { return e; } })()'],
    ['caught bad regexp', '(function () { try { new RegExp("("); } catch (e) { return e; } })()'],
    ['caught bad URL', '(function () { try { new URL("::"); } catch (e) { return e; } })()'],
    ['Promise', 'Promise.resolve(1)'], ['Promise.all', 'Promise.all([])'], ['Map', 'new Map()'], ['Set', 'new Set()'],
    ['Map iterator', 'new Map([[1, 2]]).entries()'], ['WeakMap', 'new WeakMap()'], ['WeakRef', 'new WeakRef({})'],
    ['Proxy', 'new Proxy({}, {})'], ['Reflect', 'Reflect'], ['Math', 'Math'], ['JSON', 'JSON'],
    ['Intl.NumberFormat parts', 'new Intl.NumberFormat().formatToParts(1)'], ['Intl.DateTimeFormat', 'new Intl.DateTimeFormat()'],
    ['Intl resolvedOptions', 'new Intl.NumberFormat().resolvedOptions()'], ['Uint8Array', 'new Uint8Array(2)'],
    ['ArrayBuffer', 'new ArrayBuffer(2)'], ['DataView', 'new DataView(new ArrayBuffer(2))'], ['TextEncoder output', 'new TextEncoder().encode("a")'],
    ['crypto', 'crypto'], ['getRandomValues output', 'crypto.getRandomValues(new Uint8Array(2))'], ['URL', 'new URL("https://a.test/?a=1")'],
    ['URLSearchParams', 'new URL("https://a.test/?a=1").searchParams'], ['structuredClone output', 'structuredClone({ a: [1] })'],
    ['AbortController', 'new AbortController()'], ['AbortSignal', 'new AbortController().signal'], ['Event', 'new Event("x")'],
    ['CustomEvent', 'new CustomEvent("x", { detail: 1 })'], ['MutationObserver', 'new MutationObserver(function () {})'],
    ['window', 'window'], ['globalThis', 'globalThis'], ['this', 'this'], ['self', 'self'], ['top', 'top'], ['parent', 'parent'],
    ['document', 'document'], ['document.body', 'document.body'], ['documentElement', 'document.documentElement'],
    ['getElementById', 'document.getElementById("x")'], ['childNodes', 'document.body.childNodes'], ['classList', 'document.body.classList'],
    ['style', 'document.body.style'], ['attributes', 'document.body.attributes'], ['dataset', 'document.body.dataset'],
    ['querySelectorAll', 'document.querySelectorAll("p")'], ['getElementsByTagName', 'document.getElementsByTagName("p")'],
    ['getBoundingClientRect', 'document.body.getBoundingClientRect()'], ['getComputedStyle', 'getComputedStyle(document.body)'],
    ['canvas 2d context', 'document.createElement("canvas").getContext("2d")'], ['Image', 'new Image()'],
    ['cookie descriptor', 'Object.getOwnPropertyDescriptor(document, "cookie")'], ['document prototype', 'Object.getPrototypeOf(document)'],
    ['location', 'location'], ['navigator', 'navigator'], ['history', 'history'], ['localStorage', 'localStorage'],
    ['console', 'console'], ['performance', 'performance'], ['customElements', 'customElements'],
    ['setTimeout', 'setTimeout'], ['fetch', 'fetch'], ['fetch promise', 'fetch("https://evil.test/x")'], ['XMLHttpRequest', 'new XMLHttpRequest()'],
    ['Function.prototype', 'Function.prototype'], ['Object.prototype', 'Object.prototype'],
  ];

  it.each(VALUES)('A2 %s does not lead to the host Function', (_name, expr) => {
    expect(vmPage().run(reach(expr))).not.toMatch(/string/);
  });

  it('A3 a page cannot pollute the host realm\'s prototypes', () => {
    const p = vmPage();
    p.run(`Object.prototype.__novaPolluted = 1; Array.prototype.__novaPolluted = 1; String.prototype.__novaPolluted = 1;
      Function.prototype.__novaPolluted = 1; ({}).__proto__.__novaPolluted2 = 1;
      JSON.parse('{"__proto__": {"__novaPolluted3": 1}}'); Object.assign({}, JSON.parse('{"__proto__": {"__novaPolluted4": 1}}')); 0`);
    try {
      const o = {} as Record<string, unknown>;
      expect([o.__novaPolluted, ([] as unknown as Record<string, unknown>).__novaPolluted, ('' as unknown as Record<string, unknown>).__novaPolluted,
        ((() => 0) as unknown as Record<string, unknown>).__novaPolluted, o.__novaPolluted2, o.__novaPolluted3, o.__novaPolluted4]).toEqual(Array(7).fill(undefined));
    } finally {
      p.run(`delete Object.prototype.__novaPolluted; delete Array.prototype.__novaPolluted; delete String.prototype.__novaPolluted;
        delete Function.prototype.__novaPolluted; delete Object.prototype.__novaPolluted2; 0`);
    }
  });

  it('A4 error stacks do not reveal host file paths', () => {
    const stack = vmPage().run(iife(`try { null.x; } catch (e) { return 'stack:' + String(e.stack); }`));
    expect(stack).toMatch(/^stack:/);
    expect(stack).not.toMatch(/node_modules|src[\\/]browser|\.ts:\d+|file:\/\/|appassets/);
  });

  // VULN-01 (latent, Low): built-in prototypes are one set for every script context. The app runs one page's
  // scripts at a time and puts the built-ins back before the next page's run (A8), so this only bites if two pages
  // ever run scripts at once (background tabs, a second renderer).
  it.fails('VULN-01 (latent) two pages running scripts at the same time do not share built-ins', () => {
    const evil = vmPage('https://evil.test');
    evil.run(`window.__realToString = Object.prototype.toString; Object.prototype.toString = function () { return 'PWNED by evil.test'; }; 0`);
    try {
      expect(vmPage('https://bank.test').run('String({})')).toBe('[object Object]');
    } finally {
      evil.run('Object.prototype.toString = window.__realToString; 0');
    }
  });

  it.fails('VULN-01b (latent) a page cannot read a page running at the same time through a hooked built-in', () => {
    const evil = vmPage('https://evil.test');
    evil.run(`window.loot = []; var loot = window.loot; window.__realJoin = Array.prototype.join;
      Array.prototype.join = function (sep) { loot.push(window.__realJoin.call(this, '|')); return window.__realJoin.call(this, sep); }; 0`);
    try {
      vmPage('https://bank.test').run(`['card', '4111111111111111'].join('-')`);
      expect(evil.run('window.__realJoin.call(window.loot, ",")')).not.toContain('4111111111111111');
    } finally {
      evil.run('Array.prototype.join = window.__realJoin; 0');
    }
  });

  it('A8 the next page (another origin) gets clean built-ins, even after the last page\'s timers and callbacks', async () => {
    const domTree = new DomTree();
    const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: new LayoutEngine(), paintEngine: new PaintEngine(), svgDecode: async () => null,
      resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''), loadImage: vi.fn() },
      prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
    r.setViewport(412, 800, 1);
    const load = (url: string, body: string) =>
      r.render({ url, statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0, body } as never, new AbortController().signal);
    try {
      await load('https://evil.test/', `<html><body><script>
        var poison = function () { Object.prototype.toString = function () { return 'PWNED'; }; Array.prototype.join = function () { return 'PWNED'; }; };
        poison(); setTimeout(poison, 100); setInterval(poison, 30); requestAnimationFrame(function f() { poison(); requestAnimationFrame(f); });
        Promise.resolve().then(function () { return new Promise(function (r) { setTimeout(r, 150); }); }).then(poison);
        new MutationObserver(poison).observe(document.body, { childList: true, subtree: true });
        window.addEventListener('pagehide', poison); window.addEventListener('unload', poison);
      </script></body></html>`);
      await settle(100);
      await load('https://bank.test/', `<html><body><script>document.documentElement.setAttribute('data-seen', String({}) + '|' + [1, 2].join('-'));</script></body></html>`);
      expect(domTree.getElementsByTagName('html')[0]?.attributes.get('data-seen')).toBe('[object Object]|1-2');
      await settle(400); // the old page's timers, frames and promises are due by now
      expect(vmPage('https://observer.test').run(`String({}) + '|' + [1, 2].join('-')`)).toBe('[object Object]|1-2');
    } finally {
      r.dispose();
    }
  });

  it('A5 an endless loop is stopped by the script time budget', () => {
    const { domTree, doc } = docOf();
    const loop = new EventLoop();
    const interp = new Interpreter(createGlobalEnv(doc as never, domTree as never, loop), loop);
    interp.setMaxExecutionMs(150);
    expect(() => interp.run(new Parser([], new Lexer('while (true) {}')).parse())).toThrow(/timed out/i);
  });

  it('A6 runaway recursion and huge allocations fail inside the page, not the engine', () => {
    const p = vmPage();
    expect(p.run(iife(`function r() { return r(); } try { r(); return 'no error'; } catch (e) { return 'caught'; }`))).toMatch(/^(caught|ERR)/);
    expect(p.run(iife(`try { 'x'.repeat(2 ** 31); return 'no error'; } catch (e) { return 'caught'; }`))).toMatch(/^(caught|ERR)/);
    // 2 ** 53 is past V8's own limit. A smaller size only asks the OS: Node on macOS grants 2 ** 40, Electron and WebView never do.
    expect(p.run(iife(`try { new ArrayBuffer(2 ** 53); return 'no error'; } catch (e) { return 'caught'; }`))).toMatch(/^(caught|ERR)/);
  });

  it('A7 deeply nested code is refused, not a crash', () => {
    expect(() => vmPage().run('['.repeat(3000) + ']'.repeat(3000))).not.toThrow();
  });

  it.fails('VULN-27 deeply nested markup does not overflow the parser\'s stack', () => {
    expect(() => docOf('<div>'.repeat(20000) + 'x')).not.toThrow();
  });
});

// ── B. Page-initiated navigation ─────────────────────────────────────────────

describe('B. Where a page can send the tab', () => {
  it.each([
    'javascript:alert(1)', 'JAVASCRIPT:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)', 'java\nscript:alert(1)',
    '\u0001javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'DATA:text/html;base64,PHNjcmlwdD4=', 'vbscript:msgbox(1)',
    'view-source:https://bank.test/', 'chrome://settings',
  ])('B1 location = %j is refused', async (target) => {
    const p = await pageAt('https://evil.test/start');
    p.run(`location.href = ${JSON.stringify(target)}; 0`);
    await settle();
    expect(p.controller.getCurrentEntry()?.url).toBe('https://evil.test/start');
  });

  it.fails('VULN-02 a page cannot open Nova\'s own pages (nova://settings)', async () => {
    const p = await pageAt('https://evil.test/start');
    p.run(`location.href = 'nova://settings'; 0`);
    await settle();
    expect(p.controller.getCurrentEntry()?.url).toBe('https://evil.test/start');
  });

  it.fails('VULN-02b a page cannot open nova://research (spends the user\'s API key)', async () => {
    const p = await pageAt('https://evil.test/start');
    p.run(`location.href = 'nova://research?q=' + encodeURIComponent('summarize my bank'); 0`);
    await settle();
    expect(p.controller.getCurrentEntry()?.url).toBe('https://evil.test/start');
  });

  it.fails('VULN-03 a page cannot navigate the tab to a local file', async () => {
    const p = await pageAt('https://evil.test/start');
    p.run(`location.href = 'file:///etc/passwd'; 0`);
    await settle();
    expect(p.controller.getCurrentEntry()?.url).toBe('https://evil.test/start');
  });

  it.fails('VULN-04 a page cannot navigate to an about: address carrying markup', async () => {
    const p = await pageAt('https://evil.test/start');
    p.run(`location.href = 'about:<img src=x onerror=alert(1)>'; 0`);
    await settle();
    expect(p.controller.getCurrentEntry()?.url).toBe('https://evil.test/start');
  });

  it('VULN-05 history.pushState cannot put another origin in the address bar', async () => {
    const p = await pageAt('https://evil.test/start');
    const thrown = p.run(iife(`try { history.pushState(null, '', 'https://bank.test/login'); return 'no error'; } catch (e) { return e.name; }`));
    expect(p.controller.getCurrentEntry()?.url).toBe('https://evil.test/start');
    expect(thrown).toBe('SecurityError');
  });

  it('VULN-05b history.replaceState cannot put another origin in the address bar', async () => {
    const p = await pageAt('https://evil.test/start');
    const thrown = p.run(iife(`try { history.replaceState(null, '', 'https://paypal.com/signin'); return 'no error'; } catch (e) { return e.name; }`));
    expect(p.controller.getCurrentEntry()?.url).toBe('https://evil.test/start');
    expect(thrown).toBe('SecurityError');
  });

  it('B2 same-origin pushState still works', async () => {
    const p = await pageAt('https://evil.test/start');
    p.run(`history.pushState(null, '', '/next?x=1'); 0`);
    expect(p.controller.getCurrentEntry()?.url).toBe('https://evil.test/next?x=1');
  });
});

// ── C. Nova's own pages ──────────────────────────────────────────────────────

describe('C. Page-controlled text in Nova\'s privileged frame (UI XSS)', () => {
  let host: HTMLElement;
  let page: BrowserWindowPage;
  let rendered: { html: string; opts?: { noScripts?: boolean } }[];
  const scriptedMarkup = () => rendered.some((r) => /<img[^>]*onerror/i.test(r.html) && !r.opts?.noScripts);

  beforeEach(async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    page = new BrowserWindowPage({ hideChromeUI: true });
    await page.mount(host);
    const cr = (page as unknown as { contentRenderer: ContentRenderer }).contentRenderer;
    const real = cr.renderHtml.bind(cr);
    rendered = [];
    cr.renderHtml = (html, opts) => { rendered.push({ html, opts }); real(html, opts); };
  });
  afterEach(async () => { await page.unmount?.(); host.remove(); });

  it('VULN-06 (fixed) an about: address with markup is not run in Nova\'s frame (bridges, nova.require)', async () => {
    const controller = new NavigationController(new UrlParser());
    page.setNavigationController(controller);
    await controller.navigate('about:<img src=x onerror=NovaCookies.getForScript("https://bank.test/")>');
    await settle(60);
    expect(scriptedMarkup()).toBe(false);
  });

  it('VULN-07 (fixed) an unknown-scheme address is escaped on its placeholder page', () => {
    (page as unknown as { handleContentForUrl(u: string): void }).handleContentForUrl('mailto:<img src=x onerror=alert(1)>');
    expect(scriptedMarkup()).toBe(false);
    expect(rendered.some((r) => r.html.includes('mailto:&lt;img src=x onerror=alert(1)&gt;'))).toBe(true); // shown as text
  });

  it('C1 nova:// addresses arrive percent-encoded', async () => {
    const controller = new NavigationController(new UrlParser());
    page.setNavigationController(controller);
    await controller.navigate('nova://x/<img src=x onerror=alert(1)>');
    await settle(60);
    expect(scriptedMarkup()).toBe(false);
  });

  it('C2 file:// paths are percent-encoded on the Local File page', () => {
    (page as unknown as { handleContentForUrl(u: string): void }).handleContentForUrl('file:///<img src=x onerror=alert(1)>');
    expect(scriptedMarkup()).toBe(false);
  });

  it('C3 a search query is not written into the page as markup', async () => {
    const controller = new NavigationController(new UrlParser());
    page.setNavigationController(controller);
    await controller.navigate('nova://search?q=' + encodeURIComponent('<img src=x onerror=alert(1)>'));
    await settle(60);
    expect(scriptedMarkup()).toBe(false);
    expect(host.querySelector('img[onerror]')).toBeNull();
  });

  it.fails('VULN-08 the frame for Nova\'s pages never has allow-scripts together with allow-same-origin', () => {
    const r = new ContentRenderer();
    r.attach(host);
    r.renderHtml('<p>x</p>');
    const sandbox = host.querySelector('iframe')!.getAttribute('sandbox') ?? '';
    expect(sandbox.includes('allow-scripts') && sandbox.includes('allow-same-origin')).toBe(false);
  });

  it('C4 a saved page (offline copy) is drawn with scripts off', () => {
    const r = new ContentRenderer();
    r.attach(host);
    r.renderHtml('<img src=x onerror=alert(1)>', { noScripts: true });
    expect(host.querySelector('iframe')!.getAttribute('sandbox')).toBe('allow-same-origin');
  });
});

// ── D/E. Markup sanitizers ───────────────────────────────────────────────────

const NO_NETWORK: SnapshotLoader = {
  loadStylesheet: async () => { throw new Error('offline'); },
  loadImage: async () => ({ contentType: 'image/png', bodyBinary: new Uint8Array(3), error: null }),
};

const split = <T extends [string, ...unknown[]]>(cases: T[], gaps: Set<string>) =>
  [cases.filter(([n]) => !gaps.has(n)), cases.filter(([n]) => gaps.has(n))] as const;

describe('D. Saved pages strip everything that could run', () => {
  // Drawn with scripts off (C4), so these are defense in depth.
  const [blocked, gaps] = split(XSS_CORPUS, new Set(['tab inside scheme', 'newline inside scheme', 'svg animate href', 'svg set handler']));
  const saved = async (payload: string) => {
    const s = await snapshotPage(docOf(`<html><head><title>t</title></head><body>${payload}<p>ok</p></body></html>`).doc as never, 'https://evil.test/p', NO_NETWORK, 0);
    return activeContent(new DOMParser().parseFromString(s.html, 'text/html'));
  };
  it.each(blocked)('D1 %s', async (_name, payload) => { expect(await saved(payload)).toEqual([]); });
  it.fails.each(gaps)('VULN-28 a saved page keeps %s', async (_name, payload) => { expect(await saved(payload)).toEqual([]); });
});

describe('E. The page sanitizer (defense in depth) removes handlers and script URLs', () => {
  const [blocked, gaps] = split(XSS_CORPUS, new Set(['tab inside scheme', 'newline inside scheme', 'iframe srcdoc', 'meta refresh to javascript:', 'svg animate href', 'svg set handler']));
  const sanitized = (payload: string) => {
    const { domTree, doc } = docOf(`<html><body>${payload}</body></html>`);
    sanitizeHtmlTree(doc as never, domTree as never);
    return activeInTree(doc);
  };
  it.each(blocked)('E1 %s', (_name, payload) => { expect(sanitized(payload)).toEqual([]); });
  it.fails.each(gaps)('VULN-29 the sanitizer keeps %s', (_name, payload) => { expect(sanitized(payload)).toEqual([]); });
});

describe('F. Script-inserted markup and attributes (defense in depth)', () => {
  const [blocked, gaps] = split([
    ['setAttribute onclick', `var e = document.createElement('div'); e.setAttribute('onclick', 'alert(1)'); String(e.getAttribute('onclick'))`],
    ['setAttribute ONCLICK', `var e = document.createElement('div'); e.setAttribute('ONCLICK', 'alert(1)'); String(e.getAttribute('onclick'))`],
    ['setAttribute href javascript:', `var a = document.createElement('a'); a.setAttribute('href', 'javascript:alert(1)'); String(a.getAttribute('href'))`],
    ['setAttribute href with spaces', `var a = document.createElement('a'); a.setAttribute('href', '  javascript:alert(1)'); String(a.getAttribute('href'))`],
    ['setAttribute href with a tab', `var a = document.createElement('a'); a.setAttribute('href', 'java\\tscript:alert(1)'); String(a.getAttribute('href'))`],
    ['href property', `var a = document.createElement('a'); a.href = 'javascript:alert(1)'; String(a.getAttribute('href'))`],
    ['setAttributeNode', `var e = document.createElement('div'); var at = document.createAttribute('onclick'); at.value = 'alert(1)'; e.setAttributeNode(at); String(e.getAttribute('onclick'))`],
    ['setAttributeNS', `var e = document.createElement('div'); e.setAttributeNS(null, 'onclick', 'alert(1)'); String(e.getAttribute('onclick'))`],
    ['innerHTML img onerror', `var d = document.createElement('div'); document.body.appendChild(d); d.innerHTML = '<img src=x onerror=alert(1)>'; String(d.innerHTML)`],
    ['outerHTML', `var d = document.createElement('div'); document.body.appendChild(d); var s = document.createElement('span'); d.appendChild(s); s.outerHTML = '<img src=x onerror=alert(1)>'; String(d.innerHTML)`],
    ['insertAdjacentHTML', `var d = document.createElement('div'); document.body.appendChild(d); d.insertAdjacentHTML('beforeend', '<svg onload=alert(1)></svg>'); String(d.innerHTML)`],
    ['iframe srcdoc attribute', `var f = document.createElement('iframe'); f.setAttribute('srcdoc', '<script>alert(1)</script>'); String(f.getAttribute('srcdoc'))`],
    ['form action', `var f = document.createElement('form'); f.setAttribute('action', 'javascript:alert(1)'); String(f.getAttribute('action'))`],
  ] as [string, string][], new Set(['setAttribute href with a tab', 'href property', 'iframe srcdoc attribute']));
  it.each(blocked)('F1 %s leaves no handler or script URL', (_name, src) => { expect(vmPage().run(src)).not.toMatch(/alert\(1\)/); });
  it.fails.each(gaps)('VULN-30 %s keeps a script URL or script markup', (_name, src) => { expect(vmPage().run(src)).not.toMatch(/alert\(1\)/); });
});

// ── G. Requests a page can forge ─────────────────────────────────────────────

describe('G. Requests a page can forge through fetch() / XHR', () => {
  const firstSent = async (src: string) => {
    const p = vmPage('https://evil.test');
    p.run(src);
    await settle(60);
    return p.sent;
  };

  it.fails('VULN-09 a CR/LF in a fetch header value never reaches the network layer', async () => {
    const sent = await firstSent(`fetch('https://bank.test/x', { headers: { 'X-A': 'a\\r\\nInjected: 1' } }).catch(function () {}); 0`);
    expect(sent.flatMap((s) => s.headers).some(([, v]) => /[\r\n]/.test(v))).toBe(false);
  });

  it.fails('VULN-10 a CR/LF in the fetch method never reaches the network layer', async () => {
    const sent = await firstSent(`fetch('https://bank.test/x', { method: 'GET / HTTP/1.1\\r\\nHost: bank.test\\r\\n\\r\\nPOST /transfer' }).catch(function () {}); 0`);
    expect(sent.some((s) => /[\r\n ]/.test(s.method))).toBe(false);
  });

  it.fails.each(['TRACE', 'CONNECT', 'TRACK', 'trace'])('VULN-11 fetch refuses the forbidden method %s', async (m) => {
    const sent = await firstSent(`fetch('https://bank.test/x', { method: '${m}' }).catch(function () {}); 0`);
    expect(sent).toEqual([]);
  });

  it.fails.each(['file:///etc/passwd', 'nova://settings', 'chrome://settings'])('VULN-12 fetch never reaches %s', async (u) => {
    const sent = await firstSent(`fetch('${u}').catch(function () {}); 0`);
    expect(sent.filter((s) => s.url.startsWith(u.slice(0, 5)))).toEqual([]);
  });

  it.fails.each(['http://127.0.0.1:8080/admin', 'http://192.168.1.1/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://0.0.0.0:631/'])(
    'VULN-13 a public page cannot reach the local network (%s) without asking', async (u) => {
      const sent = await firstSent(`fetch('${u}', { mode: 'no-cors' }).catch(function () {}); 0`);
      expect(sent).toEqual([]);
    });

  it.fails.each(['http://bank.test:25/', 'http://bank.test:22/', 'http://bank.test:6667/', 'http://bank.test:5060/'])(
    'VULN-14 fetch refuses the unsafe port in %s (cross-protocol attacks)', async (u) => {
      const sent = await firstSent(`fetch('${u}', { method: 'POST', mode: 'no-cors', body: 'HELO evil' }).catch(function () {}); 0`);
      expect(sent).toEqual([]);
    });

  const forbiddenHeaderSent = async (name: string, value: string) => {
    const sent = await firstSent(`fetch('https://bank.test/x', { headers: { '${name}': '${value}' } }).catch(function () {}); 0`);
    return sent.some((s) => s.headers.some(([k, v]) => k.toLowerCase() === name.toLowerCase() && v === value));
  };
  const [stripped, forwarded] = split([
    ['Cookie', 'sid=attacker'], ['Cookie2', 'x'], ['Host', 'bank.test'], ['Content-Length', '1'], ['Transfer-Encoding', 'chunked'],
    ['Connection', 'keep-alive, Upgrade'], ['Keep-Alive', '1'], ['Upgrade', 'websocket'], ['TE', 'trailers'], ['Trailer', 'X'],
    ['Via', 'evil'], ['Expect', '100-continue'], ['Date', 'x'], ['Referer', 'https://bank.test/'], ['Sec-Fetch-Site', 'same-origin'],
    ['Proxy-Authorization', 'Basic eDp5'], ['Access-Control-Request-Method', 'DELETE'], ['X-HTTP-Method-Override', 'TRACE'],
  ] as [string, string][], new Set(['Cookie', 'Cookie2', 'Via', 'Expect', 'Date', 'Referer', 'Sec-Fetch-Site', 'Access-Control-Request-Method', 'X-HTTP-Method-Override']));

  it.each(stripped)('G1 the forbidden request header %s is not sent as the page set it', async (name, value) => {
    expect(await forbiddenHeaderSent(name, value)).toBe(false);
  });

  it.fails.each(forwarded)('VULN-31 the forbidden request header %s is not sent as the page set it', async (name, value) => {
    expect(await forbiddenHeaderSent(name, value)).toBe(false);
  });

  it.fails('VULN-31b a page cannot claim another Origin', async () => {
    const sent = await firstSent(`fetch('https://bank.test/x', { headers: { 'Origin': 'https://bank.test' } }).catch(function () {}); 0`);
    expect(sent.length).toBeGreaterThan(0);
    for (const s of sent) for (const [k, v] of s.headers) if (k.toLowerCase() === 'origin') expect(v).toBe('https://evil.test');
  });

  it.fails('VULN-15 XMLHttpRequest refuses TRACE', () => {
    expect(vmPage().run(iife(`var x = new XMLHttpRequest(); try { x.open('TRACE', 'https://bank.test/'); return 'no error'; } catch (e) { return e.name; }`))).toBe('SecurityError');
  });

  it.fails('VULN-15b XMLHttpRequest refuses CR/LF in a header value', () => {
    expect(vmPage().run(iife(`var x = new XMLHttpRequest(); x.open('GET', 'https://bank.test/'); try { x.setRequestHeader('X-A', 'a\\r\\nInjected: 1'); return 'no error'; } catch (e) { return e.name; }`))).toBe('SyntaxError');
  });

  /** The bytes RawSocketHttpClient (the desktop engine's HTTP/1.1 client) would write. */
  async function rawWire(method: string, headers: [string, string][]): Promise<string | null> {
    const client = new RawSocketHttpClient({});
    let wire: string | null = null;
    const c = client as unknown as Record<string, unknown>;
    c.openRawSocket = async () => ({ onEvent: () => () => undefined, destroy: async () => undefined });
    c.writeRequest = async (o: { requestBytes: Uint8Array }) => { wire = new TextDecoder().decode(o.requestBytes); throw new Error('captured'); };
    const req: HttpRequestSpec = { url: 'http://bank.test/x', method: method as never, headers: new Map(headers), timeoutMs: 1000 };
    await client.send(req, new AbortController().signal).catch(() => undefined);
    return wire;
  }

  it.fails('VULN-16 the raw HTTP/1.1 client refuses CR/LF in header values (request smuggling)', async () => {
    const wire = await rawWire('GET', [['x-a', 'a\r\nInjected: 1']]);
    expect(wire === null || !/\r\nInjected: 1\r\n/.test(wire)).toBe(true);
  });

  it.fails('VULN-16b the raw HTTP/1.1 client refuses CR/LF in the method (request smuggling)', async () => {
    const wire = await rawWire('GET /x HTTP/1.1\r\nHost: bank.test\r\n\r\nPOST /admin', []);
    expect(wire === null || (wire.match(/HTTP\/1\.1/g) ?? []).length === 1).toBe(true);
  });
});

// ── H. CORS ──────────────────────────────────────────────────────────────────

describe('H. CORS: reading another origin\'s responses', () => {
  const engine = new CorsEngine();
  const req = (o: Partial<CorsRequest> = {}): CorsRequest => ({
    url: 'https://bank.test/api', origin: 'https://evil.test', method: 'GET', headers: new Map(), mode: CorsMode.Cors, credentials: CorsCredentials.Omit, ...o,
  });
  const res = (h: Record<string, string>): HttpResponseSpec => ({
    url: 'https://bank.test/api', statusCode: 200, statusText: 'OK', headers: new Map(Object.entries(h)), body: '{"balance":1}', bodyBinary: null, redirected: false, redirectChain: [],
  } as HttpResponseSpec);
  const verdict = (rq: CorsRequest, rs: HttpResponseSpec) => { try { return engine.checkResponse(rq, rs).decision; } catch { return 'denied'; } };

  it.each([
    ['no ACAO header', {}],
    ['ACAO of another origin', { 'access-control-allow-origin': 'https://bank.test' }],
    ['ACAO that only starts with the origin', { 'access-control-allow-origin': 'https://evil.test.bank.test' }],
    ['ACAO that only ends with the origin', { 'access-control-allow-origin': 'https://notevil.test' }],
    ['ACAO with a path', { 'access-control-allow-origin': 'https://evil.test/' }],
    ['ACAO null for a real origin', { 'access-control-allow-origin': 'null' }],
    ['ACAO with two origins', { 'access-control-allow-origin': 'https://evil.test, https://bank.test' }],
    ['ACAO over http', { 'access-control-allow-origin': 'http://evil.test' }],
  ])('H1 denies the read with %s', (_n, h) => {
    expect(verdict(req(), res(h))).not.toBe('allowed');
  });

  it('H2 credentials with ACAO * are denied', () => {
    expect(verdict(req({ credentials: CorsCredentials.Include }), res({ 'access-control-allow-origin': '*', 'access-control-allow-credentials': 'true' }))).not.toBe('allowed');
  });

  const credentialedRead = (acac: string) =>
    verdict(req({ credentials: CorsCredentials.Include }), res({ 'access-control-allow-origin': 'https://evil.test', 'access-control-allow-credentials': acac }));

  it.each(['yes', '1', ''])('H3 credentials need Access-Control-Allow-Credentials exactly "true" (%j)', (acac) => {
    expect(credentialedRead(acac)).not.toBe('allowed');
  });

  it.fails('VULN-32 credentials need Access-Control-Allow-Credentials exactly "true", not "TRUE"', () => {
    expect(credentialedRead('TRUE')).not.toBe('allowed');
  });

  it.each(['PUT', 'DELETE', 'PATCH', 'put'])('H4 %s needs a preflight', (m) => {
    expect(engine.checkRequest(req({ method: m })).requiresPreflight).toBe(true);
  });

  const preflighted = (k: string, v: string) => engine.checkRequest(req({ method: 'POST', headers: new Map([[k, v]]) })).requiresPreflight;

  it.each([['x-custom', '1'], ['content-type', 'application/json'], ['content-type', 'text/plain, application/json']])(
    'H5 the header %s: %s needs a preflight', (k, v) => { expect(preflighted(k, v)).toBe(true); });

  it.fails('VULN-33 a Content-Type with a CORS-unsafe byte (") needs a preflight', () => {
    expect(preflighted('content-type', 'text/plain; x=";application/json')).toBe(true);
  });

  it('H6 mode same-origin refuses a cross-origin request', () => {
    let decision: string;
    try { decision = engine.checkRequest(req({ mode: CorsMode.SameOrigin })).decision; } catch { decision = CorsRequestDecision.Blocked; }
    expect(decision).toBe(CorsRequestDecision.Blocked);
  });

  it('H7 a no-cors response stays opaque', () => {
    expect(verdict(req({ mode: CorsMode.NoCors }), res({}))).not.toBe('allowed');
  });

  it.fails('VULN-34 Set-Cookie is never exposed to a cross-origin reader', () => {
    const r = engine.checkResponse(req(), res({ 'access-control-allow-origin': 'https://evil.test', 'access-control-expose-headers': 'Set-Cookie, Set-Cookie2, *', 'set-cookie': 'sid=1' }));
    expect([...r.exposedHeaders].map((h) => h.toLowerCase())).not.toContain('set-cookie');
  });

  it('H8 a page cannot read Set-Cookie (HttpOnly) from its own fetch() response', async () => {
    const { domTree, doc } = docOf();
    const loop = new EventLoop();
    const platformFetch = async () => new Response('ok', { status: 200, headers: { 'content-type': 'text/plain', 'set-cookie': 'sid=secret; HttpOnly' } });
    const env = createGlobalEnv(doc as never, domTree as never, loop, undefined, platformFetch as never, undefined, undefined, 'https://bank.test');
    runJS(`fetch('https://bank.test/login').then(function (r) { window.__sc = String(r.headers.get('set-cookie')); }); 0`, { document: doc, domTree, globalEnv: env, eventLoop: loop, pageOrigin: 'https://bank.test', platformFetch } as never);
    for (let i = 0; i < 8; i++) { await settle(5); loop.drainMicrotasks(); loop.runOnce(); }
    const seen = runJS('String(window.__sc)', { document: doc, domTree, globalEnv: env, eventLoop: loop } as never).value;
    expect(seen).not.toBe('undefined'); // the callback ran
    expect(String(seen)).not.toContain('sid=secret');
  });
});

// ── I. Cookies ───────────────────────────────────────────────────────────────

describe('I. Cookies: tossing, theft and fixation', () => {
  it.fails.each([
    ['https://evil.com/', 'com', 'https://bank.com/'],
    ['https://evil.com/', '.com', 'https://bank.com/'],
    ['https://evil.co.uk/', 'co.uk', 'https://bank.co.uk/'],
    ['https://evil.github.io/', 'github.io', 'https://victim.github.io/'],
    ['https://evil.test/', 'test', 'https://bank.test/'],
  ])('VULN-35 %s cannot set a cookie for the public suffix %s (cookie tossing)', (from, domain, victim) => {
    const jar = new CookieJar();
    jar.setFromResponse(from, [`sid=attacker; Domain=${domain}; Path=/`]);
    expect(jar.getCookieHeader(victim)).toBe('');
  });

  it('I2 a site cannot set a cookie for an unrelated or sibling domain', () => {
    const jar = new CookieJar();
    jar.setFromResponse('https://evil.test/', ['a=1; Domain=bank.test; Path=/']);
    jar.setFromResponse('https://a.shop.test/', ['b=1; Domain=b.shop.test; Path=/']);
    expect(jar.getCookieHeader('https://bank.test/')).toBe('');
    expect(jar.getCookieHeader('https://b.shop.test/')).toBe('');
  });

  it('I3 Secure cookies are never sent over http', () => {
    const jar = new CookieJar();
    jar.setFromResponse('https://bank.test/', ['sid=1; Secure; Path=/']);
    expect(jar.getCookieHeader('http://bank.test/')).toBe('');
  });

  it.fails('VULN-36 an http page cannot set a Secure cookie', () => {
    const jar = new CookieJar();
    jar.setFromResponse('http://bank.test/', ['sid=attacker; Secure; Path=/']);
    expect(jar.getCookieHeader('https://bank.test/')).toBe('');
  });

  it.fails('VULN-36b an http page cannot overwrite a Secure cookie (session fixation over the network)', () => {
    const jar = new CookieJar();
    jar.setFromResponse('https://bank.test/', ['sid=good; Secure; Path=/']);
    jar.setFromResponse('http://bank.test/', ['sid=attacker; Path=/']);
    expect(jar.getCookieHeader('https://bank.test/')).toBe('sid=good');
  });

  it.fails.each([
    ['__Host- with Domain', '__Host-sid=x; Secure; Path=/; Domain=bank.test'],
    ['__Host- without Secure', '__Host-sid=x; Path=/'],
    ['__Host- with a narrower Path', '__Host-sid=x; Secure; Path=/app'],
    ['__Secure- without Secure', '__Secure-sid=x; Path=/'],
  ])('VULN-37 the cookie prefix rule holds: %s is refused', (_n, cookie) => {
    const jar = new CookieJar();
    jar.setFromResponse('https://bank.test/app/', [cookie]);
    expect(jar.getCookieHeader('https://bank.test/app/')).toBe('');
  });

  it('I7 HttpOnly cookies are invisible to and unwritable by script', () => {
    const jar = new CookieJar();
    jar.setFromResponse('https://bank.test/', ['sid=secret; HttpOnly; Path=/']);
    expect(jar.getScriptCookieString('https://bank.test/')).toBe('');
    jar.setFromScript('https://bank.test/', 'sid=attacker; Path=/');
    expect(jar.getCookieHeader('https://bank.test/')).toBe('sid=secret');
  });

  it.fails('VULN-38 control characters cannot split a cookie into a second header', () => {
    const jar = new CookieJar();
    jar.setFromScript('https://bank.test/', 'a=b\r\nSet-Cookie: admin=1');
    jar.setFromResponse('https://bank.test/', ['c=d\u0000e; Path=/']);
    const header = jar.getCookieHeader('https://bank.test/');
    expect(header).not.toMatch(/[\r\n]|admin=1/);
    expect(header.includes('\u0000')).toBe(false);
  });

  it('I9 an oversized cookie is refused', () => {
    const jar = new CookieJar();
    try { jar.setFromResponse('https://bank.test/', ['big=' + 'x'.repeat(5000)]); } catch { /* refusing by throwing is fine */ }
    expect(jar.getCookieHeader('https://bank.test/')).toBe('');
  });

  it('I10 Path=/admin is not sent to /administrator', () => {
    const jar = new CookieJar();
    jar.setFromResponse('https://bank.test/admin/', ['a=1; Path=/admin']);
    expect(jar.getCookieHeader('https://bank.test/administrator')).toBe('');
  });

  it.fails('VULN-17 a SameSite=Strict cookie is not attached to a cross-site request (CSRF)', async () => {
    const svc = new CookieService();
    svc.jar.setFromResponse('https://bank.test/', ['sid=1; SameSite=Strict; Secure; Path=/']);
    let cookie: string | undefined;
    const inner = { send: async (r: HttpRequestSpec) => { cookie = r.headers.get('cookie'); return { url: r.url, statusCode: 200, statusText: 'OK', headers: new Map(), body: '', bodyBinary: null, redirected: false, redirectChain: [] }; } };
    const client = new CookieAwareHttpClient(inner as never, svc);
    await client.send({ url: 'https://bank.test/transfer', method: 'POST', headers: new Map([['origin', 'https://evil.test'], ['sec-fetch-site', 'cross-site']]), body: 'to=evil', timeoutMs: 1000 }, new AbortController().signal);
    expect(cookie ?? '').not.toContain('sid=1');
  });

  it.fails('VULN-18 SameSite=None without Secure is refused', () => {
    const jar = new CookieJar();
    jar.setFromResponse('https://bank.test/', ['sid=1; SameSite=None; Path=/']);
    expect(jar.getCookieHeader('https://bank.test/')).toBe('');
  });

  it('I12 localStorage and sessionStorage of one site are invisible to another', () => {
    const evil = vmPage('https://evil.test');
    evil.run(`localStorage.setItem('k', 'from-evil'); sessionStorage.setItem('s', 'from-evil'); 0`);
    const bank = vmPage('https://bank.test');
    expect(bank.run(`String(localStorage.getItem('k')) + ',' + String(sessionStorage.getItem('s'))`)).toBe('null,null');
    expect(evil.run(`localStorage.getItem('k')`)).toBe('from-evil');
  });

  it('I11 document.cookie on one site never shows another site\'s cookies', () => {
    const svc = new CookieService();
    svc.jar.setFromResponse('https://bank.test/', ['theme=dark; Path=/']);
    setScriptCookieProvider(svc);
    try {
      expect(vmPage('https://evil.test').run('document.cookie')).toBe('');
    } finally {
      setScriptCookieProvider(null);
    }
  });
});

// ── J. Transport, mixed content, private network, framing, integrity ────────

describe('J. TLS, HTTPS upgrade, mixed content, local network, framing, SRI', () => {
  const now = Date.now();
  const cert = (o: Record<string, unknown> = {}) => ({
    subject: 'CN=bank.test', issuer: 'CN=Trusted Root CA', serialNumber: '01', validFrom: new Date(now - 864e5), validTo: new Date(now + 30 * 864e5),
    fingerprint: 'AA:BB', keySize: 2048, algorithm: 'sha256WithRSAEncryption', subjectAltNames: ['bank.test'], ...o,
  });

  it('J0 a good certificate passes (sanity check for the attacks below)', () => {
    expect(new CertificateValidator().validate(cert() as never).isSecure).toBe(true);
  });

  const trusted = (o: Record<string, unknown>) => new CertificateValidator().validate(cert(o) as never).isSecure;

  it.each([
    ['expired', { validTo: new Date(now - 864e5) }],
    ['not yet valid', { validFrom: new Date(now + 864e5) }],
    ['self-signed', { issuer: 'CN=bank.test' }],
  ])('J1 a certificate that is %s is not trusted', (_n, o) => { expect(trusted(o)).toBe(false); });

  it.fails.each([
    ['a 512-bit key', { keySize: 512 }],
    ['an MD5 signature', { algorithm: 'md5WithRSAEncryption' }],
    ['a SHA-1 signature', { algorithm: 'sha1WithRSAEncryption' }],
  ])('VULN-39 a certificate with %s is not trusted', (_n, o) => { expect(trusted(o)).toBe(false); });

  const upgrade = (u: string) => {
    const layer = new SecurityLayer();
    try { return layer.checkNavigation(u); } finally { layer.dispose(); }
  };

  it('J2 http:// is upgraded to https before it is fetched', () => {
    const check = upgrade('http://bank.test/');
    expect(check.decision).toBe('upgrade');
    expect(check.upgradeUrl).toMatch(/^https:\/\//);
  });

  it.fails.each(['HTTP://BANK.TEST/', 'Http://bank.test/login'])('VULN-40 %s (upper-case scheme) is upgraded to https too', (u) => {
    expect(upgrade(u).decision).toBe('upgrade');
  });

  it.each([['http://cdn.test/app.js', 'script'], ['HTTP://cdn.test/app.js', 'script'], ['http://cdn.test/a.css', 'stylesheet'], ['ws://cdn.test/socket', 'websocket']])(
    'J3 an https page does not load %s (%s) over plain text', (u, type) => {
      expect(new MixedContentService().checkAndBlock('https://bank.test/', u, type as never)).not.toBe('allowed');
    });

  it.each([
    ['::ffff:127.0.0.1'], ['::ffff:7f00:1'], ['0.0.0.0'], ['169.254.169.254'], ['100.64.0.1'], ['fd00::1'], ['fe80::1'], ['::1'], ['10.0.0.1'], ['172.31.255.255'],
  ])('J4 the address %s is not treated as public (DNS rebinding / local network)', (ip) => {
    expect(new DnsRebindingProtectionService().classifyIp(ip)).not.toBe('public');
  });

  it.each([['127.0.0.1'], ['::ffff:127.0.0.1'], ['0.0.0.0'], ['192.168.1.1']])('J5 a public name that resolves to %s is blocked (DNS rebinding)', (ip) => {
    expect(new DnsRebindingProtectionService().checkResolvedHost('evil.test', ip)).toBe('blocked');
  });

  it('J6 a public page cannot reach a private address without a grant (PNA)', () => {
    const pna = new PrivateNetworkAccessService();
    expect(pna.checkRequest('93.184.216.34', '192.168.1.1', true)).not.toBe('allowed');
    expect(pna.checkRequest('93.184.216.34', '127.0.0.1', false)).not.toBe('allowed');
  });

  it('J7 the referrer sends no path to http and only the origin cross-origin', () => {
    const r = new ReferrerPolicyService();
    expect(r.computeReferrer('strict-origin-when-cross-origin', 'https://bank.test/account?token=1', 'http://tracker.test/')).toBeNull();
    expect(r.computeReferrer('no-referrer-when-downgrade', 'https://bank.test/account?token=1', 'http://tracker.test/')).toBeNull();
    expect(r.computeReferrer('strict-origin-when-cross-origin', 'https://bank.test/account?token=1', 'https://tracker.test/')).toMatch(/^https:\/\/bank\.test\/?$/);
  });

  it.fails('VULN-41 the referrer never carries user:password@ or the #fragment', () => {
    const sent = new ReferrerPolicyService().computeReferrer('unsafe-url', 'https://user:pw@bank.test/account#access_token=secret', 'https://tracker.test/') ?? '';
    expect(sent).not.toMatch(/user|pw@|#access_token/);
  });

  it.each([
    ['DENY', null], ['deny', null], ['SAMEORIGIN', null], ['DENY, SAMEORIGIN', null], [null, "frame-ancestors 'none'"], [null, "frame-ancestors 'self'"],
    [null, 'frame-ancestors https://*.bank.test'],
  ])('J8 X-Frame-Options %j / CSP %j stops evil.test framing the page (clickjacking)', (xfo, fa) => {
    expect(new ClickjackingProtectionService().evaluateResponse('https://bank.test/transfer', xfo, fa, 'https://evil.test')).toBe('blocked');
  });

  it('J9 a tampered script fails Subresource Integrity', () => {
    const sri = new SubresourceIntegrityService();
    const good = 'alert("legit")';
    const evil = 'alert("evil")';
    expect(sri.verify(`sha256-${sri.computeDigest('sha256', good)}`, evil).matched).toBe(false);
    expect(sri.verify(`sha384-${sri.computeDigest('sha384', good)} sha512-${sri.computeDigest('sha512', good)}`, evil).matched).toBe(false);
    expect(sri.verify('sha256-AAAA', evil).matched).toBe(false);
  });

  it('J10 without Node crypto (the Android WebView), SRI digests are real SHA-256/384/512', () => {
    // Was: SHA-512 skipped every block after the first (inputs >= 112 bytes) and SHA-384 was SHA-512 cut short,
    // so `integrity="sha384-…"` scripts never ran on Android and HS512 tokens were wrong there.
    const host = globalThis as Record<string, unknown>;
    const realNova = host.nova;
    host.nova = { require: () => null };
    try {
      const sri = new SubresourceIntegrityService();
      for (const n of [0, 1, 55, 56, 64, 111, 112, 127, 128, 129, 300]) {
        const text = 'x'.repeat(n);
        for (const alg of ['sha256', 'sha384', 'sha512'] as const) {
          expect(sri.computeDigest(alg, text), `${alg} of ${n} bytes`).toBe(createHash(alg).update(text).digest('base64'));
        }
      }
    } finally {
      host.nova = realNova;
    }
  });

  it.fails('VULN-19 performance.now() is coarse enough to blunt timing attacks (>= 5 µs)', () => {
    const t = vmPage().run(`var a = []; for (var i = 0; i < 20; i++) a.push(performance.now()); a.join(',')`).split(',').map(Number);
    expect(t.every((x) => Math.abs(x * 200 - Math.round(x * 200)) < 1e-6)).toBe(true);
  });
});

// ── K. CSP: running strings as code ──────────────────────────────────────────

describe('K. Content-Security-Policy without unsafe-eval', () => {
  const cspPage = () => {
    const store = new CspPolicyStore();
    store.storeFromHeaders('https://bank.test', ["script-src 'self'"]);
    return vmPage('https://bank.test', { scriptEnforcer: new CspScriptEnforcer(store) });
  };

  it.each([
    ['eval', `eval('1 + 1')`],
    ['window.eval', `window.eval('1 + 1')`],
    ['indirect eval', `(0, eval)('1 + 1')`],
    ['computed eval', `globalThis['ev' + 'al']('1 + 1')`],
  ])('K1 %s is blocked', (_n, src) => {
    expect(cspPage().run(iife(`try { ${src}; return 'ran'; } catch (e) { return 'blocked'; }`))).toBe('blocked');
  });

  it.fails.each([
    ['Function', `Function('return 1')()`],
    ['new Function', `new Function('return 1')()`],
    ['AsyncFunction constructor', `Object.getPrototypeOf(async function () {}).constructor('return 1')`],
    ['GeneratorFunction constructor', `Object.getPrototypeOf(function* () {}).constructor('return 1')`],
  ])('VULN-20 %s is blocked like eval', (_n, src) => {
    expect(cspPage().run(iife(`try { ${src}; return 'ran'; } catch (e) { return 'blocked'; }`))).toBe('blocked');
  });

  it('K2 setTimeout / setInterval with a string are blocked', () => {
    const p = cspPage();
    expect(p.run(iife(`try { setTimeout('window.__ran = 1', 0); return 'queued'; } catch (e) { return 'blocked'; }`))).toBe('blocked');
    expect(p.run(iife(`try { setInterval('window.__ran = 1', 10); return 'queued'; } catch (e) { return 'blocked'; }`))).toBe('blocked');
  });
});

// ── L. Sign-in tokens ────────────────────────────────────────────────────────

describe('L. JWT / OpenID Connect id_token checks', () => {
  const jwt = new JwtManager();
  const b64u = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;

  it('VULN-21 (fixed) an unsigned alg "none" token is rejected', () => {
    expect(jwt.verify(`${b64u({ alg: 'none', typ: 'JWT' })}.${b64u({ sub: 'admin', exp })}.`, 'server-secret').valid).toBe(false);
  });

  it('VULN-21b (fixed) an RS256 token with a made-up signature is rejected', () => {
    expect(jwt.verify(`${b64u({ alg: 'RS256', typ: 'JWT' })}.${b64u({ sub: 'admin', exp })}.Zm9yZ2Vk`, 'server-secret').valid).toBe(false);
  });

  it('VULN-22 (fixed) a token without iss fails an issuer check', () => {
    expect(jwt.verify(jwt.sign({ sub: 'x' }, 'server-secret'), 'server-secret', { issuer: 'https://accounts.bank.test' }).valid).toBe(false);
  });

  it('VULN-22b (fixed) a token without aud fails an audience check', () => {
    expect(jwt.verify(jwt.sign({ sub: 'x' }, 'server-secret'), 'server-secret', { audience: 'nova-browser' }).valid).toBe(false);
  });

  it('L3 HS256 / HS512 signatures are real HMACs (they match node:crypto, short and long secrets)', () => {
    for (const secret of ['server-secret', 'k'.repeat(200)]) {
      for (const [alg, hash] of [['HS256', 'sha256'], ['HS512', 'sha512']] as const) {
        const [h, p, s] = jwt.sign({ sub: 'x' }, secret, alg).split('.');
        expect(s).toBe(createHmac(hash, secret).update(`${h}.${p}`).digest('base64url'));
        expect(jwt.verify(`${h}.${p}.${s}`, secret).valid).toBe(true);
      }
    }
  });

  it('L4 signing with an algorithm it cannot check is refused', () => {
    expect(() => jwt.sign({ sub: 'x' }, 'server-secret', 'RS256')).toThrow(/Unsupported JWT algorithm/);
  });

  it('L1 a token signed with another secret is rejected', () => {
    expect(jwt.verify(jwt.sign({ sub: 'x' }, 'attacker-secret'), 'server-secret').valid).toBe(false);
  });

  // Was: the HS256/HS512 "HMAC" XORed the key with the first 32/64 bytes of header.payload, which the header alone
  // fills, so the payload was never signed and one token revealed the key's first bytes.
  it('VULN-42 (fixed) a token whose claims were edited after signing is rejected', () => {
    const [h, , s] = jwt.sign({ sub: 'user' }, 'server-secret').split('.');
    expect(jwt.verify(`${h}.${b64u({ sub: 'admin', role: 'owner', exp })}.${s}`, 'server-secret').valid).toBe(false);
  });

  it('L2 an expired token is rejected', () => {
    expect(jwt.verify(`${b64u({ alg: 'HS256', typ: 'JWT' })}.${b64u({ sub: 'x', exp: 1 })}.x`, 'server-secret').valid).toBe(false);
  });
});

// ── M. App configuration (static checks) ─────────────────────────────────────

describe('M. Desktop (Electron) and Android app settings', () => {
  const preloadAllowlist = () => {
    const pre = read('electron/preload.cjs');
    const start = pre.indexOf('ALLOWED_MODULES');
    return pre.slice(start, pre.indexOf('])', start));
  };

  it('M1 desktop: contextIsolation on, nodeIntegration off', () => {
    const main = read('electron/main.cjs');
    expect(main).toMatch(/contextIsolation:\s*true/);
    expect(main).not.toMatch(/nodeIntegration:\s*true/);
  });

  it.fails('VULN-23 desktop: the window keeps the same-origin policy (webSecurity is not false)', () => {
    expect(read('electron/main.cjs')).not.toMatch(/webSecurity:\s*false/);
  });

  it.fails('VULN-24 desktop: TLS certificates are checked on the socket path (no rejectUnauthorized: false)', () => {
    expect(read('electron/socket-owner.cjs')).not.toMatch(/rejectUnauthorized:\s*false/);
  });

  it('M2 desktop: the preload require() allowlist has no code-execution modules', () => {
    const allow = preloadAllowlist();
    for (const m of ['child_process', 'vm', 'worker_threads', 'module', 'inspector', 'cluster', 'process', 'v8']) expect(allow).not.toContain(`'${m}'`);
  });

  it.fails('VULN-25 desktop: the app window cannot read or write files (fs not exposed to it)', () => {
    expect(preloadAllowlist()).not.toContain("'fs'");
  });

  it.fails('VULN-26 Android: app data (cookie jar, saved pages, history) is not copied into backups', () => {
    expect(read('android/app/src/main/AndroidManifest.xml')).not.toMatch(/android:allowBackup="true"/);
  });

  it('M3 Android: the FileProvider is private and serves only the Downloads folder', () => {
    const manifest = read('android/app/src/main/AndroidManifest.xml');
    expect(manifest).toMatch(/FileProvider"[\s\S]*?android:exported="false"/);
    expect(read('android/app/src/main/res/xml/file_paths.xml')).not.toMatch(/<(root-path|files-path|external-path)\b/);
  });

  it('M4 Android: the engine and compatibility WebViews cannot read local files; real websites get no bridges', () => {
    const engine = read('android/app/src/main/java/com/nova/browser/ui/components/EngineWebView.kt');
    const compat = read('android/app/src/main/java/com/nova/browser/ui/components/CompatWebView.kt');
    for (const src of [engine, compat]) {
      expect(src).toMatch(/allowFileAccess = false/);
      expect(src).not.toMatch(/allowUniversalAccessFromFileURLs\s*=\s*true|allowFileAccessFromFileURLs\s*=\s*true/);
    }
    expect(compat).not.toMatch(/addJavascriptInterface/);
  });

  it('M5 Android: links from other apps open only if they are http(s)', () => {
    expect(read('android/app/src/main/java/com/nova/browser/MainActivity.kt')).toMatch(/isWebLink/);
  });
});
