/**
 * Class expressions (`(g.TextEncoder = class { … })`) and `document.currentScript`, both met on
 * DuckDuckGo's phone page. See doc/2026-11-21-nova-android-class-expressions-document-write.md.
 */
import { describe, expect, it, vi } from 'vitest';
import { runJS } from '../src/browser/js/index';
import { toString } from '../src/browser/js/values';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';

const run = (src: string) => {
  const domTree = new DomTree();
  const doc = domTree.buildFromHtml((new HtmlParser().parse('<html><body></body></html>') as unknown as { document: never }).document);
  const r = runJS(src, { document: doc, domTree } as never);
  if (r.error) throw new Error('script error: ' + r.error.message);
  return toString(r.value as never);
};

describe('class expressions', () => {
  it('assigned inside parentheses (DuckDuckGo: `(g.TextEncoder = class { … })`)', () => {
    expect(run('var g = {}; typeof g.T > "u" && (g.T = class { constructor() { this.x = 2; } }); new g.T().x')).toBe('2');
  });
  it('in a conditional, an array and an argument', () => {
    expect(run('var K = true ? class { m() { return "a"; } } : class { m() { return "b"; } }; new K().m()')).toBe('a');
    expect(run('new [class { m() { return 6; } }][0]().m()')).toBe('6');
    expect(run('function make(C) { return new C().v; } make(class { constructor() { this.v = 7; } })')).toBe('7');
  });
  it('a named class expression sees its own name; the enclosing scope does not', () => {
    expect(run('var B = class Named { who() { return typeof Named; } }; new B().who() + ":" + typeof Named')).toBe('function:undefined');
  });
  it('extends and static members', () => {
    expect(run('class A { hi() { return "hi"; } } var E = class extends A { static s = 5; }; new E().hi() + E.s')).toBe('hi5');
  });
});

async function render(html: string) {
  const domTree = new DomTree();
  const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: new LayoutEngine(), paintEngine: new PaintEngine(), svgDecode: async () => null,
    resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''), loadImage: vi.fn() },
    prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
  r.setViewport(412, 800, 1);
  await r.render({ url: 'https://t.test/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0, body: html } as never, new AbortController().signal);
  await new Promise((res) => setTimeout(res, 50));
  const root = domTree.getElementsByTagName('html')[0];
  r.dispose();
  return { domTree, attr: (name: string) => root?.attributes.get(name) };
}

describe('document.currentScript', () => {
  it('is the running <script> (parsed and inserted), and null afterwards', async () => {
    const { attr } = await render(`<html><body>
      <script id="s1">window.seen = [document.currentScript && document.currentScript.id];</script>
      <script id="s2">var s = document.createElement('script'); s.id = 'ins'; s.text = 'document.documentElement.setAttribute("data-ins", document.currentScript && document.currentScript.id)'; document.body.appendChild(s);
        seen.push(document.currentScript && document.currentScript.id);</script>
      <script>document.documentElement.setAttribute('data-log', seen.join(','));
        setTimeout(function () { document.documentElement.setAttribute('data-after', String(document.currentScript)); }, 0);</script>
    </body></html>`);
    expect(attr('data-log')).toBe('s1,s2');
    expect(attr('data-ins')).toBe('ins'); // script.text filled the inserted script
    expect(attr('data-after')).toBe('null');
  });
});

describe('document.write while the page loads', () => {
  it('writes after the running script, keeps the DOM, and runs no script twice', async () => {
    const { domTree, attr } = await render(`<html><body>
      <script>window.runs = (window.runs || 0) + 1; document.documentElement.classList.add('kept');</script>
      <script id="w">document.write('<p id="w1">1</p>'); document.write('<p id="w2">2</p><script>document.documentElement.setAttribute("data-written", "ran")<\\/script>');</script>
      <p id="after">3</p>
      <script>setTimeout(function () { document.documentElement.setAttribute('data-runs', String(window.runs)); }, 0);</script>
    </body></html>`);
    const ids = domTree.getElementsByTagName('body')[0].children.filter((c) => c.nodeType === 'element').map((c) => (c as unknown as { attributes: Map<string, string> }).attributes.get('id') ?? '');
    expect(ids.filter((id) => /^(w|w1|w2|after)$/.test(id))).toEqual(['w', 'w1', 'w2', 'after']);
    expect(attr('class')).toContain('kept');
    expect(attr('data-written')).toBe('ran');
    expect(attr('data-runs')).toBe('1');
  });
});

describe('DOM interfaces polyfills patch', () => {
  it('CharacterData, DocumentType, DocumentFragment and Comment exist, in the right chain', () => {
    expect(run('[typeof CharacterData.prototype, typeof DocumentType.prototype, typeof DocumentFragment.prototype, typeof Comment.prototype].join()')).toBe('object,object,object,object');
    expect(run('[document.createTextNode("x") instanceof CharacterData, document.createDocumentFragment() instanceof DocumentFragment, document.createDocumentFragment() instanceof HTMLElement].join()')).toBe('true,true,false');
  });
});

describe('innerHTML of <script> and <style> is their text, unescaped (Bing reads its deferred code this way)', () => {
  it('script and style keep && and <; other elements escape them', () => {
    expect(run('var s = document.createElement("script"); s.textContent = "a && b < c"; var st = document.createElement("style"); st.textContent = "p > a {}"; var d = document.createElement("div"); d.textContent = "a && b"; [s.innerHTML, st.innerHTML, d.innerHTML].join("|")'))
      .toBe('a && b < c|p > a {}|a &amp;&amp; b');
  });
});
