/**
 * @file src/browser/engine/page-renderer.ts
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * RESPONSIBILITY
 * ─────────────────────────────────────────────────────────────────────────────
 * Standalone implementation of IPageRenderer that handles the full rendering
 * pipeline from parsed HTML to painted output. Handles:
 *   • HTML parsing → DOM tree construction
 *   • CSS extraction → computed style application
 *   • Script execution (blocking/defer/async)
 *   • Layout computation
 *   • Lazy loading setup
 *   • Paint rendering
 *   • Abort signal propagation through the pipeline
 *
 * Does NOT:
 *   • Fetch pages from URLs (PageLoader's job)
 *   • Manage caching (ResourceLoader's job)
 *   • Handle networking (ResourcePrioritizer's job)
 *
 * OOP PRINCIPLES
 * ─────────────────────
 *  Single-Resp.     Only renders content into the visible view.
 *  Encapsulation    All helper methods are private; callers use render().
 *  Dependency-Inv.  Depends on interfaces, not concrete implementations.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import type { IDisposable } from '../../app/dependency-container';
import type { IResourceLoader } from '../networking/resource-loader';
import type { IDomTree, DomNode, DomElement, DomDocument, DomTextNode, UsedStyle, StyleScope } from '../rendering/dom-tree';
import { isInheritedProperty } from '../rendering/css5/property-definitions';
import type { ICssParser, CssRule } from '../rendering/css-parser';
import type { ILayoutEngine } from '../rendering/layout-engine';
import type { IPaintEngine } from '../rendering/paint-engine';
import type { INavigationController } from '../navigation/navigation-controller';
import type { StyleableElement } from '../rendering/css5/cascade';
import type {
  CssStylesheet as Css5Stylesheet,
  CssRule as Css5Rule,
  CssStyleRule,
  CssMediaQuery,
} from '../rendering/css5/types';
import type { IPageRenderer, PageLoadResult } from './browser-engine';
import { CssTransitionEngine } from '../rendering/css-transitions';
import { HtmlParser } from '../rendering/html-parser';
import { CssParser } from '../rendering/css-parser';
import { LazyLoader } from '../rendering/lazy-loader';
import { DomTree } from '../rendering/dom-tree';
import { LayoutEngine } from '../rendering/layout-engine';
import { PaintEngine } from '../rendering/paint-engine';
import { hasCanvas } from '../rendering/text-raster';
import { ResourcePrioritizer } from '../networking/resource-prioritizer';
import { computeComputedStyles, computePseudoElementStyles, collectKeyframes, evaluatePrefersReducedMotion, setQuirksMode } from '../rendering/css5/cascade';
import { makePseudoElement, applyCounterProperties, insideMarker, type Counters } from '../rendering/generated-content';
import { buildUsedStyle } from '../rendering/css5/used-style';
import { runJS, createGlobalEnv } from '../js/index';
import { getPreferredColorScheme } from '../rendering/color-scheme';
import { EventLoop as JsEventLoop } from '../js/event-loop';
import { HtmlSanitizer } from '../security/html-sanitizer';
import type { CspScriptEnforcer } from '../security/csp-script-enforcer';
import type { CspPolicyStore } from '../security/csp-policy-store';
import type { ICorsEngine } from '../security/cors';
import { parseOrigin, OPAQUE_ORIGIN } from '../security/origin-service';
import type { SecurityLayer } from '../media/security-layer';
import { ReflowRepaintController } from '../rendering/reflow-repaint-controller';
import { renderInlineSvgs, invalidateInlineSvgAt, type SvgDecode } from '../rendering/inline-svg';
import { ImageDecoder } from '../image/decoder';
import { loadCssImages, decodeDataUrl, type CssImage, type CssImageFetch } from '../rendering/css-images';
import type { LayerCompositor } from '../rendering/compositing/layer-compositor';
import { CssAnimationAnimator } from '../rendering/css-animations';
import { setAnimationRuntime, dispatchAnimationEventToElement, dispatchDomEvent, setCurrentScript } from '../js/dom-bindings';
import { ModuleLoader } from '../js/modules';

/**
 * " (at <script>:line:column)" for a script error that has a position (runJS sets it), else " (in <script>)": a parse
 * error carries its position in the message only, and CNN's "Expected RParen … at line 290:2463" named no script at all.
 */
const errorAt = (e: { line?: number; column?: number }, url?: string): string =>
  e.line != null ? ` (at ${url ?? 'inline'}:${e.line}:${e.column ?? 0})` : ` (in ${url ?? 'an inline script'})`;
/** What an element needs to match a compound selector, as far as attribute invalidation checks (pseudo-classes ignored). */
interface CompoundNeeds {
  tag: string | null;
  id: string | null;
  classes: string[];
  attributes: string[];
  /** Its own attribute tests (`[class*="ad-" i]`), checked against an attribute's old and new values. */
  tests: { attr: string; op: string; value: string; ci: boolean }[];
}

/** A CSS identifier with its escapes decoded: `\31 0` → `10`, `\:` → `:`. */
function cssUnescape(s: string): string {
  return s.replace(/\\([0-9a-fA-F]{1,6})[ \t\n]?|\\(.)/g, (_, hex: string | undefined, ch: string | undefined) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : ch!));
}
/** One escaped-or-plain identifier character run, for the class and id patterns below. */
const IDENT = String.raw`(?:[\w-]|\\[0-9a-fA-F]{1,6}[ \t\n]?|\\[^0-9a-fA-F\s])+`;
const CLASS_RE = new RegExp(String.raw`\.(${IDENT})`, 'g');
const ID_RE = new RegExp(String.raw`#(${IDENT})`);

/** Whether an attribute value (null: absent) passes one attribute selector test. */
function attributeTestPasses(test: { op: string; value: string; ci: boolean }, raw: string | null): boolean {
  if (raw === null) return false;
  if (!test.op) return true;
  const v = test.ci ? raw.toLowerCase() : raw;
  const t = test.ci ? test.value.toLowerCase() : test.value;
  switch (test.op) {
    case '=': return v === t;
    case '~=': return v.split(/\s+/).includes(t);
    case '|=': return v === t || v.startsWith(t + '-');
    case '^=': return t !== '' && v.startsWith(t);
    case '$=': return t !== '' && v.endsWith(t);
    case '*=': return t !== '' && v.includes(t);
    default: return true;
  }
}

/**
 * The compound selectors of a selector list, as text. Parenthesized arguments stay inside their compound
 * (`body:not([class^="x"])` is one), so its own tests are the ones outside them.
 */
function compoundsOf(selector: string): string[] {
  const out: string[] = [];
  let cur = '';
  let bracket = 0;
  let paren = 0;
  let quote = '';
  for (const ch of selector) {
    if (quote) { cur += ch; if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[') bracket++;
    else if (ch === ']') bracket--;
    else if (ch === '(') paren++;
    else if (ch === ')') paren--;
    else if (bracket === 0 && paren === 0 && /[\s>+~,]/.test(ch)) { if (cur) out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** The tag, id, classes and attribute names a compound requires (outside its parenthesized arguments). */
function compoundNeeds(compound: string): CompoundNeeds {
  let own = '';
  let paren = 0;
  for (const ch of compound) {
    if (ch === '(') paren++;
    else if (ch === ')') paren--;
    else if (paren === 0) own += ch;
  }
  const attributes = [...own.matchAll(/\[\s*([\w-]+)/g)].map((m) => m[1]!.toLowerCase());
  // Tests anywhere in the compound: inside `:not()`/`:is()`/`:where()` they test this element too. ponytail: a test
  // inside `:has()` is of a descendant, whose change would restyle this compound's element (an ancestor), which no
  // attribute change marks, as before.
  const tests = [...compound.matchAll(/\[\s*([\w-]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))\s*([iIsS])?)?\s*\]/g)]
    .map((m) => ({ attr: m[1]!.toLowerCase(), op: m[2] ?? '', value: m[3] ?? m[4] ?? m[5] ?? '', ci: (m[6] ?? '').toLowerCase() === 'i' }));
  const plain = own.replace(/\[[^\]]*\]/g, '');
  const tag = /^[a-zA-Z][\w-]*/.exec(plain)?.[0].toLowerCase() ?? null;
  const id = ID_RE.exec(plain)?.[1];
  return {
    tag,
    id: id ? cssUnescape(id) : null,
    classes: [...plain.matchAll(CLASS_RE)].map((m) => cssUnescape(m[1]!)),
    attributes,
    tests,
  };
}

/** Whether an inherited property or a custom property differs between two computed styles. */
function passesDownChange(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  for (const [k, v] of b) if (a.get(k) !== v && (k.startsWith('--') || isInheritedProperty(k))) return true;
  for (const k of a.keys()) if (!b.has(k) && (k.startsWith('--') || isInheritedProperty(k))) return true;
  return false;
}

/** `<script type="importmap">` imports of a page (later maps add to earlier ones). */
function readImportMap(scripts: readonly DomElement[]): Record<string, string> | undefined {
  let importMap: Record<string, string> | undefined;
  for (const el of scripts) {
    if ((el.attributes.get('type') ?? '').trim().toLowerCase() !== 'importmap') continue;
    let text = '';
    for (const child of el.children) if (child.nodeType === 'text') text += (child as unknown as { text: string }).text;
    try { importMap = { ...importMap, ...(JSON.parse(text) as { imports?: Record<string, string> }).imports }; } catch { /* ignored, as browsers report and skip */ }
  }
  return importMap;
}

/** The static import specifiers of a module's source (a regex scan: only used to start downloads early). */
function staticImportSpecifiers(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(/(?:^|[;\s}])(?:import|export)\s*(?:[\w$\s{},*]*?from\s*)?["']([^"'\n]+)["']/g)) out.push(m[1]!);
  return out;
}

/** A module error's message, and the script it came from unless the message names it (a failing dependency does). */
const moduleError = (err: unknown, url?: string | null): string => {
  const message = err instanceof Error ? err.message : String(err);
  return /\((in \S+|at line \d+:\d+, running \S+)\)$/.test(message) ? message : message + errorAt({}, url ?? undefined);
};

// ─────────────────────────────────────────────────────────────────────────────
// CONSTRUCTOR PARAMETERS
// ─────────────────────────────────────────────────────────────────────────────

interface PageRendererDependencies {
  readonly htmlParser: HtmlParser;
  readonly domTree: IDomTree;
  readonly cssParser: ICssParser;
  readonly layoutEngine: ILayoutEngine;
  readonly paintEngine: IPaintEngine;
  readonly resourceLoader: IResourceLoader;
  readonly prioritizer: ResourcePrioritizer;
  /** Optional NavigationController — provides window.history / window.location to scripts. */
  readonly controller?: INavigationController;
  /** Optional HTML sanitizer — strips dangerous elements/attributes after tree building. */
  readonly sanitizer?: HtmlSanitizer;
  /** Optional CSP script enforcer — checks script-src before execution. */
  readonly scriptEnforcer?: CspScriptEnforcer;
  /** Optional CSP resource enforcer — passed to JS engine for fetch() connect-src checks. */
  readonly resourceEnforcer?: import('../security/csp-resource-enforcer').CspResourceEnforcer;
  /** Optional CSP policy store — receives Content-Security-Policy headers from fetched documents. */
  readonly policyStore?: CspPolicyStore;
  /** Optional CORS engine — attached to fetch()/XHR in the JS engine. */
  readonly corsEngine?: ICorsEngine;
  /** Optional security layer — enforces mixed-content/CSRF/SRI on sub-resources. */
  readonly securityLayer?: SecurityLayer;
  /** Optional base directory for persistent page web storage (localStorage/IndexedDB). */
  readonly storageDir?: string;
  /** Optional callback invoked after each reflow/repaint frame (page repaint). */
  readonly onFrameRendered?: () => void;
  /** Optional callback invoked once per page load, after the document is parsed, scripted, laid out and painted. */
  readonly onDocumentReady?: (url: string, doc: DomDocument) => void;
  /** Extra CSS applied after the page's own (the ad blocker's element hiding); '' for none. */
  readonly userStylesheet?: (pageUrl: string) => string;
  /** Rasterizes standalone SVG markup (inline `<svg>`); default: the platform image decoder. */
  readonly svgDecode?: SvgDecode;
}

// ─────────────────────────────────────────────────────────────────────────────
// CONCRETE IMPLEMENTATION
// ─────────────────────────────────────────────────────────────────────────────

/** Total time all of a page's scripts may take before the rest are skipped. */
const PAGE_SCRIPT_BUDGET_MS = 3000;

/**
 * The root's default text colour (the `CanvasText` system colour) resolved for the page's colour
 * scheme: white when the page opts into dark (`color-scheme: light dark` / `dark`) and the user
 * prefers dark, black otherwise. The keyword was never resolved (it only came out black because
 * unknown colours fall back to black), so example.com in dark mode was black text on #222.
 */
function applyDarkCanvasText(root: Map<string, string>): void {
  const color = (root.get('color') ?? '').replace(/\s+/g, '').toLowerCase();
  if (color !== '' && color !== 'canvastext') return; // the page chose its own colour
  const scheme = (root.get('color-scheme') ?? '').toLowerCase();
  const dark = /\bdark\b/.test(scheme) && getPreferredColorScheme() === 'dark';
  root.set('color', dark ? '#ffffff' : '#000000');
}

/** What selectors need beyond tag and attributes: text children (:empty), checked state (:checked). */
function selectorFacts(el: DomElement): { hasText: boolean; checked: boolean | undefined } {
  return {
    hasText: el.children.some((c) => c.nodeType === 'text' && ((c as DomTextNode).text ?? '').length > 0),
    checked: el.formChecked,
  };
}

/** Same entries, without copying the maps (a spread of ~1,800 custom properties per element). */
function sameStyle(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of b) if (a.get(k) !== v) return false;
  return true;
}

class PageRenderer implements IPageRenderer, IDisposable {
  private readonly deps: PageRendererDependencies;
  /** Layout viewport in CSS px. Desktop keeps the 1920×1080 default; the Android shell sets the phone's size. */
  private viewport = { width: 1920, height: 1080 };
  private lastDocument: DomDocument | null = null;

  /** Text of the document's <title> (the first one outside <svg>), whitespace collapsed. */
  getDocumentTitle(): string {
    const doc = this.lastDocument;
    if (!doc) return '';
    const find = (node: DomElement): DomElement | null => {
      for (const child of node.children) {
        if (child.nodeType !== 'element') continue;
        const el = child as DomElement;
        const tag = el.tagName.toLowerCase();
        if (tag === 'title') return el;
        if (tag === 'svg' || tag === 'math') continue;
        const hit = find(el);
        if (hit) return hit;
      }
      return null;
    };
    const title = doc.htmlElement ? find(doc.htmlElement as DomElement) : null;
    if (!title) return '';
    const text = (title.children as readonly { nodeType: string; text?: string }[])
      .map((c) => (c.nodeType === 'text' ? c.text ?? '' : '')).join('');
    return text.replace(/\s+/g, ' ').trim();
  }
  private disposed = false;
  private reflowController: ReflowRepaintController | null = null;
  private transitionEngine: CssTransitionEngine | null = null;

  constructor(deps: PageRendererDependencies) {
    this.deps = deps;
    deps.domTree.styleScope = (el, name, oldValue, value) => this.attributeStyleScope(el, name, oldValue, value);
  }

  /**
   * From the current rules' selectors: every class name they mention, and the compounds with a `[class…]` or
   * `[style…]` test, by attribute (rebuilt when the rule list changes).
   */
  private selectorNames: { rules: readonly CssRule[]; classes: Set<string>; byAttribute: Map<string, CompoundNeeds[]> } | null = null;

  /**
   * How far a class or inline-style change on `el` can restyle (DomTree.invalidateAttribute):
   * - a class change, only if a selector names an added or removed class, or tests `[class…]` in a compound `el` can match;
   * - an inline style, its element (its subtree only through what it passes down, recalcStylesIncremental), unless
   *   a compound `el` can match tests `[style…]`.
   * Anything else: the subtree and later siblings, as before.
   */
  private attributeStyleScope(el: DomElement, name: string, oldValue: string | null, value: string | null): StyleScope {
    if (name !== 'class' && name !== 'style') return 'subtree';
    const rules = this._lastRules;
    if (this.selectorNames?.rules !== rules) {
      const classes = new Set<string>();
      const byAttribute = new Map<string, CompoundNeeds[]>([['class', []], ['style', []]]);
      for (const rule of rules) {
        const sel = rule.selector;
        if (sel.includes('.')) for (const m of sel.matchAll(CLASS_RE)) classes.add(cssUnescape(m[1]!));
        if (!sel.includes('[')) continue;
        for (const compound of compoundsOf(sel)) {
          for (const attr of ['class', 'style']) if (new RegExp(`\\[\\s*${attr}\\b`, 'i').test(compound)) byAttribute.get(attr)!.push(compoundNeeds(compound));
        }
      }
      this.selectorNames = { rules, classes, byAttribute };
    }
    const names = this.selectorNames;
    const before = name === 'class' ? (oldValue ?? '').split(/\s+/).filter(Boolean) : [];
    const after = name === 'class' ? (value ?? '').split(/\s+/).filter(Boolean) : [];
    const elClasses = new Set(name === 'class' ? [...before, ...after] : (el.attributes.get('class') ?? '').split(/\s+/));
    const tag = el.tagName.toLowerCase();
    for (const c of names.byAttribute.get(name)!) {
      // Its own tests of this attribute pass or fail alike for the old and new values: this change can't affect it
      // (CNN's `[class*="…"]` tests against the consent classes added to <html>).
      const own = c.tests.filter((t) => t.attr === name);
      if (own.length > 0 && own.every((t) => attributeTestPasses(t, oldValue) === attributeTestPasses(t, value))) continue;
      if ((!c.tag || c.tag === tag) && (!c.id || c.id === el.attributes.get('id')) && c.classes.every((k) => elClasses.has(k))
        && c.attributes.every((a) => a === name || el.attributes.has(a))) return 'subtree';
    }
    if (name === 'style') return 'self';
    const beforeSet = new Set(before);
    const afterSet = new Set(after);
    for (const c of before) if (!afterSet.has(c) && names.classes.has(c)) return 'subtree';
    for (const c of after) if (!beforeSet.has(c) && names.classes.has(c)) return 'subtree';
    return 'none';
  }

  /**
   * Lays pages out at `width`×`height` CSS px and paints them at `devicePixelRatio`, so a
   * phone gets a phone-width page (readable text, its own @media rules) drawn at native
   * resolution instead of a 1920-wide desktop page shrunk to fit. Re-lays out the current
   * page when the size changes.
   */
  setViewport(width: number, height: number, devicePixelRatio = 1): void {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    if (w === this.viewport.width && h === this.viewport.height && devicePixelRatio === this.dpr) return;
    this.viewport = { width: w, height: h };
    this.dpr = devicePixelRatio;
    this.deps.layoutEngine.updateConfig({ viewportWidth: w, viewportHeight: h });
    this.deps.paintEngine.updateConfig({ width: w, height: h, devicePixelRatio });
    const doc = this.lastDocument;
    if (!doc || this.disposed) return;
    this.applyComputedStyles(this._lastRules);
    this.deps.layoutEngine.layout(doc, this.deps.domTree);
    this.deps.paintEngine.paint(doc);
    this.deps.domTree.clearMutations();
    this.initReflowController(doc);
    this.deps.onFrameRendered?.();
  }

  getViewport(): { width: number; height: number } {
    return { ...this.viewport };
  }

  private dpr = 1;

  /**
   * Parses and renders a fetched document into the visible view.
   *
   * @param result The loaded page content from PageLoader.
   * @param signal AbortSignal for cancellation.
   */
  async render(result: PageLoadResult, signal: AbortSignal): Promise<void> {
    if (this.disposed) {
      throw new Error('PageRenderer has been disposed');
    }

    const { htmlParser, domTree, cssParser, layoutEngine, paintEngine, resourceLoader, prioritizer } = this.deps;

    // 0. Apply response-time security policies (COOP/COEP/CORP, referrer-policy).
    //    Top-level documents are not framed, so clickjacking is skipped here.
    this.deps.securityLayer?.applyResponseHeaders(result.url, result.headers, { framed: false });

    // 0b. CSP policy ingestion — store any Content-Security-Policy /
    //     Content-Security-Policy-Report-Only headers for this document's
    //     origin so the script/resource/navigation enforcers actually run.
    if (this.deps.policyStore) {
      const origin = parseOrigin(result.url);
      const csp = result.headers.get('content-security-policy');
      const cspReportOnly = result.headers.get('content-security-policy-report-only');
      if (origin && origin !== OPAQUE_ORIGIN && (csp || cspReportOnly)) {
        this.deps.policyStore.storeFromHeaders(
          origin,
          csp ? [csp] : [],
          cspReportOnly ? [cspReportOnly] : [],
          result.url,
        );
      }
    }

    // Phase timings, logged once per page (on Android they reach logcat): the only way to see
    // where a slow page's time goes on a device.
    const timings: string[] = [];
    let mark = performance.now();
    const lap = (name: string): void => {
      const now = performance.now();
      timings.push(`${name} ${Math.round(now - mark)}`);
      mark = now;
    };

    // 1. Parse HTML
    this.pageUrl = result.url;
    const parseResult = htmlParser.parse(result.body, result.url);
    const htmlDoc = parseResult.document;

    // 2. Submit discovered resources to the prioritizer for batch loading
    if (parseResult.resources.length > 0) {
      prioritizer.submitBatch(parseResult.resources);
    }

    // 3. Convert the parsed HTML into our internal DOM tree representation
    setQuirksMode(!htmlDoc.doctype);
    const doc = domTree.buildFromHtml(htmlDoc);
    this.lastDocument = doc;
    // The previous page's frame loop stops here, as on a first load: it ran on against the new document until step 9
    // replaced it, restyling, laying out and rasterizing on every script change. CNN's scripts took 15 s as the first
    // page and 26-36 s after another page on the OnePlus Pad (47% of the load in those frames).
    this.stopFrameLoop();

    // 3b. Sanitize DOM tree — strip dangerous elements and attributes
    if (this.deps.sanitizer) {
      this.deps.sanitizer.sanitize(doc, domTree);
    }

    // 4. Extract and compute CSS styles (fetching <link rel=stylesheet> sheets first)
    lap('html');
    // Start the page's script downloads now, while its stylesheets load and its style and layout are computed. They
    // began only when scripts ran: on the OnePlus Pad GitHub's scripts were first requested 28.7 s into the load.
    this.prefetchScripts(result.url);
    // External sheets first, then the page's <style> rules, then the user stylesheet: the order
    // rulesFromDomStyles gives after scripts. extractStylesFromDocument lists <style> rules before
    // the links, so a page's own <style> lost to a later-listed linked sheet until a script ran
    // and the second style pass reordered them.
    const loaded = await this.loadExternalStylesheets(cssParser.extractStylesFromDocument(htmlDoc), result.url, signal);
    const rules = [
      ...loaded.filter((r) => r.source === 'external'),
      ...loaded.filter((r) => r.source !== 'external'),
      ...this.userRules(result.url),
    ];
    lap('css');
    this._lastRules = rules;
    this.applyComputedStyles(rules);
    lap('style');
    const styleSignature = this.styleSignature();
    this.styleTexts = this.documentStyleTexts();

    // 5. Execute scripts: inline synchronously, external fetched via ResourceLoader.
    //    Paint the script-free page first, so a slow script never delays seeing it;
    //    the full layout+paint below then picks up whatever the scripts changed.
    if (domTree.getElementsByTagName('script').length > 0) {
      layoutEngine.layout(doc, domTree);
      lap('layout');
      paintEngine.paint(doc);
      lap('paint');
      this.deps.onFrameRendered?.();
      lap('frame');
      await this.executeAllScripts(doc, result.url, signal);
      lap('scripts');
      // Re-read <style> from the live DOM: scripts add and edit stylesheets (example.com's s.js
      // inserts its p+p/svg rules). Re-applying the pre-script rules ignored all of that.
      // When the scripts left every <style> as it was, or only added some, only what they touched
      // (new, changed or removed elements and the siblings around them, DomTree marks them) is restyled.
      // Restyling the whole page again took 12 s on CNN on the tablet.
      if (this.styleSignature() === styleSignature || this.markForAddedStyles()) {
        this.restyleDirtyElements();
      } else {
        this._lastRules = this.rulesFromDomStyles(rules);
        this.applyComputedStyles(this._lastRules);
      }
      lap('style2');
    }

    // 6. Run layout
    layoutEngine.layout(doc, domTree);
    lap('layout2');

    // 7. Lazy load images/iframes via IntersectionObserver
    // Kept on the renderer so a navigation can stop it: a left page's lazy images kept loading (BBC has
    // hundreds) and queued ahead of the next page's document fetch, which waited for minutes.
    this.lazyLoader?.dispose();
    const lazyLoader = new LazyLoader();
    this.lazyLoader = lazyLoader;
    lazyLoader.init(doc, domTree, resourceLoader, result.url);
    // Async image/iframe loads must invalidate the painted subtree and
    // schedule a reflow frame so the decoded resource appears on screen.
    lazyLoader.onAnyLoad((event) => {
      const el = event.target as DomElement;
      // The page's own load / error listeners hear it too: `img.onload` never fired for images on the page.
      if (this.pageEventLoop && (event.type === 'load' || event.type === 'error')) this.dispatchPageEvent(el, event.type);
      // An image laid out before it loaded was sized by a guess (NPR's `width: 100%` photos were 0 px tall, BBC's inline
      // lead photo one line tall); repainting that box drew nothing or drew over the next block. Re-lay it out when its
      // shape is not the image's, or when only the image sizes it: a script that swaps in a bigger photo of the same shape
      // (a 1×1 stand-in, then the square photo) left it at the first one's size.
      const box = el.layoutBox, nw = el.naturalWidth ?? 0, nh = el.naturalHeight ?? 0;
      const sized = ['width', 'height'].some((k) => el.attributes.has(k) || (el.computedStyle?.get(k) ?? 'auto') !== 'auto');
      if (event.type === 'load' && box && (!sized || box.width === 0 || box.height === 0 || (nw > 0 && nh > 0 && Math.abs(box.width / box.height - nw / nh) > 0.02))) {
        this.reflowController?.invalidateLayout(el);
      }
      this.reflowController?.invalidatePaint(el);
      this.reflowController?.requestFrame();
    });
    lazyLoader.scanForLazyElements(doc);
    lazyLoader.setViewport(this.viewport.width, this.viewport.height);

    // 8. Paint
    paintEngine.paint(doc);
    lap('paint2');
    console.info(`[render] ${timings.join(' · ')} ms — ${result.url.slice(0, 120)}`);

    // 8. Clear mutations recorded during the initial full style pass. They are
    //    stale (already reflected in the laid-out, painted tree) and would
    //    otherwise make the first incremental frame re-layout the whole tree,
    //    wiping paint-dirty flags set by async loads (e.g. decoded images)
    //    before paintIncremental could re-rasterize them.
    domTree.clearMutations();

    // 9. Wire the incremental reflow/repaint controller: from here on the page's changes (scripts, timers, pictures that
    //    load) are followed. That began only after the waits below, 10 s on NPR: photos its script swapped for sharper
    //    ones until then were never requested, and photos that had loaded stayed 0 px tall.
    this.initReflowController(doc);

    // 10. Render iframe child documents. Each iframe's src is fetched and
    //     rasterized through a fresh sub-pipeline into el.imageData so the
    //     parent paint pass composites the embedded page.
    const iframeCount = await this.renderIframeChildren(doc, result.url);
    // Inline <svg> (logos, icons) painted nothing: rasterize each through the image decoder.
    const svgCount = await renderInlineSvgs(doc.children, this.svgDecode, this.dpr);
    // CSS url() images (background-image, mask-image icons) were never loaded.
    const cssImageCount = await loadCssImages(doc.children, this.cssImageFetch, this.dpr, result.url, this.cssImageCache);
    if (iframeCount > 0 || svgCount > 0 || cssImageCount > 0) {
      // Full repaint so embedded frames appear in the very first rasterized
      // output rather than waiting for an incremental reflow frame.
      paintEngine.paint(doc);
    }

    // 11. Tell interested parties (e.g. the personal search archive) the document is ready.
    try {
      this.deps.onDocumentReady?.(result.url, doc);
    } catch {
      // An observer must never break page rendering.
    }
  }

  /**
   * Creates (or resets) the ReflowRepaintController for the current document.
   * After the initial full layout+paint, all subsequent DOM mutations flow
   * through this controller so only dirty subtrees are re-laid-out/repainted.
   */
  private initReflowController(doc: DomDocument): void {
    const { domTree, layoutEngine, paintEngine } = this.deps;

    this.reflowController?.dispose();
    const controller = new ReflowRepaintController(layoutEngine, paintEngine, domTree, {
      viewportWidth: this.viewport.width,
      viewportHeight: this.viewport.height,
    });
    controller.init(doc);
    // Incremental style recalc resolves _dirtyStyle nodes before layout.
    controller.setStyleRecalcCallback(() => this.recalcStylesIncremental());
    // Notify the UI (via the engine) when a reflow frame repaints the page.
    // A script editing an svg's shapes or attributes (charts, progress rings) redraws it.
    this.svgMutationOff?.();
    this.svgMutationOff = domTree.onMutation?.((change) => {
      invalidateInlineSvgAt(change.target);
      // Images were loaded by one scan after the first layout: an <img> a script inserted later was never requested,
      // and one whose src a script set later (NPR sets every photo's src after load) kept its old image or its error.
      const lazy = this.lazyLoader;
      if (lazy && change.added?.nodeType === 'element') lazy.scanForLazyElements(change.added as DomElement);
      else if (lazy && change.type === 'attributes' && change.attributeName === 'src' && change.target.nodeType === 'element'
        && (change.target as DomElement).tagName.toLowerCase() === 'img' && domTree.isConnected(change.target as DomElement)) {
        lazy.reload(change.target as DomElement);
      }
      // A <style> added, removed or edited after load: its rules are read on the next frame (recalcStylesIncremental).
      const isStyle = (n: DomNode | null | undefined): boolean => n?.nodeType === 'element' && (n as DomElement).tagName.toLowerCase() === 'style';
      if (isStyle(change.added) || isStyle(change.removed) || isStyle(change.target) || (change.type === 'characterData' && isStyle(change.target.parent))) {
        if (!this.stylesheetsChanged) { this.stylesheetsChanged = true; this.requestReflow(); }
      }
    }) ?? null;
    controller.setFrameCallback(() => {
      this.deps.onFrameRendered?.();
      // Svgs shown, inserted, resized or recoloured since: draw them (one pass at a time).
      // ponytail: walks the DOM for svgs each frame; index them if that shows in profiles.
      if (this.svgPass || this.disposed) return;
      this.svgPass = renderInlineSvgs(doc.children, this.svgDecode, this.dpr)
        .then((n) => { this.svgPass = null; if (n > 0 && !this.disposed) this.requestReflow(); }, () => { this.svgPass = null; });
    });
    // Layer-based compositing when a compositor is available.
    const compositor = (paintEngine as { getLayerCompositor?: () => LayerCompositor | null }).getLayerCompositor?.();
    if (compositor) controller.setLayerCompositor(compositor);

    // Animation bridge: CSS @keyframes and element.animate() drive animated
    // opacity through the paint pipeline (overlay read at paint time).
    const animator = new CssAnimationAnimator({
      domTree,
      timeline: controller.animationTimeline,
      getKeyframes: () => (this._lastStylesheet ? collectKeyframes(this._lastStylesheet) : new Map()),
    });
    controller.setAnimationAnimator(animator);
    paintEngine.setOpacityResolver((el) => animator.resolveOpacity(el));
    paintEngine.setTransformResolver((el) => animator.resolveTransform(el));
    setAnimationRuntime({ timeline: controller.animationTimeline, animator });
    animator.onAnimationEvent = (event) => {
      dispatchAnimationEventToElement(event);
    };

    this.transitionEngine = new CssTransitionEngine({
      domTree,
      timeline: controller.animationTimeline,
      registerAnimation: (anim) => animator.registerAnimation(anim),
      unregisterAnimation: (anim) => animator.unregisterAnimation(anim),
    });
    controller.setTransitionSyncCallback(() => {
      animator.prefersReducedMotion = evaluatePrefersReducedMotion();
      this.transitionEngine?.sync(doc);
    });

    this.reflowController = controller;
    // Start the incremental loop; while animations are active it self-schedules.
    controller.requestFrame();
  }

  // ── Private Helper Methods ──────────────────────────────────────────────

  /**
   * Walks the DOM tree, builds a StyleableElement mirror for CSS5 selector
   * matching, and applies computed styles to every element so the layout /
   * paint engines can consume them via node.computedStyle.
   *
   * Also builds a UsedStyle object for each element with pixel-resolved
   * box-model values for faster layout.
   */
  /** Rules from the document's current <style> elements, plus the original external-sheet entries. */
  private rulesFromDomStyles(original: readonly CssRule[]): readonly CssRule[] {
    const texts = this.documentStyleTexts();
    this.styleTexts = texts;
    const fromStyles = texts.flatMap((css) => this.parsedStyle(css));
    // External sheets first: <link>s normally precede the page's own <style> in <head>. The user
    // stylesheet (the ad blocker's element hiding) stays last: it was dropped here, so after any
    // page with scripts the sponsored slots it hides came back.
    return [...original.filter((r) => r.source === 'external'), ...fromStyles, ...this.userCssRules];
  }

  /**
   * Fetches each <link rel=stylesheet> and splices its rules in at the link's position.
   * They used to stay "__external__" placeholders that nothing loaded, so sites that keep
   * their CSS in files (nearly all of them) rendered unstyled. Render-blocking, as in browsers.
   * The link's media attribute and @import media lists wrap the sheet's rules, so the cascade
   * applies them only where they match. ponytail: CSP style-src isn't applied to sheets yet.
   */
  private async loadExternalStylesheets(rules: readonly CssRule[], baseUrl: string, signal: AbortSignal): Promise<readonly CssRule[]> {
    const expanded = await Promise.all(rules.map(async (rule): Promise<readonly CssRule[]> => {
      if (rule.selector !== '__external__' || !rule.sourceUrl) return [rule];
      const url = PageRenderer.resolveUrl(rule.sourceUrl, baseUrl);
      return [rule, ...await this.fetchStylesheet(url, baseUrl, rule.media ?? [], new Set(), signal)];
    }));
    return expanded.flat();
  }

  /**
   * One sheet plus its @imports, in cascade order: imported sheets first (they sit at the top of
   * the importing sheet), then its own rules. `media` holds the enclosing link/import media lists.
   */
  private async fetchStylesheet(
    url: string,
    pageUrl: string,
    media: readonly (readonly CssMediaQuery[])[],
    seen: Set<string>,
    signal: AbortSignal,
  ): Promise<CssRule[]> {
    const { resourceLoader, cssParser, securityLayer } = this.deps;
    if (seen.has(url) || seen.size >= 16) return []; // @import cycles and runaway chains
    seen.add(url);
    if (securityLayer && !securityLayer.checkSubresource(pageUrl, url, 'style').allowed) {
      console.warn(`[Security] Blocked stylesheet: ${url}`);
      return [];
    }
    let css: string;
    try {
      css = await resourceLoader.loadStylesheet(url);
    } catch (err) {
      console.warn(`[CSS] Failed to load stylesheet ${url}:`, err instanceof Error ? err.message : err);
      return [];
    }
    if (signal.aborted || !css) return [];
    // A url() in a stylesheet is relative to the sheet, not the page (CSS Values §4.5.1). Made
    // absolute here so the CSS image pass, which only knows the page URL, fetches the right file.
    css = css.replace(/url\(\s*(["']?)([^"')\s]+)\1\s*\)/gi, (m, q: string, ref: string) => {
      if (/^(data:|#|[a-z][a-z0-9+.-]*:)/i.test(ref)) return m;
      try { return `url(${q}${new URL(ref, url).toString()}${q})`; } catch { return m; }
    });

    const imports = (cssParser as CssParser).getCss5Parser().parseStylesheetRobust(css, url).rules
      .filter((r): r is Extract<Css5Rule, { type: 'import' }> => r.type === 'import');
    const imported = await Promise.all(imports.map((imp) => this.fetchStylesheet(
      PageRenderer.resolveUrl(imp.url, url), pageUrl,
      imp.mediaQueries.length > 0 && !imp.mediaQueries.every((q) => q.mediaType === 'all' && q.features.length === 0 && !q.modifier)
        ? [...media, imp.mediaQueries] : media,
      seen, signal)));
    const own = cssParser.parseStylesheet(css, url).rules.map((r) => ({
      ...r,
      source: 'external' as const,
      ...(media.length > 0 ? { media: [...media, ...(r.media ?? [])] } : {}),
    }));
    return [...imported.flat(), ...own];
  }

  private applyComputedStyles(rules: readonly CssRule[]): void {
    const { domTree, cssParser } = this.deps;
    const doc = domTree.getDocument();
    if (!doc) return;

    // Build a CSS5 stylesheet from legacy CssRule[] (reparse selectors once).
    const stylesheet = this._lastStylesheet && this._stylesheetRules === rules
      ? this._lastStylesheet
      : this.buildCss5Stylesheet(cssParser, rules);
    this._lastStylesheet = stylesheet;
    this._stylesheetRules = rules;
    const started = Date.now();

    // Determine container dimensions for percentage-based used-style resolution.
    const bodyEl = doc.bodyElement;
    const containerWidth = bodyEl?.layoutBox?.width ?? this.viewport.width;
    const containerHeight = bodyEl?.layoutBox?.height ?? this.viewport.height;

    // Pass 1: Build StyleableElement tree mirroring the DOM tree.
    const rootStyleables = this.buildStyleableTree(doc.children, null);

    // Pass 2: Compute and apply styles top-down (document order, which CSS counters follow).
    this.counters = new Map();
    this.applyStylesRecursive(doc.children, rootStyleables, stylesheet, null, containerWidth, containerHeight, domTree);
    this.counters = null;
    // Every element was just styled: clear the style-dirty flags the parser creates nodes with.
    // They stayed set, so the first frame after any load (an image decoding) restyled the whole
    // page again, one element at a time: 4,097 elements and ~26 of 63 s on CNN.
    for (const n of doc.children) domTree.clearSubtreeDirty(n, 'style');
    this.fullStyleMs = Date.now() - started;
  }

  /**
   * Incremental style recalc: walks only elements with _dirtyStyle flag,
   * recomputes their computed styles and used styles, and clears the flag.
   */
  /** The shown page address (resolves the url()s of stylesheets added after load). */
  private pageUrl: string | null = null;
  /** A `<style>` changed since the rules were last read (set by the DOM change listener). */
  private stylesheetsChanged = false;

  private recalcStylesIncremental(): void {
    const { domTree, cssParser } = this.deps;
    const doc = domTree.getDocument();
    if (!doc) return;

    // Stylesheets a script adds or edits after load are read and the page restyled, as after the start-up scripts.
    // They were ignored, so Bing's image of the day (`#img_cont { background-image: … }`, added once the picture
    // loads) never showed. The images the new rules name are then loaded (they were loaded once, at first render).
    // A sheet only added restyles what it matches (markForAddedStyles); a shadow root's <style> changes no page CSS.
    if (this.stylesheetsChanged) {
      this.stylesheetsChanged = false;
      const texts = this.documentStyleTexts();
      if (texts.length !== this.styleTexts.length || texts.some((t, i) => t !== this.styleTexts[i])) {
        if (this.markForAddedStyles()) this.restyleDirtyElements();
        else {
          this._lastRules = this.rulesFromDomStyles(this._lastRules);
          this.applyComputedStyles(this._lastRules);
        }
        const base = this.pageUrl;
        if (base) {
          void loadCssImages(doc.children, this.cssImageFetch, this.dpr, base, this.cssImageCache)
            .then((n) => { if (n > 0 && !this.disposed) this.requestReflow(); }, () => {});
        }
        return;
      }
    }

    const bodyEl = doc.bodyElement;
    const containerWidth = bodyEl?.layoutBox?.width ?? this.viewport.width;
    const containerHeight = bodyEl?.layoutBox?.height ?? this.viewport.height;

    const dirtyNodes = this.collectDirtyNodes(doc);
    if (dirtyNodes.length === 0) return;

    // The stylesheet built for these rules, unless the rules changed (a rebuilt one has no rule
    // index, which the cascade builds once per stylesheet).
    const legacyParser = cssParser;
    const stylesheet = this._lastStylesheet && this._stylesheetRules === this._lastRules
      ? this._lastStylesheet
      : this.buildCss5Stylesheet(legacyParser, this._lastRules);
    this._lastStylesheet = stylesheet;
    this._stylesheetRules = this._lastRules;

    // One wrapper tree for the pass, shared by every dirty element (the DOM doesn't change while styles are computed).
    const styleables = new WeakMap<DomElement, StyleableElement>();
    for (let i = 0; i < dirtyNodes.length; i++) {
      const el = dirtyNodes[i]!;
      const parentComputed = el.parent?.nodeType === 'element'
        ? (el.parent as DomElement).computedStyle as Map<string, string> | undefined
        : undefined;

      const styleable = this.buildSingleStyleable(el, styleables);
      const computed = computeComputedStyles(
        styleable,
        stylesheet,
        this.viewport,
        parentComputed,
      );
      // The root again gets the dark scheme's text colour: restyled here without it, example.com
      // in dark mode went back to black text on #222 after its first reflow (seen on the phone).
      if (!parentComputed) applyDarkCanvasText(computed);
      // A changed style needs layout and paint again: the element kept its cached paint commands,
      // so `el.style.background = …` from a click handler never showed (seen on the tablet).
      const previous = el.computedStyle;
      if (!previous || !sameStyle(previous, computed)) {
        domTree.markDirty(el, 'layout'); // and its ancestors, so incremental layout reaches it
        el._dirtyPaint = true;
        // Restyled for itself only (an inline style): its children follow when an inherited value changed.
        if (el._styleSelf && previous && passesDownChange(previous, computed)) {
          for (const c of el.children) {
            if (c.nodeType !== 'element' || c._dirtyStyle) continue;
            c._dirtyStyle = true;
            c._styleSelf = true;
            dirtyNodes.push(c as DomElement);
          }
        }
      }
      domTree.setComputedStyle(el, computed);

      const usedStyle = buildUsedStyle(computed, containerWidth, containerHeight, 16);
      domTree.setUsedStyle(el, usedStyle);
      this.applyPseudoElements(el, styleable, stylesheet, computed, containerWidth, containerHeight);

      domTree.clearDirty(el, 'style');
    }
  }

  private _lastRules: readonly CssRule[] = [];
  /** The rules `_lastStylesheet` was built from (the stylesheet is reused while they are the same). */
  private _stylesheetRules: readonly CssRule[] | null = null;

  /**
   * The text of each of the document's own <style> elements, in document order. A <style> in a shadow root (GitHub's
   * tool-tip adds `:host { … }` CSS there) styles only that shadow tree, so it is left out: it was read as page CSS.
   */
  private documentStyleTexts(): string[] {
    const texts: string[] = [];
    outer: for (const el of this.deps.domTree.getElementsByTagName('style')) {
      for (let p = el.parent; p; p = p.parent) if (p.nodeType === 'element' && (p as DomElement).tagName === '#document-fragment') continue outer;
      texts.push(el.children.map((c) => (c.nodeType === 'text' ? (c as { text?: string }).text ?? '' : '')).join(''));
    }
    return texts;
  }

  /** The <style> texts the current rules were read from (render, rulesFromDomStyles). */
  private styleTexts: readonly string[] = [];
  /** Parsed <style> text, by text: scripts re-adding or keeping a sheet do not cost a parse. */
  private styleParseCache = new Map<string, readonly CssRule[]>();
  private parsedStyle(css: string): readonly CssRule[] {
    let rules = this.styleParseCache.get(css);
    if (!rules) {
      rules = css.trim() ? this.deps.cssParser.parseStylesheet(css).rules : [];
      if (this.styleParseCache.size > 200) this.styleParseCache.clear();
      this.styleParseCache.set(css, rules);
    }
    return rules;
  }

  /** The page's <style> text, cheaply: lengths and a hash. Equal before and after scripts = no new CSS. */
  private styleSignature(): string {
    let hash = 0x811c9dc5;
    let length = 0;
    const texts = this.documentStyleTexts();
    for (const text of texts) {
      length += text.length + 1; // + a style element boundary
      for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    }
    return `${texts.length}:${length}:${hash >>> 0}`;
  }

  /**
   * When the only change to the page's <style>s is new ones (the earlier ones kept, in order), takes the new rules and
   * marks just the elements their selectors match (restyleDirtyElements then restyles those and what inherits from
   * them). Returns false for any other change, or rules that can affect every element (@keyframes, @layer order).
   * GitHub's Turbo adds one `.turbo-progress-bar` sheet, and the whole page (2,133 elements) was restyled: 7-9 s.
   */
  private markForAddedStyles(): boolean {
    const before = this.styleTexts;
    const now = this.documentStyleTexts();
    const added: string[] = [];
    let kept = 0;
    for (const text of now) {
      if (kept < before.length && text === before[kept]) kept++;
      else added.push(text);
    }
    if (kept !== before.length || added.length === 0) return false;
    const newRules = added.flatMap((css) => this.parsedStyle(css));
    if (newRules.some((r) => r.keyframes || r.selector === '' || r.selector.startsWith('__'))) return false;
    const { domTree } = this.deps;
    const matched = new Set<DomElement>();
    try {
      for (const rule of newRules) {
        // The element a pseudo-element rule styles (`a::before`, `a:after` → `a`).
        const selector = rule.selector.replace(/::?(before|after|marker|placeholder|selection|first-line|first-letter|backdrop|file-selector-button)\b/gi, '').replace(/::[\w-]+(\([^)]*\))?/g, '');
        for (const el of domTree.querySelectorAll(selector.trim() || '*')) matched.add(el);
      }
    } catch {
      return false; // a selector the matcher can't read
    }
    for (const el of matched) domTree.markStyleDirtyFrom?.(el);
    this._lastRules = this.rulesFromDomStyles(this._lastRules);
    return true;
  }

  /**
   * Restyles the elements marked style-dirty (what scripts created or changed). A dirty element
   * also marks its later siblings: a new node can change `+`, `~` and `:nth-child` matches there.
   */
  private restyleDirtyElements(): void {
    const { domTree } = this.deps;
    const doc = domTree.getDocument();
    if (!doc) return;
    for (const el of this.collectDirtyNodes(doc)) {
      const parent = el.parent;
      if (parent && parent.nodeType === 'element' && (parent as DomElement)._dirtyStyle) continue; // its subtree is marked already
      if (el._styleSelf) continue; // an inline-style change: restyled alone (recalcStylesIncremental passes changes down)
      domTree.markStyleDirtyFrom?.(el);
    }
    // The cheaper pass, by measured cost: a full pass took ~0.4 s on a 4,004-element page (incremental is cheaper
    // below ~3% dirty there) but 8 s on GitHub's 2,135 elements and 34,000 rules, where restyling 163 dirty elements
    // incrementally takes 1.4 s. A fixed 5% cut-off sent GitHub's 7.6% to the full pass after every load.
    const dirty = this.collectDirtyNodes(doc).length;
    if (dirty * this.incrementalMsPerElement > this.fullStyleMs) {
      this.applyComputedStyles(this._lastRules);
      return;
    }
    const started = Date.now();
    this.recalcStylesIncremental();
    if (dirty >= 20) this.incrementalMsPerElement = (this.incrementalMsPerElement + (Date.now() - started) / dirty) / 2;
  }
  /** The last full style pass's time, without building the stylesheet (applyComputedStyles). */
  private fullStyleMs = 0;
  /** The incremental pass's time per dirty element, averaged over the passes measured (ms). */
  private incrementalMsPerElement = 3;
  private userCss = '';
  private userCssRules: readonly CssRule[] = [];

  /** The user stylesheet's rules, parsed once per distinct text. */
  private userRules(pageUrl: string): readonly CssRule[] {
    const css = this.deps.userStylesheet?.(pageUrl) ?? '';
    if (css !== this.userCss) {
      this.userCss = css;
      this.userCssRules = css.trim() ? this.deps.cssParser.parseStylesheet(css).rules : [];
    }
    return this.userCssRules;
  }
  /** The current page's script event loop (null for pages without scripts). */
  private pageEventLoop: JsEventLoop | null = null;
  /** Script downloads started as soon as the page's HTML is parsed (prefetchScripts), by address. */
  private scriptPrefetch = new Map<string, Promise<string>>();

  /** An external script's address if the security layer and CSP allow it, else null. */
  private scriptUrlFor(src: string, baseUrl: string): string | null {
    const fullUrl = PageRenderer.resolveUrl(src, baseUrl);
    if (this.deps.securityLayer && !this.deps.securityLayer.checkSubresource(baseUrl, fullUrl, 'script').allowed) return null;
    const enforcer = this.deps.scriptEnforcer;
    if (enforcer && !enforcer.checkExternalScript(fullUrl, parseOrigin(baseUrl), baseUrl).allowed) return null;
    return fullUrl;
  }

  /**
   * Starts downloading the page's scripts (and, for module scripts, the files they import, found by a quick scan) as
   * soon as its HTML is parsed, as a browser's preload scanner does. executeAllScripts and the module loader take
   * them from here. Only allowed addresses are fetched (scriptUrlFor); a page loaded after this one starts afresh.
   */
  private prefetchScripts(baseUrl: string): void {
    const cache = new Map<string, Promise<string>>();
    this.scriptPrefetch = cache;
    const { domTree, resourceLoader } = this.deps;
    const scripts = domTree.getElementsByTagName('script');
    const importMap = readImportMap(scripts);
    const fetchOnce = (url: string): Promise<string> => {
      let p = cache.get(url);
      if (!p) {
        p = resourceLoader.loadScript(url);
        p.catch(() => { /* reported where it is awaited */ });
        cache.set(url, p);
      }
      return p;
    };
    const resolveSpecifier = (spec: string, base: string): string | null => {
      const mapped = importMap?.[spec];
      try {
        if (mapped) return new URL(mapped, baseUrl).href;
        if (/^(\.{0,2}\/|[a-z][a-z0-9+.-]*:)/i.test(spec)) return new URL(spec, base).href;
      } catch { /* not an address */ }
      return null;
    };
    const followImports = (source: string, base: string, depth: number): void => {
      if (depth > 8) return;
      for (const spec of staticImportSpecifiers(source)) {
        const dep = resolveSpecifier(spec, base);
        if (!dep || cache.has(dep) || cache.size >= 400 || !this.scriptUrlFor(dep, baseUrl)) continue;
        fetchOnce(dep).then((src) => followImports(src, dep, depth + 1), () => undefined);
      }
    };
    for (const el of scripts) {
      const type = (el.attributes.get('type') ?? '').trim().toLowerCase();
      const isModule = type === 'module';
      if (!(isModule || !type || /javascript|ecmascript/.test(type)) || el.attributes.has('nomodule')) continue;
      const src = el.attributes.get('src');
      if (src === undefined) {
        if (!isModule) continue;
        let text = '';
        for (const child of el.children) if (child.nodeType === 'text') text += (child as unknown as { text: string }).text;
        followImports(text, baseUrl, 0);
        continue;
      }
      const url = this.scriptUrlFor(src, baseUrl);
      if (!url) continue;
      const download = fetchOnce(url);
      if (isModule) download.then((text) => followImports(text, url, 1), () => undefined);
    }
  }

  /** The shown page's script context, for scripts it inserts after load (runInsertedScripts). */
  private insertedScripts: {
    loop: JsEventLoop;
    env: ReturnType<typeof createGlobalEnv>;
    doc: DomDocument;
    handled: Set<DomElement>;
    allowed: (src: string) => string | null;
    modules: ModuleLoader;
  } | null = null;

  /**
   * Runs `<script>` elements the page added after loading. Only the parsed document's scripts ran:
   * a script inserted by another (`document.createElement('script')`, the way ad, analytics and
   * widget loaders work) was never fetched, so programiz's ad scripts were never even requested.
   * External ones go through the same security/CSP checks and the network blockers (which count
   * blocked ads and trackers); each fires `load` (or `error`) on its element, as loaders expect.
   */
  private runInsertedScripts(): void {
    const ctx = this.insertedScripts;
    if (!ctx || ctx.loop !== this.pageEventLoop || this.disposed) return;
    const { domTree, htmlParser } = this.deps;
    const run = (source: string, what: string, el: DomElement): void => {
      setCurrentScript(el);
      let result: ReturnType<typeof runJS>;
      const t0 = Date.now();
      try { result = ctx.loop.runWithInterpreter(() => runJS(source, { document: ctx.doc, domTree, eventLoop: ctx.loop, globalEnv: ctx.env, htmlParser })); } finally { setCurrentScript(null); }
      const took = Date.now() - t0;
      if (took > 500) console.warn(`[ScriptEngine] Slow ${what}: ${took} ms, ${source.length} chars`);
      if (result.error) console.error(`[ScriptEngine] Error executing ${what}: ${result.error.message}${errorAt(result.error)}`);
    };
    for (const el of domTree.getElementsByTagName('script')) {
      if (ctx.handled.has(el)) continue;
      ctx.handled.add(el);
      const type = (el.attributes.get('type') ?? '').trim().toLowerCase();
      if (type === 'module') {
        const src = el.attributes.get('src');
        let inline = '';
        if (src === undefined) for (const child of el.children) if (child.nodeType === 'text') inline += (child as unknown as { text: string }).text;
        const url = src === undefined ? null : ctx.allowed(src);
        if (src !== undefined && !url) { this.dispatchPageEvent(el, 'error'); continue; }
        const report = (err: unknown) => console.error(`[ScriptEngine] Error executing inserted module script: ${moduleError(err, url ?? undefined)}`);
        ctx.modules.runScript(url, src === undefined ? inline : undefined, report).then(
          () => { if (ctx.loop === this.pageEventLoop) { if (src !== undefined) this.dispatchPageEvent(el, 'load'); this.requestReflow(); } },
          (err) => { report(err); if (src !== undefined && ctx.loop === this.pageEventLoop) this.dispatchPageEvent(el, 'error'); },
        );
        continue;
      }
      if (type && !/javascript|ecmascript/.test(type)) continue; // JSON, templates
      const src = el.attributes.get('src');
      if (src === undefined) {
        let source = '';
        for (const child of el.children) if (child.nodeType === 'text') source += (child as unknown as { text: string }).text;
        if (source.trim()) run(source, 'inserted inline script', el);
        continue;
      }
      const url = ctx.allowed(src);
      const fire = (type: 'load' | 'error'): void => { if (ctx.loop === this.pageEventLoop) this.dispatchPageEvent(el, type); };
      if (!url) { fire('error'); continue; }
      this.deps.resourceLoader.loadScript(url).then((source) => {
        if (ctx.loop !== this.pageEventLoop || this.disposed) return;
        if (!source) { fire('error'); return; }
        run(source, `inserted script ${url}`, el);
        fire('load');
        this.requestReflow();
      }, () => fire('error'));
    }
  }
  private _lastStylesheet: Css5Stylesheet | null = null;

  /**
   * Collect all elements with _dirtyStyle === true in the DOM tree.
   */
  private collectDirtyNodes(doc: DomDocument): DomElement[] {
    const result: DomElement[] = [];
    const walk = (nodes: readonly DomNode[]): void => {
      for (const n of nodes) {
        if (n.nodeType === 'element') {
          const el = n as DomElement;
          if (el._dirtyStyle) result.push(el);
          walk(el.children);
        }
      }
    };
    walk(doc.children);
    return result;
  }

  /**
   * Build a single StyleableElement wrapper for an element (for incremental recalc).
   *
   * Walks up to the topmost element so the built subtree contains the full
   * ancestor chain (needed for CSS inheritance), then descends to return the
   * styleable matching `el`. This avoids the mutual parent↔child recursion that
   * previously overflowed the call stack. `nodes` is shared across one restyle pass: each dirty element rebuilt the
   * whole document's tree, so restyling k elements cost k full walks (14% of CNN's load on the Pad).
   */
  private buildSingleStyleable(el: DomElement, nodes = new WeakMap<DomElement, StyleableElement>()): StyleableElement {
    const cached = nodes.get(el);
    if (cached) return cached;
    let top = el;
    while (top.parent?.nodeType === 'element') top = top.parent as DomElement;

    const build = (node: DomElement, parent: StyleableElement | null): StyleableElement => {
      const styleable: StyleableElement = {
        tagName: node.tagName,
        attributes: node.attributes,
        parent,
        children: [],
        ...selectorFacts(node),
      };
      nodes.set(node, styleable);
      styleable.children = node.children
        .filter((c): c is DomElement => c.nodeType === 'element')
        .map(c => build(c, styleable));
      return styleable;
    };

    build(top, null);
    return nodes.get(el)!;
  }

  /**
   * Executes all scripts found in the DOM tree — both inline and external.
   *
   * Per the WHATWG spec:
   *   1. Blocking scripts (no defer/async): execute synchronously in document
   *      order, pausing HTML parsing. External scripts are fetched first.
   *   2. defer scripts: execute after DOM parsing completes, in document order.
   *   3. async scripts: execute as soon as they finish downloading, regardless
   *      of DOM state.
   *
   * This implementation:
   *   - Executes inline scripts synchronously (already in DOM)
   *   - Fetches external scripts via ResourceLoader and executes them
   *   - Collects defer scripts and runs them after all blocking scripts
   *   - Fires async scripts immediately after fetch (best-effort)
   */
  private async executeAllScripts(
    doc: DomDocument,
    baseUrl: string,
    signal: AbortSignal,
  ): Promise<void> {
    const { domTree, resourceLoader, scriptEnforcer } = this.deps;
    this.pageEventLoop = null; // never dispatch into the previous page's scripts
    this.insertedScripts?.env.dispose?.(); // and let them be collected
    this.insertedScripts = null;
    // Data blocks (`type="application/ld+json"`, templates, import maps) are not scripts: they were
    // being run as JavaScript (and fetched, when they had a src). `nomodule` scripts are the fallback for browsers
    // without modules: skipped, as browsers with modules do.
    const allScripts = domTree.getElementsByTagName('script');
    const scripts = allScripts.filter((el) => {
      const type = (el.attributes.get('type') ?? '').trim().toLowerCase();
      return (!type || /javascript|ecmascript|^module$/.test(type)) && !el.attributes.has('nomodule');
    });
    const importMap = readImportMap(allScripts);
    if (scripts.length === 0) return;

    // Canonical page origin for CSP lookups and CORS checks (scheme://host[:port]).
    const origin = parseOrigin(baseUrl);

    const eventLoop = new JsEventLoop();
    this.pageEventLoop = eventLoop;
    eventLoop.onWake = () => this.schedulePagePump();
    // One global environment per page: what one script defines (e.g. a library)
    // must be visible to the scripts after it, as in a browser.
    const env = createGlobalEnv(
      doc, domTree, eventLoop, this.deps.controller, undefined,
      this.deps.resourceEnforcer, scriptEnforcer, origin, this.deps.htmlParser,
      this.deps.storageDir, this.deps.corsEngine,
      () => ({ ...this.viewport, dpr: this.dpr }),
    );

    // Scripts the page adds later (injected ad/analytics loaders, lazy widgets) run from here on.
    // ES modules: their files go through the same checks as external scripts.
    const modules = new ModuleLoader(env, eventLoop, {
      baseUrl,
      importMap,
      fetchSource: (u) => {
        const url = allowedScriptUrl(u);
        return url ? (downloads.get(url) ?? this.scriptPrefetch.get(url) ?? resourceLoader.loadScript(url)) : Promise.reject(new Error(`Blocked module script: ${u}`));
      },
    });
    this.insertedScripts = { loop: eventLoop, env, doc, handled: new Set(allScripts), allowed: (src) => allowedScriptUrl(src), modules };

    // Images a script points somewhere while they are off the page (`new Image().src = …`: preloaders, format tests)
    // load and fire load / error. They were never fetched, so code waiting on onload stalled: Bing's image of the day.
    this.imageSrcOff?.();
    this.imageSrcOff = domTree.onMutation?.((change) => {
      if (change.type === 'attributes' && change.attributeName === 'src') this.loadOffPageImage(change.target as DomElement, baseUrl, eventLoop);
    }) ?? null;

    type Entry = { source: string; inline: boolean; nonce?: string; url?: string; el: DomElement };
    const blockingScripts: Entry[] = [];
    const deferScripts: Entry[] = [];
    const asyncScripts: Entry[] = [];
    /** `type="module"`: deferred by default, run after the defer scripts in document order. */
    const moduleScripts: Entry[] = [];

    // Start every allowed external script's download at once (each URL once), then take them in
    // document order below. Awaiting each download before starting the next made a page's script
    // fetches strictly sequential: Netflix spent 22 s and BBC 6 s of "scripts" waiting on the network.
    const allowedScriptUrl = (src: string): string | null => this.scriptUrlFor(src, baseUrl);
    const downloads = new Map<string, Promise<string>>();
    for (const script of scripts) {
      const src = script.attributes.get('src');
      const url = src === undefined ? null : allowedScriptUrl(src);
      if (url && !downloads.has(url)) {
        const download = this.scriptPrefetch.get(url) ?? resourceLoader.loadScript(url);
        download.catch(() => { /* reported where it is awaited */ });
        downloads.set(url, download);
      }
    }

    // Categorize scripts
    for (const script of scripts) {
      // Check if signal is already aborted
      if (signal.aborted) break;

      const hasSrc = script.attributes.has('src');
      const isDefer = script.attributes.has('defer');
      const isAsync = script.attributes.has('async');
      const isModule = (script.attributes.get('type') ?? '').trim().toLowerCase() === 'module';

      if (hasSrc) {
        const src = script.attributes.get('src') ?? '';
        const fullUrl = PageRenderer.resolveUrl(src, baseUrl);
        const security = this.deps.securityLayer;

        if (security) {
          const check = security.checkSubresource(baseUrl, fullUrl, 'script');
          if (!check.allowed) {
            console.warn(
              `[Security] Blocked external script: ${fullUrl} (${check.reason ?? 'denied'})`,
            );
            continue;
          }
        }

        // CSP script-src for an external script is decided by its URL (not as inline code).
        if (scriptEnforcer) {
          const check = scriptEnforcer.checkExternalScript(fullUrl, origin, baseUrl);
          if (!check.allowed) {
            console.warn(`[CSP] Blocked external script: ${fullUrl} (${check.reason})`);
            continue;
          }
        }

        try {
          const source = await (downloads.get(fullUrl) ?? resourceLoader.loadScript(fullUrl));

          if (security) {
            const integrity = script.attributes.get('integrity');
            if (integrity && integrity.trim() !== '') {
              const verified = security.verifySubresourceIntegrity(integrity, source);
              if (verified.state === 'invalid' && security.subresourceIntegrity.isEnforce()) {
                console.warn(
                  `[Security] SRI integrity mismatch blocked script: ${fullUrl}`,
                );
                continue;
              }
            }
          }

          const entry: Entry = { source, inline: false, url: fullUrl, el: script };
          if (isModule) {
            moduleScripts.push(entry);
          } else if (isAsync) {
            asyncScripts.push(entry);
          } else if (isDefer) {
            deferScripts.push(entry);
          } else {
            blockingScripts.push(entry);
          }
        } catch (err) {
          console.error(
            `[ScriptEngine] Failed to fetch external script: ${fullUrl}`,
            err instanceof Error ? err.message : err,
          );
        }
      } else {
        // Inline script — extract text content
        let source = '';
        for (const child of script.children) {
          if (child.nodeType === 'text') {
            source += (child as unknown as { text: string }).text;
          }
        }
        source = source.trim();
        if (source === '') continue;

        // Inline scripts without defer/async are blocking by default; an inline module is deferred
        (isModule ? moduleScripts : blockingScripts).push({ source, inline: true, nonce: script.attributes.get('nonce') ?? undefined, el: script });
      }
    }

    // ponytail: one total budget per page (each script is also capped at 5 s by the
    // interpreter); scripts past it are skipped. Upgrade path: yield and resume later.
    const deadline = Date.now() + PAGE_SCRIPT_BUDGET_MS;
    let skipped = 0;
    const run = (entry: Entry, kind: string): void => {
      if (Date.now() > deadline) { skipped++; return; }
      if (entry.inline && scriptEnforcer) {
        const check = scriptEnforcer.checkInlineScript(entry.source, origin, baseUrl, entry.nonce);
        if (!check.allowed) {
          console.warn(`[CSP] Blocked ${kind} script: ${check.reason}`);
          return;
        }
      }
      const started = Date.now();
      setCurrentScript(entry.el);
      let result: ReturnType<typeof runJS>;
      try { result = runJS(entry.source, { document: doc, domTree, eventLoop, globalEnv: env, htmlParser: this.deps.htmlParser }); } finally { setCurrentScript(null); }
      const took = Date.now() - started;
      if (took > 500) console.warn(`[ScriptEngine] Slow ${kind} script: ${took} ms, ${entry.source.length} chars, ${entry.url ?? 'inline'}`);
      if (result.error) {
        console.error(`[ScriptEngine] Error executing ${kind} script: ${result.error.message}${errorAt(result.error, entry.url)}`);
      }
    };

    // 1. Blocking scripts in document order, 2. defer scripts (after the DOM is
    //    parsed), 3. async scripts (best-effort: already downloaded by now).
    // Between scripts the thread is handed back (a macrotask), so a newly typed address can abort
    // the page: running them back to back held the thread through the whole set, and on the
    // tablet a page typed during GitHub's scripts waited a minute to start.
    const yieldThread = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    for (const [list, kind] of [[blockingScripts, 'blocking'], [deferScripts, 'defer']] as const) {
      for (const entry of list) {
        await yieldThread();
        if (signal.aborted) return;
        run(entry, kind);
      }
    }
    for (const entry of moduleScripts) {
      await yieldThread();
      if (signal.aborted) return;
      if (Date.now() > deadline) { skipped++; continue; }
      if (entry.inline && scriptEnforcer && !scriptEnforcer.checkInlineScript(entry.source, origin, baseUrl, entry.nonce).allowed) {
        console.warn('[CSP] Blocked module script');
        continue;
      }
      const report = (err: unknown) => console.error(`[ScriptEngine] Error executing module script: ${moduleError(err, entry.url)}`);
      try {
        await modules.runScript(entry.inline ? null : entry.url!, entry.inline ? entry.source : undefined, report);
      } catch (err) {
        report(err);
      }
    }
    for (const entry of asyncScripts) {
      await yieldThread();
      if (signal.aborted) return;
      run(entry, 'async');
    }
    // 4. DOMContentLoaded, then load. Neither was ever fired, so scripts that wire their UI there
    //    (httpforever's theme and colour buttons) registered no handlers and taps did nothing.
    // ponytail: load fires with DOMContentLoaded, before images finish; it should wait for them.
    if (!signal.aborted && blockingScripts.length + deferScripts.length + moduleScripts.length + asyncScripts.length > 0) {
      const ready = runJS(
        "document.dispatchEvent(new Event('DOMContentLoaded', { bubbles: true }));" +
        "window.dispatchEvent(new Event('load'));" +
        "if (typeof window.onload === 'function') window.onload(new Event('load'));",
        { document: doc, domTree, eventLoop, globalEnv: env, htmlParser: this.deps.htmlParser },
      );
      if (ready.error) console.error(`[ScriptEngine] Error in a DOMContentLoaded/load listener: ${ready.error.message}`);
    }
    if (!signal.aborted) this.runInsertedScripts();
    if (skipped > 0) {
      console.warn(`[ScriptEngine] Page script budget (${PAGE_SCRIPT_BUDGET_MS} ms) used up; skipped ${skipped} script(s) on ${baseUrl}`);
    }
  }

  /**
   * Simple URL resolution — resolves a relative URL against a base.
   */
  private static resolveUrl(relative: string, base: string): string {
    // A protocol-relative `//host/path` takes the page's scheme (it was returned as is, an address
    // fetch can't use: programiz's AdSense script `//pagead2.googlesyndication.com/...`).
    if (relative.startsWith('http://') || relative.startsWith('https://')) {
      return relative;
    }
    try {
      return new URL(relative, base).href;
    } catch {
      return relative;
    }
  }

  /**
   * Converts legacy CssRule[] (string selectors) into a CssStylesheet
   * that the CSS5 cascade engine can consume.
   */
  private buildCss5Stylesheet(cssParser: ICssParser, rules: readonly CssRule[]): Css5Stylesheet {
    const css5Rules: Css5Rule[] = [];
    const parser = (cssParser as CssParser).getCss5Parser();

    let order = 0;
    for (const rule of rules) {
      if (rule.selector === '__external__') continue;
      if (rule.selector === '__layer_order__') {
        css5Rules.push({ type: 'layer-order', names: rule.layerNames ?? [] });
        continue;
      }

      // @keyframes rules (selector === '') are carried through the legacy
      // CssRule[] pipe so the animator can resolve them at runtime.
      if (rule.keyframes) {
        css5Rules.push({
          type: 'keyframes',
          name: rule.keyframes.name,
          keyframes: rule.keyframes.frames.map((kf) => ({
            selectors: kf.selectors,
            declarations: Array.from(kf.declarations.entries()).map(([property, value]) => ({
              property,
              value,
              important: false,
            })),
          })),
        });
        continue;
      }

      const selector = parser.parseSelector(rule.selector);
      if (!selector) continue;

      const styleRule: CssStyleRule = {
        type: 'style',
        selectors: [selector],
        declarations: Array.from(rule.declarations.entries()).map(([prop, value]) => ({
          property: prop,
          value,
          // `!important` was hard-coded false, so no stylesheet !important ever beat anything.
          important: rule.important?.has(prop) ?? false,
        })),
        specificity: { id: rule.specificity.id, a: rule.specificity.class, b: rule.specificity.tag },
        sourceOrder: order++,
        sourceUrl: rule.sourceUrl,
      };
      // Re-wrap @media rules so the cascade evaluates them against the viewport.
      let wrapped: Css5Rule = styleRule;
      for (const mediaQueries of [...(rule.media ?? [])].reverse()) {
        wrapped = { type: 'media', mediaQueries, rules: [wrapped] };
      }
      if (rule.layer) wrapped = { type: 'layer', names: [rule.layer], rules: [wrapped] };
      css5Rules.push(wrapped);
    }

    return { rules: css5Rules, url: null };
  }

  /**
   * Builds a StyleableElement tree mirroring the DOM tree.
   * Construction is bottom-up: children are built first, then the parent
   * is created with correct child/parent pointers.
   */
  private buildStyleableTree(
    domNodes: readonly DomNode[],
    parentStyleable: StyleableElement | null,
  ): StyleableElement[] {
    const result: StyleableElement[] = [];

    for (const node of domNodes) {
      if (node.nodeType !== 'element') continue;
      const el = node as DomElement;

      // Build children first (bottom-up construction).
      const childStyleables = this.buildStyleableTree(el.children, null);

      const styleable: StyleableElement = {
        tagName: el.tagName,
        attributes: el.attributes,
        parent: parentStyleable,
        children: childStyleables,
        ...selectorFacts(el),
      };

      // Fix children's parent pointers to point to this node.
      for (const child of childStyleables) {
        child.parent = styleable;
      }

      result.push(styleable);
    }

    return result;
  }

  /**
   * Recursively computes and applies CSS styles to every element in the DOM tree.
   * Walks top-down so parent computed styles can be passed for inheritance.
   */
  private svgPass: Promise<void> | null = null;
  private lazyLoader: LazyLoader | null = null;
  private svgMutationOff: (() => void) | null = null;
  private imageSrcOff: (() => void) | null = null;

  /** An off-page `<img>` whose src a script set: fetched and decoded like a CSS image, then load or error fires. */
  private loadOffPageImage(el: DomElement, base: string, loop: JsEventLoop): void {
    if (el.nodeType !== 'element' || el.tagName.toLowerCase() !== 'img' || this.deps.domTree.isConnected(el)) return;
    const src = el.attributes.get('src')?.trim();
    if (!src) return;
    // Only if it is still this page, and still this image's address (a later src replaces the request).
    const fire = (type: 'load' | 'error'): void => {
      if (loop === this.pageEventLoop && !this.disposed && el.attributes.get('src')?.trim() === src) this.dispatchPageEvent(el, type);
    };
    let url: string;
    try { url = new URL(src, base).href; } catch { fire('error'); return; }
    this.cssImageFetch(url, { width: 300, height: 150 }).then((img) => { // the size only scales an SVG
      if (!img) { fire('error'); return; }
      el.imageData = img.image;
      el.loadingState = 'loaded';
      fire('load');
    }, () => fire('error'));
  }
  private readonly svgDecode: SvgDecode = (markup) => this.deps.svgDecode
    ? this.deps.svgDecode(markup)
    : new ImageDecoder().decode(new TextEncoder().encode(markup), 'image/svg+xml');

  private readonly cssImageCache = new Map<string, Promise<CssImage | null>>();
  /** Loads and decodes a CSS image (`data:` URLs decoded here; SVGs at the box size). */
  private readonly cssImageFetch: CssImageFetch = async (url, size) => {
    let bytes: Uint8Array, type: string;
    const data = url.startsWith('data:') ? decodeDataUrl(url) : null;
    if (data) ({ bytes, type } = data);
    else {
      if (!/^https?:/i.test(url)) return null;
      const res = await this.deps.resourceLoader.loadImage(url);
      if (!res || res.error || !res.bodyBinary) return null;
      bytes = res.bodyBinary instanceof Uint8Array ? res.bodyBinary : new Uint8Array(res.bodyBinary as ArrayBuffer);
      type = res.contentType ?? '';
    }
    const decoded = await this.imageDecoder.decode(bytes, type, size);
    if (!decoded) return null;
    const image = { data: decoded.data, width: decoded.width, height: decoded.height, colorSpace: 'srgb' } as unknown as ImageData;
    // A raster image's natural size is its pixels; an SVG's is its own (the decoder scaled it up).
    return { image, width: decoded.naturalWidth ?? decoded.width, height: decoded.naturalHeight ?? decoded.height };
  };
  private readonly imageDecoder = new ImageDecoder();

  /** CSS counters during the full style pass (null otherwise: incremental restyles keep their text). */
  private counters: Counters | null = null;

  /** The element's ::before / ::after boxes (generated-content.ts); they were never rendered. */
  private applyPseudoElements(
    el: DomElement,
    styleable: StyleableElement,
    stylesheet: Css5Stylesheet,
    computed: Map<string, string>,
    containerWidth: number,
    containerHeight: number,
  ): void {
    const counters = this.counters ?? undefined;
    if (counters) applyCounterProperties(computed, counters);
    for (const pseudo of ['before', 'after'] as const) {
      const style = computePseudoElementStyles(styleable, pseudo, stylesheet, this.viewport, computed);
      if (style && counters) applyCounterProperties(style, counters);
      const box = style ? makePseudoElement(el, pseudo, style, counters)
        : pseudo === 'before' ? insideMarker(el, computed) : null;
      if (box) box.usedStyle = buildUsedStyle(box.computedStyle!, containerWidth, containerHeight, 16);
      // A new (or removed) generated box only gets a place when its host is laid out again.
      if (box || (pseudo === 'before' ? el.pseudoBefore : el.pseudoAfter)) this.deps.domTree.markDirty(el, 'layout');
      if (pseudo === 'before') el.pseudoBefore = box;
      else el.pseudoAfter = box;
    }
  }

  private applyStylesRecursive(
    domNodes: readonly DomNode[],
    styleables: readonly StyleableElement[],
    stylesheet: Css5Stylesheet,
    parentComputed: Map<string, string> | null,
    containerWidth: number,
    containerHeight: number,
    domTree: IDomTree,
  ): void {
    let i = 0;
    for (const node of domNodes) {
      if (node.nodeType !== 'element') continue;
      const el = node as DomElement;
      const styleable = styleables[i++];

      const computed = computeComputedStyles(
        styleable,
        stylesheet,
        this.viewport,
        parentComputed ?? undefined,
      );
      if (!parentComputed) applyDarkCanvasText(computed);
      domTree.setComputedStyle(el, computed);

      // Build used style for faster layout
      const used = buildUsedStyle(computed, containerWidth, containerHeight, 16);
      domTree.setUsedStyle(el, used);
      this.applyPseudoElements(el, styleable, stylesheet, computed, containerWidth, containerHeight);

      // Recurse into children with this element's computed styles as parent.
      this.applyStylesRecursive(
        el.children,
        styleable.children,
        stylesheet,
        computed,
        containerWidth,
        containerHeight,
        domTree,
      );
    }
  }

  /**
   * Fetches and rasterizes each `<iframe src=…>` child document in the given
   * DOM tree into the iframe element's `imageData` so the parent paint pass
   * composites the embedded page. Returns the number of iframes rendered.
   */
  private async renderIframeChildren(doc: DomDocument, baseUrl: string): Promise<number> {
    const iframes: DomElement[] = [];
    const walk = (nodes: readonly DomNode[]): void => {
      for (const node of nodes) {
        if (node.nodeType !== 'element') continue;
        const el = node as DomElement;
        if (el.tagName.toLowerCase() === 'iframe') iframes.push(el);
        walk(el.children);
      }
    };
    walk(doc.children);
    if (iframes.length === 0) return 0;

    let rendered = 0;
    for (const iframe of iframes) {
      const src = iframe.attributes.get('src');
      if (!src) continue;
      try {
        const absolute = new URL(src, baseUrl).toString();
        const res = await this.deps.resourceLoader.loadResource(absolute, 'document');
        if (res.error || !res.body) continue;

        // Size the embedded frame from the room inside the iframe's laid-out box: it is drawn there, and stretched if it has another size.
        const box = this.deps.layoutEngine.getLayoutBox(iframe.domId);
        const width = Math.max(1, Math.round(box ? box.width - box.borderLeft - box.borderRight - box.paddingLeft - box.paddingRight : 400));
        const height = Math.max(1, Math.round(box ? box.height - box.borderTop - box.borderBottom - box.paddingTop - box.paddingBottom : 200));

        const imageData = this.renderNestedDocument(res.body, absolute, width, height);
        if (imageData) {
          iframe.imageData = imageData;
          iframe.loadingState = 'loaded';
          rendered++;
        }
      } catch {
        // Ignore iframe fetch/render failures; the frame stays blank.
      }
    }
    return rendered;
  }

  /**
   * Renders a standalone HTML document (iframe child page) through a fresh
   * parse → style → layout → paint sub-pipeline. Returns its first screen of
   * width × height CSS px, with the pixels of the screen, or null on failure.
   */
  private renderNestedDocument(
    body: string,
    url: string,
    width: number,
    height: number,
  ): ImageData | null {
    try {
      const htmlParser = new HtmlParser();
      const cssParser = new CssParser();
      const domTree = new DomTree();
      const layoutEngine = new LayoutEngine();
      const paintEngine = new PaintEngine();

      const parseResult = htmlParser.parse(body, url);
      setQuirksMode(!parseResult.document.doctype);
      const doc = domTree.buildFromHtml(parseResult.document);

      const rules = cssParser.extractStylesFromDocument(parseResult.document);
      const stylesheet = this.buildCss5Stylesheet(cssParser, rules);
      const rootStyleables = this.buildStyleableTree(doc.children, null);
      this.applyStylesRecursive(
        doc.children,
        rootStyleables,
        stylesheet,
        null,
        width,
        height,
        domTree,
      );

      layoutEngine.layout(doc, domTree, { viewportWidth: width, viewportHeight: height });
      paintEngine.updateConfig({ width, height, backgroundColor: '#ffffff' });
      paintEngine.paint(doc);
      if (!hasCanvas()) return paintEngine.rasterize();
      // At most 16 million pixels (64 MB): a frame as tall as a long page is drawn less finely.
      const density = Math.max(1, Math.min(this.dpr, Math.sqrt(2 ** 24 / (width * height))));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(width * density);
      canvas.height = Math.round(height * density);
      const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true })!;
      paintEngine.drawTo(ctx, density);
      return ctx.getImageData(0, 0, canvas.width, canvas.height);
    } catch {
      return null;
    }
  }

  // ── Public Accessors ─────────────────────────────────────────────────────

  /**
   * Gets the DOM tree instance.
   */
  getDomTree(): IDomTree {
    return this.deps.domTree;
  }

  /**
   * Gets the layout engine instance.
   */
  getLayoutEngine(): ILayoutEngine {
    return this.deps.layoutEngine;
  }

  /** The document of the page the renderer holds (null until a document has been parsed). */
  getDocument(): DomDocument | null {
    return this.deps.domTree.getDocument() ?? null;
  }

  /**
   * Gets the paint engine instance.
   */
  getPaintEngine(): IPaintEngine {
    return this.deps.paintEngine;
  }

  /**
   * Gets the resource loader instance.
   */
  getResourceLoader(): IResourceLoader {
    return this.deps.resourceLoader;
  }

  /**
   * Gets the resource prioritizer instance.
   */
  getPrioritizer(): ResourcePrioritizer {
    return this.deps.prioritizer;
  }

  /**
   * Gets the incremental reflow/repaint controller for the current document,
   * or null if render() has not completed yet.
   */
  getReflowController(): ReflowRepaintController | null {
    return this.reflowController;
  }

  private pumpTimer: ReturnType<typeof setTimeout> | null = null;
  private pumpAt = Infinity;

  /**
   * Arrange for the page's queued work (timers, settled fetches/promises) to run. Nothing ran the
   * page's event loop after load, so setTimeout/setInterval callbacks never fired and promise
   * callbacks from fetch responses waited forever.
   */
  private schedulePagePump(): void {
    const loop = this.pageEventLoop;
    if (!loop || this.disposed) return;
    const wait = loop.microtaskCount + loop.nextTickCount > 0 ? 0 : loop.timeUntilNext();
    if (!Number.isFinite(wait)) return;
    const at = Date.now() + wait;
    if (this.pumpTimer && at >= this.pumpAt) return;
    if (this.pumpTimer) clearTimeout(this.pumpTimer);
    this.pumpAt = at;
    this.pumpTimer = setTimeout(() => this.pumpPage(loop), Math.min(wait, 0x7fffffff));
    (this.pumpTimer as { unref?: () => void }).unref?.(); // Node: page timers must not keep the process alive
  }

  /** Run what is due on the page's event loop, then repaint if the scripts changed the DOM. */
  private pumpPage(loop: JsEventLoop): void {
    this.pumpTimer = null;
    this.pumpAt = Infinity;
    if (loop !== this.pageEventLoop || this.disposed) return;
    const mutations = () => this.deps.domTree.mutationCount ?? this.deps.domTree.getMutations().length;
    const before = mutations();
    loop.runWithInterpreter(() => {
      // Due timers, a bounded number per pump so a tight setInterval cannot starve the UI.
      for (let i = 0; i < 50; i++) {
        loop.runOnce(Date.now());
        if (loop.pendingCount === 0 || loop.timeUntilNext() > 0) break;
      }
    });
    if (mutations() !== before) { this.runInsertedScripts(); this.requestReflow(); }
    this.schedulePagePump();
  }

  /** Loads the lazy pictures and frames near the screen: nothing below the first screen ever loaded, however far one scrolled. */
  loadVisible(): void {
    this.lazyLoader?.setScroll(0, this.deps.paintEngine.getScroll().y);
  }

  /** Stops the shown page's scripts: its timers, animation frames and queued callbacks never run again. */
  stopPageScripts(): void {
    this.lazyLoader?.dispose();
    this.lazyLoader = null;
    this.insertedScripts?.env.dispose?.();
    this.insertedScripts = null;
    this.pageEventLoop?.clear();
    this.pageEventLoop = null;
    if (this.pumpTimer) clearTimeout(this.pumpTimer);
    this.pumpTimer = null;
    this.pumpAt = Infinity;
  }

  /** Redraw one element whose look changed outside layout (a form control's checked state). */
  repaintElement(el: DomElement): void {
    // A control's state changed (a tapped checkbox): `:checked + label` rules must restyle too.
    this.deps.domTree.markStyleDirtyFrom?.(el);
    this.reflowController?.invalidatePaint(el);
    this.requestReflow();
  }

  /** Fires a UI event (e.g. a tap's click) into the page's scripts, then repaints what they changed. */
  dispatchPageEvent(el: DomElement, type: string): boolean {
    const fire = (): boolean => dispatchDomEvent(el, type, this.deps.domTree);
    const notCanceled = this.pageEventLoop ? this.pageEventLoop.runWithInterpreter(fire) : fire();
    this.reflowController?.invalidatePaint(el);
    this.requestReflow();
    return notCanceled;
  }

  /**
   * Request an incremental reflow+repaint of the current document.
   * Coalesced by the controller's FrameScheduler — safe to call repeatedly.
   */
  requestReflow(): void {
    const doc = this.deps.domTree.getDocument();
    if (!this.reflowController || !doc) return;
    this.reflowController.invalidateLayout(doc);
    this.reflowController.requestFrame();
  }

  // ── Dispose ──────────────────────────────────────────────────────────────

  /** Stops the shown page's reflow frames, transitions and DOM-change listener (initReflowController starts them). */
  private stopFrameLoop(): void {
    setAnimationRuntime(null);
    this.transitionEngine?.dispose();
    this.transitionEngine = null;
    this.reflowController?.dispose();
    this.reflowController = null;
    this.svgMutationOff?.();
    this.svgMutationOff = null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.pumpTimer) clearTimeout(this.pumpTimer);
    this.pumpTimer = null;
    this.stopFrameLoop();
    this.imageSrcOff?.();
    this.imageSrcOff = null;
    this.insertedScripts?.env.dispose?.();
    this.insertedScripts = null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// EXPORTS
// ─────────────────────────────────────────────────────────────────────────────

export { PageLoader } from './page-loader';
export { PageRenderer };
export type { PageRendererDependencies };
