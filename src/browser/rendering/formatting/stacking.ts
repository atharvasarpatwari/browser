import type { DomElement, DomNode } from '../dom-tree';
import { boxChildren } from '../dom-tree';
import { classifyDisplay } from './types';
import { parseTransform, isPureTranslation4x4 } from '../transform-parser';

// ─────────────────────────────────────────────────────────────────────────────
// STACKING CONTEXT
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Per CSS 2.2 Appendix E, a stacking context is formed by an element that:
 * - Is the root element
 * - Has position != static AND z-index != auto
 * - Has opacity < 1 (CSS3)
 * - Has transform != none (CSS3)
 * - Has filter != none (CSS3)
 * - Has isolation: isolate
 *
 * Within each stacking context, painting proceeds in 7 sub-layers:
 *   0. Background/borders of the element forming the context
 *   1. Child stacking contexts with negative z-index (sorted asc)
 *   2. In-flow non-inline-level non-positioned descendants (blocks)
 *   3. Non-positioned floating descendants (floats)
 *   4. In-flow inline-level non-positioned descendants (inlines)
 *   5. Positioned descendants with z-index auto or 0, plus child contexts with z-index 0
 *   6. Child stacking contexts with positive z-index (sorted asc)
 *
 * Within the same z-index, elements are painted in DOM order (stable sort).
 */
export interface StackingContext {
  /** The element that establishes this context. */
  readonly element: DomElement;
  /** Resolved z-index within the parent context. */
  zIndex: number;
  /** Child stacking contexts, sorted by (zIndex, DOM order). */
  readonly children: StackingContext[];
  /** Level 0: this element's own background/border commands (collected by paint engine). */
  bgCommands: PaintCmd[];
  /** Level 2: block non-positioned in-flow descendants. */
  readonly blockEntries: DomElement[];
  /** Level 3: float non-positioned descendants. */
  readonly floatEntries: DomElement[];
  /** Level 4: inline non-positioned in-flow descendants. */
  readonly inlineEntries: DomElement[];
  /** Level 5: positioned descendants with z-index auto or 0. */
  readonly positionedAutoEntries: DomElement[];
  /** Whether this context has opacity < 1 (needs group compositing). */
  readonly isGrouped: boolean;
  /**
   * A positioned box with z-index:auto: painted as if it made a stacking context (its in-flow
   * descendants paint with it, CSS 2.1 Appendix E step 8) but its z-indexed descendants belong to
   * the real parent context. Its own commands come from the paint callback at render time.
   */
  pseudo?: boolean;
  /** The resolved opacity for group compositing. */
  readonly groupOpacity: number;
  /** Pure-translation overlay (e.g. animated transform) to apply at paint time. */
  readonly translate: { x: number; y: number } | null;
  /** The will-change CSS property value, if any. */
  readonly willChange: string | null;
}

/** Paint command placeholder — mirrors PaintCommand from paint-engine. */
export interface PaintCmd {
  readonly type: string;
  readonly params: readonly unknown[];
}

// ─────────────────────────────────────────────────────────────────────────────
// STYLING HELPERS
// ─────────────────────────────────────────────────────────────────────────────

function getStyle(el: DomElement): ReadonlyMap<string, string> {
  return el.computedStyle ?? new Map();
}

function getPosition(style: ReadonlyMap<string, string>): string {
  return style.get('position') ?? 'static';
}

function getZIndexRaw(style: ReadonlyMap<string, string>): string | undefined {
  return style.get('z-index');
}

function getOpacity(style: ReadonlyMap<string, string>): number {
  return cssOpacity(style.get('opacity'));
}

/** Computed opacity in [0, 1]; `parseFloat(v) || 1` used to turn opacity:0 into fully opaque. */
export function cssOpacity(value: string | undefined): number {
  if (!value) return 1;
  const v = parseFloat(value) / (value.trim().endsWith('%') ? 100 : 1);
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
}

function getTransform(style: ReadonlyMap<string, string>): string | undefined {
  return style.get('transform');
}

function getFilter(style: ReadonlyMap<string, string>): string | undefined {
  return style.get('filter');
}

function getIsolation(style: ReadonlyMap<string, string>): string | undefined {
  return style.get('isolation');
}

function getWillChange(style: ReadonlyMap<string, string>): string | undefined {
  return style.get('will-change');
}

function getDisplay(style: ReadonlyMap<string, string>): string {
  return style.get('display') ?? 'inline';
}

function isPositionedElement(style: ReadonlyMap<string, string>): boolean {
  const pos = getPosition(style);
  return pos === 'relative' || pos === 'absolute' || pos === 'fixed' || pos === 'sticky';
}

function parseZIndex(raw: string | undefined): number {
  if (!raw || raw === 'auto') return 0;
  const n = parseInt(raw, 10);
  return isFinite(n) ? n : 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// STACKING CONTEXT CREATION RULES
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Determine whether an element creates a new stacking context.
 *
 * Per CSS 2.2 Appendix E and CSS3 additions:
 * 1. Root element
 * 2. Positioned element with z-index != auto
 * 3. opacity < 1
 * 4. transform != none
 * 5. filter != none
 * 6. isolation: isolate
 */
export interface StackingBuildOptions {
  /** Optional overlay opacity resolver for animated values (e.g. CSS animations). */
  opacityResolver?: (el: DomElement) => number | null;
  /** Optional overlay transform resolver returning an animated transform string. */
  transformResolver?: (el: DomElement) => string | null;
}

export function createsStackingContext(
  el: DomElement,
  isRoot: boolean,
  options?: StackingBuildOptions,
): boolean {
  if (isRoot) return true;

  const style = getStyle(el);

  // Positioned with explicit z-index
  if (isPositionedElement(style)) {
    const zRaw = getZIndexRaw(style);
    if (zRaw !== undefined && zRaw !== 'auto') return true;
  }

  // opacity < 1 (animated overlay value wins over the cascade)
  const animatedOpacity = options?.opacityResolver?.(el);
  const opacity = animatedOpacity ?? getOpacity(style);
  if (opacity < 1) return true;

  // Animated transform overlay creates a context just like a static transform.
  const animatedTransform = options?.transformResolver?.(el);
  if (animatedTransform && animatedTransform !== 'none') return true;

  // transform != none
  const transform = getTransform(style);
  if (transform && transform !== 'none') return true;

  // filter != none
  const filter = getFilter(style);
  if (filter && filter !== 'none') return true;

  // isolation: isolate
  if (getIsolation(style) === 'isolate') return true;

  // will-change: transform, opacity, paint → create stacking context
  const willChange = getWillChange(style);
  if (willChange) {
    const props = willChange.split(',').map(s => s.trim().toLowerCase());
    if (props.includes('transform') || props.includes('opacity') || props.includes('paint')) {
      return true;
    }
  }

  return false;
}

// ─────────────────────────────────────────────────────────────────────────────
// BUILD STACKING CONTEXT TREE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Build the stacking context tree from the DOM tree.
 *
 * Walks the DOM tree depth-first. When an element creates a stacking context,
 * it becomes the root of a new StackingContext and its children are classified
 * within it. When it does not, its children are classified within the nearest
 * ancestor stacking context.
 *
 * @param root - The root element (typically <html>)
 * @returns The root StackingContext
 */
export function buildStackingContextTree(root: DomElement, options?: StackingBuildOptions): StackingContext {
  const tree = createContext(root, true, options);
  return tree;
}

function createContext(el: DomElement, isRoot: boolean, options?: StackingBuildOptions): StackingContext {
  const style = getStyle(el);
  const animatedOpacity = options?.opacityResolver?.(el);
  const opacity = animatedOpacity ?? getOpacity(style);

  const animatedTransform = options?.transformResolver?.(el);
  let translate: { x: number; y: number } | null = null;
  if (animatedTransform && animatedTransform !== 'none') {
    const parsed = parseTransform(animatedTransform);
    if (parsed && isPureTranslation4x4(parsed.matrix)) {
      // Layout already moved the box by its static translation: paint only the difference.
      const baked = (el as { _staticTranslate?: { x: number; y: number } })._staticTranslate;
      translate = { x: parsed.matrix.m41 - (baked?.x ?? 0), y: parsed.matrix.m42 - (baked?.y ?? 0) };
    }
  }

  const ctx: StackingContext = {
    element: el,
    zIndex: 0,
    children: [],
    bgCommands: [],
    blockEntries: [],
    floatEntries: [],
    inlineEntries: [],
    positionedAutoEntries: [],
    isGrouped: opacity < 1,
    groupOpacity: opacity,
    translate,
    willChange: getWillChange(style) ?? null,
  };

  classifyChildrenIntoContext(ctx, el, isRoot, options);
  sortChildContexts(ctx);

  return ctx;
}

/**
 * Walk through the element's children and classify each one:
 * - If a child creates a stacking context → recurse into a new StackingContext
 *   and add it to ctx.children
 * - If a child does NOT create a stacking context → classify it into one of the
 *   parent context's sub-layers
 */
const ATOMIC_INLINE = new Set(['inline-block', 'inline-flex', 'inline-grid', 'inline-table']);

function classifyChildrenIntoContext(
  ctx: StackingContext,
  el: DomElement,
  _isRootCtx: boolean,
  options?: StackingBuildOptions,
  /** Inside an inline-block: in-flow descendants paint with it, in tree order (level 4). */
  atomic = false,
): void {
  for (const child of boxChildren(el)) {
    if (!child || child.nodeType !== 'element') continue;
    const childEl = child as DomElement;
    const childStyle = getStyle(childEl);
    const display = getDisplay(childStyle);
    if (display === 'none') continue;

    if (createsStackingContext(childEl, false, options)) {
      // Child creates its own stacking context
      const childCtx = createContext(childEl, false, options);
      const position = getPosition(childStyle);
      if (isPositionedElement(childStyle)) {
        childCtx.zIndex = parseZIndex(getZIndexRaw(childStyle));
      } else {
        childCtx.zIndex = 0;
      }
      ctx.children.push(childCtx);
    } else if (isPositionedElement(childStyle)) {
      // Positioned, z-index:auto. Its descendants used to be spread over the parent's layers, so
      // a relative button's label (an inline, layer 4) painted *before* the button's own
      // background (layer 5) and vanished under it (Wikipedia's blue "Search" button).
      const pseudo = createContext(childEl, false, options);
      pseudo.pseudo = true;
      pseudo.zIndex = 0;
      const hoisted = pseudo.children.filter((c) => c.zIndex !== 0);
      pseudo.children.splice(0, pseudo.children.length, ...pseudo.children.filter((c) => c.zIndex === 0));
      ctx.children.push(pseudo, ...hoisted);
    } else {
      // Child participates in parent context — classify into sub-layer. An inline-block paints
      // atomically (Appendix E step 7.2.1.4): its block children were level-2 entries painted
      // before its own level-4 background, which covered them (a <button> with a <div> label).
      if (atomic) ctx.inlineEntries.push(childEl);
      else classifyElementIntoLayer(ctx, childEl);
      classifyChildrenIntoContext(ctx, childEl, false, options, atomic || ATOMIC_INLINE.has(display));
    }
  }
}

/**
 * Classify a non-context-forming element into the appropriate sub-layer
 * of its parent stacking context.
 *
 * Per CSS 2.2 Appendix E:
 * - Level 2: block non-positioned in-flow
 * - Level 3: float non-positioned
 * - Level 4: inline non-positioned in-flow
 * - Level 5: positioned with z-index auto or 0
 */
function classifyElementIntoLayer(
  ctx: StackingContext,
  el: DomElement,
): void {
  const style = getStyle(el);
  const display = getDisplay(style);
  const positioned = isPositionedElement(style);
  const classified = classifyDisplay(display);

  if (positioned) {
    // Positioned elements: level 5 (z-index auto or 0, since we already
    // filtered out those that create stacking contexts above)
    ctx.positionedAutoEntries.push(el);
    return;
  }

  // Non-positioned elements
  const isFloat = style.get('float') !== 'none' && style.get('float') !== undefined;

  if (isFloat) {
    // Level 3: floats
    ctx.floatEntries.push(el);
  } else if (classified === 'block' || classified === 'flex' || classified === 'grid' || (classified === 'table' && display !== 'inline-table')) {
    // Level 2: block-level boxes. A display:grid button was an "inline" (level 4), so its
    // blockified children (httpforever's theme icon, a label span) painted under its background.
    ctx.blockEntries.push(el);
  } else {
    // Level 4: inlines and everything else
    ctx.inlineEntries.push(el);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SORTING
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sort child stacking contexts by (zIndex ascending, then DOM order).
 *
 * DOM order is determined by the element's position in the children array
 * of the parent element, which is the order they appear in the source.
 * Since we iterate children in order, the array already has DOM order.
 * We use a stable sort to preserve it within same z-index.
 */
function sortChildContexts(ctx: StackingContext): void {
  // Stable sort by zIndex (ascending)
  ctx.children.sort((a, b) => a.zIndex - b.zIndex);
}

// ─────────────────────────────────────────────────────────────────────────────
// RENDERING
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Render a stacking context and its descendants into a flat list of paint
 * commands, in the correct paint order per CSS 2.2 Appendix E.
 *
 * @param ctx - The stacking context to render
 * @param paintElement - Callback to paint a single element and return its commands
 * @param commands - Where they go: one list for the page. Each context used to make its own and spread it into its
 *   parent's (`push(...)`), which overflows the call stack from about 120,000 commands on: Wikipedia's longest articles
 *   showed only their address.
 * @returns `commands`
 */
export function renderStackingContext(
  ctx: StackingContext,
  paintElement: (el: DomElement) => PaintCmd[],
  /** Paint only these elements: `paintElement` filters the rest, this covers bgCommands too. */
  include?: (el: DomElement) => boolean,
  commands: PaintCmd[] = [],
): PaintCmd[] {
  const add = (more: readonly PaintCmd[]): void => { for (const c of more) commands.push(c); };
  // An opacity:0 group (fade-in overlays, closed menus' masks) paints nothing.
  if (ctx.isGrouped && ctx.groupOpacity <= 0) return commands;

  const hasTranslate = ctx.translate && (ctx.translate.x !== 0 || ctx.translate.y !== 0);
  const groupOpened = ctx.isGrouped || hasTranslate;

  if (ctx.isGrouped) {
    commands.push({ type: 'save', params: [] });
    commands.push({ type: 'setGlobalAlpha', params: [ctx.groupOpacity] });
  }
  if (hasTranslate) {
    if (!ctx.isGrouped) commands.push({ type: 'save', params: [] });
    commands.push({ type: 'translate', params: [ctx.translate!.x, ctx.translate!.y] });
  }

  // ── Layer 0: Background/borders of the context-forming element ─────
  // (bgCommands are populated externally by the paint engine)
  if (!include || include(ctx.element)) add(ctx.pseudo ? paintElement(ctx.element) : ctx.bgCommands);

  // ── Layer 1: Child contexts with negative z-index ──────────────────
  for (const child of ctx.children) {
    if (child.zIndex < 0) {
      renderStackingContext(child, paintElement, include, commands);
    }
  }

  // ── Layer 2: Block non-positioned in-flow descendants ──────────────
  for (const el of ctx.blockEntries) {
    add(paintElement(el));
  }

  // ── Layer 3: Float non-positioned descendants ──────────────────────
  for (const el of ctx.floatEntries) {
    add(paintElement(el));
  }

  // ── Layer 4: Inline non-positioned in-flow descendants ─────────────
  for (const el of ctx.inlineEntries) {
    add(paintElement(el));
  }

  // ── Layer 5: Positioned descendants with z-index auto or 0, plus
  //     child stacking contexts with z-index exactly 0 ──────────────────
  for (const el of ctx.positionedAutoEntries) {
    add(paintElement(el));
  }
  for (const child of ctx.children) {
    if (child.zIndex === 0) {
      renderStackingContext(child, paintElement, include, commands);
    }
  }

  // ── Layer 6: Child contexts with positive z-index ──────────────────
  for (const child of ctx.children) {
    if (child.zIndex > 0) {
      renderStackingContext(child, paintElement, include, commands);
    }
  }

  // Close translate
  if (hasTranslate) {
    if (!ctx.isGrouped) commands.push({ type: 'restore', params: [] });
  }
  // Close group opacity
  if (ctx.isGrouped) {
    commands.push({ type: 'restore', params: [] });
  }

  return commands;
}
