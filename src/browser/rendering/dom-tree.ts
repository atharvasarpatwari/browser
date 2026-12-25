import type { IDisposable } from '../../app/dependency-container';
import type { HtmlDocument, HtmlElement, HtmlNode } from './html-parser';
import { NodeType } from './html-parser';
import { querySelector as css5QuerySelector, querySelectorAll as css5QuerySelectorAll, type SelectableElement } from './css5/selector';
import { CssParser as Css5Parser } from './css5/parser';
import { getInheritedProperties } from './css5/property-definitions';

type DomNodeType = 'document' | 'element' | 'text' | 'comment';

interface DomNode {
  readonly domId: string;
  readonly nodeType: DomNodeType;
  readonly parent: DomNode | null;
  readonly children: DomNode[];
  _dirtyStyle: boolean;
  _dirtyLayout: boolean;
  _dirtyPaint: boolean;
  /** Style-dirty for itself only (an inline-style change): its subtree is restyled only if what it passes down changes. */
  _styleSelf?: boolean;
}

/** How far an attribute change can restyle: nothing, the element alone, or it, its subtree and later siblings. */
type StyleScope = 'none' | 'self' | 'subtree';

interface DomElement extends DomNode {
  readonly nodeType: 'element';
  readonly tagName: string;
  readonly attributes: ReadonlyMap<string, string>;
  computedStyle: Map<string, string> | null;
  usedStyle: UsedStyle | null;
  layoutBox: LayoutBox | null;
  /** Decoded image data (populated after lazy load completes). */
  imageData: ImageData | null;
  /** Natural dimensions of the image (populated after load). */
  naturalWidth: number;
  naturalHeight: number;
  /** The loaded image has a shape but no size (an SVG with only a viewBox): it fills the line, whatever naturalWidth says. */
  ratioOnly?: boolean;
  /** Lazy loading state. */
  loadingState: 'none' | 'lazy' | 'loading' | 'loaded' | 'error';
  /** A form control's current value once typed or set by script (null/undefined: its initial value). */
  formValue?: string | null;
  /** A checkbox/radio's checked state once toggled (undefined: the `checked` attribute). */
  formChecked?: boolean;
  /** It had an inline `onclick`: Nova runs none, and leaves them out. */
  onclickRemoved?: boolean;
  /** Cached will-change computed value (populated by CSS cascade). */
  willChange: string | null;
  /** Generated ::before / ::after boxes. Not DOM children: scripts, textContent and queries never see them. */
  pseudoBefore?: DomElement | null;
  pseudoAfter?: DomElement | null;
}

/** A node's children as boxes for layout and paint: its ::before, its DOM children, its ::after; and anonymous boxes, see WRAPPER. */
function boxChildren(node: DomNode): readonly DomNode[] {
  const el = node as DomElement;
  // A closed <details> shows only its summary: its other elements are display:none (cascade), but
  // bare text in it ("<details><summary>More</summary>Body text</details>") was still rendered.
  if ((el.tagName === 'details' || el.tagName === 'DETAILS') && !el.attributes?.has('open')) {
    return node.children.filter((c) => c.nodeType === 'element');
  }
  // A display:contents element is replaced by its children (CSS Display §2.5). It was laid out as
  // one box, so the items of a flex or grid wrapped in it became a single item.
  // Declarative shadow DOM: a host whose first element is `<template shadowrootmode>` renders that
  // template's content (its shadow tree), not its own children (HTML §4.12.3); `<slot>`s in it show
  // the host children assigned to them.
  const shadow = shadowTemplateOf(el);
  let kids: readonly DomNode[] = shadow ? shadow.children : node.children;
  if (kids.some(isSlot)) kids = kids.flatMap((c) => (isSlot(c) ? slotted(c as DomElement) : [c]));
  if (kids.some(isContents)) kids = kids.flatMap((c) => (isContents(c) ? boxChildren(c) : [c]));
  if (el.pseudoBefore || el.pseudoAfter) kids = [...(el.pseudoBefore ? [el.pseudoBefore] : []), ...kids, ...(el.pseudoAfter ? [el.pseudoAfter] : [])];
  return wrapLoose(el, kids);
}

const isContents = (n: DomNode): boolean => n.nodeType === 'element' && (n as DomElement).computedStyle?.get('display') === 'contents';

/** The `<template shadowrootmode>` that gives `el` a declarative shadow root, if any. */
function shadowTemplateOf(el: DomElement): DomElement | null {
  for (const c of el.children ?? []) {
    if (c.nodeType !== 'element') continue;
    const t = c as DomElement;
    if (t.tagName?.toLowerCase() === 'template' && (t.attributes?.has('shadowrootmode') || t.attributes?.has('shadowroot'))) return t;
    if (!/^(style|script|link|meta)$/i.test(t.tagName ?? '')) return null;
  }
  return null;
}

const isSlot = (n: DomNode): boolean => n.nodeType === 'element' && (n as DomElement).tagName?.toLowerCase() === 'slot';

/**
 * What a `<slot>` renders (it is display: contents): the host's children assigned to it, by
 * `slot="name"` or, for the default slot, the children without one; else its fallback content.
 */
function slotted(slot: DomElement): readonly DomNode[] {
  let template: DomElement | null = null;
  for (let p = slot.parent as DomElement | null; p; p = p.parent as DomElement | null) {
    if (p.nodeType === 'element' && shadowTemplateOf(p.parent as DomElement ?? ({} as DomElement)) === p) { template = p; break; }
  }
  const host = template?.parent as DomElement | null | undefined;
  if (!template || !host) return slot.children;
  const name = slot.attributes.get('name') ?? '';
  const assigned = host.children.filter((c) => c !== template && (c.nodeType === 'element'
    ? ((c as DomElement).attributes.get('slot') ?? '') === name
    : name === '' && c.nodeType === 'text'));
  return assigned.length > 0 ? assigned : slot.children;
}

/** Text that takes room: not only spaces and line breaks (a no-break space does count). */
const isVisibleText = (n: DomNode): boolean => n.nodeType === 'text' && /[^ \t\r\n\f]/.test((n as DomTextNode).text ?? '');

/**
 * The anonymous box that a box of each display puts around a run of children that can't stand in it alone:
 * text in a flex or grid container (CSS Flexbox §4, Grid §6), anything but its own parts in a table, a row group or a row,
 * and parts of a table anywhere else (CSS 2.2 §17.2.1). Layout took element children only, so `<a style="display:flex">Label</a>`
 * painted no text at all, and later the same went for `display: table` and for a row whose cells are blocks.
 * ponytail: parts of a table inside an inline box still flow as inlines.
 */
const WRAPPER: ReadonlyMap<string, string> = new Map([
  ...['flex', 'inline-flex', 'grid', 'inline-grid'].map((d) => [d, 'block'] as const),
  ...['table', 'inline-table', 'table-row-group', 'table-header-group', 'table-footer-group', 'table-row'].map((d) => [d, 'table-cell'] as const),
  ...['block', 'list-item', 'flow-root', 'inline-block', 'table-cell', 'table-caption'].map((d) => [d, 'table'] as const),
]);

/** Whether `child` needs the `wrapper` in a box of display `parent`. */
function isLoose(child: DomNode, parent: string, wrapper: string): boolean {
  if (child.nodeType !== 'element') return wrapper !== 'table' && isVisibleText(child);
  const d = (child as DomElement).computedStyle?.get('display') ?? '';
  if (d === 'none' || wrapper === 'block') return false;
  if (wrapper === 'table') return d.startsWith('table-');
  if (parent === 'table-row') return d !== 'table-cell';
  return parent.endsWith('table') ? !d.startsWith('table-') : d !== 'table-row' && d !== 'table-cell'; // layout adds the row around a bare cell
}

/** The anonymous boxes of each display by the first node in them, and their styles by the container's: every walk gets the same box. */
const ANONYMOUS = new Map(['block', 'table', 'table-cell'].map((display) => [display, {
  boxes: new WeakMap<DomNode, DomElement>(), styles: new WeakMap<ReadonlyMap<string, string>, Map<string, string>>(),
}]));

/** The anonymous box of this display around `run`, children of `container`: it inherits the container's style. */
function anonymousBox(display: string, container: DomElement, run: DomNode[]): DomElement {
  const { boxes, styles } = ANONYMOUS.get(display)!;
  let box = boxes.get(run[0]!);
  if (!box) {
    box = {
      domId: `${run[0]!.domId}::${display}`, nodeType: 'element', parent: container, children: [], tagName: '::anonymous', attributes: new Map(),
      computedStyle: null, usedStyle: null, layoutBox: null, imageData: null, naturalWidth: 0, naturalHeight: 0,
      loadingState: 'none', willChange: null, _dirtyStyle: false, _dirtyLayout: true, _dirtyPaint: true,
    } as unknown as DomElement;
    boxes.set(run[0]!, box);
  }
  Object.assign(box, { parent: container, children: run });
  const cs = container.computedStyle;
  if (cs) {
    let style = styles.get(cs);
    if (!style) {
      style = new Map();
      for (const p of getInheritedProperties()) { const v = cs.get(p); if (v !== undefined) style.set(p, v); }
      for (const [k, v] of cs) if (k.startsWith('--')) style.set(k, v);
      style.set('display', display);
      styles.set(cs, style);
    }
    box.computedStyle = style;
  }
  return box;
}

/** `kids` with each run of children that can't stand in `container` alone in an anonymous box. */
function wrapLoose(container: DomElement, kids: readonly DomNode[]): readonly DomNode[] {
  const parent = container.computedStyle?.get('display') ?? '';
  const wrapper = WRAPPER.get(parent);
  if (!wrapper || !kids.some((c) => isLoose(c, parent, wrapper))) return kids;
  const out: DomNode[] = [];
  let run: DomNode[] = [];
  const flush = (): void => { if (run.length > 0) out.push(anonymousBox(wrapper, container, run)); run = []; };
  for (const c of kids) {
    const boxless = c.nodeType === 'element' ? (c as DomElement).computedStyle?.get('display') === 'none' : !isVisibleText(c);
    if (isLoose(c, parent, wrapper)) run.push(c);
    // What has no box doesn't end a run. A space counts after text only, as in Chrome: not beside an element.
    else if (boxless && run.length > 0) { if (wrapper !== 'table' && run[run.length - 1]!.nodeType === 'text') run.push(c); }
    else { flush(); out.push(c); }
  }
  flush();
  return out;
}

/**
 * Every node under `node` for dirty-flag walks: all DOM children (boxed or not) and the generated
 * boxes. A walk that skipped one (a display:contents element, text in a closed details) left its
 * flag set, and markDirty stops at a dirty ancestor, so later changes never reached the top.
 */
function flagChildren(node: DomNode): readonly DomNode[] {
  const el = node as DomElement;
  if (!el.pseudoBefore && !el.pseudoAfter) return node.children;
  return [...(el.pseudoBefore ? [el.pseudoBefore] : []), ...node.children, ...(el.pseudoAfter ? [el.pseudoAfter] : [])];
}

interface DomTextNode extends DomNode {
  readonly nodeType: 'text';
  readonly text: string;
}

interface DomDocument extends DomNode {
  readonly nodeType: 'document';
  readonly parent: null;
  readonly children: DomNode[];
  readonly htmlElement: DomElement | null;
  readonly headElement: DomElement | null;
  readonly bodyElement: DomElement | null;
}

interface LayoutBox {
  x: number;
  y: number;
  width: number;
  height: number;
  readonly marginTop: number;
  readonly marginRight: number;
  readonly marginBottom: number;
  marginLeft: number;
  readonly paddingTop: number;
  readonly paddingRight: number;
  readonly paddingBottom: number;
  readonly paddingLeft: number;
  readonly borderTop: number;
  readonly borderRight: number;
  readonly borderBottom: number;
  readonly borderLeft: number;
  /** Text runs for rendering (populated by inline formatting context). */
  textRuns?: TextRun[];
  /** The pieces it is painted in, when that isn't one box: the lines of an inline element that wraps, the cells of a table row. */
  pieces?: LayoutBox[];
  /** The border it draws, when that isn't its style's: collapsed borders are drawn by a table's cells, never by its rows. */
  borders?: ReadonlyMap<string, string>;
}

/**
 * Pixel-resolved used style values derived from computed style.
 * These values are resolved to absolute pixels at style resolution time
 * so the layout engine can read them without re-resolving.
 */
interface UsedStyle {
  readonly display: string;
  readonly position: string;
  readonly boxSizing: string;
  readonly marginTop: number;
  readonly marginRight: number;
  readonly marginBottom: number;
  readonly marginLeft: number;
  readonly paddingTop: number;
  readonly paddingRight: number;
  readonly paddingBottom: number;
  readonly paddingLeft: number;
  readonly borderTopWidth: number;
  readonly borderRightWidth: number;
  readonly borderBottomWidth: number;
  readonly borderLeftWidth: number;
  readonly borderTopStyle: string;
  readonly borderRightStyle: string;
  readonly borderBottomStyle: string;
  readonly borderLeftStyle: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly minWidth: number;
  readonly minHeight: number;
  readonly maxWidth: number | null;
  readonly maxHeight: number | null;
  readonly fontSize: number;
  readonly lineHeight: number | 'normal';
  readonly fontWeight: number;
  readonly fontFamily: string;
  readonly color: string;
  readonly backgroundColor: string;
  readonly textAlign: string;
  readonly verticalAlign: string;
  readonly float: string;
  readonly clear: string;
  readonly overflowX: string;
  readonly overflowY: string;
  readonly zIndex: number | 'auto';
  readonly opacity: number;
  readonly visibility: string;
  readonly boxShadow: string;
}

/**
 * A positioned text segment for rendering.
 * Stored on LayoutBox by the layout engine for the paint engine to consume.
 */
interface TextRun {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly fontSize: number;
  readonly fontFamily: string;
  /** With the style before it when that is not normal: `italic 700` (fontStyleAndWeight). */
  readonly fontWeight?: string;
  readonly color: string;
  /** The width layout gave this run; the painter fits the glyphs into it so text never overruns its box. */
  readonly width?: number;
  /** text-decoration lines that apply to this run (from its element or a decorating ancestor). */
  readonly decoration?: { readonly underline: boolean; readonly lineThrough: boolean; readonly color: string };
  /** letter-spacing in px: the painter places each character itself. */
  readonly letterSpacing?: number;
}

type DomMutationType =
  | 'nodeInserted' | 'nodeRemoved' | 'attributeChanged'
  | 'textChanged' | 'styleChanged';

/** A DOM change as MutationObserver reports it. */
interface DomChange {
  readonly type: 'childList' | 'attributes' | 'characterData';
  readonly target: DomNode;
  readonly added?: DomNode;
  readonly removed?: DomNode;
  readonly attributeName?: string;
  readonly oldValue?: string | null;
}

interface DomMutation {
  readonly type: DomMutationType;
  readonly targetDomId: string;
  readonly data: Readonly<Record<string, unknown>>;
}

interface IDomTree extends IDisposable {
  buildFromHtml(htmlDoc: HtmlDocument): DomDocument;
  getNodeById(domId: string): DomNode | null;
  getElementById(id: string): DomElement | null;
  getElementsByTagName(tagName: string): readonly DomElement[];
  getElementsByClassName(names: string): readonly DomElement[];
  querySelector(selector: string): DomElement | null;
  /** Matches in document order; `root` (default: the document) can be a detached subtree. */
  querySelectorAll(selector: string, root?: DomElement): readonly DomElement[];
  /** Converts parsed HTML nodes (e.g. an innerHTML fragment) into detached DOM nodes. */
  parseFragment?(nodes: readonly HtmlNode[]): DomNode[];
  insertBefore(parent: DomElement, newChild: DomNode, referenceChild: DomNode | null): void;
  appendChild(parent: DomElement, child: DomNode): void;
  removeChild(parent: DomElement, child: DomNode): void;
  setAttribute(element: DomElement, name: string, value: string): void;
  removeAttribute(element: DomElement, name: string): void;
  setTextContent(node: DomElement | DomTextNode, text: string): void;
  setComputedStyle(element: DomElement, style: ReadonlyMap<string, string>): void;
  setUsedStyle(element: DomElement, used: UsedStyle): void;
  setLayoutBox(element: DomElement, box: LayoutBox): void;
  getMutations(): readonly DomMutation[];
  /** Number of mutations recorded so far (cheap; getMutations copies the list). */
  readonly mutationCount?: number;
  /** Nodes removed so far (a removal can shift `:nth-child`/`+` matches of later siblings). */
  readonly removalCount?: number;
  /** Listen to DOM changes with the nodes themselves (MutationObserver). Returns an unsubscribe. */
  onMutation?(listener: (change: DomChange) => void): () => void;
  clearMutations(): void;
  processMutations(): void;
  markDirty(node: DomNode, kind: 'style' | 'layout' | 'paint'): void;
  markStyleDirtyFrom?(el: DomElement): void;
  /** Set by the page renderer from its stylesheet; unset, every attribute change marks the subtree. */
  styleScope?: ((el: DomElement, name: string, oldValue: string | null, value: string | null) => StyleScope) | null;
  markSubtreeDirty(node: DomNode, kind: 'style' | 'layout' | 'paint'): void;
  clearDirty(node: DomNode, kind: 'style' | 'layout' | 'paint'): void;
  clearSubtreeDirty(node: DomNode, kind: 'style' | 'layout' | 'paint'): void;
  getDocument(): DomDocument | null;
  /** WHATWG DOM § 4 — parentElement: parent if it's an Element, else null */
  getParentElement(node: DomNode): DomElement | null;
  /** WHATWG DOM § 4 — ownerDocument: the Document that owns this node */
  getOwnerDocument(node: DomNode): DomDocument | null;
  /** WHATWG DOM § 4 — isConnected: whether node is connected to a document */
  isConnected(node: DomNode): boolean;
}

let _domNodeSeq = 0;
function nextDomNodeId(): string {
  return `dom-${(++_domNodeSeq).toString(36)}`;
}

let _inlineStyleParser: Css5Parser | null = null;
function parseInlineStyleAttr(styleAttr: string): Map<string, string> {
  if (!_inlineStyleParser) _inlineStyleParser = new Css5Parser();
  return _inlineStyleParser.parseInlineStyle(styleAttr);
}

/**
 * Wraps a DomElement to satisfy the SelectableElement interface
 * expected by the CSS5 selector engine. Filters out non-element
 * children (text, comment nodes) and caches instances via WeakMap.
 */
class SelectableDomNode implements SelectableElement {
  readonly tagName: string;
  readonly attributes: ReadonlyMap<string, string>;

  private readonly _element: DomElement;
  private readonly _domTree: DomTree;
  // The child list as last read, and the array it was read from. Both were resolved once and kept (adapters are
  // cached per element), so once a query had walked <head>, a script added there later was invisible to
  // querySelector: CNN's OneTrust stub could not find its own tag and threw "reading 'hasAttribute'" of null.
  private _children: SelectableElement[] | null = null;
  private _childrenOf: readonly DomNode[] | null = null;

  constructor(element: DomElement, domTree: DomTree) {
    this._element = element;
    this._domTree = domTree;
    this.tagName = element.tagName;
    this.attributes = element.attributes;
  }

  get parent(): SelectableElement | null {
    const p = this._element.parent;
    return p != null && p.nodeType === 'element' ? this._domTree.toSelectable(p as DomElement) : null;
  }

  get children(): readonly SelectableElement[] {
    const kids = this._element.children;
    if (this._children === null || this._childrenOf !== kids) { // re-read after an insert/remove, or a replaced array
      this._childrenOf = kids;
      this._children = kids
        .filter((c): c is DomElement => c.nodeType === 'element')
        .map(c => this._domTree.toSelectable(c as DomElement));
    }
    return this._children;
  }

  /** The element's child list changed in place (DomTree insert/append/remove). */
  childrenChanged(): void {
    this._children = null;
  }

  /** Return the original DomElement this adapter wraps. */
  get domElement(): DomElement {
    return this._element;
  }
}

class DomTree implements IDomTree {
  private document: DomDocument | null = null;
  private readonly nodeIndex = new Map<string, DomNode>();
  private readonly mutations: DomMutation[] = [];
  private readonly changeListeners = new Set<(change: DomChange) => void>();
  private _mutationCount = 0;
  private _removalCount = 0;

  get mutationCount(): number { return this._mutationCount; }
  get removalCount(): number { return this._removalCount; }

  onMutation(listener: (change: DomChange) => void): () => void {
    this.changeListeners.add(listener);
    return () => { this.changeListeners.delete(listener); };
  }

  private record(m: DomMutation, change: DomChange | null): void {
    this.mutations.push(m);
    this._mutationCount++;
    if (change?.type === 'childList') this.selectableCache.get(change.target as DomElement)?.childrenChanged();
    if (change) for (const l of this.changeListeners) l(change);
  }
  private readonly idIndex = new Map<string, DomElement>();
  private selectableCache = new WeakMap<DomElement, SelectableDomNode>();

  buildFromHtml(htmlDoc: HtmlDocument): DomDocument {
    this.nodeIndex.clear();
    this.idIndex.clear();
    this.mutations.length = 0;
    this.selectableCache = new WeakMap();

    const doc = this.convertDocument(htmlDoc);
    this.document = doc;
    this.indexNode(doc);
    return doc;
  }

  getNodeById(domId: string): DomNode | null {
    return this.nodeIndex.get(domId) ?? null;
  }

  getElementById(id: string): DomElement | null {
    return this.idIndex.get(id) ?? null;
  }

  getElementsByTagName(tagName: string): readonly DomElement[] {
    const lower = tagName.toLowerCase();
    return [...this.nodeIndex.values()].filter(
      (n): n is DomElement => n.nodeType === 'element' && (n as DomElement).tagName === lower,
    );
  }

  getElementsByClassName(names: string): readonly DomElement[] {
    const tokens = names.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return [];
    const root = this.document?.bodyElement ?? this.document?.htmlElement;
    if (!root) return [];
    const result: DomElement[] = [];
    const queue: DomNode[] = [root];
    while (queue.length > 0) {
      const node = queue.shift()!;
      if (node.nodeType === 'element') {
        const el = node as DomElement;
        const classAttr = el.attributes.get('class') ?? '';
        const classSet = new Set(classAttr.split(/\s+/));
        if (tokens.every(t => classSet.has(t))) {
          result.push(el);
        }
      }
      for (const child of node.children) {
        queue.push(child);
      }
    }
    return result;
  }

  querySelector(selector: string): DomElement | null {
    // From <html> like querySelectorAll: from <body>, document.querySelector('head') was null and BBC's
    // dotcom-bootstrap (webpack style-loader, insert: 'head') threw "Couldn't find a style target".
    const root = this.document?.htmlElement ?? this.document?.bodyElement;
    if (!root) return null;
    const selectable = this.toSelectable(root);
    const result = css5QuerySelector(selectable, selector);
    return result instanceof SelectableDomNode ? result.domElement : null;
  }

  querySelectorAll(selector: string, from?: DomElement): readonly DomElement[] {
    // From <html>, not <body>: document.querySelector('meta[name=…]'), 'title', 'link' found nothing.
    const root = from ?? this.document?.htmlElement ?? this.document?.bodyElement;
    if (!root) return [];
    const selectable = this.toSelectable(root);
    const results = css5QuerySelectorAll(selectable, selector);
    return results
      .map(r => r instanceof SelectableDomNode ? r.domElement : null)
      .filter((e): e is DomElement => e !== null);
  }

  toSelectable(element: DomElement): SelectableDomNode {
    let cached = this.selectableCache.get(element);
    if (!cached) {
      cached = new SelectableDomNode(element, this);
      this.selectableCache.set(element, cached);
    }
    return cached;
  }

  parseFragment(nodes: readonly HtmlNode[]): DomNode[] {
    return nodes.map((n) => this.convertNode(n, null)).filter((n): n is DomNode => n !== null);
  }

  /** DOM §4.2.3: inserting a node first removes it from its current parent (it used to be duplicated). */
  private detach(node: DomNode): void {
    if (node.parent && node.parent.nodeType === 'element') this.removeChild(node.parent as DomElement, node);
  }

  insertBefore(parent: DomElement, newChild: DomNode, referenceChild: DomNode | null): void {
    if (newChild === referenceChild) return;
    this.detach(newChild);
    const found = referenceChild ? parent.children.indexOf(referenceChild) : -1;
    const idx = found === -1 ? parent.children.length : found;
    parent.children.splice(idx, 0, newChild);
    (newChild as { parent: DomNode | null }).parent = parent;
    this.indexNode(newChild);
    this.record({ type: 'nodeInserted', targetDomId: parent.domId, data: { childId: newChild.domId, index: idx } }, { type: 'childList', target: parent, added: newChild });
  }

  appendChild(parent: DomElement, child: DomNode): void {
    this.detach(child);
    parent.children.push(child);
    (child as { parent: DomNode | null }).parent = parent;
    this.indexNode(child);
    this.record({ type: 'nodeInserted', targetDomId: parent.domId, data: { childId: child.domId } }, { type: 'childList', target: parent, added: child });
  }

  removeChild(parent: DomElement, child: DomNode): void {
    const idx = parent.children.indexOf(child);
    if (idx !== -1) {
      parent.children.splice(idx, 1);
      // What a removal can restyle: the later siblings (`+`, `~`, `:nth-child`), the one before (`:last-child`) and an
      // emptied parent (`:empty`). Nothing marked them, so a removal forced a full restyle after scripts and left
      // stale styles after load. ponytail: `:has()` on ancestors and `:nth-last-child` further back aren't marked.
      const siblings = parent.children;
      let prev = idx - 1;
      while (prev >= 0 && siblings[prev]!.nodeType !== 'element') prev--;
      let next = idx;
      while (next < siblings.length && siblings[next]!.nodeType !== 'element') next++;
      // An already-marked sibling is skipped: emptying a long list one child at a time re-marked the rest each time.
      const from = (prev >= 0 ? siblings[prev] : siblings[next]) as DomElement | undefined;
      if (from && !from._dirtyStyle) this.markStyleDirtyFrom(from);
      if (!siblings.some((c) => c.nodeType === 'element' || (c.nodeType === 'text' && (c as DomTextNode).text !== ''))) parent._dirtyStyle = true;
    }
    (child as { parent: DomNode | null }).parent = null;
    this.nodeIndex.delete(child.domId);
    if (child.nodeType === 'element') {
      const id = (child as DomElement).attributes.get('id');
      if (id && this.idIndex.get(id) === child) {
        this.idIndex.delete(id);
      }
    }
    this._removalCount++;
    this.record({ type: 'nodeRemoved', targetDomId: parent.domId, data: { childId: child.domId } }, { type: 'childList', target: parent, removed: child });
  }

  setAttribute(element: DomElement, name: string, value: string): void {
    const oldValue = element.attributes.get(name) ?? null;
    const attrs = new Map(element.attributes);
    attrs.set(name, value);
    (element as { attributes: ReadonlyMap<string, string> }).attributes = attrs;
    if (name === 'id') {
      this.idIndex.set(value, element);
    }
    if (oldValue !== value) this.invalidateAttribute(element, name, oldValue, value);
    this.record({ type: 'attributeChanged', targetDomId: element.domId, data: { name, value } }, { type: 'attributes', target: element, attributeName: name, oldValue });
  }

  /**
   * An attribute change (class, style, data-*, aria-*…) can restyle the element, its descendants
   * (`.open .menu`) and its later siblings (`+`, `~`). Nothing marked them: after the first frame,
   * `el.style.x = …`, classList toggles and theme switches never changed what was drawn.
   */
  styleScope: ((el: DomElement, name: string, oldValue: string | null, value: string | null) => StyleScope) | null = null;

  /**
   * Marks what an attribute change can restyle, as far as `styleScope` says. On CNN a consent class on <html> and
   * OneTrust's six inline-style edits on <body> each marked the whole page (3,300 elements), though no rule names
   * those classes and inline styles reach the subtree only through inheritance.
   */
  private invalidateAttribute(el: DomElement, name: string, oldValue: string | null, value: string | null): void {
    const scope = this.styleScope?.(el, name, oldValue, value) ?? 'subtree';
    if (scope === 'subtree') this.markStyleDirtyFrom(el);
    else if (scope === 'self' && !el._dirtyStyle) { el._dirtyStyle = true; el._styleSelf = true; }
  }

  /** Restyle `el`, its subtree and later siblings (descendant, `+` and `~` selectors may change). */
  markStyleDirtyFrom(el: DomElement): void {
    const mark = (n: DomNode): void => {
      const stack: DomNode[] = [n];
      while (stack.length > 0) {
        const x = stack.pop()!;
        x._dirtyStyle = true;
        x._styleSelf = false;
        for (const c of x.children) stack.push(c);
      }
    };
    mark(el);
    const siblings = el.parent?.children ?? [];
    for (let i = siblings.indexOf(el) + 1; i > 0 && i < siblings.length; i++) {
      if (siblings[i]!.nodeType === 'element') mark(siblings[i]!);
    }
  }

  removeAttribute(element: DomElement, name: string): void {
    const attrs = new Map(element.attributes);
    const oldValue = attrs.get(name);
    attrs.delete(name);
    (element as { attributes: ReadonlyMap<string, string> }).attributes = attrs;
    if (name === 'id' && oldValue !== undefined) {
      this.idIndex.delete(oldValue);
    }
    if (oldValue !== undefined) this.invalidateAttribute(element, name, oldValue, null);
    this.record({ type: 'attributeChanged', targetDomId: element.domId, data: { name, value: null } }, { type: 'attributes', target: element, attributeName: name, oldValue: oldValue ?? null });
  }

  setTextContent(node: DomElement | DomTextNode, text: string): void {
    const oldValue = node.nodeType === 'text' ? (node as DomTextNode).text : null;
    if (node.nodeType === 'text') {
      (node as { text: string }).text = text;
    }
    // A text node's data changed (characterData); an element's textContent replaced its children (childList).
    this.record({ type: 'textChanged', targetDomId: node.domId, data: { text } },
      { type: node.nodeType === 'text' ? 'characterData' : 'childList', target: node, oldValue });
  }

  setComputedStyle(element: DomElement, style: ReadonlyMap<string, string>): void {
    // Kept as given (the style pass builds a fresh map per element and never changes it after):
    // the copy cost a full pass over every property again per element, ~1,800 custom properties
    // each on CNN, and broke the per-parent custom-property cache the children look up.
    element.computedStyle = style instanceof Map ? style as Map<string, string> : new Map(style);
    this.record({ type: 'styleChanged', targetDomId: element.domId, data: {} }, null);
  }

  setUsedStyle(element: DomElement, used: UsedStyle): void {
    element.usedStyle = used;
  }

  setLayoutBox(element: DomElement, box: LayoutBox): void {
    element.layoutBox = box;
    element._dirtyPaint = true; // markSubtreeDirty() doesn't reach anonymous boxes: the frame that such a cell draws kept its old colour
  }

  getMutations(): readonly DomMutation[] {
    return [...this.mutations];
  }

  clearMutations(): void {
    this.mutations.length = 0;
  }

  processMutations(): void {
    for (const mut of this.mutations) {
      const el = this.nodeIndex.get(mut.targetDomId);
      if (el) {
        this.markDirty(el, 'layout');
      }
    }
    this.mutations.length = 0;
  }

  markDirty(node: DomNode, kind: 'style' | 'layout' | 'paint'): void {
    if (kind === 'style') {
      node._styleSelf = false; // a full restyle of it now
      if (node._dirtyStyle) return;
      node._dirtyStyle = true;
      node._dirtyLayout = true;
      node._dirtyPaint = true;
      let p = node.parent;
      while (p) {
        p._dirtyLayout = true;
        p._dirtyPaint = true;
        p = p.parent;
      }
    } else if (kind === 'layout') {
      if (node._dirtyLayout) return;
      node._dirtyLayout = true;
      node._dirtyPaint = true;
      let p = node.parent;
      while (p) {
        if (p._dirtyLayout) break;
        p._dirtyLayout = true;
        p._dirtyPaint = true;
        p = p.parent;
      }
    } else {
      if (node._dirtyPaint) return;
      node._dirtyPaint = true;
      let p = node.parent;
      while (p) {
        if (p._dirtyPaint) break;
        p._dirtyPaint = true;
        p = p.parent;
      }
    }
  }

  markSubtreeDirty(node: DomNode, kind: 'style' | 'layout' | 'paint'): void {
    const stack: DomNode[] = [node];
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (kind === 'style') {
        n._dirtyStyle = true;
        n._styleSelf = false;
        n._dirtyLayout = true;
        n._dirtyPaint = true;
      } else if (kind === 'layout') {
        n._dirtyLayout = true;
        n._dirtyPaint = true;
      } else {
        n._dirtyPaint = true;
      }
      for (const c of flagChildren(n)) stack.push(c);
    }
    this.markDirty(node, kind);
  }

  clearDirty(node: DomNode, kind: 'style' | 'layout' | 'paint'): void {
    if (kind === 'style') { node._dirtyStyle = false; node._styleSelf = false; }
    else if (kind === 'layout') node._dirtyLayout = false;
    else node._dirtyPaint = false;
  }

  clearSubtreeDirty(node: DomNode, kind: 'style' | 'layout' | 'paint'): void {
    const stack: DomNode[] = [node];
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (kind === 'style') { n._dirtyStyle = false; n._styleSelf = false; }
      else if (kind === 'layout') n._dirtyLayout = false;
      else n._dirtyPaint = false;
      // ::before/::after boxes too: one left layout-dirty was re-laid on its own on the next frame,
      // at its parent's origin (a summary's ▸ jumped to x=0, away from its text).
      for (const c of flagChildren(n)) stack.push(c);
    }
  }

  getDocument(): DomDocument | null {
    return this.document;
  }

  /** WHATWG DOM § 4.2 — parentElement: the parent if it's an Element, else null */
  getParentElement(node: DomNode): DomElement | null {
    const p = node.parent;
    if (p && p.nodeType === 'element') return p as DomElement;
    return null;
  }

  /** WHATWG DOM § 4.2 — ownerDocument: the Document that owns this node, or null for Documents */
  getOwnerDocument(node: DomNode): DomDocument | null {
    if (node.nodeType === 'document') return null;
    let current: DomNode | null = node;
    while (current) {
      if (current.nodeType === 'document') return current as DomDocument;
      current = current.parent;
    }
    return null;
  }

  /** WHATWG DOM § 4.2 — isConnected: whether the node is connected to a document */
  isConnected(node: DomNode): boolean {
    if (node.nodeType === 'document') return true;
    let current: DomNode | null = node;
    while (current) {
      if (current.nodeType === 'document') return true;
      current = current.parent;
    }
    return false;
  }

  private convertDocument(htmlDoc: HtmlDocument): DomDocument {
    const id = nextDomNodeId();
    const children: DomNode[] = [];

    for (const child of htmlDoc.children) {
      const converted = this.convertNode(child, null);
      if (converted) children.push(converted);
    }

    let htmlElement: DomElement | null = null;
    let headElement: DomElement | null = null;
    let bodyElement: DomElement | null = null;

    if (htmlDoc.htmlElement) {
      htmlElement = this.findDomElement(children, htmlDoc.htmlElement.tagName, htmlDoc.htmlElement.attributes.get('id') ?? null);
    }
    if (htmlDoc.headElement) {
      headElement = this.findDomElement(children, 'head');
    }
    if (htmlDoc.bodyElement) {
      bodyElement = this.findDomElement(children, 'body');
    }

    // Reassign parent for top-level children now that the document exists
    const doc: DomDocument = { domId: id, nodeType: 'document', parent: null, children, htmlElement, headElement, bodyElement, _dirtyStyle: true, _dirtyLayout: true, _dirtyPaint: true };
    for (const child of doc.children) {
      (child as { parent: DomNode | null }).parent = doc;
    }
    return doc;
  }

  // No id given means any id. It meant "no id attribute", so `<body id="bpage">` (Bing's phone page) or any <head>/<body>
  // with an id left document.body / document.head null, and every script reading them threw.
  private findDomElement(children: DomNode[], tagName: string, id: string | null = null): DomElement | null {
    for (const child of children) {
      if (child.nodeType === 'element') {
        const el = child as DomElement;
        if (el.tagName === tagName && (id === null || el.attributes.get('id') === id)) return el;
        const found = this.findDomElement(el.children, tagName, id);
        if (found) return found;
      }
    }
    return null;
  }

  private convertNode(node: HtmlNode, parent: DomNode | null): DomNode | null {
    if (node.nodeType === 'element' as NodeType) {
      const el = node as HtmlElement;
      const loadingAttr = el.attributes.get('loading');
      const loadingState: DomElement['loadingState'] =
        loadingAttr === 'lazy' ? 'lazy' : 'none';
      // Inline style="" declarations are default presentation — apply them
      // at build time so layout works even without a stylesheet cascade
      // (the cascade overwrites these with fully-computed values later).
      const styleAttr = el.attributes.get('style');
      const computedStyle = styleAttr ? parseInlineStyleAttr(styleAttr) : null;

      const domEl: DomElement = {
        domId: nextDomNodeId(),
        nodeType: 'element',
        tagName: el.tagName,
        attributes: el.attributes,
        parent,
        children: [],
        computedStyle,
        usedStyle: null,
        layoutBox: null,
        imageData: null,
        naturalWidth: 0,
        naturalHeight: 0,
        loadingState,
        onclickRemoved: el.onclickRemoved,
        willChange: null,
        _dirtyStyle: true,
        _dirtyLayout: true,
        _dirtyPaint: true,
      };

      for (const child of el.children) {
        const converted = this.convertNode(child, domEl);
        if (converted) domEl.children.push(converted);
      }

      if (el.rawContent && domEl.children.length === 0) {
        const textNode: DomTextNode = {
          domId: nextDomNodeId(),
          nodeType: 'text',
          parent: domEl,
          children: [],
          text: el.rawContent,
          _dirtyStyle: true,
          _dirtyLayout: true,
          _dirtyPaint: true,
        };
        domEl.children.push(textNode);
      }

      const id = el.attributes.get('id');
      if (id) this.idIndex.set(id, domEl);

      return domEl;
    }

    if (node.nodeType === NodeType.Text) {
      const textNode = node as unknown as { text: string };
      const result: DomTextNode = {
        domId: nextDomNodeId(),
        nodeType: 'text',
        parent,
        children: [],
        text: textNode.text,
        _dirtyStyle: true,
        _dirtyLayout: true,
        _dirtyPaint: true,
      };
      return result;
    }

    return null;
  }

  private indexNode(node: DomNode): void {
    this.nodeIndex.set(node.domId, node);
    for (const child of node.children) {
      this.indexNode(child);
    }
  }

  dispose(): void {
    this.document = null;
    this.nodeIndex.clear();
    this.idIndex.clear();
    this.mutations.length = 0;
    this.selectableCache = new WeakMap();
  }
}

export { DomTree, boxChildren, isVisibleText };
export type { IDomTree, StyleScope, DomDocument, DomNode, DomElement, DomTextNode, DomMutation, DomMutationType, DomChange, LayoutBox, UsedStyle, TextRun };
