import { EMPTY_CLIP, clipFromAncestors } from './clip';
import { controlIntrinsicSize, skipsChildLayout } from './form-controls';
import type { IDisposable } from '../../app/dependency-container';
import type { IDomTree, DomDocument, DomElement, DomNode, LayoutBox, TextRun } from './dom-tree';
import { boxChildren, isVisibleText } from './dom-tree';
import { inQuirksMode } from './css5/cascade';
import { resolveMathFunctions } from './css5/math-functions';
import { DamageTracker } from './damage-tracker';
import { findContainingBlock as findContainingBlockForScheme, resolveOutOfFlow, applyInFlowOffset, setPositioningRootFontSize } from './positioning';
import { classifyDisplay, type ClassifiedChild } from './formatting/types';
import { classifyChildren, collapseMargins, isMarginCollapseBlocked } from './formatting/block-context';
import { InlineFormattingContext } from './formatting/inline-context';
import { fontStyleAndWeight, getTextMeasurer } from './formatting/text-measure';
import { FloatContext } from './formatting/float-context';
import {
  FlexFormattingContext,
  isRowDirection,
  computeJustifyOffset,
  computeJustifyGap,
} from './formatting/flex-context';
import type { FlexDirection, FlexWrap, JustifyContent, AlignItems, AlignContent, AlignSelf, FlexItem } from './formatting/flex-context';
import {
  GridFormattingContext,
  expandTrackList,
  parseGridTemplateAreas,
  gridLineNames,
  addAreaLineNames,
  resolveGridAxis,
} from './formatting/grid-context';
import type { GridItem, GridPlacement, GridAxisAlign, GridSelfAlign } from './formatting/grid-context';
import type { LineBox } from './formatting/types';
import {
  TableFormattingContext,
  generateAnonymousTableBoxes,
  tableRows,
  classifyTableChild,
} from './formatting/table-context';
import type { TableCell, TableRow } from './formatting/table-context';
import {
  MultiColumnFormattingContext,
} from './formatting/multi-column-context';

interface LayoutConfig {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly defaultFontSize: number;
}

const DEFAULT_LAYOUT_CONFIG: LayoutConfig = {
  viewportWidth: 1920,
  viewportHeight: 1080,
  defaultFontSize: 16,
};

interface ILayoutEngine extends IDisposable {
  layout(document: DomDocument, domTree?: IDomTree, config?: Partial<LayoutConfig>): void;
  layoutIncremental(document: DomDocument, domTree: IDomTree, config?: Partial<LayoutConfig>): DamageTracker;
  getLayoutBox(domId: string): LayoutBox | null;
  /** `y` is a page coordinate; `scrollY` lets boxes in a fixed box be hit where they are drawn. */
  getElementAtPoint(x: number, y: number, scrollY?: number): DomElement | null;
  getConfig(): LayoutConfig;
  updateConfig(config: Partial<LayoutConfig>): void;
}

// ─────────────────────────────────────────────────────────────────────────────
// NAMED FONT SIZE RESOLUTION
// ─────────────────────────────────────────────────────────────────────────────

const NAMED_FONT_SIZES: Record<string, number> = {
  'xx-small': 9,
  'x-small': 10,
  'small': 13,
  'medium': 16,
  'large': 18,
  'x-large': 24,
  'xx-large': 32,
  'smaller': 13,
  'larger': 18,
};

/**
 * Atomic inline-level boxes: placed on the line as one box, with their own formatting inside.
 * inline-flex/inline-grid used to flow as plain inlines, ending up 0x0 (with overflow:hidden,
 * invisible: Wikipedia's footer icon links).
 */
/**
 * Paint layer for hit testing (CSS 2.1 Appendix E, approximated): each positioned ancestor-or-self
 * lifts a box by 1 (positioned boxes paint after in-flow ones in their context), plus its z-index
 * (scaled so it outweighs nesting); a negative z-index sinks it below in-flow content. A whole page
 * often sits inside one position:relative wrapper, so only counting the nearest one tied a nested
 * positioned button with the in-flow footer around it. A float lifts by less than any positioned box: it paints over the
 * in-flow blocks around it, and the block of text beside it runs on behind it (taps on Wikipedia's floats hit that).
 * ponytail: an approximation of stacking-context order, not the paint tree itself.
 */
function paintLayerOf(el: DomElement): number {
  let layer = 0;
  for (let n: DomElement | null = el; n && n.nodeType === 'element'; n = n.parent as DomElement | null) {
    const style = n.computedStyle;
    if ((style?.get('position') ?? 'static') === 'static') {
      if (layer < 1 && (style?.get('float') ?? 'none') !== 'none') layer += 0.01;
      continue;
    }
    const z = parseInt(style?.get('z-index') ?? '', 10);
    layer += Number.isFinite(z) ? (z < 0 ? -1000 : 1 + z * 100) : 1;
  }
  return layer;
}

/**
 * Block-level displays: inside inline content they break the line and stack (CSS 2.2 §9.2.1.1).
 * Only `block` did, so a table, flex or grid box inside an inline (a table in a <center> that was
 * inline) had its rows and cells flowed as inline text.
 * ponytail: `inline-table` is still flowed inline instead of as an atomic inline.
 */
const BLOCK_LEVEL = new Set(['block', 'list-item', 'flow-root', 'table', 'flex', 'grid']);

function isAtomicInline(classified: string): boolean {
  return classified === 'inline-block' || classified === 'inline-flex' || classified === 'inline-grid';
}

// ─────────────────────────────────────────────────────────────────────────────
// LAYOUT ENGINE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * CSS Text Decoration §2: an element's text-decoration also draws through its descendants'
 * text, in the decorating element's colour. Walks from the run's owner up to its block.
 */
function textDecorationFor(owner: DomElement, block: DomElement): TextRun['decoration'] | undefined {
  let underline = false;
  let lineThrough = false;
  let color: string | null = null;
  for (let n: DomElement | null = owner; n; n = n === block ? null : (n.parent as DomElement | null)) {
    const style = n.computedStyle;
    if (!style) continue;
    const longhand = style.get('text-decoration-line');
    const line = longhand && longhand !== 'none' ? longhand : (style.get('text-decoration') ?? '');
    const u = /\bunderline\b/.test(line);
    const t = /\bline-through\b/.test(line);
    if ((u || t) && color === null) {
      const c = style.get('text-decoration-color');
      color = c && c !== 'currentcolor' && c !== 'currentColor' ? c : (style.get('color') ?? '#000000');
    }
    underline ||= u;
    lineThrough ||= t;
  }
  return underline || lineThrough ? { underline, lineThrough, color: color ?? '#000000' } : undefined;
}

/** white-space: pre / pre-wrap / pre-line / break-spaces keep source whitespace (inherited, so the parent's value applies). */
/**
 * text-transform (CSS Text §2.1), applied before the text is measured. It was ignored, so
 * `uppercase` navigation labels and headings showed in their source case.
 * ponytail: `capitalize` starts at each text node, so a word split across elements is capitalized twice.
 */
function transformText(text: string, el: DomElement): string {
  switch (el.computedStyle?.get('text-transform')) {
    case 'uppercase': return text.toUpperCase();
    case 'lowercase': return text.toLowerCase();
    case 'capitalize': return text.replace(/(^|[\s\u00a0(\[{"'\u201c-])(\p{L})/gu, (_m, pre: string, ch: string) => pre + ch.toUpperCase());
    default: return text;
  }
}

/** Where a walk up from something in `block` ends: what is in an anonymous box has the element around that box as its parent. */
function topOf(block: DomElement): DomNode | null {
  return block.tagName === '::anonymous' ? block.parent : block;
}

/**
 * The baseline shift of text in `owner` from `vertical-align` on it and its inline ancestors up to
 * the block (`super`, `sub`, lengths): <sup>/<sub> sat on the baseline.
 * ponytail: the line box isn't grown for raised text, and `top`/`middle` etc. aren't handled here.
 */
function baselineShift(owner: DomElement, block: DomElement): number {
  let shift = 0;
  const top = topOf(block);
  for (let n: DomElement | null = owner; n && n !== top; n = n.parent?.nodeType === 'element' ? n.parent as DomElement : null) {
    const va = n.computedStyle?.get('vertical-align');
    if (!va || va === 'baseline') continue;
    const parentSize = parseFloat((n.parent as DomElement | null)?.computedStyle?.get('font-size') ?? '') || 16;
    if (va === 'super') shift -= parentSize * 0.33;
    else if (va === 'sub') shift += parentSize * 0.2;
    else if (/^-?[\d.]+px$/.test(va)) shift -= parseFloat(va);
    else if (/^-?[\d.]+em$/.test(va)) shift -= parseFloat(va) * (parseFloat(n.computedStyle?.get('font-size') ?? '') || 16);
  }
  return shift;
}

/** How far `position: relative` moves something in a line of `block`: its own offsets and those of the inline boxes around it. */
function relativeShift(el: DomElement | null, block: DomElement, width: number): { x: number; y: number } {
  const at = { x: 0, y: 0 } as LayoutBox;
  const top = topOf(block);
  for (let n = el; n && n !== top; n = n.parent?.nodeType === 'element' ? n.parent as DomElement : null) {
    const style = n.computedStyle;
    if (style?.get('position') === 'relative') applyInFlowOffset(at, style, parseFloat(style.get('font-size') ?? '') || 16, width, 0);
  }
  return at;
}

/** white-space values that never wrap at soft opportunities. */
function noWrap(el: DomElement): boolean {
  const ws = el.computedStyle?.get('white-space') ?? 'normal';
  return ws === 'nowrap' || ws === 'pre';
}

function preservesWhitespace(el: DomElement): boolean {
  const ws = el.computedStyle?.get('white-space') ?? 'normal';
  return ws.startsWith('pre') || ws === 'break-spaces';
}

/** Is `el` a `position: fixed` box or inside one? */
export function inFixedBox(el: DomElement): boolean {
  for (let n: DomNode | null = el; n && n.nodeType === 'element'; n = n.parent) {
    if ((n as DomElement).computedStyle?.get('position') === 'fixed') return true;
  }
  return false;
}

/** A CSS math function in a value. */
const MATH_FN = /(?:^|[^a-z-])(calc|min|max|clamp)\(/i;

/** Is it laid out as a table? An <img>, a <button> or another replaced element never is, whatever its display. */
function isTable(el: DomElement): boolean {
  return /^(inline-)?table$/.test(el.computedStyle?.get('display') ?? '') && !REPLACED_TAGS.has(el.tagName.toLowerCase());
}

/**
 * A table with a caption. The height that a flex or grid container gives it includes the caption.
 * ponytail: its rows keep their own height there, they don't share what is left.
 */
function hasCaption(el: DomElement): boolean {
  return isTable(el) && boxChildren(el).some((c) => (c as DomElement).computedStyle?.get('display') === 'table-caption');
}

/** The width a table cell is laid out in to find its longest line: nothing wraps. */
const UNLIMITED = 100000;

/** Width keywords that size a box to its content (CSS Sizing 3 §2.1). */
const INTRINSIC_WIDTH = /^(fit-content|max-content|min-content)$|^fit-content\(/;

/**
 * Transform functions that change nothing: `rotate(0)`, `skewX(0deg)`, `scaleX(1)`, `scale(1, 1)`. Tailwind v3
 * writes every `translate-*` class as `translate(x,y) rotate(0) skewX(0) skewY(0) scaleX(1) scaleY(1)`, which
 * was not "only translations", so none moved: Yahoo's slide-out menu (`-translate-x-full`) stayed open.
 */
const IDENTITY_TRANSFORM_FN = /\b(?:rotate[xyz]?|skew[xy]?)\(\s*[-+]?0*\.?0*(?:deg|rad|grad|turn)?\s*(?:,\s*[-+]?0*\.?0*(?:deg|rad|grad|turn)?\s*)?\)|\bscale[xyz]?\(\s*1(?:\.0*)?\s*(?:,\s*1(?:\.0*)?\s*)?\)/gi;

const NO_BORDERS: ReadonlyMap<string, string> = new Map();
const BORDER_PROPS = {
  top: ['border-top-width', 'border-top-style', 'border-top-color'],
  right: ['border-right-width', 'border-right-style', 'border-right-color'],
  bottom: ['border-bottom-width', 'border-bottom-style', 'border-bottom-color'],
  left: ['border-left-width', 'border-left-style', 'border-left-color'],
} as const;
/** The margins, padding and borders of a box without any. */
const BARE = {
  marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0,
  paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0,
  borderTop: 0, borderRight: 0, borderBottom: 0, borderLeft: 0,
};

/** Block-level displays whose auto width fills the containing block. */
// Not 'table': an auto-width table shrinks to its columns, so its box is its extent. Counted as
// filling, it measured to its last cell's edge, without the trailing border-spacing, so a table in a
// shrink-to-fit cell (Hacker News' story table) got one spacing too little and its widest column wrapped.
const FILLS_LINE = new Set(['block', 'list-item', 'flex', 'grid', 'flow-root']);

/** A `left`/`right`/`top`/`bottom` inset that isn't auto. */
function isInsetSet(style: ReadonlyMap<string, string>, prop: string): boolean {
  const v = style.get(prop);
  return v !== undefined && v !== 'auto';
}

/**
 * text-align with `start`/`end` resolved by direction: an rtl block (dir="rtl", Arabic/Hebrew
 * pages) was left-aligned.
 */
function effectiveTextAlign(el: DomElement): string | undefined {
  const style = el.computedStyle;
  const raw = style?.get('text-align');
  const align = raw === '-webkit-center' || raw === '-moz-center' ? 'center' : raw;
  let rtl = style?.get('direction') === 'rtl';
  if (!style?.has('direction')) for (let n: DomNode | null = el; n; n = n.parent) {
    const d = n.nodeType === 'element' ? (n as DomElement).attributes.get('dir') : undefined;
    if (d) { rtl = d.toLowerCase() === 'rtl'; break; }
  }
  if (!rtl) return align;
  if (!align || align === 'start') return 'right';
  if (align === 'end') return 'left';
  return align;
}

/** Elements whose content is outside CSS (replaced, CSS 2.2 §3.1) or drawn as a control. */
/** A canvas's bitmap size: its width/height attributes, else 300×150 (HTML §4.12.5). */
function canvasSize(node: DomElement): { width: number; height: number } {
  const attr = (n: string, d: number) => { const v = (node.attributes.get(n) ?? '').trim(); return /^\d+$/.test(v) && +v > 0 ? +v : d; };
  return { width: attr('width', 300), height: attr('height', 150) };
}

const REPLACED_TAGS = new Set(['img', 'video', 'canvas', 'iframe', 'embed', 'object', 'svg', 'input', 'select', 'textarea', 'button', 'audio', 'meter', 'progress', 'picture']);
/** Replaced elements whose content width is their intrinsic width (resolveIntrinsicSize), never their children's. */
const MEASURED_AS_REPLACED = new Set(['img', 'video', 'canvas', 'iframe', 'embed', 'object', 'svg']);

/** `flex` shorthand → grow, shrink, basis (CSS Flexbox §7.2); null when it doesn't parse. */
export function parseFlexShorthand(value: string): { grow: number; shrink: number; basis: string } | null {
  const v = value.trim().toLowerCase();
  if (v === 'none') return { grow: 0, shrink: 0, basis: 'auto' };
  if (v === 'auto') return { grow: 1, shrink: 1, basis: 'auto' };
  if (v === 'initial') return { grow: 0, shrink: 1, basis: 'auto' };
  const nums: number[] = [];
  let basis: string | null = null;
  for (const part of v.split(/\s+/)) {
    // A unitless number is grow then shrink; anything else (or a third number) is the basis.
    if (/^[+]?(\d+\.?\d*|\.\d+)$/.test(part) && nums.length < 2 && basis === null) nums.push(parseFloat(part));
    else if (basis === null) basis = part;
    else return null;
  }
  if (nums.length === 0 && basis === null) return null;
  // Omitted: grow 1, shrink 1, basis 0% (so `flex: 1` shares space equally, `flex: 120px` grows).
  return { grow: nums[0] ?? 1, shrink: nums[1] ?? 1, basis: basis ?? '0%' };
}

/** `margin: auto` on a grid item's axis as a self-alignment: both auto → center, start auto → end. */
function autoMarginAlign(style: ReadonlyMap<string, string>, startProp: string, endProp: string): string | undefined {
  const a = style.get(startProp) === 'auto', b = style.get(endProp) === 'auto';
  return a && b ? 'center' : a ? 'end' : b ? 'start' : undefined;
}

class LayoutEngine implements ILayoutEngine {
  private config: LayoutConfig;
  private readonly layoutBoxes = new Map<string, LayoutBox>();
  private readonly elementPositions: Array<{ element: DomElement; box: LayoutBox }> = [];
  private rootFontSize = DEFAULT_LAYOUT_CONFIG.defaultFontSize;
  /** Where each laid-out box's flow ends (its margin edge before any relative offset or translation). */
  private readonly flowEnds = new Map<string, number>();
  /** Inline-blocks whose content waits to be moved to where their line puts them (see placeInlineBlocks). */
  private pendingInlineBlocks: DomElement[] = [];
  /** True while an inline-block's content is measured for shrink-to-fit: lines are not aligned. */
  private measuringShrinkToFit = false;

  /** Queue of absolute/fixed elements to lay out after normal flow. */
  private positionedQueue: Array<{
    element: DomElement;
    containingBlock: DomElement | null;
    fontSize: number;
    availableWidth: number;
    domTree?: IDomTree;
    /** Where the box would have started in flow (its static position, CSS 2.2 §10.3.7). */
    staticX: number;
    staticY: number;
  }> = [];

  /** Current float context for the active block formatting context. */
  private floatContext: FloatContext | null = null;

  /** Multi-column contexts keyed by domId. */
  private multiColumnContexts = new Map<string, MultiColumnFormattingContext>();

  /** Scrollable containers keyed by domId. */
  private scrollContainers = new Map<string, import('./compositing/scroll-compositor').ScrollableContainer>();

  constructor(config?: Partial<LayoutConfig>) {
    this.config = { ...DEFAULT_LAYOUT_CONFIG, ...config };
    this.rootFontSize = this.config.defaultFontSize;
  }

  layout(document: DomDocument, domTree?: IDomTree, config?: Partial<LayoutConfig>): void {
    if (config) this.config = { ...this.config, ...config };
    this.rootFontSize = this.documentRootFontSize(document);
    setPositioningRootFontSize(this.rootFontSize);
    this.layoutBoxes.clear();
    this.measured = new WeakMap();
    this.elementPositions.length = 0;
    this.positionedQueue.length = 0;
    this.multiColumnContexts.clear();
    this.scrollContainers.clear();

    if (document.bodyElement) {
      this.layoutNode(document.bodyElement, 0, 0, this.config.viewportWidth, this.config.defaultFontSize, domTree);
    } else {
      let y = 0;
      for (const child of document.children) {
        if (child.nodeType === 'element') {
          y = this.layoutNode(child as DomElement, 0, y, this.config.viewportWidth, this.config.defaultFontSize, domTree);
        }
      }
    }

    // ── Second pass: lay out positioned elements ──────────────────────────
    this.layoutPositionedElements();
    this.floatContext = null;

    // Clear layout-dirty flags so incremental reflow only re-lays-out nodes
    // that actually change. Otherwise the first incremental frame would treat
    // the whole tree as dirty and clear the paint-dirty flags of async-loaded
    // content (e.g. images) before paintIncremental could re-rasterize them.
    this.clearLayoutDirty(document, domTree);
  }

  /**
   * Through the DOM tree's own subtree walk, which includes the ::before/::after boxes. This walked
   * `children` only, so every generated box stayed layout-dirty after a full layout and the next
   * frame laid it out on its own at its parent's origin (a summary's ▸ at x=0). A needless full
   * restyle on the first frame used to rebuild those boxes and hide it.
   */
  private clearLayoutDirty(document: DomDocument, domTree?: IDomTree): void {
    const roots: readonly DomNode[] = document.bodyElement ? [document.bodyElement] : document.children;
    if (domTree) {
      for (const root of roots) domTree.clearSubtreeDirty(root, 'layout');
      return;
    }
    const stack: DomNode[] = [...roots]; // no tree given (standalone layout): DOM children only
    while (stack.length > 0) {
      const n = stack.pop()!;
      n._dirtyLayout = false;
      for (const c of n.children) stack.push(c);
    }
  }

  /**
   * Incremental layout: only re-lay-out elements marked dirty in the DOM tree.
   * Returns the damage tracker containing bounding boxes of all re-laid-out elements.
   */
  layoutIncremental(document: DomDocument, domTree: IDomTree, config?: Partial<LayoutConfig>): DamageTracker {
    const { viewportWidth, viewportHeight } = this.config;
    const oldRootFontSize = this.rootFontSize;
    if (config) this.config = { ...this.config, ...config };
    this.rootFontSize = this.documentRootFontSize(document);
    setPositioningRootFontSize(this.rootFontSize);
    const damage = new DamageTracker();

    domTree.processMutations();
    if (this.config.viewportWidth !== viewportWidth || this.config.viewportHeight !== viewportHeight || this.rootFontSize !== oldRootFontSize) this.measured = new WeakMap();

    if (document.bodyElement) {
      this.forgetChanged(document.bodyElement);
      // Everything is laid out again below. The list grew by the whole page at every redraw and kept all the old boxes.
      if (document.bodyElement._dirtyLayout) this.elementPositions.length = 0;
      this.layoutNodeIncremental(document.bodyElement, 0, 0, this.config.viewportWidth, this.config.defaultFontSize, domTree, damage);
    } else {
      let y = 0;
      for (const child of document.children) {
        if (child.nodeType === 'element') {
          y = this.layoutNodeIncremental(child as DomElement, 0, y, this.config.viewportWidth, this.config.defaultFontSize, domTree, damage);
        }
      }
    }

    this.layoutPositionedElements();

    if (!damage.isEmpty()) damage.compact();
    return damage;
  }

  getLayoutBox(domId: string): LayoutBox | null {
    return this.layoutBoxes.get(domId) ?? null;
  }

  getElementAtPoint(x: number, y: number, scrollY = 0): DomElement | null {
    // Topmost in paint order: boxes in a positioned layer (higher z-index first) sit above in-flow
    // ones; within a layer the last laid out wins. Taking the last laid-out box regardless sent a
    // tap on Wikipedia's positioned Search button to the in-flow footer laid out after it.
    let best: DomElement | null = null;
    let bestLayer = -Infinity;
    for (let i = this.elementPositions.length - 1; i >= 0; i--) {
      const { element } = this.elementPositions[i]!;
      // Where it is painted now: an element laid out twice (a flex item) also has an entry where it no longer is.
      const box = this.layoutBoxes.get(element.domId);
      if (!box) continue;
      // Fixed boxes are drawn over the scrolled page at their viewport position (paint-engine).
      const py = scrollY !== 0 && inFixedBox(element) ? y - scrollY : y;
      if (
        // Its own lines only, each down to the next: a tap on the text beside a link that wraps opened the link.
        (box.pieces ?? [box]).some((b, i, all) => x >= b.x && x <= b.x + b.width && py >= b.y && py <= Math.max(b.y + b.height, all[i + 1]?.y ?? 0)) &&
        this.isHitTestable(element, x, py)
      ) {
        const layer = paintLayerOf(element);
        if (layer > bestLayer) { best = element; bestLayer = layer; }
      }
    }
    // An anonymous box is no element of the page: scripts got it as the target of a tap on the text of a flexbox or a table.
    while (best?.tagName === '::anonymous') best = best.parent as DomElement | null;
    return best;
  }

  /**
   * Only what is actually visible at the point takes a tap: hidden (visibility, pointer-events:none)
   * and clipped-away boxes used to be hit too, so a tap on Wikipedia's Search button followed the
   * invisible "Log in" link of the closed user menu laid out over it.
   */
  private isHitTestable(el: DomElement, x: number, y: number): boolean {
    const style = el.computedStyle;
    const visibility = style?.get('visibility');
    if (visibility === 'hidden' || visibility === 'collapse' || style?.get('pointer-events') === 'none') return false;
    const clip = clipFromAncestors(el);
    if (!clip) return true;
    return clip !== EMPTY_CLIP && x >= clip.x && x <= clip.x + clip.w && y >= clip.y && y <= clip.y + clip.h;
  }

  getConfig(): LayoutConfig {
    return { ...this.config };
  }

  updateConfig(config: Partial<LayoutConfig>): void {
    this.config = { ...this.config, ...config };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // CORE LAYOUT
  // ─────────────────────────────────────────────────────────────────────────

  /** Recursively layout a single DOM element and its children. Returns the total height consumed. */
  private layoutNode(
    node: DomElement,
    x: number,
    y: number,
    availableWidth: number,
    parentFontSize: number,
    domTree?: IDomTree,
  ): number {
    const style = node.computedStyle ?? new Map();
    const display = style.get('display') ?? 'block';
    const position = style.get('position') ?? 'static';

    if (display === 'none') return y;

    // ── Absolute/Fixed: removed from flow, laid out in second pass ──────
    if (position === 'absolute' || position === 'fixed') {
      // Still need a zero-size box so getElementAtPoint doesn't crash
      const box: LayoutBox = {
        x: 0, y: 0, width: 0, height: 0,
        marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0,
        paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0,
        borderTop: 0, borderRight: 0, borderBottom: 0, borderLeft: 0,
      };
      this.layoutBoxes.set(node.domId, box);
      this.elementPositions.push({ element: node, box });
      // Queue for positioned layout after normal flow
      // null is the viewport: fixed boxes, unless a transformed ancestor contains them.
      const containingBlock = findContainingBlockForScheme(node, position as 'absolute' | 'fixed' | 'sticky');
      const fontSize = this.resolveFontSize(style, parentFontSize);
      this.positionedQueue.push({ element: node, containingBlock, fontSize, availableWidth, domTree, staticX: x, staticY: y });
      return y; // doesn't take space in flow
    }

    const fmtType = classifyDisplay(display);
    const isBlock = fmtType === 'block';
    const table = isTable(node);

    // ── Resolve font-size for this element ────────────────────────────────
    const fontSize = this.resolveFontSize(style, parentFontSize);

    // ── Resolve all box model lengths ─────────────────────────────────────
    const resolve = (prop: string, fallback: string): number =>
      this.resolveLength(style.get(prop) ?? fallback, fontSize, availableWidth);

    const marginLeft   = resolve('margin-left',   style.get('margin') ?? '0');
    const marginRight  = resolve('margin-right',  style.get('margin') ?? '0');
    const marginTop    = resolve('margin-top',    style.get('margin') ?? '0');
    const marginBottom = resolve('margin-bottom', style.get('margin') ?? '0');

    const paddingTop    = resolve('padding-top',    style.get('padding') ?? '0');
    const paddingRight  = resolve('padding-right',  style.get('padding') ?? '0');
    const paddingBottom = resolve('padding-bottom', style.get('padding') ?? '0');
    const paddingLeft   = resolve('padding-left',   style.get('padding') ?? '0');

    const borderTop    = this.resolveBorder(style, 'top');
    const borderRight  = this.resolveBorder(style, 'right');
    const borderBottom = this.resolveBorder(style, 'bottom');
    const borderLeft   = this.resolveBorder(style, 'left');

    // ── Resolve width ─────────────────────────────────────────────────────
    const boxSizing = style.get('box-sizing') ?? 'content-box';
    // A table fits its content by itself.
    const specWidth = table && style.get('width')?.trim() === 'fit-content' ? 'auto' : style.get('width');
    const specHeight = style.get('height');

    // Intrinsic size from width/height HTML attributes for replaced elements
    // (img, iframe, video, canvas, embed, object). Used when CSS does not
    // specify a width/height, matching browser default sizing.
    const intrinsic = this.resolveIntrinsicSize(node);
    const own = MEASURED_AS_REPLACED.has(node.tagName.toLowerCase()) ? this.replacedSize(node, availableWidth, fontSize) : null;

    const aspectRatio = this.aspectRatioOf(node);

    // Auto margins take no space while the width is worked out (CSS 2.2 §10.3.3).
    // In a `text-align: -webkit-center` parent (<center>, <td align=center>) a block child without
    // horizontal margins is centred like `margin: 0 auto` (the WebKit/Blink behaviour pages rely on).
    const parentAlign = (node.parent as DomElement | null)?.computedStyle?.get('text-align');
    const zero = (v: string | undefined) => v === undefined || /^0(px)?$/.test(v.trim());
    const webkitCenter = (parentAlign === '-webkit-center' || parentAlign === '-moz-center')
      && zero(style.get('margin-left')) && zero(style.get('margin-right'));
    const marginLeftAuto = style.get('margin-left') === 'auto' || webkitCenter;
    const marginRightAuto = style.get('margin-right') === 'auto' || webkitCenter;
    const fixedMargins = (marginLeftAuto ? 0 : marginLeft) + (marginRightAuto ? 0 : marginRight);

    let borderWidthBox: number;
    // width: fit-content / max-content / min-content size the box to its content (CSS Sizing 3
    // §2.1). They resolved as lengths, to 0, so `width: fit-content` tags and pills had no width.
    const intrinsicWidth = specWidth !== undefined && INTRINSIC_WIDTH.test(specWidth.trim());
    if (own) {
      borderWidthBox = own.width;
    } else if (intrinsicWidth) {
      const frame = paddingLeft + paddingRight + borderLeft + borderRight;
      const flex = classifyDisplay(display) === 'flex';
      borderWidthBox = frame + (specWidth!.trim() === 'min-content'
        ? this.measureContentWidth(node, 1, fontSize, domTree, flex, true)
        : this.measureContentWidth(node, Math.max(0, availableWidth - fixedMargins - frame), fontSize, domTree, flex));
    } else if (specWidth && specWidth !== 'auto' && !this.cyclicPercentage(specWidth)) {
      // A specified width is the width, wider than the containing block or not (it overflows; CSS
      // 2.2 §10.3.3). It was capped at the available width, so W3C's full-bleed bands
      // (`width: 100vw; margin: 0 -50vw; left: 50%`) stopped short of the right edge.
      const specified = resolve('width', '0');
      borderWidthBox = boxSizing === 'border-box' ? specified : specified + paddingLeft + paddingRight + borderLeft + borderRight;
    } else if (intrinsic.width != null) {
      // width attribute supplies the intrinsic width (box-sizing aware).
      const intrinsicBox = boxSizing === 'border-box'
        ? intrinsic.width
        : intrinsic.width + paddingLeft + paddingRight + borderLeft + borderRight;
      borderWidthBox = Math.min(intrinsicBox, availableWidth);
    } else if (aspectRatio != null && specHeight && specHeight !== 'auto') {
      // Compute width from height × aspect-ratio
      const hContent = resolve('height', '0') - paddingTop - paddingBottom - borderTop - borderBottom;
      const wContent = hContent * aspectRatio;
      if (boxSizing === 'border-box') {
        borderWidthBox = Math.min(wContent + paddingLeft + paddingRight + borderLeft + borderRight, availableWidth);
      } else {
        borderWidthBox = Math.min(wContent + paddingLeft + paddingRight + borderLeft + borderRight, availableWidth);
      }
    } else {
      // width: auto fills the containing block minus the margins (it used to ignore them,
      // so `margin: 0 20px` pushed the box 20px past the right edge).
      borderWidthBox = Math.max(0, availableWidth - fixedMargins);
    }

    // ── min-width / max-width (CSS 2.2 §10.4) — were not applied at all ──
    const boxExtras = boxSizing === 'border-box' ? 0 : paddingLeft + paddingRight + borderLeft + borderRight;
    const maxWidth = style.get('max-width');
    if (!own && maxWidth && maxWidth !== 'none') borderWidthBox = Math.min(borderWidthBox, resolve('max-width', '0') + boxExtras);
    const minWidth = style.get('min-width');
    if (!own && minWidth && minWidth !== 'auto') borderWidthBox = Math.max(borderWidthBox, resolve('min-width', '0') + boxExtras);

    // ── Auto margins share the remaining space: `margin: 0 auto` centres the box ──
    // They take none while a shrink-to-fit width is measured.
    const leftMargin = (width: number): number => {
      if (!marginLeftAuto) return marginLeft;
      const free = this.measuringShrinkToFit ? 0 : Math.max(0, availableWidth - width - fixedMargins);
      return marginRightAuto ? free / 2 : free;
    };
    const usedMarginLeft = leftMargin(borderWidthBox);

    // ── Resolve height ────────────────────────────────────────────────────
    // A percentage resolves against the containing block's height, and is `auto` when that isn't
    // definite (CSS 2.2 §10.5). It resolved against the available *width*: `height: 50%` in a 200px
    // tall parent on a 600px wide page was 300px, and the parent grew to hold it.
    const pctHeight = specHeight !== undefined && /^-?[\d.]+%$/.test(specHeight.trim());
    const pctBase = pctHeight ? this.percentHeightBase(node) : null;
    const hasHeight = !!specHeight && specHeight !== 'auto' && (!pctHeight || pctBase !== null);
    let specifiedContentHeight: number;
    if (own) {
      specifiedContentHeight = own.height;
    } else if (hasHeight) {
      const outer = pctHeight ? parseFloat(specHeight!) / 100 * pctBase! : resolve('height', '0');
      specifiedContentHeight = boxSizing === 'border-box'
        ? outer - paddingTop - paddingBottom - borderTop - borderBottom
        : outer;
    } else if (intrinsic.height != null) {
      // height attribute supplies the intrinsic height (box-sizing aware).
      specifiedContentHeight = boxSizing === 'border-box'
        ? Math.max(0, intrinsic.height - paddingTop - paddingBottom - borderTop - borderBottom)
        : intrinsic.height;
    } else if (aspectRatio != null) {
      // Height from width / aspect-ratio. An auto width is definite too (the block fills its
      // container): it used to need an explicit width, so `aspect-ratio: 16/9` video and card
      // frames with width:auto were 0px tall.
      const wContent = borderWidthBox - paddingLeft - paddingRight - borderLeft - borderRight;
      specifiedContentHeight = wContent / aspectRatio;
    } else {
      specifiedContentHeight = 0;
    }

    // ── Position the border box ───────────────────────────────────────────
    const posX = x + usedMarginLeft;
    // The first child's top margin collapses through this box when nothing separates them.
    const childTopMargin = isBlock && !skipsChildLayout(node) ? this.firstChildTopMargin(node, fontSize, Math.max(0, borderWidthBox - paddingLeft - paddingRight - borderLeft - borderRight)) : 0;
    const posY = y + (childTopMargin !== 0 ? collapseMargins(marginTop, childTopMargin) : marginTop);

    // ── Content area dimensions (box-sizing aware) ────────────────────────
    const contentWidth  = Math.max(0, borderWidthBox - paddingLeft - paddingRight - borderLeft - borderRight);

    // ── Register element BEFORE children so it appears at a lower index.
    // getElementAtPoint iterates from the end (deepest/last-rendered first),
    // so children (pushed later by recursion) are checked before parents.
    const box: LayoutBox = {
      x: posX,
      y: posY,
      width: borderWidthBox,
      height: 0, // updated after children
      marginTop, marginRight, marginBottom, marginLeft: usedMarginLeft,
      paddingTop, paddingRight, paddingBottom, paddingLeft,
      borderTop, borderRight, borderBottom, borderLeft,
    };
    this.layoutBoxes.set(node.domId, box);
    this.elementPositions.push({ element: node, box });

    // ── Apply relative offset (does NOT affect sibling layout, nor how wide the box around it is) ──
    if (position === 'relative' && !this.measuringShrinkToFit) {
      const cbWidth = availableWidth;
      const cbHeight = availableWidth; // approximate
      applyInFlowOffset(box, style, fontSize, cbWidth, cbHeight);
    }

    // ── Layout children ────────────────────────────────────────────────────
    // ── Layout children (use box.x/y which includes relative offset) ────
    const contentX = box.x + borderLeft + paddingLeft;
    const contentY = box.y + borderTop + paddingTop;

    let childY: number;

    if (skipsChildLayout(node)) {
      // A control's children are its data (<option>s, a textarea's text), painted by the control:
      // a block-level <select> listed every option as page text.
      childY = contentY;
    } else if (fmtType === 'flex' || fmtType === 'inline-flex') {
      childY = this.layoutFlexContainer(node, contentX, contentY, contentWidth, fontSize, domTree);
    } else if (fmtType === 'grid' || fmtType === 'inline-grid') {
      childY = this.layoutGridContainer(node, contentX, contentY, contentWidth, fontSize, domTree);
    } else if (table) {
      const frameV = paddingTop + paddingBottom + borderTop + borderBottom;
      childY = this.layoutTableContainer(node, contentX, contentY, contentWidth, fontSize, domTree,
        this.clampContentHeight(style, specifiedContentHeight, resolve, boxSizing, frameV));
      // Its columns made its width, so only now is it known what its auto margins share: a `margin: 0 auto` table
      // without a width stayed at the left.
      const shift = leftMargin(box.width) - usedMarginLeft;
      this.translateContent(node, shift, 0);
      box.x += shift;
      box.marginLeft = usedMarginLeft + shift;
    } else if (fmtType === 'table') {
      // A cell's (or caption's) content is an ordinary block formatting context. It was sent back
      // through table layout, which found no rows in it, so content such as Wikipedia's search
      // field (an inline-block in a display:table-cell div) was never laid out.
      childY = this.layoutBlockChildren(node, contentX, contentY, contentWidth, fontSize, domTree);
    } else if (isBlock) {
      childY = this.layoutBlockChildren(node, contentX, contentY, contentWidth, fontSize, domTree, childTopMargin !== 0);
    } else {
      childY = this.layoutInlineChildren(node, contentX, contentY, contentWidth, fontSize, domTree);
    }

    // Check for multi-column layout (applies to any block formatting context)
    const colCountRaw = style.get('column-count');
    const colWidthRaw = style.get('column-width');
    const hasColumns = (colCountRaw && colCountRaw !== 'auto') || (colWidthRaw && colWidthRaw !== 'auto');
    if (hasColumns) {
      const colGap = resolve('column-gap', '0');
      const colRuleW = this.parseBorderWidth(style.get('column-rule-width') ?? 'medium');
      let colCount = 1;
      let colWidthVal = 0;
      if (colCountRaw && colCountRaw !== 'auto') colCount = parseInt(colCountRaw, 10) || 1;
      if (colWidthRaw && colWidthRaw !== 'auto') colWidthVal = resolve('column-width', '0');
      const mcCtx = new MultiColumnFormattingContext({
        columnCount: colCount,
        columnWidth: colWidthVal,
        columnGap: colGap,
        columnRuleWidth: colRuleW,
        columnRuleStyle: style.get('column-rule-style') ?? 'none',
        columnRuleColor: style.get('column-rule-color') ?? 'currentcolor',
        availableWidth: contentWidth,
        availableHeight: null,
        fontSize,
      });
      const contentH = childY - contentY;
      mcCtx.resolve(contentH);
      this.multiColumnContexts.set(node.domId, mcCtx);
      box.height = Math.max(box.height, mcCtx.getTotalHeight() + paddingTop + paddingBottom + borderTop + borderBottom);
    }

    // ── Compute content height ────────────────────────────────────────────
    // A box that clips its overflow keeps its specified height; it grew to fit its content, so a
    // 300px overflow:hidden carousel or card was as tall as everything in it.
    // ponytail: overflow:visible boxes with a height still grow to their content (it covers Nova's
    // font metrics being wider than the page's), where browsers let the content overflow.
    // A collapsed box keeps its height too: `height: 0` (collapsed menus, Wikipedia's folded
    // contents list) and a visibility:hidden box, whose content can't be seen anyway. They grew to
    // their content, leaving a large empty box where nothing was meant to be.
    const collapsed = hasHeight && (specifiedContentHeight <= 0 || style.get('visibility') === 'hidden');
    // A table always grows: its rows are never cut.
    const clips = !table && (collapsed || (hasHeight && !['visible', undefined].includes(style.get('overflow-y') ?? style.get('overflow'))));
    const contentHeight = own ? own.height : this.clampContentHeight(style, clips ? specifiedContentHeight : Math.max(specifiedContentHeight, childY - contentY),
      resolve, boxSizing, paddingTop + paddingBottom + borderTop + borderBottom);
    if (!/^(inline-)?(flex|grid)$/.test(fmtType)) this.centreButtonContent(node, contentHeight, childY - contentY);

    // ── Update LayoutBox with final height ───────────────────────────────
    box.height = contentHeight + paddingTop + paddingBottom + borderTop + borderBottom;
    this.applyStaticTranslation(node, box, style, fontSize);

    // ── Handle overflow: create scrollable container if needed ────────────
    const overflowX = style.get('overflow-x') ?? style.get('overflow') ?? 'visible';
    const overflowY = style.get('overflow-y') ?? style.get('overflow') ?? 'visible';
    if (overflowX === 'scroll' || overflowX === 'auto' || overflowY === 'scroll' || overflowY === 'auto') {
      const clientW = box.width - paddingLeft - paddingRight - borderLeft - borderRight;
      const clientH = box.height - paddingTop - paddingBottom - borderTop - borderBottom;
      const contentW = contentWidth;
      const contentH = contentHeight;
      const scrollW = Math.max(clientW, contentW);
      const scrollH = Math.max(clientH, contentH);
      const ox = overflowX === 'scroll' || (overflowX === 'auto' && contentW > clientW) ? 'scroll' : 'visible';
      const oy = overflowY === 'scroll' || (overflowY === 'auto' && contentH > clientH) ? 'scroll' : 'visible';
      if (ox !== 'visible' || oy !== 'visible') {
        const sc: import('./compositing/scroll-compositor').ScrollableContainer = {
          id: 'scroll-' + node.domId,
          elementId: node.domId,
          scrollX: 0,
          scrollY: 0,
          scrollWidth: scrollW,
          scrollHeight: scrollH,
          clientWidth: clientW,
          clientHeight: clientH,
          overflowX: ox as 'visible' | 'hidden' | 'scroll' | 'auto',
          overflowY: oy as 'visible' | 'hidden' | 'scroll' | 'auto',
          onScroll: null,
        };
        this.scrollContainers.set(node.domId, sc);
      }
    }

    // Write back to DOM tree so paint-engine can read it.
    if (domTree) {
      domTree.setLayoutBox(node, box);
    }

    // Return the next Y position after this element's margin box.
    this.flowEnds.set(node.domId, posY + box.height + marginBottom);
    return posY + box.height + marginBottom;
  }

  /**
   * Incremental version of layoutNode: skips clean subtrees, tracks damage.
   */
  private layoutNodeIncremental(
    node: DomElement,
    x: number,
    y: number,
    availableWidth: number,
    parentFontSize: number,
    domTree: IDomTree,
    damage: DamageTracker,
  ): number {
    const style = node.computedStyle ?? new Map();
    const display = style.get('display') ?? 'inline';
    if (display === 'none' && !node._dirtyLayout) return y;

    if (!node._dirtyLayout) {
      const existingBox = this.layoutBoxes.get(node.domId);
      if (existingBox) {
        const childContentY = existingBox.y + existingBox.borderTop + existingBox.paddingTop;
        let childY = childContentY;
        for (const child of boxChildren(node)) {
          // An anonymous wrapper (bare text in a flex or grid container) is made fresh by boxChildren on
          // every call, so it always looked dirty and was laid out on its own at this walk's x and width:
          // the text of nav links, buttons and result rows jumped to x=0 on the first reflow. It is laid
          // out with its parent, which is dirty whenever its content changed.
          if (child.nodeType === 'element' && (child as DomElement).tagName !== '::anonymous') {
            childY = this.layoutNodeIncremental(child as DomElement, x, childY, availableWidth, parentFontSize, domTree, damage);
          }
        }
        // The flow end, not the box's: relative offsets and transforms move the box only.
        return this.flowEnds.get(node.domId) ?? existingBox.y + existingBox.height + existingBox.marginBottom;
      }
      return y;
    }

    const oldBox = this.layoutBoxes.get(node.domId);
    const newEndY = this.layoutNode(node, x, y, availableWidth, parentFontSize, domTree);
    const newBox = this.layoutBoxes.get(node.domId);
    if (newBox) {
      damage.addBox(newBox);
      if (oldBox) {
        const hasMoved = oldBox.x !== newBox.x || oldBox.y !== newBox.y;
        const hasResized = oldBox.width !== newBox.width || oldBox.height !== newBox.height;
        if (hasMoved || hasResized) {
          damage.addBox(oldBox);
        }
      }
    }

    // Layout is done for this subtree — clear layout-dirty flags. The subtree
    // must NOT have its paint-dirty flags cleared here: paint dirtiness can
    // originate independently of layout (e.g. async image decode setting
    // _dirtyPaint), and wiping it would drop the repaint. Instead, mark the
    // re-laid-out subtree as needing paint so paintIncremental refreshes it.
    domTree.markSubtreeDirty(node, 'paint');
    domTree.clearSubtreeDirty(node, 'layout');
    return newEndY;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // BLOCK FORMATTING CONTEXT
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Lays out children of a block-level element using a block formatting context.
   *
   * Per CSS 2.2 §9.2.1.1:
   * - Block-level children are stacked vertically.
   * - Inline-level children are wrapped in anonymous blocks.
   * - Adjacent vertical margins collapse (§8.3.1).
   */
  private layoutBlockChildren(
    parent: DomElement,
    contentX: number,
    contentY: number,
    availableWidth: number,
    parentFontSize: number,
    domTree?: IDomTree,
    collapseFirstTop = false,
  ): number {
    const style = parent.computedStyle ?? new Map();
    const oldFloatContext = this.floatContext;
    // Only a block formatting context root starts with no floats. Every block used to, so a float
    // never reached its parent's later siblings: `clear` saw nothing and content flowed over it
    // (Wikipedia's floated search box overlapped the footer, which then took the button's taps).
    const bfcRoot = !oldFloatContext || this.establishesBfc(parent);

    this.floatContext = new FloatContext(
      contentX,
      contentY,
      availableWidth,
      0, // height computed during layout
    );
    if (!bfcRoot) this.floatContext.takeFloatsFrom(oldFloatContext!);
    const ownBox = this.layoutBoxes.get(parent.domId);
    if (ownBox) ownBox.textRuns = undefined; // each run of loose text below adds its own

    let childY = contentY;
    let inlineRun: ClassifiedChild[] = [];
    // The bottom margin of the block laid out just before, while nothing separates it from the next:
    // adjacent sibling margins collapse (CSS 2.2 §8.3.1). They were added, so every gap between
    // paragraphs, headings and list items was doubled (two 16px margins made 32px, not 16px).
    let prevMarginBottom: number | null = null;
    // The first child's top margin already moved this box (it collapsed through it), so the child
    // starts at the content top.
    let liftFirst = collapseFirstTop;

    const flushInlineRun = (): void => {
      if (inlineRun.length === 0) return;
      childY = this.layoutAnonymousBlock(parent, inlineRun, contentX, childY, availableWidth, parentFontSize, domTree);
      inlineRun = [];
      prevMarginBottom = null;
      liftFirst = false;
    };

    for (const child of boxChildren(parent)) {
      if (child.nodeType === 'text') {
        // Pure-whitespace text nodes between block boxes render nothing and
        // must not create empty anonymous blocks that add stray line height. After inline
        // content it is a word space: `<a>Wikipedia</a> <a>web</a>` and `<b>x</b> <i>y</i>`
        // used to run together ("Wikipediaweb").
        if (inlineRun.length === 0 && !isVisibleText(child)) continue;
        inlineRun.push({ node: child, display: 'inline', isBlock: false });
        continue;
      }
      if (child.nodeType === 'element') {
        const childEl = child as DomElement;
        const childStyle = childEl.computedStyle ?? new Map();
        const childPos = childStyle.get('position') ?? 'static';

        // Absolute/fixed children: queue for positioned pass
        if (childPos === 'absolute' || childPos === 'fixed') {
          flushInlineRun();
          const childFontSize = this.resolveFontSize(childStyle, parentFontSize);
          const cb = findContainingBlockForScheme(childEl, childPos as 'absolute' | 'fixed' | 'sticky');
          this.positionedQueue.push({ element: childEl, containingBlock: cb, fontSize: childFontSize, availableWidth, domTree, staticX: contentX, staticY: childY });
          continue;
        }

        // Handle float
        const floatVal = childStyle.get('float') ?? 'none';
        if ((floatVal === 'left' || floatVal === 'right') && childStyle.get('display') !== 'none') {
          flushInlineRun();
          // While a shrink-to-fit width is measured, a right float packs at the start like everything else: placed at the
          // right edge of the whole available width it made the box measure that wide (Google's account bar, a block
          // holding a `float: right` group, took the full header and squeezed the All / Images tabs into a column).
          this.layoutFloatElement(childEl, this.measuringShrinkToFit ? 'left' : floatVal as 'left' | 'right', contentX, childY, availableWidth, parentFontSize, domTree);
          continue;
        }

        const display = childStyle.get('display') ?? 'block';
        // display:none elements produce no layout box and are removed from flow
        if (display === 'none') continue;
        const childFmt = classifyDisplay(display);
        const isBlockBox = childFmt === 'block' || childFmt === 'flex' || childFmt === 'grid' || childFmt === 'table';
        if (isBlockBox) {
          flushInlineRun();

          // Handle clear — move below all floats on the cleared side
          const clearVal = childStyle.get('clear') ?? 'none';
          if (clearVal !== 'none') {
            const cleared = this.floatContext.getYAfterClear(clearVal as 'left' | 'right' | 'both' | 'none', childY);
            if (cleared !== childY) prevMarginBottom = null; // clearance separates the margins
            childY = cleared;
          }

          const top = this.effectiveTopMargin(childEl, parentFontSize, availableWidth);
          const pending = prevMarginBottom;
          const lifted = liftFirst;
          if (liftFirst) {
            childY -= top;
            liftFirst = false;
          } else if (prevMarginBottom !== null) {
            childY -= prevMarginBottom + top - collapseMargins(prevMarginBottom, top);
          }
          // A table or a block that starts its own formatting context must not overlap floats
          // (CSS 2.2 §9.5): it goes beside them, narrowed, or below them when the band is too
          // narrow. It was laid out across the whole line, under the float: Wikipedia's contents
          // box (display: table) covered the floated figure's caption.
          // ponytail: the band is measured at the box's top edge only.
          let bandX = contentX, bandWidth = availableWidth;
          if (this.floatContext?.hasFloats() && (childFmt === 'table' || this.establishesBfc(childEl))) {
            const free = this.floatContext.getAvailableWidth(childY, 1);
            if (free < availableWidth) {
              if (free >= Math.min(availableWidth / 3, 200)) {
                bandX = contentX + this.floatContext.getLeftOffset(childY, 1);
                bandWidth = free;
              } else {
                childY = this.floatContext.getYAfterClear('both', childY);
              }
            }
          }
          const startY = childY;
          childY = this.layoutNode(childEl, bandX, childY, bandWidth, parentFontSize, domTree);
          const laid = this.layoutBoxes.get(childEl.domId);
          prevMarginBottom = laid?.marginBottom ?? 0;
          // An empty block (no height, border or padding) lets its top and bottom margins collapse
          // through it with its neighbours' (§8.3.1): `<div style="margin:10px 0"></div>` between
          // two paragraphs added 10px to their 20px gap.
          // ponytail: not when it is the first child whose margin already collapsed into the parent.
          if (laid && laid.height === 0 && childFmt === 'block' && !lifted && !laid.textRuns?.length) {
            const before = pending !== null ? collapseMargins(pending, top) : top;
            const edge = startY + top - before; // bottom edge of whatever came before
            const through = collapseMargins(before, laid.marginBottom);
            childY = edge + through;
            prevMarginBottom = through;
          }
        } else {
          inlineRun.push({ node: childEl, display, isBlock: false });
        }
      }
    }
    flushInlineRun();

    if (bfcRoot) {
      // A BFC root grows to contain its floats (CSS 2.2 §10.6.7), e.g. the overflow:hidden clearfix.
      if (this.floatContext.hasFloats()) childY = Math.max(childY, this.floatContext.getCurrentBottom());
    } else {
      oldFloatContext!.takeFloatsFrom(this.floatContext);
    }
    this.floatContext = oldFloatContext;
    return childY;
  }

  /**
   * The height a percentage height of `el` resolves against: its parent's definite content height
   * (a length, or a percentage of a definite one), the viewport for the root; null when auto.
   */
  /**
   * `el`'s specified outer `height` in px (before box-sizing), or null when it behaves as auto: no
   * height, or a percentage of a containing block whose height isn't definite (CSS 2.2 §10.5).
   */
  private specifiedHeight(el: DomElement, fontSize: number): number | null {
    const h = (el.computedStyle?.get('height') ?? 'auto').trim();
    if (h === 'auto') return null;
    if (!/^-?[\d.]+%$/.test(h)) return this.resolveLength(h, fontSize, 0);
    const base = this.percentHeightBase(el);
    return base === null ? null : parseFloat(h) / 100 * base;
  }

  /**
   * A size in px, or null for one that isn't a length this engine can compute: auto, `fit-content`, Wikipedia's `width: round(…)`. It
   * counts as auto, as a declaration a browser doesn't know does; resolveLength alone makes it 0.
   */
  private lengthOrNull(value: string, fontSize: number, base: number): number | null {
    const n = this.resolveLength(value, fontSize, base);
    return n !== 0 || parseFloat(value) === 0 || (base === 0 && value.endsWith('%')) ? n : null;
  }

  private percentHeightBase(el: DomElement, depth = 0): number | null {
    const position = el.computedStyle?.get('position');
    if (position === 'absolute' || position === 'fixed') {
      // Of its containing block's padding box, which is laid out before it (CSS 2.2 §10.1).
      const cb = findContainingBlockForScheme(el, position), box = cb && this.layoutBoxes.get(cb.domId);
      return !cb ? this.config.viewportHeight : box ? Math.max(0, box.height - box.borderTop - box.borderBottom) : null;
    }
    const parent = el.parent;
    if (!parent || parent.nodeType !== 'element' || depth > 32) return this.config.viewportHeight;
    const p = parent as DomElement;
    const style = p.computedStyle ?? new Map<string, string>();
    const h = (style.get('height') ?? 'auto').trim();
    if (h === 'auto') return p.tagName.toLowerCase() === 'html' ? this.config.viewportHeight : null;
    const fontSize = parseFloat(style.get('font-size') ?? '') || this.config.defaultFontSize;
    const base = h.includes('%') ? this.percentHeightBase(p, depth + 1) : 0;
    const outer = base === null ? null : this.lengthOrNull(h, fontSize, base);
    if (outer === null) return null;
    if ((style.get('box-sizing') ?? 'content-box') !== 'border-box') return outer;
    const side = (prop: string): number => this.resolveLength(style.get(prop) ?? '0', fontSize, 0);
    return Math.max(0, outer - side('padding-top') - side('padding-bottom')
      - this.parseBorderWidth(style.get('border-top-width') ?? '0') - this.parseBorderWidth(style.get('border-bottom-width') ?? '0'));
  }

  /**
   * A transform made only of translations (and the `translate` property) moves the box and its
   * content after layout, like a relative offset, so paint, taps and getBoundingClientRect agree.
   * Static transforms weren't applied at all: `top:50%; left:50%; transform:translate(-50%,-50%)`
   * centring sat half a box down-right, and slide offsets never moved.
   * ponytail: scale/rotate/skew aren't drawn (the rasterizer has no general matrix).
   */
  private applyStaticTranslation(node: DomElement, box: LayoutBox, style: ReadonlyMap<string, string>, fontSize: number): void {
    let dx = 0, dy = 0;
    const len = (v: string | undefined, along: number): number => {
      if (!v) return 0;
      const t = v.trim();
      return t.endsWith('%') && !MATH_FN.test(t) ? parseFloat(t) / 100 * along : this.resolveLength(t, fontSize, along);
    };
    const transform = style.get('transform')?.replace(IDENTITY_TRANSFORM_FN, '').trim();
    if (transform && transform !== 'none') {
      const fns = [...transform.matchAll(/(translate(?:X|Y|3d)?)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/gi)];
      if (fns.length === 0 || transform.replace(/(translate(?:X|Y|3d)?)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/gi, '').trim() !== '') {
        (node as { _staticTranslate?: { x: number; y: number } })._staticTranslate = undefined;
        return;
      }
      for (const [, name, args] of fns) {
        const a = args!.split(/\s*,\s*/);
        const fn = name!.toLowerCase();
        if (fn === 'translatex') dx += len(a[0], box.width);
        else if (fn === 'translatey') dy += len(a[0], box.height);
        else { dx += len(a[0], box.width); dy += len(a[1], box.height); }
      }
    }
    const tr = style.get('translate');
    if (tr && tr !== 'none') {
      const [x, y] = tr.trim().split(/\s+/);
      dx += len(x, box.width);
      dy += len(y, box.height);
    }
    (node as { _staticTranslate?: { x: number; y: number } })._staticTranslate = dx || dy ? { x: dx, y: dy } : undefined;
    if (!dx && !dy) return;
    box.x += dx;
    box.y += dy;
    this.translateContent(node, dx, dy);
  }

  /** CSS 2.2 §9.4.1: boxes whose contents are laid out in a new block formatting context. */
  /**
   * The top margin that collapses through `el` from its first in-flow block child (and that child's
   * first child, …), CSS 2.2 §8.3.1: none when `el` has a top border or padding, is a BFC root, or
   * starts with inline content. It never collapsed, so `body { margin: 8px } h1 { margin: 21px }`
   * put the heading 29px down instead of 21px, and a wrapper's background began above its child's
   * margin instead of below it.
   */
  private firstChildTopMargin(el: DomElement, fontSize: number, containingWidth: number, depth = 0): number {
    const st = el.computedStyle;
    if (!st || depth > 16 || this.establishesBfc(el) || skipsChildLayout(el)) return 0;
    if (!['block', 'list-item'].includes(st.get('display') ?? 'block')) return 0;
    if (this.parseBorderWidth(st.get('border-top-width') ?? '0') > 0) return 0;
    if (this.resolveLength(st.get('padding-top') ?? st.get('padding') ?? '0', fontSize, containingWidth) > 0) return 0;
    for (const child of boxChildren(el)) {
      if (child.nodeType === 'text') {
        if (!isVisibleText(child)) continue;
        return 0;
      }
      if (child.nodeType !== 'element') continue;
      const cs = (child as DomElement).computedStyle ?? new Map<string, string>();
      if (cs.get('display') === 'none' || ['absolute', 'fixed'].includes(cs.get('position') ?? '')) continue;
      if ((cs.get('float') ?? 'none') !== 'none') return 0;
      return this.effectiveTopMargin(child as DomElement, fontSize, containingWidth, depth + 1);
    }
    return 0;
  }

  /** A block's own top margin collapsed with the ones that collapse through it from its children. */
  private effectiveTopMargin(el: DomElement, parentFontSize: number, containingWidth: number, depth = 0): number {
    const cs = el.computedStyle ?? new Map<string, string>();
    if (!['block', 'list-item', 'flex', 'grid', 'table', 'flow-root'].includes(cs.get('display') ?? 'block')) return 0;
    const fs = this.resolveFontSize(cs, parentFontSize);
    const raw = cs.get('margin-top') ?? cs.get('margin') ?? '0';
    const own = raw === 'auto' ? 0 : this.resolveLength(raw, fs, containingWidth);
    return collapseMargins(own, this.firstChildTopMargin(el, fs, containingWidth, depth));
  }

  private establishesBfc(el: DomElement): boolean {
    const style = el.computedStyle;
    if (!style || el.tagName.toLowerCase() === 'html') return true;
    const display = style.get('display') ?? 'block';
    if (['flow-root', 'inline-block', 'table-cell', 'table-caption', 'flex', 'inline-flex', 'grid', 'inline-grid', 'table', 'inline-table'].includes(display)) return true;
    const float = style.get('float');
    if (float === 'left' || float === 'right') return true;
    const position = style.get('position');
    if (position === 'absolute' || position === 'fixed') return true;
    const overflow = style.get('overflow-x') ?? style.get('overflow') ?? 'visible';
    if (overflow !== 'visible' && overflow !== 'clip') return true;
    const parentDisplay = (el.parent as DomElement | null)?.computedStyle?.get('display') ?? '';
    return parentDisplay.includes('flex') || parentDisplay.includes('grid');
  }

  /**
   * Lays out a floated element.
   *
   * Per CSS 2.2 §9.5: A float is placed as far to the left (or right) as
   * possible, within the containing block's content area.
   */
  private layoutFloatElement(
    el: DomElement,
    side: 'left' | 'right',
    contentX: number,
    contentY: number,
    availableWidth: number,
    parentFontSize: number,
    domTree?: IDomTree,
  ): void {
    const elStyle = el.computedStyle ?? new Map();
    const floatedTable = isTable(el);
    const elFontSize = this.resolveFontSize(elStyle, parentFontSize);

    // Resolve box model
    const resolve = (prop: string, fallback: string): number =>
      this.resolveLength(elStyle.get(prop) ?? fallback, elFontSize, availableWidth);

    const marginTop    = resolve('margin-top',    elStyle.get('margin') ?? '0');
    const marginRight  = resolve('margin-right',  elStyle.get('margin') ?? '0');
    const marginBottom = resolve('margin-bottom', elStyle.get('margin') ?? '0');
    const marginLeft   = resolve('margin-left',   elStyle.get('margin') ?? '0');

    const paddingTop    = resolve('padding-top',    elStyle.get('padding') ?? '0');
    const paddingRight  = resolve('padding-right',  elStyle.get('padding') ?? '0');
    const paddingBottom = resolve('padding-bottom', elStyle.get('padding') ?? '0');
    const paddingLeft   = resolve('padding-left',   elStyle.get('padding') ?? '0');

    const borderTop    = this.resolveBorder(elStyle, 'top');
    const borderRight  = this.resolveBorder(elStyle, 'right');
    const borderBottom = this.resolveBorder(elStyle, 'bottom');
    const borderLeft   = this.resolveBorder(elStyle, 'left');

    // Resolve width — floated elements shrink-wrap
    const boxSizing = elStyle.get('box-sizing') ?? 'content-box';
    const specWidth = elStyle.get('width');
    const frame = paddingLeft + paddingRight + borderLeft + borderRight;
    const room = Math.max(0, availableWidth - marginLeft - marginRight - frame);
    // A replaced element or a control is sized by itself, as in the flow (CSS 2.2 §10.3.6, §10.6.2), not by its children:
    // it has none to lay out, so a floated `<img width="100" height="50">` was 100×0 and text ran through its place.
    const own = this.replacedSize(el, availableWidth, elFontSize);
    let borderWidthBox: number;

    // A float's fit-content width is its shrink-to-fit width (the auto branch); as a length it was 0.
    if (own) {
      borderWidthBox = own.width;
    } else if (specWidth && specWidth !== 'auto' && !INTRINSIC_WIDTH.test(specWidth.trim())) {
      const specified = resolve('width', '0');
      if (boxSizing === 'border-box') {
        borderWidthBox = specified;
      } else {
        borderWidthBox = specified + paddingLeft + paddingRight + borderLeft + borderRight;
      }
    } else {
      // Auto width: shrink-to-fit (CSS 2.2 §10.3.5). It took the whole line, so floated menu items
      // (IANA's header nav, `li { float: left }` menus) stacked vertically instead of in a row.
      const flex = ['flex', 'inline-flex'].includes(elStyle.get('display') ?? '');
      // A floated table starts at the room it has: table layout shrinks it to its columns, and a
      // caption wraps to that width instead of widening the table to its own line length.
      borderWidthBox = floatedTable ? room + frame : this.measureContentWidth(el, room, elFontSize, domTree, flex) + frame;
    }
    // min-width / max-width cap a float too (CSS 2.2 §10.4); they were never read here, so Wikipedia's infobox
    // (`float: right; max-width: 320px`) on a tablet took the whole column and squeezed the text beside it to a word.
    if (!own) {
      const extras = boxSizing === 'border-box' ? 0 : paddingLeft + paddingRight + borderLeft + borderRight;
      const maxW = elStyle.get('max-width');
      if (maxW && maxW !== 'none' && !maxW.includes('content')) borderWidthBox = Math.min(borderWidthBox, resolve('max-width', '0') + extras);
      const minW = elStyle.get('min-width');
      if (minW && minW !== 'auto' && !minW.includes('content')) borderWidthBox = Math.max(borderWidthBox, resolve('min-width', '0') + extras);
    }

    // Resolve height
    // A percentage of an auto-height parent is auto (it resolved against the available width).
    const outerHeight = this.specifiedHeight(el, elFontSize);
    const specifiedContentHeight = own ? own.height
      : (outerHeight ?? 0) - (outerHeight !== null && boxSizing === 'border-box' ? paddingTop + paddingBottom + borderTop + borderBottom : 0);

    // Create preliminary box
    const box: LayoutBox = {
      x: 0,
      y: 0,
      width: borderWidthBox,
      height: 0,
      marginTop, marginRight, marginBottom, marginLeft,
      paddingTop, paddingRight, paddingBottom, paddingLeft,
      borderTop, borderRight, borderBottom, borderLeft,
    };
    // Registered before the children: their text runs need the box (a float's own text was
    // dropped), and hit testing wants children after their parent.
    this.layoutBoxes.set(el.domId, box);
    this.elementPositions.push({ element: el, box });
    if (domTree) domTree.setLayoutBox(el, box);

    // Layout children to determine height
    const contentWidth = borderWidthBox - paddingLeft - paddingRight - borderLeft - borderRight;
    const childContentX = contentX + borderLeft + paddingLeft;
    const childContentY = contentY + borderTop + paddingTop;

    let childY = contentY;
    const fmtType = classifyDisplay(elStyle.get('display') ?? 'block');

    if (skipsChildLayout(el)) {
      childY = childContentY;
    } else if (fmtType === 'flex' || fmtType === 'inline-flex') {
      childY = this.layoutFlexContainer(el, childContentX, childContentY, contentWidth, elFontSize, domTree);
    } else if (fmtType === 'grid' || fmtType === 'inline-grid') {
      childY = this.layoutGridContainer(el, childContentX, childContentY, contentWidth, elFontSize, domTree);
    } else if (floatedTable) {
      // A floated `display: table` (Wikipedia's <figure>, floated right) went to inline layout below,
      // so its image and its caption ran side by side as text and the box took the whole column.
      childY = this.layoutTableContainer(el, childContentX, childContentY, contentWidth, elFontSize, domTree, Math.max(0, specifiedContentHeight));
    } else if (fmtType === 'block') {
      childY = this.layoutBlockChildren(el, childContentX, childContentY, contentWidth, elFontSize, domTree);
    } else {
      childY = this.layoutInlineChildren(el, childContentX, childContentY, contentWidth, elFontSize, domTree);
    }

    // Compute final height
    const contentHeight = Math.max(specifiedContentHeight, childY - childContentY);
    box.height = contentHeight + paddingTop + paddingBottom + borderTop + borderBottom;

    // Place the float, then move its content there: placeFloat moves the box (below earlier
    // floats, to the right edge), and the content used to stay where it was laid out, so every
    // floated <li> after the first drew its text on top of the first (Wikipedia's sidebar).
    if (this.floatContext) {
      // To the left while a width is measured: at the right edge it made the content as wide as the room it had.
      this.floatContext.placeFloat(box, this.measuringShrinkToFit ? 'left' : side, contentY);
    } else {
      box.x = contentX + marginLeft;
      box.y = contentY + marginTop;
    }
    this.translateContent(el, box.x + borderLeft + paddingLeft - childContentX, box.y + borderTop + paddingTop - childContentY);
  }

  /**
   * Lays out an anonymous block containing inline-level children.
   *
   * This handles the case where a block container has inline-level children
   * mixed with block-level children. The inline content is wrapped in an
   * anonymous block box.
   */
  private layoutAnonymousBlock(
    parent: DomElement,
    children: Array<{ node: DomNode; display: string; isBlock: boolean }>,
    contentX: number,
    startY: number,
    availableWidth: number,
    parentFontSize: number,
    domTree?: IDomTree,
  ): number {
    const exclusionZones = this.floatContext?.getExclusionZones() ?? [];
    const ifc = new InlineFormattingContext(availableWidth, startY, {
      exclusionZones,
      defaultFontSize: parentFontSize,
      originX: contentX,
    });
    const inlineBlocksFrom = this.pendingInlineBlocks.length;
    const parentStyle = parent.computedStyle ?? new Map();
    const parentLineHeight = this.resolveLineHeight(parentStyle, parentFontSize);
    // text-indent applies to the block's first line only: this run must start its content.
    const indent = parentStyle.get('text-indent');
    const firstContent = boxChildren(parent).find((c) => c.nodeType !== 'text' || isVisibleText(c));
    if (indent && indent !== '0' && indent !== '0px' && children[0]?.node === firstContent) {
      ifc.setTextIndent(this.resolveLength(indent, parentFontSize, availableWidth));
    }

    for (const child of children) {
      if (child.node.nodeType === 'text') {
        const textNode = child.node as DomElement & { text?: string };
        const text = textNode.text ?? (child.node as unknown as { text: string }).text ?? '';
        if (text) {
          this.applyTextSpacing(ifc, parent, parentFontSize);
          ifc.addTextRun(transformText(text, parent), parentFontSize, parentLineHeight, parent.computedStyle?.get('font-family') ?? 'sans-serif', fontStyleAndWeight(parent.computedStyle), preservesWhitespace(parent), null, noWrap(parent));
        }
        continue;
      }

      if (child.node.nodeType !== 'element') continue;

      const el = child.node as DomElement;
      const elStyle = el.computedStyle ?? new Map();
      const elDisplay = elStyle.get('display') ?? 'inline';
      const elPosition = elStyle.get('position') ?? 'static';
      const elClassified = classifyDisplay(elDisplay);
      // display:none inside a line takes no room. It was laid out (unpainted) as an inline: Wikipedia's
      // hidden `<sup style="display:none">` "[update]" link broke "As of 2026, the most used …".
      if (elClassified === 'none') continue;
      // <br> is a forced line break. It was an empty inline as wide as the line: a wrap plus an
      // extra line, so every <br> left a blank line too.
      if (el.tagName.toLowerCase() === 'br' && elDisplay !== 'none') {
        ifc.lineBreak(this.resolveLineHeight(elStyle, this.resolveFontSize(elStyle, parentFontSize)));
        continue;
      }

      // Absolute/fixed children are removed from flow. Their static position is where the line has got
      // to, not its start: MDN's link icons (`::after { position: absolute }`) sat at the left edge.
      if (elPosition === 'absolute' || elPosition === 'fixed') {
        const containingBlock = findContainingBlockForScheme(el, elPosition as 'absolute' | 'fixed' | 'sticky');
        const elFontSize = this.resolveFontSize(elStyle, parentFontSize);
        this.positionedQueue.push({ element: el, containingBlock, fontSize: elFontSize, availableWidth, domTree, staticX: ifc.cursor().x, staticY: ifc.cursor().y });
        continue;
      }

      if (isAtomicInline(elClassified)) {
        // Layout as inline-block: block formatting inside, inline positioning outside
        this.layoutInlineBlockElement(el, ifc, contentX, startY, availableWidth, parentFontSize, domTree);
      } else {
        // Regular inline element or text
        this.flowInlineElement(el, ifc, contentX, startY, availableWidth, parentFontSize, domTree);
      }
    }

    const totalHeight = ifc.finalize(this.measuringShrinkToFit ? 'start' : effectiveTextAlign(parent));
    const box = this.layoutBoxes.get(parent.domId);
    const before = box?.textRuns;
    this.populateTextRuns(parent, ifc, parentFontSize);
    // The last text replaced the ones before it: of `text<div>…</div>more` only "more" was shown.
    if (box?.textRuns && before && box.textRuns !== before) box.textRuns = [...before, ...box.textRuns];
    this.placeInlineBlocks(inlineBlocksFrom);
    return startY + (totalHeight && Math.max(totalHeight, parentLineHeight)); // 0: it holds nothing
  }

  // ─────────────────────────────────────────────────────────────────────────
  // TABLE FORMATTING CONTEXT
  // ─────────────────────────────────────────────────────────────────────────

  private layoutTableContainer(
    parent: DomElement,
    contentX: number,
    contentY: number,
    availableWidth: number,
    parentFontSize: number,
    domTree?: IDomTree,
    minHeight = 0,
  ): number {
    const style = parent.computedStyle ?? new Map();
    const fontSize = this.resolveFontSize(style, parentFontSize);

    const resolve = (prop: string, fallback: string): number =>
      this.resolveLength(style.get(prop) ?? fallback, fontSize, availableWidth);

    const tableLayout = (style.get('table-layout') ?? 'auto') as 'auto' | 'fixed';
    const borderCollapse = (style.get('border-collapse') ?? 'separate') as 'separate' | 'collapse';
    const borderSpacing = Math.max(0, resolve('border-spacing', '0'));
    const specWidth = style.get('width')?.trim() ?? 'auto';
    // While a shrink-to-fit width is measured a percentage counts as auto, but a table with fixed layout takes all there is.
    const autoWidth = specWidth === 'auto' || INTRINSIC_WIDTH.test(specWidth) || (tableLayout === 'auto' && this.cyclicPercentage(specWidth));
    const tableBox = this.layoutBoxes.get(parent.domId)!;
    const frame = this.tableFrame(parent, fontSize);

    const anonChildren = generateAnonymousTableBoxes(boxChildren(parent)) as DomElement[];
    const childrenOf = (role: string): DomElement[] => anonChildren.filter((el) => classifyTableChild(el.computedStyle!.get('display')!) === role);
    const rowGroups = childrenOf('row-group');
    const captions = childrenOf('caption');

    // A table is at least as wide as its `min-width` and the widest word of its captions.
    let minWidth = this.cyclicPercentage(style.get('min-width')) ? 0
      : this.resolveLength(style.get('min-width') ?? '0', fontSize, availableWidth + frame.x) - (style.get('box-sizing') === 'border-box' ? frame.x : 0);
    for (const caption of captions) {
      const right = this.measureLayout(caption, () => this.layoutNode(caption, 0, 0, 1, fontSize, domTree));
      const box = this.layoutBoxes.get(caption.domId)!;
      minWidth = Math.max(minWidth, Math.max(box.x + box.width, right + box.paddingRight + box.borderRight) + box.marginRight - frame.x);
    }

    const tblCtx = new TableFormattingContext({
      tableLayout, borderCollapse, borderSpacing, availableWidth, fontSize, autoWidth, minWidth, minHeight,
      scalePercents: !this.measuringShrinkToFit || !this.sizesByContent(parent),
    });

    // <col>/<colgroup> widths, by column (span attributes count).
    let colIndex = 0;
    const colWidth = (el: DomElement): void => {
      const span = Math.min(1000, Math.max(1, parseInt(el.attributes.get('span') ?? '1', 10) || 1));
      const w = el.computedStyle?.get('width') ?? el.attributes.get('width') ?? '';
      for (let k = 0; k < span; k++, colIndex++) tblCtx.setColumnWidth(colIndex, /^\d+$/.test(w) ? `${w}px` : w);
    };
    for (const el of anonChildren) {
      const role = classifyTableChild(el.computedStyle!.get('display')!);
      if (role === 'col') colWidth(el);
      else if (role === 'col-group') {
        const cols = el.children.filter((c): c is DomElement => c.nodeType === 'element' && classifyTableChild((c as DomElement).computedStyle?.get('display') ?? '') === 'col');
        if (cols.length > 0) cols.forEach(colWidth); else colWidth(el);
      }
    }

    // Header groups first and footer groups last, whatever their source order (CSS 2.2 §17.2).
    const groupRank = (g: DomElement): number => {
      const d = g.computedStyle?.get('display');
      return d === 'table-header-group' ? 0 : d === 'table-footer-group' ? 2 : 1;
    };
    rowGroups.sort((a, b) => groupRank(a) - groupRank(b));

    // Which grid slots earlier rows' rowspans cover: a cell takes the next free column.
    const occupied = new Set<string>();
    let rowIndex = 0;
    for (const rg of rowGroups) {
      const groupRows = tableRows(boxChildren(rg));
      const groupEnd = rowIndex + groupRows.length;
      for (const rowEl of groupRows) {
        const cells: TableCell[] = [];
        let col = 0;
        for (const cellChild of boxChildren(rowEl)) {
          if (cellChild.nodeType !== 'element') continue;
          const cellEl = cellChild as DomElement;
          if (!cellEl.computedStyle) cellEl.computedStyle = new Map();
          const cellDisplay = cellEl.computedStyle.get('display') ?? 'inline';
          if (classifyTableChild(cellDisplay) !== 'cell') continue;
          const span = (name: string): number => parseInt(cellEl.attributes.get(name) ?? '1', 10);
          const colspan = Math.min(1000, Math.max(1, span('colspan') || 1));
          // A cell ends with its row group, and `rowspan="0"` goes on to that end (HTML §4.9.12). It ran on into the body
          // from a <thead>, so the first row of the body moved one column to the right.
          const rowspan = Math.min(groupEnd - rowIndex, span('rowspan') >= 0 ? span('rowspan') || Infinity : 1);
          while (occupied.has(`${rowIndex},${col}`)) col++;
          for (let r = 0; r < rowspan; r++) for (let c = 0; c < colspan; c++) occupied.add(`${rowIndex + r},${col + c}`);
          cells.push({
            element: cellEl,
            row: 0,
            col,
            rowspan,
            colspan,
            box: { ...BARE, x: 0, y: 0, width: 0, height: 0 },
            contentWidth: 0,
            contentHeight: 0,
          });
          col += colspan;
        }
        tblCtx.addRow(cells, rowEl, rg);
        rowIndex++;
      }
    }
    const rows = tblCtx.getRows();
    const collapsed = borderCollapse === 'collapse' ? this.collapseBorders(parent, rows) : null;
    if (collapsed?.size) tableBox.borders = NO_BORDERS; // its cells draw its frame
    // ponytail: content widths are measured with two throwaway layouts per cell; past this many
    // cells they are skipped (they count as empty) to bound the cost on huge tables.
    let measureBudget = tableLayout === 'fixed' && !autoWidth ? 0 : 400;
    for (const cell of rows.flatMap((row) => row.cells)) {
      const { x, y } = this.tableFrame(cell.element, fontSize, collapsed?.get(cell.element));
      cell.frameX = x;
      cell.frameY = inQuirksMode() ? 0 : y; // there a cell's height is its border box's
      if (measureBudget-- <= 0) continue;
      const { min, max } = this.measureCellWidths(cell.element, availableWidth, fontSize, domTree);
      cell.minContent = min + x;
      cell.maxContent = max + x;
    }

    tblCtx.resolve((value, font) => this.resolveLength(value, parseFloat(font) || fontSize, availableWidth));
    const used = tblCtx.getTotalWidth();
    tableBox.width = used + tableBox.paddingLeft + tableBox.paddingRight + tableBox.borderLeft + tableBox.borderRight;

    // Captions are above and below the border of the table, as wide as it.
    const above = tableBox.borderTop + tableBox.paddingTop, below = tableBox.paddingBottom + tableBox.borderBottom;
    const placeCaptions = (bottom: boolean, top: number): number => captions
      .filter((el) => (el.computedStyle!.get('caption-side') === 'bottom') === bottom)
      .reduce((y, el) => this.layoutNode(el, contentX - tableBox.borderLeft - tableBox.paddingLeft, y, tableBox.width, fontSize, domTree), top);
    const gridTop = placeCaptions(false, contentY - above);

    tblCtx.layoutCells(
      contentX,
      gridTop + above,
      (cellEl: DomElement, x: number, y: number, w: number) => {
        const cellBox: LayoutBox = { ...BARE, x, y, width: w, height: 0 };
        this.layoutBoxes.set(cellEl.domId, cellBox);
        this.elementPositions.push({ element: cellEl, box: cellBox });
        if (domTree) domTree.setLayoutBox(cellEl, cellBox);
        // A cell is as wide as its column(s): its own `width` only sized the column. Laid out at its
        // own width, a `width:25%` cell came out a quarter of its column.
        const cellStyle = cellEl.computedStyle;
        // Its `height` likewise only sizes the row (layoutCells() counts it): laid out at its natural
        // height, the row stretch can then place the content per vertical-align. Margins don't apply to cells
        // (CSS 2.2 §8.3): `td { margin: 1.2em 0 }` moved them down, out of their rows.
        const unused = ['height', 'min-width', 'max-width', 'min-height', 'max-height', 'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left'];
        const borders = collapsed?.get(cellEl);
        const saved = new Map(['width', 'box-sizing', ...unused, ...(borders?.keys() ?? [])].map((k) => [k, cellStyle?.get(k)] as const));
        borders?.forEach((v, k) => cellStyle?.set(k, v));
        cellStyle?.set('width', `${w}px`);
        cellStyle?.set('box-sizing', 'border-box');
        for (const k of unused) cellStyle?.delete(k);
        this.layoutNode(cellEl, x, y, w, fontSize, domTree);
        if (cellStyle) for (const [k, v] of saved) { if (v === undefined) cellStyle.delete(k); else cellStyle.set(k, v); }
        const laid = this.layoutBoxes.get(cellEl.domId);
        if (laid) laid.borders = borders;
        return laid?.height;
      },
      (cellEl: DomElement, h: number) => {
        const box = this.layoutBoxes.get(cellEl.domId);
        if (!box || box.height >= h) return;
        // vertical-align in a cell places its content in the stretched height (it stayed on top).
        const free = h - box.height;
        const va = cellEl.computedStyle?.get('vertical-align');
        const shift = va === 'middle' ? free / 2 : va === 'bottom' ? free : 0;
        if (shift) this.translateContent(cellEl, 0, shift);
        box.height = h;
      },
      (cellEl: DomElement, dy: number) => {
        const box = this.layoutBoxes.get(cellEl.domId);
        if (box) box.y += dy;
        this.translateContent(cellEl, 0, dy);
      },
    );

    // Rows and row groups have a box for their background, painted cell by cell: the spacing between the cells shows the
    // table, and a cell over two rows keeps the colour of the first. They had none, so striped rows were never painted.
    // A group without rows has an empty one: when a script hid its last row, its background stayed on the page.
    const rowBoxes = new Map<DomElement, LayoutBox>(rowGroups.map((el) => [el, { ...BARE, x: contentX, y: contentY, width: 0, height: 0 }]));
    for (const row of rows) {
      const pieces = row.cells.map((cell): LayoutBox => {
        const { x, y, width, height } = this.layoutBoxes.get(cell.element.domId)!;
        return { ...BARE, x, y, width, height, borders: NO_BORDERS };
      });
      for (const el of new Set([row.group, row.element])) {
        if (!el) continue;
        let box = rowBoxes.get(el);
        if (!box?.pieces) rowBoxes.set(el, box = { ...BARE, x: contentX + tblCtx.spacing, y: row.y, width: used - 2 * tblCtx.spacing, height: 0, pieces: [] });
        box.height = row.y + row.height - box.y;
        box.pieces!.push(...pieces);
      }
    }
    for (const [el, box] of rowBoxes) {
      this.layoutBoxes.set(el.domId, box);
      domTree?.setLayoutBox(el, box);
    }

    const gridHeight = above + Math.max(minHeight, tblCtx.getTotalHeight()) + below;
    if (captions.length > 0) tableBox.pieces = [{ ...tableBox, y: gridTop, height: gridHeight }];
    return placeCaptions(true, gridTop + gridHeight) - below;
  }

  /** The padding and borders of a table or a part of it, across and down. Percentages count as 0 (CSS Tables 3 §4.1). */
  private tableFrame(el: DomElement, parentFontSize: number, lines: ReadonlyMap<string, string> = el.computedStyle!): { x: number; y: number } {
    const style = el.computedStyle!, fontSize = this.resolveFontSize(style, parentFontSize);
    const side = (s: keyof typeof BORDER_PROPS): number => this.resolveBorder(lines, s)
      + this.resolveLength(style.get(`padding-${s}`) ?? style.get('padding') ?? '0', fontSize, 0);
    return { x: side('left') + side('right'), y: side('top') + side('bottom') };
  }

  /**
   * Is `el` somewhere in a table cell or in a flex or grid container? Those ask a table how wide it is without its percentages.
   * What counts is the containing block: a popup in a flexbox isn't in it, and its text wrapped too early.
   */
  private sizesByContent(el: DomElement): boolean {
    for (let n: DomElement | null = el; n;) {
      n = findContainingBlockForScheme(n, n.computedStyle?.get('position') as 'absolute');
      if (/^table-cell$|flex$|grid$/.test(n?.computedStyle?.get('display') ?? '')) return true;
    }
    return false;
  }

  /**
   * Collapsed borders (CSS 2.2 §17.6.2): one line an edge, the widest that the cells beside it, their rows and row groups
   * and the table ask for. A cell draws the lines at its top and left, and at its bottom and right where no cell follows.
   * Every cell drew its own, so `td { border: 1px solid }` made lines of 2px, and a row's `border-bottom` was never drawn.
   * ponytail: `hidden`, line styles at equal widths and <col> borders don't count, and a cell beside several others (a
   * rowspan or colspan) takes the widest of their lines for its whole edge. The table's own line ends with a short row.
   */
  private collapseBorders(table: DomElement, rows: readonly TableRow[]): Map<DomElement, Map<string, string>> {
    type Side = keyof typeof BORDER_PROPS;
    const grid: (TableCell | undefined)[][] = rows.map(() => []);
    for (const cell of rows.flatMap((row) => row.cells)) {
      for (const row of grid.slice(cell.row, cell.row + cell.rowspan)) {
        for (let c = cell.col; c < cell.col + cell.colspan; c++) row[c] = cell;
      }
    }
    const at = (r0: number, r1: number, c0: number, c1: number): DomElement[] => {
      const found: DomElement[] = [];
      for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) { const cell = grid[r]?.[c]; if (cell) found.push(cell.element); }
      return found;
    };
    const of = (side: Side, ...els: (DomElement | undefined)[]) => els.map((el) => [el, side] as const);
    const result = new Map<DomElement, Map<string, string>>();
    for (const cell of rows.flatMap((row) => row.cells)) {
      const el = cell.element;
      const r0 = cell.row, r1 = Math.min(rows.length, r0 + cell.rowspan), c0 = cell.col, c1 = c0 + cell.colspan;
      const above = rows[r0 - 1], first = rows[r0]!, last = rows[r1 - 1]!, below = rows[r1];
      const own = rows.slice(r0, r1);
      const borders = new Map<string, string>();
      result.set(el, borders);
      // Of lines of the same width the first one listed is drawn.
      const draw = (side: Side, lines: (readonly [DomElement | undefined, Side])[]): void => {
        let width = 0, style = 'none', color = 'transparent';
        for (const [from, s] of lines) {
          const w = parseFloat(from?.computedStyle?.get(BORDER_PROPS[s][0]) ?? '') || 0;
          if (w <= width) continue;
          width = w;
          style = from!.computedStyle!.get(BORDER_PROPS[s][1]) ?? 'none';
          color = from!.computedStyle!.get(BORDER_PROPS[s][2]) ?? 'transparent';
        }
        borders.set(BORDER_PROPS[side][0], `${width}px`).set(BORDER_PROPS[side][1], style).set(BORDER_PROPS[side][2], color);
      };
      draw('top', [...of('bottom', ...at(r0 - 1, r0, c0, c1)), ...of('top', el), ...of('bottom', above?.element), ...of('top', first.element),
        ...(above?.group === first.group ? [] : [...of('bottom', above?.group), ...of('top', first.group)]), ...of('top', above ? undefined : table)]);
      draw('left', [...of('right', ...at(r0, r1, c0 - 1, c0)), ...of('left', el),
        ...(c0 === 0 ? of('left', ...own.map((r) => r.element), ...own.map((r) => r.group), table) : [])]);
      draw('bottom', at(r1, r1 + 1, c0, c1).length > 0 ? [] : [...of('bottom', el, last.element), ...of('top', below?.element),
        ...(below?.group === last.group ? [] : [...of('bottom', last.group), ...of('top', below?.group)]), ...of('bottom', below ? undefined : table)]);
      draw('right', at(r0, r1, c1, c1 + 1).length > 0 ? [] : of('right', el, ...own.map((r) => r.element), ...own.map((r) => r.group), table));
    }
    return result;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // FLEX FORMATTING CONTEXT
  // ─────────────────────────────────────────────────────────────────────────

  private layoutFlexContainer(
    parent: DomElement,
    contentX: number,
    contentY: number,
    availableWidth: number,
    parentFontSize: number,
    domTree?: IDomTree,
  ): number {
    const style = parent.computedStyle ?? new Map();
    const fontSize = this.resolveFontSize(style, parentFontSize);

    const resolve = (prop: string, fallback: string): number =>
      this.resolveLength(style.get(prop) ?? fallback, fontSize, availableWidth);

    // ── Resolve container flex properties ────────────────────────────────
    const direction = (style.get('flex-direction') ?? 'row') as FlexDirection;
    const wrap = (style.get('flex-wrap') ?? 'nowrap') as FlexWrap;
    // While measuring a shrink-to-fit width, items are packed at the start, as text-align is: centred
    // items reported where they were centred in the whole available width, so an `inline-flex;
    // justify-content: center` button (Wikipedia's menu button, a 20px icon) measured 114px wide.
    const justifyContent = (this.measuringShrinkToFit ? 'flex-start' : style.get('justify-content') ?? 'flex-start') as JustifyContent;
    const alignItems = (style.get('align-items') ?? 'stretch') as AlignItems;
    const alignContent = (style.get('align-content') ?? 'stretch') as AlignContent;
    const isHorizontal = isRowDirection(direction);

    const rowGap = resolve('row-gap', style.get('gap') ?? '0');
    const columnGap = resolve('column-gap', style.get('gap') ?? '0');
    const mainAxisGap = isHorizontal ? columnGap : rowGap;
    const crossAxisGap = isHorizontal ? rowGap : columnGap;

    // Resolve container cross size (height for row, width for column)
    const crossSizeProp = isHorizontal ? 'height' : 'width';
    let availableCrossSize: number | null = null;
    const rawCross = style.get(crossSizeProp);
    if (rawCross && rawCross !== 'auto') {
      // A percentage height of an auto-height parent is auto (it resolved against the width, so an
      // `inline-flex; height: 100%` box was as tall as it was wide).
      availableCrossSize = isHorizontal ? this.specifiedHeight(parent, fontSize) : resolve(crossSizeProp, '0');
    } else if (!isHorizontal) {
      availableCrossSize = availableWidth; // a column's cross size is its (definite) width
    }

    // A column's main size is its definite content-box height, else the sum of its items (set
    // below). It was the container's width, so every column item was as tall as the page was wide.
    let columnMainSize: number | null = null;
    const rawHeight = style.get('height');
    if (!isHorizontal && rawHeight && rawHeight !== 'auto' && !rawHeight.includes('%')) {
      columnMainSize = resolve('height', '0');
      if ((style.get('box-sizing') ?? 'content-box') === 'border-box') {
        columnMainSize = Math.max(0, columnMainSize - resolve('padding-top', style.get('padding') ?? '0') - resolve('padding-bottom', style.get('padding') ?? '0')
          - this.parseBorderWidth(style.get('border-top-width') ?? '0') - this.parseBorderWidth(style.get('border-bottom-width') ?? '0'));
      }
    }

    // ── Collect flex items ───────────────────────────────────────────────
    const flexItems: FlexItem[] = [];

    for (const child of boxChildren(parent)) {
      if (child.nodeType !== 'element') continue;
      const childEl = child as DomElement;
      const childStyle = childEl.computedStyle ?? new Map();
      const childDisplay = childStyle.get('display') ?? 'inline';
      if (childDisplay === 'none') continue;
      const childPos = childStyle.get('position') ?? 'static';
      if (childPos === 'absolute' || childPos === 'fixed') {
        // Queue for positioned layout after flex flow
        const containingBlock = findContainingBlockForScheme(childEl, childPos as 'absolute' | 'fixed' | 'sticky');
        const childFontSize = this.resolveFontSize(childStyle, fontSize);
        this.positionedQueue.push({ element: childEl, containingBlock, fontSize: childFontSize, availableWidth, domTree, staticX: contentX, staticY: contentY });
        continue;
      }

      const childFmtType = classifyDisplay(childDisplay);
      // Children of a flex/grid container are blockified items (CSS Display §2.7); inline ones
      // (an <img>, a <span>) used to be skipped, so Wikipedia's footer wordmark had no box.
      if (childFmtType === 'none') continue;

      const rc = (prop: string, fallback: string): number =>
        this.resolveLength(childStyle.get(prop) ?? fallback, fontSize, availableWidth);

      const item: FlexItem = {
        element: childEl,
        order: parseInt(childStyle.get('order') ?? '0', 10) || 0,
        flexGrow: parseFloat(childStyle.get('flex-grow') ?? '0') || 0,
        flexShrink: parseFloat(childStyle.get('flex-shrink') ?? '1') || 0,
        flexBasis: 0,
        mainSize: 0,
        crossSize: 0,
        mainOffset: 0,
        crossOffset: 0,
        autoMargins: {
          left: childStyle.get('margin-left') === 'auto', right: childStyle.get('margin-right') === 'auto',
          top: childStyle.get('margin-top') === 'auto', bottom: childStyle.get('margin-bottom') === 'auto',
        },
        marginLeft:   rc('margin-left',   childStyle.get('margin') ?? '0'),
        marginRight:  rc('margin-right',  childStyle.get('margin') ?? '0'),
        marginTop:    rc('margin-top',    childStyle.get('margin') ?? '0'),
        marginBottom: rc('margin-bottom', childStyle.get('margin') ?? '0'),
        paddingTop:    rc('padding-top',    childStyle.get('padding') ?? '0'),
        paddingRight:  rc('padding-right',  childStyle.get('padding') ?? '0'),
        paddingBottom: rc('padding-bottom', childStyle.get('padding') ?? '0'),
        paddingLeft:   rc('padding-left',   childStyle.get('padding') ?? '0'),
        borderTop:    this.resolveBorder(childStyle, 'top'),
        borderRight:  this.resolveBorder(childStyle, 'right'),
        borderBottom: this.resolveBorder(childStyle, 'bottom'),
        borderLeft:   this.resolveBorder(childStyle, 'left'),
        alignSelf: (childStyle.get('align-self') ?? 'auto') as AlignSelf,
        hasDefiniteCrossSize: false,
      };

      // flex: <grow> <shrink>? || <basis> (CSS Flexbox §7.2). The old split turned shrink 0 into 1
      // (`parseFloat('0') || 1`, so `flex: 0 0 120px` and `flex: none` items still shrank), took the
      // basis from the flex-basis longhand instead (`0 0 120px` was 0 wide) and read `1 200px` as
      // shrink 200.
      // A replaced item (an svg icon, an img) is as wide as its intrinsic width, as a basis and as its automatic
      // minimum: an svg's content measures 0 (its children are never laid out), so `<svg width="24" height="24">`
      // was 0 px wide, never drawn, and shrank to nothing in a shrink-to-fit button.
      const own = REPLACED_TAGS.has(childEl.tagName.toLowerCase()) ? this.replacedSize(childEl, availableWidth, this.resolveFontSize(childStyle, fontSize)) : null;
      const replacedWidth = own && own.width - own.frame;
      const flexShorthand = childStyle.get('flex');
      const flex = flexShorthand ? parseFlexShorthand(flexShorthand) : null;
      if (flex) { item.flexGrow = flex.grow; item.flexShrink = flex.shrink; }
      // The basis: the shorthand's, else flex-basis; `auto` is the main size, else the content size.
      const basis = flex ? flex.basis : (childStyle.get('flex-basis') ?? 'auto');
      let autoBasis = false;
      if (basis !== 'auto' && basis !== 'content') {
        item.flexBasis = this.resolveLength(basis, fontSize, availableWidth);
      } else {
        const rawMain = childStyle.get(isHorizontal ? 'width' : 'height');
        // A column item's percentage height resolves against the column's definite height, and is auto when
        // there is none (CSS 2.2 §10.5). It resolved against the width: CNN's `height: 100%` lead video in an
        // auto-height column was as tall as it was wide (a 442 px square, blank above the headline).
        const pctColumn = !isHorizontal && !!rawMain && rawMain.includes('%');
        if (pctColumn && columnMainSize !== null && /^[\d.]+%$/.test(rawMain!.trim())) item.flexBasis = columnMainSize * parseFloat(rawMain!) / 100;
        else if (rawMain && rawMain !== 'auto' && !pctColumn && !(isHorizontal && this.cyclicPercentage(rawMain))) item.flexBasis = rc(isHorizontal ? 'width' : 'height', '0');
        else autoBasis = true;
      }
      // flex-basis:auto with width:auto is the item's max-content width (CSS Flexbox §9.2.3.E).
      // It was 0, so a text column next to a thumbnail (Wikipedia search results) was laid out
      // 0px wide, one word per line, and the results ran ~23,000px down the page.
      if (autoBasis && isHorizontal && item.flexBasis === 0) {
        // A flex container item is measured as one: measured as a block, its items stacked and the
        // basis was the widest of them, not their sum (MDN's "Web / HTML" breadcrumbs, one letter wide).
        item.flexBasis = replacedWidth ?? this.measureContentWidth(childEl, availableWidth, this.resolveFontSize(childStyle, fontSize), domTree,
          /^(inline-)?flex$/.test(childStyle.get('display') ?? ''));
      }
      // The main-axis min/max the flex algorithm clamps to (§9.7). min-width: auto is the content's
      // min-content width for an item that doesn't scroll (§4.5), measured only if its line shrinks.
      // ponytail: rows only; a column's min/max-height still applies after layout.
      if (isHorizontal) {
        const minW = (childStyle.get('min-width') ?? 'auto').trim();
        const maxW = (childStyle.get('max-width') ?? 'none').trim();
        if (minW !== 'auto' && !minW.includes('content')) item.minMainSize = rc('min-width', '0');
        if (maxW !== 'none' && !maxW.includes('content')) item.maxMainSize = rc('max-width', '0');
        const scrolls = /hidden|scroll|auto|clip/.test(childStyle.get('overflow-x') ?? childStyle.get('overflow') ?? 'visible');
        // The flex algorithm works in border-box widths (the box is laid out at its main size and
        // the next item placed after it). A content-box width, min/max and a measured content
        // size left out padding and border: a `width: 100px; padding: 5px; border: 5px` item came
        // out 100 wide, not 120, and its content was squeezed.
        const frameW = item.paddingLeft + item.paddingRight + item.borderLeft + item.borderRight;
        const contentBoxed = (childStyle.get('box-sizing') ?? 'content-box') !== 'border-box';
        if (autoBasis || contentBoxed) item.flexBasis += frameW;
        if (contentBoxed && item.minMainSize !== undefined) item.minMainSize += frameW;
        if (contentBoxed && item.maxMainSize !== undefined) item.maxMainSize += frameW;
        const childIsTable = isTable(childEl);
        if (childIsTable || (minW === 'auto' && !scrolls)) {
          const childFont = this.resolveFontSize(childStyle, fontSize);
          const childIsFlex = /flex/.test(childStyle.get('display') ?? '');
          let measured: number | undefined;
          // A percentage width can shrink to nothing (CSS Sizing 3 §5.2.2).
          item.autoMinMainSize = () => (measured ??= (replacedWidth === null ? this.measureContentWidth(childEl, 1, childFont, domTree, childIsFlex, true)
            : childStyle.get('width')?.includes('%') ? 0 : replacedWidth) + frameW);
          // A table is never narrower than its words, whatever its width says: the next item was placed over it.
          if (childIsTable) item.minMainSize = Math.max(item.minMainSize ?? 0, item.autoMinMainSize());
        }
      }
      // In a column it is the item's content height, laid out at the container's width.
      if (autoBasis && !isHorizontal) item.flexBasis = this.measureHeight(childEl, availableWidth, fontSize, domTree);
      // min-height: auto is the content height in a column (§4.5), so `flex: 1 1 0` items in an
      // auto-height column are as tall as their content. They were 0 tall: IANA's home panels
      // stacked their headings on one another and their lists spilled over the footer.
      // ponytail: skipped for items with a definite height (min(content, height) per spec).
      if (!isHorizontal && (childStyle.get('min-height') ?? 'auto').trim() === 'auto'
          && !/hidden|scroll|auto|clip/.test(childStyle.get('overflow-y') ?? childStyle.get('overflow') ?? 'visible')
          && ((childStyle.get('height') ?? 'auto') === 'auto')) {
        item.minMainSize = Math.max(item.minMainSize ?? 0, autoBasis ? item.flexBasis : this.measureHeight(childEl, availableWidth, fontSize, domTree));
      }

      // Check if item has explicit cross size
      const crossSizePropItem = isHorizontal ? 'height' : 'width';
      const rawItemCross = childStyle.get(crossSizePropItem);
      const itemCross = !rawItemCross || rawItemCross === 'auto' ? null
        : isHorizontal ? this.specifiedHeight(childEl, fontSize) : rc(crossSizePropItem, '0');
      if (itemCross !== null) {
        item.hasDefiniteCrossSize = true;
        item.crossSize = itemCross;
      }

      flexItems.push(item);
    }

    if (flexItems.length === 0) return isHorizontal ? contentY : contentY + (columnMainSize ?? 0);

    if (!isHorizontal && columnMainSize === null) {
      columnMainSize = flexItems.reduce((s, it) => s + Math.max(it.flexBasis, it.minMainSize ?? 0) + it.marginTop + it.marginBottom, 0) + (flexItems.length - 1) * mainAxisGap;
    }

    // ── Create flex context and resolve main sizes ──────────────────────
    const flexOptions = {
      direction, wrap, justifyContent, alignItems, alignContent,
      mainAxisGap, crossAxisGap,
      availableMainSize: isHorizontal ? availableWidth : columnMainSize!,
      availableCrossSize,
    };
    const flexCtx = new FlexFormattingContext(flexOptions);

    for (const item of flexItems) flexCtx.addItem(item);
    flexCtx.resolveMainSizes();

    // ── Compute positions (main + cross) ────────────────────────────────
    // First pass: preliminary positions using natural cross sizes
    flexCtx.computePositions();
    const itemsInLineOrder = flexCtx.getItemsInLineOrder();

    // ── Layout each item via layoutNode ─────────────────────────────────
    const mainSizeProp = isHorizontal ? 'width' : 'height';

    for (const item of itemsInLineOrder) {
      let borderBoxX: number;
      let borderBoxY: number;

      if (isHorizontal) {
        borderBoxX = contentX + item.mainOffset;
        borderBoxY = contentY + item.crossOffset;
      } else {
        borderBoxX = contentX + item.crossOffset;
        borderBoxY = contentY + item.mainOffset;
      }

      let itemAvailWidth = isHorizontal ? item.mainSize : availableWidth;
      // A column item that doesn't stretch (align-items: center, `margin: 0 auto`) is as wide as its
      // content, not the column. A replaced one knows its size (narrowed here, its `max-width: 50%` was applied twice), and a
      // table works that out by itself.
      const itemStyle = item.element.computedStyle ?? new Map<string, string>();
      const align = item.alignSelf === 'auto' ? alignItems : item.alignSelf;
      const stretches = align === 'stretch' && !item.autoMargins?.left && !item.autoMargins?.right;
      if (!isHorizontal && !item.hasDefiniteCrossSize && !stretches && !isTable(item.element) && !MEASURED_AS_REPLACED.has(item.element.tagName.toLowerCase())) {
        const frame = item.paddingLeft + item.paddingRight + item.borderLeft + item.borderRight;
        itemAvailWidth = Math.min(availableWidth, this.measureContentWidth(item.element, Math.max(0, availableWidth - frame - item.marginLeft - item.marginRight),
          this.resolveFontSize(itemStyle, fontSize), domTree) + frame + item.marginLeft + item.marginRight);
      }

      // Override the main-axis size for this layout so layoutNode uses the flex-computed mainSize
      // instead of the element's explicit width/height. Restored afterwards: it used to stay, so a
      // re-layout at another width kept the old size as if it were authored.
      const origStyle = item.element.computedStyle;
      const authored = (['width', 'height', 'min-width', 'max-width'] as const).map((k) => [k, origStyle?.get(k)] as const);
      // A zero main size applies too: an `overflow: hidden` item in a `height: 0` column, or an
      // accordion panel (`flex: 1 1 0` in a collapsed container), was laid out at its content
      // height instead of collapsing (the override was skipped for 0).
      if (origStyle && item.mainSize >= 0 && (isHorizontal || !hasCaption(item.element))) {
        const contentBox = (origStyle.get('box-sizing') ?? 'content-box') === 'content-box';
        const frame = !contentBox ? 0 : isHorizontal
          ? item.paddingLeft + item.paddingRight + item.borderLeft + item.borderRight
          : item.paddingTop + item.paddingBottom + item.borderTop + item.borderBottom;
        origStyle.set(mainSizeProp, `${Math.max(0, item.mainSize - frame)}px`);
      }
      // The flex algorithm has applied min/max-width against the container (§9.7). Applied again here, a percentage
      // was of the item's own main size: the Guardian's `max-width: 74%` section title shrank to 74% of "News" and broke
      // it into "Ne / ws".
      if (isHorizontal && origStyle && item.mainSize >= 0) { origStyle.delete('min-width'); origStyle.delete('max-width'); }
      // Stretched across a column a table is as wide as it: its rows would make it as wide as they are.
      if (!isHorizontal && origStyle && isTable(item.element) && stretches && !item.hasDefiniteCrossSize) {
        const frame = origStyle.get('box-sizing') === 'border-box' ? 0 : item.paddingLeft + item.paddingRight + item.borderLeft + item.borderRight;
        origStyle.set('width', `${Math.max(0, availableWidth - item.marginLeft - item.marginRight - frame)}px`);
      }

      this.layoutNode(
        item.element,
        borderBoxX,
        borderBoxY,
        itemAvailWidth,
        fontSize,
        domTree,
      );
      // Restored on the same condition it was set: a zero main size was set (above) but never restored, so every
      // empty flex item (icons, collapsed ad slots) kept `width: 0px` as if authored and stayed 0 wide once filled.
      if (origStyle) for (const [k, v] of authored) { if (v === undefined) origStyle.delete(k); else origStyle.set(k, v); }
    }

    // ── Update cross sizes from actual layout ───────────────────────────
    flexCtx.updateCrossSizesFromLayout();

    // An auto-height row is its lines' height clamped by min-/max-height, and its lines are placed in that (CSS Flexbox
    // §9.4 steps 8 and 15). They kept their content height, so NPR's `min-height: 30px; align-items: center` audio
    // buttons centred their label in its own 21px and left it at the top of the button.
    if (isHorizontal && availableCrossSize === null) {
      const lines = flexCtx.getTotalCrossSize();
      const frameV = resolve('padding-top', style.get('padding') ?? '0') + resolve('padding-bottom', style.get('padding') ?? '0')
        + this.parseBorderWidth(style.get('border-top-width') ?? '0') + this.parseBorderWidth(style.get('border-bottom-width') ?? '0');
      const clamped = this.clampContentHeight(style, lines, resolve, style.get('box-sizing') ?? 'content-box', frameV);
      if (clamped !== lines) flexOptions.availableCrossSize = clamped;
    }

    // ── Recompute positions with correct cross sizes ────────────────────
    flexCtx.computePositions();
    const totalCrossSize = flexCtx.getTotalCrossSize();
    const finalItems = flexCtx.getItemsInLineOrder();

    // Reposition items using offsets computed by the flex algorithm
    for (const item of finalItems) {
      let finalX: number;
      let finalY: number;

      if (isHorizontal) {
        finalX = contentX + item.mainOffset;
        finalY = contentY + item.crossOffset;
      } else {
        finalX = contentX + item.crossOffset;
        finalY = contentY + item.mainOffset;
      }

      // Apply position: relative offsets (these were already applied by
      // layoutNode but get overwritten by the repositioning step).
      const itemStyle = item.element.computedStyle;
      if (itemStyle) {
        const itemPosition = itemStyle.get('position') ?? 'static';
        if (itemPosition === 'relative') {
          // right / bottom too: only left / top were applied.
          const at = { x: finalX, y: finalY } as LayoutBox;
          applyInFlowOffset(at, itemStyle, fontSize, availableWidth, availableWidth);
          finalX = at.x;
          finalY = at.y;
        }
      }

      // Replace LayoutBox with repositioned copy. Its content moves with it, and it keeps its own
      // text runs: the copy dropped them, so an inline flex item (`<div style="display:flex">
      // <span>Hello</span>`) painted no text at all, and centred items left their content behind.
      const box = item.element.layoutBox;
      if (box) {
        this.translateContent(item.element, finalX - box.x, finalY - box.y);
        const newBox: LayoutBox = {
          ...box,
          x: finalX,
          y: finalY,
          // A column's height is its main size, which layoutNode already applied.
          height: item.hasDefiniteCrossSize || !isHorizontal ? box.height : item.crossSize,
        };
        this.layoutBoxes.set(item.element.domId, newBox);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (item.element as any).layoutBox = newBox;
        for (let i = this.elementPositions.length - 1; i >= 0; i--) {
          if (this.elementPositions[i]!.element === item.element) {
            this.elementPositions[i]!.box = newBox;
            break;
          }
        }
      }
    }

    return contentY + (isHorizontal ? totalCrossSize : columnMainSize!);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // GRID FORMATTING CONTEXT
  // ─────────────────────────────────────────────────────────────────────────

  private layoutGridContainer(
    parent: DomElement,
    contentX: number,
    contentY: number,
    availableWidth: number,
    parentFontSize: number,
    domTree?: IDomTree,
  ): number {
    const style = parent.computedStyle ?? new Map();
    const fontSize = this.resolveFontSize(style, parentFontSize);

    const resolve = (prop: string, fallback: string): number =>
      this.resolveLength(style.get(prop) ?? fallback, fontSize, availableWidth);

    // ── Resolve grid properties ──────────────────────────────────────────
    const colGap = resolve('column-gap', style.get('gap') ?? '0');
    const rowGap = resolve('row-gap', style.get('gap') ?? '0');

    const justifyContent = (style.get('justify-items') ?? 'stretch') as GridAxisAlign;
    const alignItems = (style.get('align-items') ?? 'stretch') as GridAxisAlign;

    // grid-template: <rows> / <columns> when the longhands aren't set (it was ignored).
    const [tplRows, tplCols] = (style.get('grid-template') ?? '').includes('/') ? style.get('grid-template')!.split('/').map((t: string) => t.trim()) : [];
    // Parse grid-template-columns: repeat()/minmax() expanded to plain tracks
    const rawCols = (v => (v && v !== 'none' ? v : tplCols))(style.get('grid-template-columns'));
    const autoFitColumns: number[] = [];
    const columns = rawCols && rawCols !== 'none' ? expandTrackList(rawCols, availableWidth, colGap, fontSize, autoFitColumns) : [];

    // Parse grid-template-rows
    const rawRows = (v => (v && v !== 'none' ? v : tplRows))(style.get('grid-template-rows'));
    const rows = rawRows && rawRows !== 'none' ? expandTrackList(rawRows, 0, rowGap, fontSize) : [];

    // Parse grid-template-areas
    const rawAreas = style.get('grid-template-areas');
    const templateAreas = rawAreas ? parseGridTemplateAreas(rawAreas) : { rows: [], columns: 0 };

    // Areas without a column template get one column per area cell. Otherwise a grid with no
    // template has only implicit tracks (grid-auto-columns / -rows, `auto`): an auto column
    // stretches to the width unless justify-content says otherwise.
    if (columns.length === 0 && templateAreas.columns > 0) {
      for (let i = 0; i < templateAreas.columns; i++) columns.push('1fr');
    }
    if (rows.length === 0 && templateAreas.rows.length > 0) {
      for (let i = 0; i < templateAreas.rows.length; i++) rows.push('auto');
    }
    // Line names for placement: explicit [names] and each area's -start/-end lines.
    const colNames = gridLineNames(rawCols, availableWidth, colGap, fontSize);
    const rowNames = gridLineNames(rawRows, 0, rowGap, fontSize);
    addAreaLineNames(colNames, templateAreas, 'column');
    addAreaLineNames(rowNames, templateAreas, 'row');

    // Container height
    let availableHeight: number | null = null;
    const rawHeight = style.get('height');
    if (rawHeight && rawHeight !== 'auto' && !rawHeight.includes('%')) {
      availableHeight = resolve('height', '0');
      if ((style.get('box-sizing') ?? 'content-box') === 'border-box') {
        // The rows fill the content box: a border-box height includes padding and border.
        availableHeight -= resolve('padding-top', style.get('padding') ?? '0') + resolve('padding-bottom', style.get('padding') ?? '0')
          + this.parseBorderWidth(style.get('border-top-width') ?? '0') + this.parseBorderWidth(style.get('border-bottom-width') ?? '0');
        availableHeight = Math.max(0, availableHeight);
      }
    }

    // ── Collect grid items ───────────────────────────────────────────────
    const gridItems: GridItem[] = [];

    for (const child of boxChildren(parent)) {
      if (child.nodeType !== 'element') continue;
      const childEl = child as DomElement;
      const childStyle = childEl.computedStyle ?? new Map();
      const childDisplay = childStyle.get('display') ?? 'inline';
      if (childDisplay === 'none') continue;
      const childPos = childStyle.get('position') ?? 'static';
      if (childPos === 'absolute' || childPos === 'fixed') {
        // Queue for positioned layout after grid flow
        const containingBlock = findContainingBlockForScheme(childEl, childPos as 'absolute' | 'fixed' | 'sticky');
        const childFontSize = this.resolveFontSize(childStyle, fontSize);
        this.positionedQueue.push({ element: childEl, containingBlock, fontSize: childFontSize, availableWidth, domTree, staticX: contentX, staticY: contentY });
        continue;
      }

      const childFmtType = classifyDisplay(childDisplay);
      // Children of a flex/grid container are blockified items (CSS Display §2.7); inline ones
      // (an <img>, a <span>) used to be skipped, so Wikipedia's footer wordmark had no box.
      if (childFmtType === 'none') continue;

      const rc = (prop: string, fallback: string): number =>
        this.resolveLength(childStyle.get(prop) ?? fallback, fontSize, availableWidth);

      // grid-area / grid-column / grid-row and their -start/-end longhands. `grid-area: name` is all
      // four lines of that area (its -start/-end names); a single name in grid-column is both ends.
      const v = (prop: string): string | undefined => { const x = childStyle.get(prop)?.trim(); return x && x !== 'auto' ? x : undefined; };
      const halves = (raw: string | undefined): [string | undefined, string | undefined] => {
        if (!raw) return [undefined, undefined];
        const [a, b] = raw.split('/').map((t) => t.trim());
        return [a, b ?? (a && /^[a-z_-][\w-]*$/i.test(a) && !/^span$/i.test(a) ? a : undefined)];
      };
      let [rowS, colS, rowE, colE] = [undefined, undefined, undefined, undefined] as (string | undefined)[];
      const area = v('grid-area');
      if (area) {
        const parts = area.split('/').map((t) => t.trim());
        const ident = (t: string | undefined) => !!t && /^[a-z_-][\w-]*$/i.test(t) && !/^span$/i.test(t);
        rowS = parts[0];
        colS = parts[1] ?? (ident(rowS) ? rowS : undefined);
        rowE = parts[2] ?? (ident(rowS) ? rowS : undefined);
        colE = parts[3] ?? (ident(colS) ? colS : undefined);
      }
      const [gcS, gcE] = halves(v('grid-column'));
      const [grS, grE] = halves(v('grid-row'));
      colS = v('grid-column-start') ?? gcS ?? colS; colE = v('grid-column-end') ?? gcE ?? colE;
      rowS = v('grid-row-start') ?? grS ?? rowS; rowE = v('grid-row-end') ?? grE ?? rowE;
      const colAxis = resolveGridAxis(colS, colE, colNames, columns.length);
      const rowAxis = resolveGridAxis(rowS, rowE, rowNames, rows.length);
      const colStart = colAxis.start, colEnd = colAxis.end, colSpan = colAxis.span;
      const rowStart = rowAxis.start, rowEnd = rowAxis.end, rowSpan = rowAxis.span;

      // Check explicit width/height
      const rawW = childStyle.get('width');
      const rawH = childStyle.get('height');

      // `normal` is `start` for a replaced item: it keeps its own size instead of filling its area (CSS Grid §6.2).
      // ponytail: align-items computes to `stretch` when unset, so an image stretched on purpose by it isn't.
      const keeps = MEASURED_AS_REPLACED.has(childEl.tagName.toLowerCase()), alignSelf = childStyle.get('align-self') ?? 'auto';
      const item: GridItem = {
        element: childEl,
        placement: {
          columnStart: colStart,
          columnEnd: colEnd,
          rowStart: rowStart,
          rowEnd: rowEnd,
          isAutoColumn: colStart <= 0,
          isAutoRow: rowStart <= 0,
          columnSpan: colSpan,
          rowSpan,
        },
        colOffset: 0,
        rowOffset: 0,
        areaWidth: 0,
        areaHeight: 0,
        marginLeft:   rc('margin-left',   childStyle.get('margin') ?? '0'),
        marginRight:  rc('margin-right',  childStyle.get('margin') ?? '0'),
        marginTop:    rc('margin-top',    childStyle.get('margin') ?? '0'),
        marginBottom: rc('margin-bottom', childStyle.get('margin') ?? '0'),
        paddingTop:    rc('padding-top',    childStyle.get('padding') ?? '0'),
        paddingRight:  rc('padding-right',  childStyle.get('padding') ?? '0'),
        paddingBottom: rc('padding-bottom', childStyle.get('padding') ?? '0'),
        paddingLeft:   rc('padding-left',   childStyle.get('padding') ?? '0'),
        borderTop:    this.resolveBorder(childStyle, 'top'),
        borderRight:  this.resolveBorder(childStyle, 'right'),
        borderBottom: this.resolveBorder(childStyle, 'bottom'),
        borderLeft:   this.resolveBorder(childStyle, 'left'),
        // Auto margins in a grid area take its free space (CSS Grid §11.2): `margin: auto` centres.
        alignSelf: (autoMarginAlign(childStyle, 'margin-top', 'margin-bottom') ?? (keeps && alignSelf === 'auto' && alignItems === 'stretch' ? 'start' : alignSelf)) as GridSelfAlign,
        justifySelf: (autoMarginAlign(childStyle, 'margin-left', 'margin-right') ?? childStyle.get('justify-self') ?? (keeps && !style.get('justify-items') ? 'start' : 'auto')) as GridSelfAlign,
        hasExplicitWidth: !!rawW && rawW !== 'auto',
        hasExplicitHeight: !!rawH && rawH !== 'auto',
      };

      gridItems.push(item);
    }

    if (gridItems.length === 0) return contentY;

    // ── Create grid context and resolve ──────────────────────────────────
    const gridCtx = new GridFormattingContext({
      columns, rows,
      columnGap: colGap, rowGap: rowGap,
      availableWidth: availableWidth,
      availableHeight,
      minHeight: availableHeight === null ? this.clampContentHeight(style, 0, resolve, style.get('box-sizing') ?? 'content-box',
        resolve('padding-top', style.get('padding') ?? '0') + resolve('padding-bottom', style.get('padding') ?? '0')
        + this.parseBorderWidth(style.get('border-top-width') ?? '0') + this.parseBorderWidth(style.get('border-bottom-width') ?? '0')) : undefined,
      fontSize,
      justifyItems: justifyContent,
      alignItems,
      alignContent: style.get('align-content'),
      // Packed at the start while a shrink-to-fit width is measured, as flex items are: BBC's floated LIVE badge (a grid,
      // `justify-content: center`) measured to the middle of the line and pushed the headline half across.
      justifyContent: this.measuringShrinkToFit ? 'start' : style.get('justify-content'),
      autoFlow: style.get('grid-auto-flow'),
      autoColumns: style.get('grid-auto-columns'),
      autoRows: style.get('grid-auto-rows'),
      autoFitColumns: new Set(autoFitColumns),
      // Content sizes for auto tracks: max-content width, and the height at the area's width.
      measureWidth: (item) => {
        const st = item.element.computedStyle ?? new Map<string, string>();
        const frame = item.paddingLeft + item.paddingRight + item.borderLeft + item.borderRight;
        const flex = ['flex', 'inline-flex'].includes(st.get('display') ?? '');
        return this.measureContentWidth(item.element, 100000, this.resolveFontSize(st, fontSize), domTree, flex) + frame + item.marginLeft + item.marginRight;
      },
      measureMinWidth: (item) => {
        const st = item.element.computedStyle ?? new Map<string, string>();
        const frame = item.paddingLeft + item.paddingRight + item.borderLeft + item.borderRight;
        const flex = ['flex', 'inline-flex'].includes(st.get('display') ?? '');
        return this.measureContentWidth(item.element, 1, this.resolveFontSize(st, fontSize), domTree, flex, true) + frame + item.marginLeft + item.marginRight;
      },
      measureHeight: (item, width) => this.measureHeight(item.element, Math.max(0, width), fontSize, domTree, true),
    });

    for (const item of gridItems) gridCtx.addItem(item);
    gridCtx.resolve();

    // ── Layout each item via layoutNode (first pass — get dimensions) ───
    // Pass the track start position; layoutNode will add margins internally.
    // We'll reposition after layout using the computed offsets.
    for (const item of gridItems) {
      // Compute available width for the item
      let itemAvailWidth = item.areaWidth;
      const rawItemW = item.element.computedStyle?.get('width')?.trim();
      // fit-content / max-content / min-content are sized by layoutNode against the area; resolved here as lengths they
      // were 0, so the Guardian's `width: fit-content` edition switcher had no width.
      // A percentage is of the area (CSS Grid §6.1), so layoutNode resolves it: `width: 100%` photos in a gallery were as wide as the whole grid.
      if (item.hasExplicitWidth && !(rawItemW && (INTRINSIC_WIDTH.test(rawItemW) || rawItemW.includes('%')))) {
        const rawW = item.element.computedStyle?.get('width');
        itemAvailWidth = rawW && rawW !== 'auto'
          ? this.resolveLength(rawW, fontSize, availableWidth)
          : item.areaWidth;
      }

      // Temporarily override width if stretch
      const effJustify = item.justifySelf === 'auto' ? justifyContent : item.justifySelf;
      const origStyle = item.element.computedStyle;
      const saved = origStyle ? ([['width', origStyle.get('width')], ['height', origStyle.get('height')]] as const) : null;
      if (effJustify === 'stretch' && !item.hasExplicitWidth && origStyle) {
        const stretchWidth = item.areaWidth - item.marginLeft - item.marginRight
          - item.borderLeft - item.borderRight
          - item.paddingLeft - item.paddingRight;
        origStyle.set('width', `${Math.max(0, stretchWidth)}px`);
      } else if (effJustify !== 'stretch' && (effJustify as string) !== 'normal' && !item.hasExplicitWidth && origStyle) {
        // Any other justify-self sizes an auto-width item to fit its content (CSS Grid §11.3). It filled the area, so the
        // Guardian's `justify-self: end` flex logo was 940px wide, started at the left and covered the section links.
        origStyle.set('width', 'fit-content');
      }

      // Temporarily override height if stretch
      const effAlign = item.alignSelf === 'auto' ? alignItems : item.alignSelf;
      if (effAlign === 'stretch' && !item.hasExplicitHeight && origStyle && !hasCaption(item.element)) {
        const stretchHeight = item.areaHeight - item.marginTop - item.marginBottom
          - item.borderTop - item.borderBottom
          - item.paddingTop - item.paddingBottom;
        origStyle.set('height', `${Math.max(0, stretchHeight)}px`);
      }
      // A percentage height is of the grid area, the item's containing block (CSS Grid §6.1). It was of the container's
      // auto height, so auto: the `height: 100%; align-items: center` content of NPR's audio buttons stayed at the top.
      const rawH = origStyle?.get('height');
      if (origStyle && rawH && /^[\d.]+%$/.test(rawH.trim())) origStyle.set('height', `${item.areaHeight * parseFloat(rawH) / 100}px`);

      // Layout at a neutral position — dimensions are what matter
      this.layoutNode(
        item.element,
        contentX,
        contentY,
        itemAvailWidth,
        fontSize,
        domTree,
      );
      // The stretch sizes were left in the computed style, so the next layout took them as the item's own
      // `width`/`height`: no longer stretched, and fixed at the old size once content or the viewport changed.
      if (origStyle && saved) for (const [k, v] of saved) { if (v === undefined) origStyle.delete(k); else origStyle.set(k, v); }
    }

    // ── Reposition: overwrite each item's layoutBox with final position ─
    gridCtx.recomputeAlignmentForAutoSize();

    for (const item of gridItems) {
      const box = item.element.layoutBox;
      if (!box) continue;

      // The item's content moves with it. Only the box moved, without its text runs, so a grid
      // item's own text vanished (a label <span>) and its children stayed at the grid's origin.
      const at = { x: contentX + item.colOffset, y: contentY + item.rowOffset } as LayoutBox;
      // The relative offset layoutNode applied was overwritten here: the Guardian's `right: 354px` menu button sat
      // at the area's right edge, on the section links.
      const st = item.element.computedStyle;
      if (st?.get('position') === 'relative') applyInFlowOffset(at, st, fontSize, item.areaWidth, item.areaHeight);
      this.translateContent(item.element, at.x - box.x, at.y - box.y);
      // Copied after the move, so the copy has the moved text runs.
      const newBox: LayoutBox = { ...box, x: at.x, y: at.y };
      this.layoutBoxes.set(item.element.domId, newBox);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (item.element as any).layoutBox = newBox;
      for (let i = this.elementPositions.length - 1; i >= 0; i--) {
        if (this.elementPositions[i]!.element === item.element) {
          this.elementPositions[i]!.box = newBox;
          break;
        }
      }
    }

    return contentY + gridCtx.getTotalHeight();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // INLINE FORMATTING CONTEXT
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Lays out children of an inline-level element using an inline formatting context.
   *
   * Per CSS 2.2 §9.4.2:
   * - Inline-level boxes are laid out horizontally.
   * - Line boxes are created to contain the inline content.
   * - When a line box is full, a new one is started below.
   */
  private layoutInlineChildren(
    parent: DomElement,
    contentX: number,
    contentY: number,
    availableWidth: number,
    parentFontSize: number,
    domTree?: IDomTree,
  ): number {
    const exclusionZones = this.floatContext?.getExclusionZones() ?? [];
    const ifc = new InlineFormattingContext(availableWidth, contentY, {
      exclusionZones,
      defaultFontSize: parentFontSize,
      originX: contentX,
    });
    const indent = parent.computedStyle?.get('text-indent');
    if (indent && indent !== '0' && indent !== '0px') ifc.setTextIndent(this.resolveLength(indent, parentFontSize, availableWidth));
    const inlineBlocksFrom = this.pendingInlineBlocks.length;

    for (const child of boxChildren(parent)) {
      if (child.nodeType === 'text') {
        const text = (child as DomNode & { text: string }).text ?? '';
        if (text) {
          const lineHeight = this.resolveLineHeight(parent.computedStyle ?? new Map(), parentFontSize);
          this.applyTextSpacing(ifc, parent, parentFontSize);
          ifc.addTextRun(transformText(text, parent), parentFontSize, lineHeight, parent.computedStyle?.get('font-family') ?? 'sans-serif', fontStyleAndWeight(parent.computedStyle), preservesWhitespace(parent), null, noWrap(parent));
        }
        continue;
      }

      if (child.nodeType !== 'element') continue;

      const el = child as DomElement;
      const elStyle = el.computedStyle ?? new Map();
      const elDisplay = elStyle.get('display') ?? 'inline';
      const elPosition = elStyle.get('position') ?? 'static';
      const elClassified = classifyDisplay(elDisplay);
      // display:none inside a line takes no room. It was laid out (unpainted) as an inline: Wikipedia's
      // hidden `<sup style="display:none">` "[update]" link broke "As of 2026, the most used …".
      if (elClassified === 'none') continue;
      // <br> is a forced line break. It was an empty inline as wide as the line: a wrap plus an
      // extra line, so every <br> left a blank line too.
      if (el.tagName.toLowerCase() === 'br' && elDisplay !== 'none') {
        ifc.lineBreak(this.resolveLineHeight(elStyle, this.resolveFontSize(elStyle, parentFontSize)));
        continue;
      }

      // Absolute/fixed children are removed from flow
      if (elPosition === 'absolute' || elPosition === 'fixed') {
        const containingBlock = findContainingBlockForScheme(el, elPosition as 'absolute' | 'fixed' | 'sticky');
        const elFontSize = this.resolveFontSize(elStyle, parentFontSize);
        this.positionedQueue.push({ element: el, containingBlock, fontSize: elFontSize, availableWidth, domTree, staticX: ifc.cursor().x, staticY: ifc.cursor().y });
        continue;
      }

      if (isAtomicInline(elClassified)) {
        this.layoutInlineBlockElement(el, ifc, contentX, contentY, availableWidth, parentFontSize, domTree);
      } else if (BLOCK_LEVEL.has(elDisplay)) {
        // A block element inside an inline element creates a split:
        // CSS 2.2 §9.2.1.1: inline elements containing block-level children
        // are treated as if the element were replaced by its content.
        // For simplicity, we lay it out as a block within the inline context.
        ifc.breakForBlock(0); // end the line before the block
        const blockY = ifc.getEndY();
        const afterY = this.layoutNode(el, contentX, blockY, availableWidth, parentFontSize, domTree);
        ifc.breakForBlock(afterY - blockY);
      } else {
        this.flowInlineElement(el, ifc, contentX, contentY, availableWidth, parentFontSize, domTree);
      }
    }

    const totalHeight = ifc.finalize(this.measuringShrinkToFit ? 'start' : effectiveTextAlign(parent));

    // Populate text runs on the parent's LayoutBox for painting
    this.populateTextRuns(parent, ifc, parentFontSize);
    this.placeInlineBlocks(inlineBlocksFrom);

    return contentY + (totalHeight && Math.max(totalHeight, this.resolveLineHeight(parent.computedStyle ?? new Map(), parentFontSize)));
  }

  /** letter-spacing, word-spacing and long-word breaking for the text runs of `el`. */
  private applyTextSpacing(ifc: InlineFormattingContext, el: DomElement, fontSize: number): void {
    const style = el.computedStyle ?? new Map<string, string>();
    ifc.letterSpacing = this.letterSpacingOf(el, fontSize);
    const ws = style.get('word-spacing');
    ifc.wordSpacing = ws && ws !== 'normal' ? this.resolveLength(ws, this.resolveFontSize(style, fontSize), 0) : 0;
    const ow = style.get('overflow-wrap') ?? style.get('word-wrap');
    const wb = style.get('word-break');
    ifc.breakWords = ow === 'anywhere' || ow === 'break-word' || wb === 'break-all' || wb === 'break-word';
  }

  /** letter-spacing in px (`normal` is 0); it was ignored. */
  private letterSpacingOf(el: DomElement, fontSize: number): number {
    const v = el.computedStyle?.get('letter-spacing');
    if (!v || v === 'normal') return 0;
    return this.resolveLength(v, this.resolveFontSize(el.computedStyle ?? new Map(), fontSize), 0);
  }

  /**
   * Populates textRuns on a LayoutBox from an InlineFormattingContext.
   * The paint engine reads these to render actual text content.
   */
  private populateTextRuns(
    el: DomElement,
    ifc: InlineFormattingContext,
    fontSize: number,
  ): void {
    const box = this.layoutBoxes.get(el.domId);
    if (!box) return;

    const runs: TextRun[] = [];
    const ownerRuns = new Map<DomElement, TextRun[]>();
    const ownerBounds = new Map<DomElement, { line: unknown; x0: number; y0: number; x1: number; y1: number }[]>(); // one a line

    for (const line of ifc.lineBoxes) {
      // Spaces at the end of a line hang: they are not part of the boxes they are in.
      let end = line.boxes.length - 1;
      if (!preservesWhitespace(el)) while (end >= 0 && /^[ \t\r\n\f]+$/.test(line.boxes[end]!.textContent ?? '')) end--;
      for (const [i, ilBox] of line.boxes.entries()) {
        // Not while measuring: an offset never changes how wide the box around it is.
        const moved = relativeShift(this.measuringShrinkToFit ? null : ilBox.owner ?? ilBox.element, el, ifc.availableWidth);
        ilBox.box.x += moved.x; ilBox.box.y += moved.y;
        if (ilBox.textContent) {
          // Each run is painted by its owning inline element (its colour, weight, and paint order).
          const owner = ilBox.owner ?? el;
          const ownerStyle = owner.computedStyle ?? new Map();
          const decoration = textDecorationFor(owner, el);
          const run: TextRun = {
            text: ilBox.textContent,
            x: ilBox.box.x,
            y: ilBox.box.y + ilBox.baselineOffset + baselineShift(owner, el),
            fontSize: ilBox.fontSize ?? fontSize,
            fontFamily: ownerStyle.get('font-family') ?? ilBox.fontFamily ?? 'sans-serif',
            fontWeight: fontStyleAndWeight(ownerStyle),
            color: ownerStyle.get('color') ?? '#000000',
            width: ilBox.box.width,
            ...(decoration ? { decoration } : {}),
            ...(ilBox.letterSpacing ? { letterSpacing: ilBox.letterSpacing } : {}),
          };
          if (owner === el) { runs.push(run); continue; }
          if (!ownerRuns.has(owner)) ownerRuns.set(owner, []);
          ownerRuns.get(owner)!.push(run);
          if (i > end) continue;
          // Grow the owner and every inline ancestor up to the block to cover this fragment.
          // An inline box's height is its content area, the font's ascent + descent around the
          // baseline (CSS 2.2 §10.6.1), not the line height: MDN's inline <code> backgrounds were a
          // whole 28px line tall and covered the lines above and below. It was kept inside the line, so with
          // normalize.css (`sup { line-height: 0 }`) it had no height and the text was not painted. ponytail:
          // Arial-like metrics (0.905 / 0.212 em); per-font metrics would need the font's tables.
          const fs = ilBox.fontSize ?? fontSize;
          const { x, width } = ilBox.box;
          const y0 = run.y - 0.905 * fs, y1 = run.y + 0.212 * fs;
          for (let n: DomElement | null = owner; n && n !== topOf(el); n = n.parent as DomElement | null) {
            if (!ownerBounds.has(n)) ownerBounds.set(n, []);
            const bounds = ownerBounds.get(n)!;
            const b = bounds[bounds.length - 1];
            if (b?.line !== line) { bounds.push({ line, x0: x, y0, x1: x + width, y1 }); continue; }
            b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y0);
            b.x1 = Math.max(b.x1, x + width); b.y1 = Math.max(b.y1, y1);
          }
        }
      }
    }

    if (runs.length > 0) {
      box.textRuns = runs;
    }
    for (const [owner, ownRuns] of ownerRuns) {
      const ownerBox = this.layoutBoxes.get(owner.domId);
      if (ownerBox) ownerBox.textRuns = ownRuns;
    }
    for (const [owner, bounds] of ownerBounds) {
      const ownerBox = this.layoutBoxes.get(owner.domId);
      if (!ownerBox) continue;
      // Its padding and borders extend around the text of each line it is on (vertically without moving the line), at
      // the left where it begins and at the right where it ends. It was one box around all its lines: a <mark> over
      // two lines hid the words beside it, and a link's border-bottom ran under the last line only.
      const pieces = bounds.map((b, i): LayoutBox => {
        const piece = { ...ownerBox };
        if (i > 0) piece.paddingLeft = piece.borderLeft = 0;
        if (i < bounds.length - 1) piece.paddingRight = piece.borderRight = 0;
        piece.x = b.x0 - piece.paddingLeft - piece.borderLeft;
        piece.y = b.y0 - piece.paddingTop - piece.borderTop;
        piece.width = b.x1 + piece.paddingRight + piece.borderRight - piece.x;
        piece.height = b.y1 + piece.paddingBottom + piece.borderBottom - piece.y;
        return piece;
      });
      let x1 = -Infinity, y1 = -Infinity;
      ownerBox.x = ownerBox.y = Infinity;
      for (const p of pieces) {
        ownerBox.x = Math.min(ownerBox.x, p.x); ownerBox.y = Math.min(ownerBox.y, p.y);
        x1 = Math.max(x1, p.x + p.width); y1 = Math.max(y1, p.y + p.height);
      }
      ownerBox.width = x1 - ownerBox.x;
      ownerBox.height = y1 - ownerBox.y;
      if (pieces.length > 1) ownerBox.pieces = pieces;
    }
  }

  /**
   * Lays out an inline-level element within an inline formatting context.
   */
  /**
   * Flows a non-replaced inline element (a, b, span, em…) through the parent's line boxes
   * (CSS 2.2 §9.4.2): its text joins the surrounding line, tagged with the element as owner so
   * the element paints it in its own colour and weight. Its box is sized to its fragments in
   * populateTextRuns. Used to be an atomic, full-width box: every link or <b> took a line of its
   * own and its text was drawn over the start of the paragraph.
   * ponytail: the inline's own padding/margin/border aren't added to the line.
   */
  private flowInlineElement(
    el: DomElement,
    ifc: InlineFormattingContext,
    contentX: number,
    contentY: number,
    availableWidth: number,
    parentFontSize: number,
    domTree?: IDomTree,
  ): void {
    // Only replaced elements (images, controls) take the atomic path when empty. An empty <span>
    // went there too and was sized like an inline-block across the whole line, so Wikipedia's empty
    // `<span typeof="mw:Nowiki">` spans broke sentences in two ("As of 2026 | , the most used …").
    const replaced = REPLACED_TAGS.has(el.tagName.toLowerCase());
    if ((boxChildren(el).length === 0 && replaced) || this.resolveIntrinsicSize(el).width != null) {
      // An inline image is laid out exactly as an inline-block one (CSS 2.2 §10.3.9). It had a copy of that code, without its vertical
      // padding and border, and with its side margins counted into its width.
      if (MEASURED_AS_REPLACED.has(el.tagName.toLowerCase())) this.layoutInlineBlockElement(el, ifc, contentX, contentY, availableWidth, parentFontSize, domTree);
      else this.layoutInlineElement(el, ifc, contentX, contentY, availableWidth, parentFontSize, domTree);
      return;
    }
    const style = el.computedStyle ?? new Map();
    const fontSize = this.resolveFontSize(style, parentFontSize);
    const lineHeight = this.resolveLineHeight(style, fontSize);
    const len = (prop: string): number => {
      const v = style.get(prop);
      return !v || v === 'auto' ? 0 : this.resolveLength(v, fontSize, availableWidth);
    };
    const border = (side: string): number => (['none', 'hidden'].includes(style.get(`border-${side}-style`) ?? 'none') ? 0 : this.parseBorderWidth(style.get(`border-${side}-width`) ?? '0'));
    const box: LayoutBox = {
      ...ifc.cursor(), width: 0, height: 0, // where an empty one stays: `<a name="s"></a>` is a #fragment's target
      marginTop: 0, marginRight: len('margin-right'), marginBottom: 0, marginLeft: len('margin-left'),
      paddingTop: len('padding-top'), paddingRight: len('padding-right'), paddingBottom: len('padding-bottom'), paddingLeft: len('padding-left'),
      borderTop: border('top'), borderRight: border('right'), borderBottom: border('bottom'), borderLeft: border('left'),
    };
    this.layoutBoxes.set(el.domId, box);
    this.elementPositions.push({ element: el, box });
    domTree?.setLayoutBox(el, box);
    ifc.addSpace(box.marginLeft + box.borderLeft + box.paddingLeft);

    for (const child of boxChildren(el)) {
      if (child.nodeType === 'text') {
        const text = (child as DomNode & { text: string }).text ?? '';
        this.applyTextSpacing(ifc, el, parentFontSize);
        if (text) ifc.addTextRun(transformText(text, el), fontSize, lineHeight, style.get('font-family') ?? 'sans-serif', fontStyleAndWeight(style), preservesWhitespace(el), el, noWrap(el));
        continue;
      }
      if (child.nodeType !== 'element') continue;
      const inner = child as DomElement;
      const innerStyle = inner.computedStyle ?? new Map();
      const innerPosition = innerStyle.get('position') ?? 'static';
      const innerClassified = classifyDisplay(innerStyle.get('display') ?? 'inline');
      if (innerClassified === 'none') continue;
      if (inner.tagName.toLowerCase() === 'br' && innerStyle.get('display') !== 'none') {
        ifc.lineBreak(lineHeight);
        continue;
      }
      if (innerPosition === 'absolute' || innerPosition === 'fixed') {
        const containingBlock = findContainingBlockForScheme(inner, innerPosition as 'absolute' | 'fixed' | 'sticky');
        this.positionedQueue.push({ element: inner, containingBlock, fontSize: this.resolveFontSize(innerStyle, fontSize), availableWidth, domTree, staticX: ifc.cursor().x, staticY: ifc.cursor().y });
      } else if (isAtomicInline(innerClassified)) {
        this.layoutInlineBlockElement(inner, ifc, contentX, contentY, availableWidth, fontSize, domTree);
      } else if (BLOCK_LEVEL.has(innerStyle.get('display') ?? 'inline')) {
        ifc.breakForBlock(0); // end the line before the block
        const blockY = ifc.getEndY();
        const afterY = this.layoutNode(inner, contentX, blockY, availableWidth, fontSize, domTree);
        ifc.breakForBlock(afterY - blockY);
      } else {
        this.flowInlineElement(inner, ifc, contentX, contentY, availableWidth, fontSize, domTree);
      }
    }
    ifc.addSpace(box.paddingRight + box.borderRight + box.marginRight);
  }

  private layoutInlineElement(
    el: DomElement,
    ifc: InlineFormattingContext,
    contentX: number,
    contentY: number,
    availableWidth: number,
    parentFontSize: number,
    domTree?: IDomTree,
  ): void {
    const elStyle = el.computedStyle ?? new Map();
    const elDisplay = elStyle.get('display') ?? 'inline';
    const elFontSize = this.resolveFontSize(elStyle, parentFontSize);
    const lineHeight = this.resolveLineHeight(elStyle, elFontSize);

    // Compute the element's margin box width
    const resolve = (prop: string, fallback: string): number =>
      this.resolveLength(elStyle.get(prop) ?? fallback, elFontSize, availableWidth);

    const marginL = resolve('margin-left', elStyle.get('margin') ?? '0');
    const marginR = resolve('margin-right', elStyle.get('margin') ?? '0');
    const padL = resolve('padding-left', elStyle.get('padding') ?? '0');
    const padR = resolve('padding-right', elStyle.get('padding') ?? '0');
    const borderL = this.parseBorderWidth(elStyle.get('border-left-width') ?? '0');
    const borderR = this.parseBorderWidth(elStyle.get('border-right-width') ?? '0');

    // A control's own size.
    const intrinsic = this.resolveIntrinsicSize(el);

    const contentW = intrinsic.width != null
      ? intrinsic.width
      : availableWidth - marginL - marginR - padL - padR - borderL - borderR;

    // Register the element with a preliminary box for hit testing
    const box: LayoutBox = {
      x: 0, y: 0, width: marginL + padL + borderL + contentW + borderR + padR + marginR,
      height: intrinsic.height ?? lineHeight,
      marginTop: 0, marginRight: marginR, marginBottom: 0, marginLeft: marginL,
      paddingTop: 0, paddingRight: padR, paddingBottom: 0, paddingLeft: padL,
      borderTop: 0, borderRight: borderR, borderBottom: 0, borderLeft: borderL,
    };

    // Add an inline-level box to the IFC
    const va = elStyle.get('vertical-align');
    const inlineBox = {
      element: el,
      box,
      // Placed like text of its font (half-leading included), so an image keeps its place beside the line's text.
      // ponytail: a replaced box's baseline is its bottom edge (CSS 2.2 §10.8.1); top-aligning keeps old layouts.
      baselineOffset: (lineHeight - elFontSize) / 2 + elFontSize * 0.8,
      isAnonymous: false,
      lineAlign: va === 'middle' || va === 'top' || va === 'bottom' ? va as 'middle' | 'top' | 'bottom' : undefined,
    };

    ifc.addBox(inlineBox, !!el.parent && el.parent.nodeType === 'element' && noWrap(el.parent as DomElement));

    // Register element for hit testing
    this.layoutBoxes.set(el.domId, box);
    this.elementPositions.push({ element: el, box });

    // Write back to DOM tree
    if (domTree) {
      domTree.setLayoutBox(el, box);
    }

    // If the inline element has children, layout them recursively
    if (boxChildren(el).length > 0 && !skipsChildLayout(el)) {
      // layoutInlineChildren returns the bottom y, not a height (this made inline boxes
      // as tall as their distance from the top of the page).
      const childBottom = this.layoutInlineChildren(el, contentX, contentY, contentW, elFontSize, domTree);
      box.height = Math.max(box.height, childBottom - contentY);
    }
  }

  /**
   * Lays out an inline-block element within an inline formatting context.
   *
   * An inline-block element (CSS 2.2 §9.6):
   * - Generates a block box that is flowed as a single inline-level box.
   * - Establishes a block formatting context inside.
   * - Has a definite width/height (or auto based on content).
   */
  private layoutInlineBlockElement(
    el: DomElement,
    ifc: InlineFormattingContext,
    contentX: number,
    contentY: number,
    availableWidth: number,
    parentFontSize: number,
    domTree?: IDomTree,
  ): void {
    const elStyle = el.computedStyle ?? new Map();
    const elFontSize = this.resolveFontSize(elStyle, parentFontSize);

    const resolve = (prop: string, fallback: string): number =>
      this.resolveLength(elStyle.get(prop) ?? fallback, elFontSize, availableWidth);

    const marginL = resolve('margin-left', elStyle.get('margin') ?? '0');
    const marginR = resolve('margin-right', elStyle.get('margin') ?? '0');
    const padL = resolve('padding-left', elStyle.get('padding') ?? '0');
    const padR = resolve('padding-right', elStyle.get('padding') ?? '0');
    const padT = resolve('padding-top', elStyle.get('padding') ?? '0');
    const padB = resolve('padding-bottom', elStyle.get('padding') ?? '0');
    const borderL = this.parseBorderWidth(elStyle.get('border-left-width') ?? '0');
    const borderR = this.parseBorderWidth(elStyle.get('border-right-width') ?? '0');
    const borderT = this.parseBorderWidth(elStyle.get('border-top-width') ?? '0');
    const borderB = this.parseBorderWidth(elStyle.get('border-bottom-width') ?? '0');
    const boxSizing = elStyle.get('box-sizing') ?? 'content-box';

    const specWidth = elStyle.get('width');
    const intrinsic = this.resolveIntrinsicSize(el);
    const own = MEASURED_AS_REPLACED.has(el.tagName.toLowerCase()) ? this.replacedSize(el, availableWidth, elFontSize) : null;
    const autoWidth = !own && (!(specWidth && specWidth !== 'auto') || this.cyclicPercentage(specWidth)) && intrinsic.width == null;
    const room = availableWidth - marginL - marginR - padL - padR - borderL - borderR;
    let innerWidth: number;
    if (own) {
      innerWidth = own.width - own.frame;
    } else if (specWidth && specWidth !== 'auto' && !this.cyclicPercentage(specWidth)) {
      const specified = resolve('width', '0');
      innerWidth = boxSizing === 'border-box' ? specified - padL - padR - borderL - borderR : specified;
    } else if (intrinsic.width != null) {
      // A `width: 100%` field in a box that is being measured counts with its own width, or less (CSS Sizing 3 §5.2.2). It
      // took all the room there was, so a table without a width around a form filled the page.
      innerWidth = this.cyclicPercentage(specWidth) ? Math.min(intrinsic.width, room) : intrinsic.width;
    } else {
      innerWidth = room;
    }
    innerWidth = Math.max(0, innerWidth);

    // Register before the children so they come later in hit-testing order (deepest first).
    const box: LayoutBox = {
      x: 0, y: 0, width: 0, height: 0,
      marginTop: 0, marginRight: marginR, marginBottom: 0, marginLeft: marginL,
      paddingTop: padT, paddingRight: padR, paddingBottom: padB, paddingLeft: padL,
      borderTop: borderT, borderRight: borderR, borderBottom: borderB, borderLeft: borderL,
    };
    this.layoutBoxes.set(el.domId, box);
    this.elementPositions.push({ element: el, box });
    if (domTree) domTree.setLayoutBox(el, box);

    // Content first, at a local origin (the border box's top-left is 0,0). The line decides where
    // the box goes; placeInlineBlocks() then moves the content there. It used to stay at the
    // origin, so every inline-block's content (button labels, nav pills) was drawn at the page's
    // top-left, and the box was added to the line before its size was known.
    const childX = borderL + padL;
    const childY = borderT + padT;
    const innerDisplay = elStyle.get('display') ?? 'inline-block';
    const layoutContent = (width: number): number => (skipsChildLayout(el)
      ? childY
      : innerDisplay === 'inline-flex'
        ? this.layoutFlexContainer(el, childX, childY, width, elFontSize, domTree)
        : innerDisplay === 'inline-grid'
          ? this.layoutGridContainer(el, childX, childY, width, elFontSize, domTree)
          : this.layoutBlockChildren(el, childX, childY, width, elFontSize, domTree));
    if (autoWidth) {
      // Shrink-to-fit (CSS 2.2 §10.3.9): measure the content with text-align off (centred text
      // would report where it was centred, not how wide it is), then lay it out at that width so
      // alignment happens inside the final box. ponytail: block children still report the full
      // available width, so a <div> inside an inline-block keeps it wide.
      const extent = this.measureLayout(el, () => layoutContent(innerWidth));
      // min(max(min-content, available), preferred): content laid out at the available width is
      // already as wide as that (an unbreakable or nowrap label overflows to its min-content), so
      // the measured extent is the answer. Capping it at the available width squeezed a nowrap
      // button in a narrow cell to its border (Wikipedia's Search button was 8px wide).
      innerWidth = Math.max(0, extent - childX);
    }
    // min-width / max-width (CSS 2.2 §10.4). Never applied to inline-blocks: Wikipedia's and MDN's
    // `min-width: 44px` icon buttons were as narrow as their 20px icon.
    if (!own) {
      const frameW = padL + padR + borderL + borderR;
      const toContent = (v: number): number => (boxSizing === 'border-box' ? v - frameW : v);
      const maxW = elStyle.get('max-width');
      if (maxW && maxW !== 'none' && !maxW.includes('content')) innerWidth = Math.min(innerWidth, toContent(resolve('max-width', '0')));
      const minW = elStyle.get('min-width');
      if (minW && minW !== 'auto' && !minW.includes('content')) innerWidth = Math.max(innerWidth, toContent(resolve('min-width', '0')));
      innerWidth = Math.max(0, innerWidth);
    }
    const childBottom = layoutContent(innerWidth);

    // A percentage of an auto-height parent is auto. It resolved against the available width, so
    // MDN's sidebar toggle (`height: 100%` inside a 32px flex header) was 1016px tall.
    const outerHeight = this.specifiedHeight(el, elFontSize);
    let contentHeight: number;
    if (own) {
      contentHeight = own.height;
    } else if (outerHeight !== null) {
      contentHeight = boxSizing === 'border-box'
        ? outerHeight - padT - padB - borderT - borderB
        : outerHeight;
    } else if (intrinsic.height != null) {
      contentHeight = intrinsic.height;
    } else {
      contentHeight = Math.max(0, childBottom - childY);
    }
    if (!own) contentHeight = this.clampContentHeight(elStyle, contentHeight, resolve, boxSizing, padT + padB + borderT + borderB);
    if (innerDisplay !== 'inline-flex' && innerDisplay !== 'inline-grid') this.centreButtonContent(el, contentHeight, childBottom - childY);

    box.width = borderL + padL + innerWidth + padR + borderR;
    box.height = borderT + padT + Math.max(0, contentHeight) + padB + borderB;

    const va = elStyle.get('vertical-align');
    const lineAlign = va === 'middle' || va === 'top' || va === 'bottom' ? va : undefined;
    // Its first line's baseline, half-leading included, like the text beside it.
    const firstBaseline = (this.resolveLineHeight(elStyle, elFontSize) - elFontSize) / 2 + elFontSize * 0.8;
    ifc.addBox({ element: el, box, baselineOffset: Math.min(box.height, firstBaseline + borderT + padT), isAnonymous: false, lineAlign },
      !!el.parent && el.parent.nodeType === 'element' && noWrap(el.parent as DomElement));
    this.pendingInlineBlocks.push(el);
  }

  /** Drops text runs left by a measuring pass so the real layout doesn't inherit stale runs. */
  private clearTextRuns(el: DomElement): void {
    const visit = (node: DomElement): void => {
      const b = this.layoutBoxes.get(node.domId);
      if (b) b.textRuns = b.pieces = undefined;
      for (const c of boxChildren(node)) if (c.nodeType === 'element') visit(c as DomElement);
    };
    visit(el);
  }

  /**
   * Width an element's content wants when laid out in `availableWidth` (its max-content width,
   * capped there), by a throwaway layout at a local origin that is then rolled back.
   */
  /**
   * Sizes already measured, by element and arguments. A nested flex item's min-content measured its
   * whole subtree, and each flex container above it measured that again, so deep menus on CNN were
   * laid out dozens of times over (4 of 19 s of layout). They are kept until something in the element
   * changes (forgetChanged): at every redraw NPR measured its whole page again, 70% of the layout time.
   */
  private measured = new WeakMap<DomElement, Map<string, number>>();

  private measureOnce(el: DomElement, args: string, measure: () => number): number {
    let sizes = this.measured.get(el);
    if (!sizes) this.measured.set(el, sizes = new Map());
    // Percentage heights inside depend on its own height (flex and grid set it for a moment) and on what is around it,
    // and so do the percentages of a table.
    const key = `${args}|${el.computedStyle?.get('height')}|${this.percentHeightBase(el)}|${this.sizesByContent(el)}`;
    let size = sizes.get(key);
    if (size === undefined) sizes.set(key, size = measure());
    return size;
  }

  /** Drops the measured sizes of `el` and of everything in it that is marked for a new layout. */
  private forgetChanged(el: DomElement): void {
    if (!el._dirtyLayout) return;
    this.measured.delete(el);
    for (const c of boxChildren(el)) if (c.nodeType === 'element') this.forgetChanged(c as DomElement);
  }

  /**
   * The height an item gets when laid out this wide: its border box, or its margin box. The width is known, so percentages
   * in it count, unless a width around it is being measured. A `width: 20%` paragraph got the height of its text on the
   * whole line, and the next item was drawn over the rest.
   */
  private measureHeight(el: DomElement, width: number, fontSize: number, domTree?: IDomTree, margins = false): number {
    const measure = (): number => {
      this.measureLayout(el, () => this.layoutNode(el, 0, 0, width, fontSize, domTree), false);
      const b = this.layoutBoxes.get(el.domId);
      return b ? b.height + (margins ? b.marginTop + b.marginBottom : 0) : 0;
    };
    // An image's size also depends on its parent's style (replacedSize), and nothing here forgets it when that changes.
    if (MEASURED_AS_REPLACED.has(el.tagName.toLowerCase())) return measure();
    // While a width around it is worked out, percentage widths inside count as auto: another height.
    return this.measureOnce(el, `${margins ? 'H' : 'h'}${this.measuringShrinkToFit ? 'm' : ''}${width}|${fontSize}`, measure);
  }

  private measureContentWidth(el: DomElement, availableWidth: number, fontSize: number, domTree?: IDomTree, flex = false, uncapped = false): number {
    // A replaced element (img, svg, video…) is as wide as its intrinsic width. It has no laid-out content, so it
    // measured 0, and every shrink-to-fit box around one collapsed: DuckDuckGo's logo (an svg with
    // `width: auto; height: 124px` and a viewBox, centred in a flex column) was laid out 0 px wide and never drawn.
    const own = MEASURED_AS_REPLACED.has(el.tagName.toLowerCase()) ? this.replacedSize(el, availableWidth, fontSize, true) : null;
    if (own) return uncapped ? own.width - own.frame : Math.min(availableWidth, own.width - own.frame);
    if (skipsChildLayout(el)) return 0;
    return this.measureOnce(el, `${availableWidth}|${fontSize}|${flex ? 1 : 0}${uncapped ? 1 : 0}`,
      () => this.measureContentWidthUncached(el, availableWidth, fontSize, domTree, flex, uncapped));
  }

  private measureContentWidthUncached(el: DomElement, availableWidth: number, fontSize: number, domTree?: IDomTree, flex = false, uncapped = false): number {
    const prevBox = this.layoutBoxes.get(el.domId);
    const box: LayoutBox = { ...BARE, x: 0, y: 0, width: availableWidth, height: 0 };
    this.layoutBoxes.set(el.domId, box);
    // A grid measures as a grid (its tracks). As blocks, `inline-grid; grid-template-columns: 50px 50px` with empty
    // items measured 0, and only the stretch sizes a previous layout left in the items' styles hid that.
    const display = el.computedStyle?.get('display') ?? '';
    const grid = !flex && (display === 'grid' || display === 'inline-grid');
    // A table measures as a table: as blocks its cells stacked or ran on, so as flex items some took the whole line.
    const table = isTable(el);
    const extent = this.measureLayout(el, () => flex
      ? this.layoutFlexContainer(el, 0, 0, availableWidth, fontSize, domTree)
      : grid ? this.layoutGridContainer(el, 0, 0, availableWidth, fontSize, domTree)
        : table ? this.layoutTableContainer(el, 0, 0, availableWidth, fontSize, domTree)
          : this.layoutBlockChildren(el, 0, 0, availableWidth, fontSize, domTree));
    const width = table ? box.width : extent;
    if (prevBox) this.layoutBoxes.set(el.domId, prevBox);
    else this.layoutBoxes.delete(el.domId);
    return uncapped ? width : Math.min(availableWidth, width); // min-content overflows its 1 px
  }

  /** How wide the content of a table cell is at least (its widest word, laid out in 1px) and at most (its longest line). */
  private measureCellWidths(cell: DomElement, availableWidth: number, fontSize: number, domTree?: IDomTree): { min: number; max: number } {
    const st = cell.computedStyle!;
    const cellFont = this.resolveFontSize(st, fontSize);
    let min = this.measureContentWidth(cell, 1, cellFont, domTree, false, true);
    let max = this.measureContentWidth(cell, UNLIMITED, cellFont, domTree);
    // Something in it fills any width (a growing flex item, `1fr`): it gets the table's.
    if (max > UNLIMITED / 2) max = this.measureContentWidth(cell, Math.max(1, availableWidth), cellFont, domTree);
    // Quirks mode: the width of a `nowrap` cell is its least width.
    const width = st.get('width') ?? '';
    if (inQuirksMode() && cell.attributes.has('nowrap') && width.endsWith('px')) min = Math.max(min, parseFloat(width));
    const up = (w: number): number => Math.ceil(w * 64 - 1e-6) / 64; // as Chrome does; whole widths stay whole
    return { min: up(min), max: up(Math.max(min, max)) };
  }

  /**
   * A percentage width met while measuring a shrink-to-fit or intrinsic width: it would depend on
   * the size being worked out, so it counts as auto there (CSS Sizing 3 §5.2.1, cyclic
   * percentages) and resolves in the real layout. It resolved against the measuring width, so
   * MDN's `button { width: 100% }` made its header toggle measure 1016px and squeezed the
   * breadcrumbs beside it to one letter per line.
   */
  private cyclicPercentage(width: string | undefined): boolean {
    return this.measuringShrinkToFit && !!width && width.includes('%');
  }

  /**
   * Runs a layout only to measure it: returns the content extent and undoes its side effects. Pass `widths` false when only the height is
   * read, at a width that is known: percentages are real there, and an image with `width: 100%` in a flex column or a grid row was
   * measured at its own size.
   */
  private measureLayout(el: DomElement, layout: () => unknown, widths = true): number {
    const positionsMark = this.elementPositions.length;
    const pendingMark = this.pendingInlineBlocks.length;
    const positionedMark = this.positionedQueue.length;
    const wasMeasuring = this.measuringShrinkToFit;
    this.measuringShrinkToFit = widths || wasMeasuring;
    try {
      layout();
      return this.contentExtent(el);
    } finally {
      this.measuringShrinkToFit = wasMeasuring;
      this.elementPositions.length = positionsMark;
      this.pendingInlineBlocks.length = pendingMark;
      this.positionedQueue.length = positionedMark;
      this.clearTextRuns(el);
    }
  }

  /** Right-most edge of an element's laid-out content (descendant boxes and text runs), local coordinates. */
  private contentExtent(el: DomElement): number {
    // An auto-width block fills whatever width it was given, so it counts by its content plus its
    // right padding and border. Counting its box made every block measure as the full width, so
    // shrink-to-fit boxes holding a <ul> or <div> never shrank.
    const visit = (node: DomElement): number => {
      // A display:none subtree keeps the boxes of its last layout: httpforever's hidden theme icon
      // kept the right-edge x it had, and its fixed `right: .9rem` switcher measured page-wide.
      if (node !== el && node.computedStyle?.get('display') === 'none') return 0;
      // Out-of-flow boxes size nothing (CSS 2.2 §10.3.5), and a measuring pass does not lay them out, so theirs are the
      // last layout's, in page coordinates: Google's hidden `position: absolute` account panels made the header's
      // right-floated account group measure the whole viewport once they had been laid out, and the tabs stacked.
      const pos = node !== el ? node.computedStyle?.get('position') : undefined;
      if (pos === 'absolute' || pos === 'fixed') return 0;
      const b = this.layoutBoxes.get(node.domId);
      let right = 0;
      // A space at the end of a line hangs: it takes no room.
      const spaces = preservesWhitespace(node);
      for (const run of b?.textRuns ?? []) if (spaces || !/^[ \t\n\r\f]*$/.test(run.text)) right = Math.max(right, run.x + (run.width ?? 0));
      for (const c of boxChildren(node)) if (c.nodeType === 'element') right = Math.max(right, visit(c as DomElement));
      if (!b || node === el) return right;
      const style = node.computedStyle;
      const width = style?.get('width');
      // A replaced box (an svg icon, an img) is its own width, never the line's: blockified in a flex container
      // an svg counted as an empty auto-width block, so an inline-flex button around one was as wide as its padding.
      // A grid item fills its track, not the line: its box is its extent (`inline-grid` with two 50px columns of
      // empty items measured 0 once the items' stretch sizes no longer stayed in their styles). A flex item is its content
      // too: counted as filling the line it lost its right margin, so Google's wrapping tab strip came out one margin
      // short and "Images" wrapped under "All".
      const parentDisplay = node !== el && node.parent?.nodeType === 'element' ? (node.parent as DomElement).computedStyle?.get('display') : undefined;
      const fills = (width === undefined || width === 'auto' || this.cyclicPercentage(width)) && FILLS_LINE.has(style?.get('display') ?? 'inline')
        && !REPLACED_TAGS.has(node.tagName.toLowerCase()) && !['grid', 'inline-grid', 'flex', 'inline-flex'].includes(parentDisplay ?? '');
      // Its right margin is part of the content's extent (an auto margin isn't: it takes free space).
      // Left out, MDN's breadcrumb chevron (`margin-inline: .25rem`) measured 4px short, the list
      // shrank its first item and "Web" broke between letters. A box filling the line keeps it too: NPR's
      // `display: flex; margin: 0 15px` Donate button measured 15px short and its label ran out of it.
      const mr = style?.get('margin-right') === 'auto' ? 0 : Math.max(0, b.marginRight);
      if (!fills) return Math.max(right, b.x + b.width + mr);
      return (right > 0 ? right + b.paddingRight + b.borderRight : b.x + b.paddingLeft + b.borderLeft + b.paddingRight + b.borderRight) + mr;
    };
    return visit(el);
  }

  /**
   * Moves the content of inline-blocks placed by the IFC that just finished (entries from `from`)
   * to where the line put their boxes. Nested inline-blocks were already placed relative to their
   * parent's origin, so moving the whole subtree keeps them right.
   */
  private placeInlineBlocks(from: number): void {
    const placed = this.pendingInlineBlocks.splice(from);
    for (const el of placed) {
      const box = this.layoutBoxes.get(el.domId);
      if (box) this.translateContent(el, box.x, box.y);
    }
  }

  /**
   * A <button> centres its content in its height (HTML §15.5.13; Chrome's anonymous button box is
   * `align-content: safe center`). NPR's `min-height: 30px` audio buttons, blockified flex items,
   * drew their 21px label at the top. Flex and grid buttons align their own items, so callers skip them.
   */
  private centreButtonContent(el: DomElement, contentHeight: number, laid: number): void {
    if (el.tagName.toLowerCase() === 'button' && !skipsChildLayout(el) && contentHeight > laid) this.translateContent(el, 0, (contentHeight - laid) / 2);
  }

  private translateContent(el: DomElement, dx: number, dy: number): void {
    if (dx === 0 && dy === 0) return;
    const visit = (node: DomElement): void => {
      const b = this.layoutBoxes.get(node.domId);
      if (b) {
        if (node !== el) { b.x += dx; b.y += dy; }
        if (b.textRuns) b.textRuns = b.textRuns.map((r) => ({ ...r, x: r.x + dx, y: r.y + dy }));
        if (b.pieces) b.pieces = b.pieces.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }));
      }
      // A positioned box that is laid out later moves with the content it is in: it stayed behind when a table was centred.
      if (/^(absolute|fixed)$/.test(node.computedStyle?.get('position') ?? '')) {
        const later = node !== el && this.positionedQueue.find((q) => q.element === node);
        if (later) { later.staticX += dx; later.staticY += dy; }
      }
      for (const c of boxChildren(node)) if (c.nodeType === 'element') visit(c as DomElement);
    };
    visit(el);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // UNIT RESOLUTION
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Resolves a CSS length value to pixels.
   * Handles: px, em, rem, %, named font sizes, plain numbers.
   */
  private resolveLength(value: string, fontSize: number, containingWidth: number): number {
    if (!value || value === 'auto') return 0;
    // ponytail: a percentage of a width without an end is taken of the viewport; Chrome takes 0 for margins and paddings.
    if (containingWidth > UNLIMITED / 2 && this.measuringShrinkToFit) containingWidth = this.config.viewportWidth;

    // calc()/min()/max()/clamp() the cascade had to leave (percentages need the containing
    // width): parseFloat read them as 0, so `width: calc(100% - 2rem)` boxes had no width.
    if (MATH_FN.test(value)) {
      const pct = value.replace(/(-?\d*\.?\d+)%/g, (_m, n: string) => `${(parseFloat(n) / 100) * containingWidth}px`);
      const out = resolveMathFunctions(pct, {
        fontSize, rootFontSize: this.rootFontSize,
        viewportWidth: this.config.viewportWidth, viewportHeight: this.config.viewportHeight,
      });
      return MATH_FN.test(out) ? 0 : this.resolveLength(out, fontSize, containingWidth);
    }

    const named = NAMED_FONT_SIZES[value];
    if (named !== undefined) return named;

    if (value.endsWith('px')) {
      const n = parseFloat(value);
      return isFinite(n) ? n : 0;
    }

    // ch (the "0" advance) and ex (x-height, ~0.5em): parsed as plain numbers, so width:10ch was 10px.
    if (value.endsWith('ch')) {
      const n = parseFloat(value);
      return isFinite(n) ? n * getTextMeasurer().measure('0', fontSize, 'sans-serif', 'normal').width : 0;
    }
    if (value.endsWith('ex')) {
      const n = parseFloat(value);
      return isFinite(n) ? n * fontSize * 0.5 : 0;
    }

    // rem before em: '2.4rem' ends with 'em' too, so every rem resolved against the element's own
    // font (httpforever's 2.4rem buttons were 32 px tall in a 13.333 px button font, not 43 px).
    if (value.endsWith('rem')) {
      const n = parseFloat(value);
      return isFinite(n) ? n * this.rootFontSize : 0;
    }

    if (value.endsWith('em')) {
      const n = parseFloat(value);
      return isFinite(n) ? n * fontSize : 0;
    }

    if (value.endsWith('%')) {
      const n = parseFloat(value);
      return isFinite(n) ? (n / 100) * containingWidth : 0;
    }

    if (value.endsWith('vmin')) {
      const n = parseFloat(value);
      const v = Math.min(this.config.viewportWidth, this.config.viewportHeight);
      return isFinite(n) ? (n / 100) * v : 0;
    }

    if (value.endsWith('vmax')) {
      const n = parseFloat(value);
      const v = Math.max(this.config.viewportWidth, this.config.viewportHeight);
      return isFinite(n) ? (n / 100) * v : 0;
    }

    if (value.endsWith('vw')) {
      const n = parseFloat(value);
      return isFinite(n) ? (n / 100) * this.config.viewportWidth : 0;
    }

    if (value.endsWith('vh')) {
      const n = parseFloat(value);
      return isFinite(n) ? (n / 100) * this.config.viewportHeight : 0;
    }

    // Absolute units (CSS Values §6.2: 1in = 96px). They fell through to a bare number, so `12pt`
    // laid out as 12px instead of 16px (Hacker News' header line-height, print-style margins).
    const abs = /^(-?[\d.]+)(pt|pc|in|cm|mm|q)$/i.exec(value.trim());
    if (abs) {
      const per: Record<string, number> = { pt: 96 / 72, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6 };
      return parseFloat(abs[1]!) * per[abs[2]!.toLowerCase()]!;
    }

    const n = parseFloat(value);
    return isFinite(n) ? n : 0;
  }

  /**
   * Resolves the intrinsic width/height for replaced elements from their
   * `width`/`height` HTML attributes (a CSS width/height takes precedence and
   * is handled separately). Non-numeric or missing attributes yield null.
   */
  /**
   * min-height / max-height (CSS 2.2 §10.7) on a content height; they were never applied, so a
   * `min-height: 32px` control or a `min-height: 100vh` hero collapsed to its content.
   * ponytail: percentages are skipped (they need a definite containing-block height).
   */
  private clampContentHeight(
    style: ReadonlyMap<string, string>,
    height: number,
    resolve: (prop: string, fallback: string) => number,
    boxSizing: string,
    paddingAndBorder: number,
  ): number {
    const toContent = (v: number): number => (boxSizing === 'border-box' ? v - paddingAndBorder : v);
    const max = style.get('max-height');
    if (max && max !== 'none' && !max.endsWith('%')) height = Math.min(height, toContent(resolve('max-height', '0')));
    const min = style.get('min-height');
    if (min && min !== 'auto' && !min.endsWith('%')) height = Math.max(height, toContent(resolve('min-height', '0')));
    return Math.max(0, height);
  }

  /**
   * The box's preferred aspect ratio: CSS `aspect-ratio`, else a loaded image's natural ratio (CSS Sizing 4 §7.3).
   * The natural ratio was never read, so an image sized only by `width` (NPR's `width: 100%` photos) stayed 0 px
   * tall after it loaded; and inline images read neither, so BBC's `img { aspect-ratio: 16/9 }` lead photo was one
   * line tall and the headline below was laid over it.
   */
  private aspectRatioOf(node: DomElement): number | null {
    const raw = node.computedStyle?.get('aspect-ratio') ?? 'auto';
    if (raw !== 'auto') {
      const [w, h = '1'] = raw.replace(/^auto\s+|\s+auto$/, '').split('/');
      const r = parseFloat(w!) / parseFloat(h);
      if (r > 0 && isFinite(r)) return r;
    }
    const tag = node.tagName.toLowerCase();
    // A canvas's ratio is its bitmap's (HTML §4.12.5). A video's is resolveIntrinsicSize's: its attributes', else 2:1.
    if (tag === 'canvas') { const s = canvasSize(node); return s.width / s.height; }
    if (tag !== 'img') return null;
    if (node.loadingState === 'loaded' && (node.naturalWidth ?? 0) > 0 && (node.naturalHeight ?? 0) > 0) return node.naturalWidth! / node.naturalHeight!;
    // Not loaded yet: a picture as wide as a wrapper with a fixed shape will have that shape. It was 0 px tall until then, so
    // each of NPR's 63 photos had the whole page laid out again as it arrived, and scrolling stopped for 0.3 s every time.
    if (node.computedStyle?.get('width') !== '100%') return null;
    for (let p = node.parent, up = 0; p?.nodeType === 'element' && up < 4; p = p.parent, up++) {
      const wrapper = this.aspectRatioOf(p as DomElement);
      if (wrapper) return wrapper;
    }
    return null;
  }

  /** A replaced element's width / height ratio: aspect-ratio, its natural ratio, else its width/height attributes. */
  private replacedRatio(node: DomElement): number | null {
    const r = this.aspectRatioOf(node);
    if (r) return r;
    const i = this.resolveIntrinsicSize(node);
    return i.width && i.height ? i.width / i.height : i.ratio ?? null;
  }

  /**
   * The used size of a replaced element or a control: its border-box width and content height (`frame`: its horizontal padding and
   * border). What CSS gives, else the attributes, else a loaded image's own size, else 300×150; a missing side follows the ratio (CSS
   * 2.2 §10.3.2, §10.6.2), and min/max-width and -height keep it (§10.4). Floats, blocks, lines, flex and grid items all ask here. Each
   * had its own guess: a loaded image with no size filled the line in text, and was 0 px wide as a flex item or an inline-block.
   * `measuring`: its container's width is being worked out, so a percentage counts as auto. Null for a box its children size.
   */
  private replacedSize(el: DomElement, availableWidth: number, fontSize: number, measuring = this.measuringShrinkToFit): { width: number; height: number; frame: number } | null {
    const tag = el.tagName.toLowerCase(), own = this.resolveIntrinsicSize(el);
    if (own.width === null && (!MEASURED_AS_REPLACED.has(tag) || (boxChildren(el).length > 0 && !skipsChildLayout(el)))) return null;
    const style = el.computedStyle ?? new Map<string, string>(), borderBox = style.get('box-sizing') === 'border-box';
    const resolve = (prop: string, side: string): number => this.resolveLength(style.get(`${prop}-${side}`) ?? style.get(prop) ?? '0', fontSize, availableWidth);
    const edge = (side: 'top' | 'right' | 'bottom' | 'left'): number => resolve('padding', side) + this.resolveBorder(style, side);
    const frame = edge('left') + edge('right'), frameV = edge('top') + edge('bottom');
    const room = Math.max(0, availableWidth - resolve('margin', 'left') - resolve('margin', 'right') - frame);
    const content = (v: number, f: number): number => Math.max(0, borderBox ? v - f : v);
    // `of`: what a percentage is a share of; null when that isn't known, which makes it auto (or no limit).
    const size = (prop: string, of: number | null, f: number): number | null => {
      const v = (style.get(prop) ?? 'auto').trim(), n = of === null && v.includes('%') ? null : this.lengthOrNull(v, fontSize, of ?? 0);
      return n === null ? null : content(n, f);
    };
    const pctW = measuring ? null : availableWidth, pctH = this.percentHeightBase(el);

    let cssW = size('width', pctW, frame);
    // `width="100%" height="1"` (a spacer line) gives both sizes: the height attribute isn't half of a ratio.
    let cssH = size('height', pctH, frameV) ?? (el.attributes.get('width')?.includes('%') ? own.height : null);
    // A stretched flex or grid item's size is definite (CSS Flexbox §9.8): the width of its column or area, the height of a row that has one.
    const parent = (el.parent as DomElement | null)?.computedStyle, kind = parent?.get('display')?.replace('inline-', '');
    const inFlow = !/absolute|fixed/.test(style.get('position') ?? '');
    if (inFlow && (kind === 'flex' || kind === 'grid')) {
      const free = (attr: string, a: string, b: string): boolean => !el.attributes.has(attr) && style.get(`margin-${a}`) !== 'auto' && style.get(`margin-${b}`) !== 'auto';
      const self = style.get('align-self') ?? 'auto', row = isRowDirection((parent!.get('flex-direction') ?? 'row') as FlexDirection);
      const stretch = (kind === 'grid' ? style.get('justify-self') ?? parent!.get('justify-items') : self === 'auto' ? parent!.get('align-items') ?? 'stretch' : self) === 'stretch';
      if (stretch && (kind === 'grid' || !row)) {
        if (!measuring && free('width', 'left', 'right')) cssW ??= room;
      } else if (stretch && pctH !== null && (parent!.get('flex-wrap') ?? 'nowrap') === 'nowrap' && free('height', 'top', 'bottom')) {
        cssH ??= Math.max(0, pctH - resolve('margin', 'top') - resolve('margin', 'bottom') - frameV);
      }
    }

    // A frame, a plugin or a control has no ratio: its height stays at any width. A shape without a size (an svg's viewBox) fills the room.
    const ratio = /^(img|video|canvas|svg)$/.test(tag) ? this.replacedRatio(el) : this.aspectRatioOf(el);
    // The width and height attributes are CSS sizes, so box-sizing applies to them (a canvas's are its bitmap's).
    const attr = (name: string, v: number, f: number): number => (el.attributes.has(name) && tag !== 'canvas' ? content(v, f) : v);
    const h = cssH ?? (own.height === null ? null : attr('height', own.height, frameV));
    const ownW = own.width !== null ? attr('width', own.width, frame) : h !== null && ratio ? h * ratio
      : tag === 'img' && !el.ratioOnly ? (el.loadingState === 'loaded' ? el.naturalWidth : 0) : ratio ? (measuring ? 0 : room) : 300;
    const ownH = h ?? (ratio ? ownW / ratio : tag === 'img' ? 0 : 150);

    // A min/max-height changes the width by the ratio.
    const minH = size('min-height', pctH, frameV) ?? 0, maxH = size('max-height', pctH, frameV) ?? Infinity;
    const clampH = (v: number): number => Math.max(minH, Math.min(maxH, v)), limitedH = clampH(ownH);
    let w = Math.min(cssW ?? (ratio && limitedH !== ownH ? limitedH * ratio : ownW), size('max-width', availableWidth, frame) ?? Infinity);
    // While measured, a percentage can shrink to nothing (CSS Sizing 3 §5.2.2).
    // ponytail: Nova can't scroll a page sideways, so a picture with no size that is wider than the screen shrinks to its column too, where a
    // browser lets it overflow: a big photo would be cut off. Drop that half once pages scroll sideways.
    if ((measuring && style.get('width')?.includes('%')) || (inFlow && cssW === null && cssH === null && own.width === null && w > this.config.viewportWidth)) {
      w = Math.min(w, Math.max(room, ratio ? minH * ratio : 0));
    }
    w = Math.max(w, size('min-width', pctW, frame) ?? 0);
    return { width: w + frame, height: clampH(cssH ?? (ratio && Math.abs(w - ownW) > 0.01 ? w / ratio : ownH)), frame };
  }

  private resolveIntrinsicSize(node: DomElement): { width: number | null; height: number | null; ratio?: number | null } {
    const tag = node.tagName.toLowerCase();
    // Form controls have default sizes (a text input is ~20 characters wide); they used to be 0 wide.
    // font-size can still be `1rem` here; parseFloat read that as 1px (a 1px-tall <select>).
    const parentSize = parseFloat((node.parent as DomElement | null)?.computedStyle?.get('font-size') ?? '') || 16;
    const control = controlIntrinsicSize(node, this.resolveFontSize(node.computedStyle ?? new Map(), parentSize));
    if (control) return control;
    const isReplaced =
      tag === 'img' || tag === 'iframe' || tag === 'video' || tag === 'canvas' ||
      tag === 'embed' || tag === 'object' || tag === 'svg';
    if (!isReplaced) return { width: null, height: null };

    const parseAttr = (name: string): number | null => {
      const raw = node.attributes.get(name);
      if (raw == null) return null;
      const trimmed = raw.trim();
      if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
      const n = parseFloat(trimmed);
      return isFinite(n) ? n : null;
    };

    // A CSS length beats the attribute, and a missing side follows the aspect ratio (attributes,
    // else an SVG viewBox). Only attributes were read, so an icon sized by CSS
    // (`svg.ic { width: 1.2rem; height: 1.2rem }`) was laid out page-wide and one line tall.
    // ponytail: percentages still fall back to the attribute; they need the containing width here.
    const style = node.computedStyle ?? new Map<string, string>();
    const fontSize = this.resolveFontSize(style, parentSize);
    const cssLen = (prop: string): number | null => {
      const v = style.get(prop);
      if (!v || v === 'auto' || v.includes('%')) return null;
      const n = this.resolveLength(v, fontSize, 0);
      return n > 0 ? n : null;
    };
    const attrW = parseAttr('width');
    const attrH = parseAttr('height');
    const viewBox = tag === 'svg' ? (node.attributes.get('viewbox') ?? '').trim().split(/[\s,]+/).map(Number) : [];
    const ratio = attrW && attrH ? attrW / attrH
      : viewBox.length === 4 && viewBox[2]! > 0 && viewBox[3]! > 0 ? viewBox[2]! / viewBox[3]! : null;
    const cssW = cssLen('width');
    const cssH = cssLen('height');
    if (tag === 'video' || tag === 'canvas') {
      // The default object size (300×150, a canvas's attributes) and its ratio; width/height attributes are only box sizes.
      const natural = tag === 'canvas' ? canvasSize(node) : { width: 300, height: 150 };
      const r = this.aspectRatioOf(node) ?? ratio ?? natural.width / natural.height;
      const w = cssW ?? (cssH != null ? cssH * r : (tag === 'video' ? attrW : null) ?? (attrH != null && tag === 'video' ? attrH * r : natural.width));
      const h = cssH ?? (cssW != null ? cssW / r : (tag === 'video' ? attrH : null) ?? w / r);
      return { width: w, height: h };
    }
    const width = cssW ?? (cssH != null && ratio ? cssH * ratio : attrW);
    const height = cssH ?? (cssW != null && ratio ? cssW / ratio : attrH);
    return { width, height, ratio };
  }

  /** `rem` is relative to <html>'s font size (the `html { font-size: 62.5% }` pattern); it was always 16px. */
  private documentRootFontSize(document: DomDocument): number {
    const html = (document as { htmlElement?: DomElement | null }).htmlElement;
    const style = html?.computedStyle;
    if (!style) return this.config.defaultFontSize;
    const size = this.resolveFontSize(style, this.config.defaultFontSize);
    return size > 0 ? size : this.config.defaultFontSize;
  }

  private resolveFontSize(style: ReadonlyMap<string, string>, parentFontSize: number): number {
    const raw = style.get('font-size');
    if (!raw) return parentFontSize;

    const named = NAMED_FONT_SIZES[raw];
    if (named !== undefined) return named;

    // rem before em: "1.5rem".endsWith('em') is true, so rem sizes were taken from the parent.
    if (raw.endsWith('rem')) {
      const n = parseFloat(raw);
      return isFinite(n) ? n * this.rootFontSize : parentFontSize;
    }

    if (raw.endsWith('em')) {
      const n = parseFloat(raw);
      return isFinite(n) ? n * parentFontSize : parentFontSize;
    }

    if (raw.endsWith('%')) {
      const n = parseFloat(raw);
      return isFinite(n) ? (n / 100) * parentFontSize : parentFontSize;
    }

    if (raw.endsWith('px')) {
      const n = parseFloat(raw);
      return isFinite(n) ? n : parentFontSize;
    }

    const n = parseFloat(raw);
    return isFinite(n) ? n : parentFontSize;
  }

  private resolveLineHeight(style: ReadonlyMap<string, string>, fontSize: number): number {
    const raw = style.get('line-height');
    if (!raw || raw === 'normal' || raw === 'auto') return fontSize * 1.2;

    // A bare number multiplies the font size; a percentage is of the font size; anything else is a
    // length. Every value not ending in px/em/rem/% was read as a number, so Hacker News'
    // `line-height: 12pt` became 12 × the font (a 120px header), and `150%` resolved against a
    // containing width of 0, giving lines no height.
    const t = raw.trim();
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) return parseFloat(t) * fontSize;
    if (t.endsWith('%')) {
      const n = parseFloat(t);
      return isFinite(n) ? n / 100 * fontSize : fontSize * 1.2;
    }
    const px = this.resolveLength(t, fontSize, 0);
    return isFinite(px) && px > 0 ? px : fontSize * 1.2;
  }

  private parseBorderWidth(value: string): number {
    if (!value || value === 'none' || value === 'hidden') return 0;
    if (value === 'thin') return 1;
    if (value === 'medium') return 3;
    if (value === 'thick') return 5;
    return this.resolveLength(value, this.rootFontSize, 0);
  }

  /**
   * Resolve border-width respecting border-style: if the style is 'none' or
   * 'hidden', the width is 0 regardless of the specified width value.
   */
  private resolveBorder(style: ReadonlyMap<string, string>, side: 'top' | 'right' | 'bottom' | 'left'): number {
    // Its cells draw the border of a table with collapsed ones (collapseBorders).
    if (style.get('border-collapse') === 'collapse' && /^(inline-)?table$/.test(style.get('display') ?? '')) return 0;
    // Check the per-side style first, then fall back to the shorthand.
    const perSide = style.get(`border-${side}-style`);
    const shorthand = style.get('border-style');
    const widthValue = style.get(`border-${side}-width`) ?? style.get('border-width');
    const styleVal = perSide ?? shorthand;

    // If border width is specified without an explicit border style,
    // treat the border as present for layout purposes.
    if (!styleVal) {
      if (!widthValue) return 0;
      return this.parseBorderWidth(widthValue);
    }

    if (styleVal === 'none' || styleVal === 'hidden') return 0;
    const w = widthValue ?? 'medium';
    return this.parseBorderWidth(w);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // POSITIONED ELEMENTS
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Second-pass: lay out all absolutely/fixed-positioned elements that were
   * collected during normal flow. Per CSS 2.2 §10.3 and §10.5.
   */
  private layoutPositionedElements(): void {
    for (const entry of this.positionedQueue) {
      this.layoutSinglePositioned(entry.element, entry.containingBlock, entry.fontSize, entry.availableWidth, entry.domTree, entry.staticX, entry.staticY);
    }
    this.positionedQueue.length = 0;
  }

  private layoutSinglePositioned(
    node: DomElement,
    containingBlock: DomElement | null,
    fontSize: number,
    availableWidth: number,
    domTree?: IDomTree,
    staticX = 0,
    staticY = 0,
  ): void {
    const style = node.computedStyle ?? new Map();
    const display = style.get('display') ?? 'inline';

    if (display === 'none') return;

    // Percentages and the shrink-to-fit room come from the containing block (CSS 2.2 §10.1): the
    // viewport when there is none, else the positioned ancestor's padding box. They came from
    // wherever the box sat in the flow, so Python docs' `position: fixed; width: 100%` mobile bar
    // was its parent's 380px, not the 412px viewport.
    const cbLayout = containingBlock ? this.layoutBoxes.get(containingBlock.domId) : undefined;
    availableWidth = !containingBlock ? this.config.viewportWidth
      : cbLayout && cbLayout.width > 0 ? Math.max(0, cbLayout.width - cbLayout.borderLeft - cbLayout.borderRight) : availableWidth;

    const resolve = (prop: string, fallback: string): number =>
      this.resolveLength(style.get(prop) ?? fallback, fontSize, availableWidth);

    // ── Resolve box model ──────────────────────────────────────────────
    const marginLeft   = resolve('margin-left',   style.get('margin') ?? '0');
    const marginRight  = resolve('margin-right',  style.get('margin') ?? '0');
    const marginTop    = resolve('margin-top',    style.get('margin') ?? '0');
    const marginBottom = resolve('margin-bottom', style.get('margin') ?? '0');

    const paddingTop    = resolve('padding-top',    style.get('padding') ?? '0');
    const paddingRight  = resolve('padding-right',  style.get('padding') ?? '0');
    const paddingBottom = resolve('padding-bottom', style.get('padding') ?? '0');
    const paddingLeft   = resolve('padding-left',   style.get('padding') ?? '0');

    const borderTop    = this.resolveBorder(style, 'top');
    const borderRight  = this.resolveBorder(style, 'right');
    const borderBottom = this.resolveBorder(style, 'bottom');
    const borderLeft   = this.resolveBorder(style, 'left');

    // ── Determine initial width ────────────────────────────────────────
    const boxSizing = style.get('box-sizing') ?? 'content-box';
    const specWidth = style.get('width');
    const table = isTable(node);
    let borderWidthBox: number;
    // fit-content / max-content / min-content size the box to its content (CSS Sizing 3 §2.1), as in the flow. They
    // resolved as lengths, to 0: Bing's `position: fixed; left: 0; right: 0; margin: 0 auto; width: fit-content`
    // search box had no width, so it started at the middle of the page and ran off its right edge.
    const intrinsicWidth = specWidth !== undefined && INTRINSIC_WIDTH.test(specWidth.trim());
    // An image keeps its own size: insets place it, they don't stretch it (CSS 2.2 §10.3.8). Its height was that of its children, so
    // every positioned image or icon without a CSS height was 0 px tall, width and height attributes or not.
    const own = MEASURED_AS_REPLACED.has(node.tagName.toLowerCase()) ? this.replacedSize(node, availableWidth, fontSize) : null;

    // Shrink-to-fit (CSS 2.2 §10.3.7) in the room beside its `left` or `right`, else from its place in the flow on, and
    // never narrower than its words. Those offsets were left out, so a table at `left: 20px` ran 20px out of its box.
    const shrinkToFit = (): number => {
      const [left, right] = (['left', 'right'] as const).map((side) => (isInsetSet(style, side) ? resolve(side, '0') : null));
      const start = left ?? (right === null ? staticX - (cbLayout ? cbLayout.x + cbLayout.borderLeft : 0) : 0);
      const frame = paddingLeft + paddingRight + borderLeft + borderRight;
      const room = availableWidth - start - (right ?? 0) - frame - marginLeft - marginRight;
      return frame + this.measureContentWidth(node, specWidth?.trim() === 'min-content' ? 1 : Math.max(1, room), fontSize, domTree,
        display === 'flex' || display === 'inline-flex', true);
    };

    if (own) {
      borderWidthBox = own.width;
    } else if (intrinsicWidth) {
      borderWidthBox = shrinkToFit();
    } else if (specWidth && specWidth !== 'auto') {
      const specified = resolve('width', '0');
      if (boxSizing === 'border-box') {
        borderWidthBox = specified;
      } else {
        borderWidthBox = specified + paddingLeft + paddingRight + borderLeft + borderRight;
      }
    } else if (table || !(isInsetSet(style, 'left') && isInsetSet(style, 'right'))) {
      // Laid out full width, a `right: 1rem` box was pinned to the left edge (httpforever's fixed theme switcher sat
      // top-left instead of top-right).
      borderWidthBox = shrinkToFit();
    } else {
      // Auto width: stretched by resolveOutOfFlow when left and right are both set
      borderWidthBox = availableWidth;
    }

    // min-width / max-width cap the width found above (CSS 2.2 §10.4), as in the flow; they were not applied here, so
    // Bing's `width: fit-content; max-width: 975px` search box measured 1023 px and sat 24 px left of centre.
    if (!own && (table || intrinsicWidth || (specWidth && specWidth !== 'auto') || !(isInsetSet(style, 'left') && isInsetSet(style, 'right')))) {
      const extras = boxSizing === 'border-box' ? 0 : paddingLeft + paddingRight + borderLeft + borderRight;
      const maxW = style.get('max-width');
      if (maxW && maxW !== 'none' && !maxW.includes('content')) borderWidthBox = Math.min(borderWidthBox, resolve('max-width', '0') + extras);
      const minW = style.get('min-width');
      if (minW && minW !== 'auto' && !minW.includes('content')) borderWidthBox = Math.max(borderWidthBox, resolve('min-width', '0') + extras);
      // A table is never narrower than its words.
      if (table) borderWidthBox = Math.max(borderWidthBox, this.measureContentWidth(node, 1, fontSize, domTree, false, true) + paddingLeft + paddingRight + borderLeft + borderRight);
    }

    // ── Register box at initial (0,0) — resolveOutOfFlow will reposition ─
    const box: LayoutBox = {
      x: 0,
      y: 0,
      width: borderWidthBox,
      height: 0,
      marginTop, marginRight, marginBottom, marginLeft,
      paddingTop, paddingRight, paddingBottom, paddingLeft,
      borderTop, borderRight, borderBottom, borderLeft,
    };
    this.layoutBoxes.set(node.domId, box);
    // Hit-testable, before its children: absolutely positioned boxes were never registered, so a
    // tap on an overlay, a dropdown or a positioned link fell through to whatever was beneath.
    this.elementPositions.push({ element: node, box });

    // ── Resolve positioning via positioning module ──────────────────────
    const cbBox = containingBlock ? (this.layoutBoxes.get(containingBlock.domId) ?? null) : null;
    resolveOutOfFlow(
      box,
      node,
      containingBlock,
      cbBox,
      this.config.viewportWidth,
      this.config.viewportHeight,
      fontSize,
      own !== null || table,
    );
    // No inset on an axis: the box stays where it would have been in flow. It used to be centred
    // in its containing block, so a dropdown with only `top: 100%` landed mid-page.
    if (!isInsetSet(style, 'left') && !isInsetSet(style, 'right')) box.x = staticX + marginLeft;
    if (!isInsetSet(style, 'top') && !isInsetSet(style, 'bottom')) box.y = staticY + marginTop;

    // ── Layout children ────────────────────────────────────────────────
    const contentWidth = box.width - paddingLeft - paddingRight - borderLeft - borderRight;
    const contentX = box.x + borderLeft + paddingLeft;
    const contentY = box.y + borderTop + paddingTop;

    const specHeight = style.get('height');
    let specifiedContentHeight: number;
    if (specHeight && specHeight !== 'auto') {
      // A percentage height is of the containing block's height (CSS 2.2 §10.5), the viewport's without one. It
      // was of its width: Bing's `height: 28%` corner shades were 358 px instead of 193 inside a 691 px layer, so
      // they reached the bottom of the 240 px top band and drew a seam across the picture.
      const cbHeight = containingBlock
        ? Math.max(0, (cbBox?.height ?? 0) - (cbBox?.borderTop ?? 0) - (cbBox?.borderBottom ?? 0))
        : this.config.viewportHeight;
      const height = this.resolveLength(specHeight, fontSize, cbHeight);
      specifiedContentHeight = boxSizing === 'border-box'
        ? height - paddingTop - paddingBottom - borderTop - borderBottom
        : height;
    } else {
      specifiedContentHeight = 0; // computed from children
    }

    let childY: number;
    const fmtType = classifyDisplay(display);

    if (fmtType === 'flex' || fmtType === 'inline-flex') {
      childY = this.layoutFlexContainer(node, contentX, contentY, contentWidth, fontSize, domTree);
    } else if (fmtType === 'grid' || fmtType === 'inline-grid') {
      childY = this.layoutGridContainer(node, contentX, contentY, contentWidth, fontSize, domTree);
    } else if (table) {
      // It was laid out as a line of text, so the cells of a dropdown or a popup made of a table ran on without rows or lines.
      childY = this.layoutTableContainer(node, contentX, contentY, contentWidth, fontSize, domTree, Math.max(0, specifiedContentHeight));
    } else if (fmtType === 'block') {
      childY = this.layoutBlockChildren(node, contentX, contentY, contentWidth, fontSize, domTree);
    } else {
      childY = this.layoutInlineChildren(node, contentX, contentY, contentWidth, fontSize, domTree);
    }

    // ── Resolve height ──────────────────────────────────────────────────
    const hasTop = style.get('top') !== undefined && style.get('top') !== 'auto';
    const hasBottom = style.get('bottom') !== undefined && style.get('bottom') !== 'auto';

    // If both top and bottom are set and no explicit height, resolveOutOfFlow
    // already stretched the height — don't overwrite it.
    if (!own && !table && hasTop && hasBottom && (!specHeight || specHeight === 'auto')) {
      // Height was already resolved by resolveOutOfFlow (top+bottom stretch)
    } else {
      // A specified height holds when the box clips its overflow; only a visible-overflow box keeps
      // the grow-to-content allowance. Positioned boxes always grew, so the `height: 1px;
      // overflow: hidden` visually-hidden labels (W3C's skip link, icon labels) were 300px columns.
      // An <svg> is drawn as an image of its own size: its shapes never stretch it. They were laid out as text, so Bing's
      // `height: 24px` logo grew to its 39 px line-height and sat lower than the menu beside it.
      const clips = /hidden|clip|scroll|auto/.test(style.get('overflow') ?? style.get('overflow-y') ?? 'visible');
      const contentHeight = own ? own.height : specHeight && specHeight !== 'auto' && clips && !table
        ? specifiedContentHeight : Math.max(specifiedContentHeight, childY - contentY);
      box.height = contentHeight + paddingTop + paddingBottom + borderTop + borderBottom;
      if (hasBottom && !hasTop) {
        // Anchored by its bottom: resolveOutOfFlow placed it before its height was known.
        const dy = -box.height;
        box.y += dy;
        this.translateContent(node, 0, dy);
      } else if (hasTop && hasBottom && (style.get('margin-top') === 'auto' || style.get('margin-bottom') === 'auto')) {
        // Both insets and the height set: auto margins share the rest (CSS 2.2 §10.6.4), so
        // `inset: 0; margin: auto; height: 200px` centres vertically. Known only now, after layout.
        const cbH = containingBlock ? ((cbBox?.height ?? 0) - (cbBox?.borderTop ?? 0) - (cbBox?.borderBottom ?? 0)) : this.config.viewportHeight;
        const cbY = containingBlock ? (cbBox?.y ?? 0) + (cbBox?.borderTop ?? 0) : 0;
        const topPx = this.resolveLength(style.get('top')!, fontSize, cbH);
        const bottomPx = this.resolveLength(style.get('bottom')!, fontSize, cbH);
        const mtAuto = style.get('margin-top') === 'auto';
        const mbAuto = style.get('margin-bottom') === 'auto';
        const free = cbH - topPx - bottomPx - box.height - (mtAuto ? 0 : box.marginTop) - (mbAuto ? 0 : box.marginBottom);
        const dy = cbY + topPx + (mtAuto && mbAuto ? Math.max(0, free / 2) : mtAuto ? free : box.marginTop) - box.y;
        box.y += dy;
        this.translateContent(node, 0, dy);
      }
    }

    this.applyStaticTranslation(node, box, style, fontSize);

    // Update layoutBoxes with final values
    this.layoutBoxes.set(node.domId, box);

    // Write back to DOM tree
    if (domTree) {
      domTree.setLayoutBox(node, box);
    }
  }

  dispose(): void {
    this.layoutBoxes.clear();
    this.elementPositions.length = 0;
    this.positionedQueue.length = 0;
    this.multiColumnContexts.clear();
    this.scrollContainers.clear();
  }

  /** Expose the scroll container map for integration with the scroll compositor. */
  getScrollContainers(): ReadonlyMap<string, import('./compositing/scroll-compositor').ScrollableContainer> {
    return this.scrollContainers;
  }

  /** Get the multi-column context for a given element, if any. */
  getMultiColumnContext(domId: string): MultiColumnFormattingContext | undefined {
    return this.multiColumnContexts.get(domId);
  }
}

export { LayoutEngine, DEFAULT_LAYOUT_CONFIG };
export type { ILayoutEngine, LayoutConfig };
