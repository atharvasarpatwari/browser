import { findContainingBlock } from './positioning';
import type { IDisposable } from '../../app/dependency-container';
import type { DomDocument, DomElement, DomNode, LayoutBox, TextRun } from './dom-tree';
import { boxChildren } from './dom-tree';
import { listMarkerCommands } from './list-markers';
import { getTextMeasurer } from './formatting/text-measure';
import { DamageTracker } from './damage-tracker';
import {
  buildStackingContextTree,
  renderStackingContext,
  createsStackingContext,
  type StackingContext,
  type PaintCmd,
} from './formatting/stacking';
import { Rasterizer, isParsableColor, parseColor } from './rasterizer';
import { drawList, toDrawList, type DrawItem } from './canvas-painter';
import { hasCanvas } from './text-raster';
import { cssImageFor, firstCssUrl, tintThroughMask, type CssImage } from './css-images';
import { GpuRasterizer } from './gpu/gpu-rasterizer';
import { LayerCompositor } from './compositing/layer-compositor';
import { LayerTree } from './compositing/layer-tree';
import { LayerPromoter } from './compositing/layer-promoter';
import { parseGradient, isGradientValue } from './css-gradients';

/** A background-image list split into its comma-separated layers (commas inside () stay). */
function splitLayers(value: string): string[] {
  if (!value || value === 'none') return [];
  const out: string[] = [];
  let depth = 0, cur = '';
  for (const ch of value) {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
import { parseBackgrounds } from './enhanced-backgrounds';
import { noBorders, parseBorders, parseBorderRadius, renderBorderSide } from './borders-enhanced';
import { parseBoxShadow, parseTextShadow } from './shadows';
import { parseFilter } from './css-filters';
import { parseClipPath, parseMask } from './clip-mask';
import { parseTransform, isPureTranslation4x4 } from './transform-parser';
import type { BlendMode } from './blend-modes';
import { paintControlContent, videoSources } from './form-controls';
import { EMPTY_CLIP, clipFromAncestors, overflowClipRect } from './clip';
import { cssOpacity } from './formatting/stacking';

type PaintCommandType =
  | 'clearRect' | 'fillRect' | 'strokeRect'
  | 'fillText' | 'strokeText'
  | 'drawImage' | 'beginPath' | 'closePath'
  | 'fill' | 'stroke' | 'setFillStyle'
  | 'setStrokeStyle' | 'setLineWidth'
  | 'setFont' | 'setTextAlign'
  | 'save' | 'restore' | 'clip' | 'setGlobalAlpha'
  | 'setFillGradient' | 'setBlendMode'
  | 'applyBoxShadow' | 'applyTextShadow'
  | 'applyFilterList' | 'beginClipShape' | 'applyClipShape' | 'setBorderRadius' | 'fillRoundedRing'
  | 'applyMask'
  | 'translate';

interface PaintCommand {
  readonly type: PaintCommandType;
  readonly params: readonly unknown[];
}

interface PaintLayer {
  readonly id: string;
  readonly zIndex: number;
  readonly opacity: number;
  readonly commands: readonly PaintCommand[];
  readonly bounds: LayoutBox | null;
  readonly translate: { x: number; y: number } | null;
}

type PaintEventType = 'layerPainted' | 'frameComposited' | 'viewportChanged';

interface PaintEvent {
  readonly kind: PaintEventType;
}

interface LayerPaintedEvent extends PaintEvent {
  readonly kind: 'layerPainted';
  readonly layerId: string;
  readonly commandCount: number;
}

interface FrameCompositedEvent extends PaintEvent {
  readonly kind: 'frameComposited';
  readonly layerCount: number;
  readonly totalCommands: number;
  readonly durationMs: number;
}

type PaintEventUnion = LayerPaintedEvent | FrameCompositedEvent;

/**
 * The tallest page rasterised (rows): 1920 × 16,384 × 4 bytes ≈ 126 MB. Content below it cannot be scrolled to. Only where
 * there is no canvas to draw on (drawTo), as in tests.
 */
const MAX_PAGE_HEIGHT = 16_384;

interface PaintConfig {
  readonly width: number;
  readonly height: number;
  readonly devicePixelRatio: number;
  readonly backgroundColor: string;
  readonly showDebugBorders: boolean;
  readonly hardwareAcceleration: boolean;
}

/** The page's vertical scroll: the bitmap shows `viewportHeight` rows of a `documentHeight` tall page, starting at `y`. */
interface PageScroll {
  /** The page: the document painted last. */
  readonly document: DomDocument | null;
  readonly y: number;
  /** Where `setScroll` last put it, for this page or the one before. `y` is less while the page is too short for that. */
  readonly setTo: number;
  /** The largest `y` the page can scroll to. */
  readonly max: number;
  readonly viewportHeight: number;
  readonly documentHeight: number;
}

const DEFAULT_PAINT_CONFIG: PaintConfig = {
  width: 1920,
  height: 1080,
  devicePixelRatio: 1,
  backgroundColor: '#ffffff',
  showDebugBorders: false,
  hardwareAcceleration: false,
};

interface IPaintEngine extends IDisposable {
  paint(document: DomDocument, config?: Partial<PaintConfig>): void;
  paintIncremental(document: DomDocument, damage: DamageTracker, config?: Partial<PaintConfig>): DamageTracker;
  getLayers(): readonly PaintLayer[];
  getLayerById(id: string): PaintLayer | null;
  compositeFrame(): PaintCommand[];
  rasterize(): ImageData;
  rasterizeAsync(): Promise<ImageData>;
  /** Draws what the canvas shows of the page as scrolled, at `density` device pixels per CSS px: what `rasterize()` paints, but sharp. */
  drawTo(ctx: CanvasRenderingContext2D, density: number): void;
  resize(width: number, height: number): void;
  /** Scrolls the page to `y` (clamped to the document); returns where it ended up. Takes effect on the next drawing. */
  setScroll(y: number): number;
  getScroll(): PageScroll;
  getConfig(): PaintConfig;
  updateConfig(config: Partial<PaintConfig>): void;
  on(type: PaintEventType, handler: (event: PaintEventUnion) => void): void;
  off(type: PaintEventType, handler: (event: PaintEventUnion) => void): void;
  setOpacityResolver(resolver: ((el: DomElement) => number | null) | null): void;
  setTransformResolver(resolver: ((el: DomElement) => string | null) | null): void;
}

let _layerSeq = 0;
function nextLayerId(): string {
  return `layer-${(++_layerSeq).toString(36)}`;
}

/** Differs after every layout: a change anywhere gives the body a new box, unless it hides the body or is on the root itself. */
const layoutState = (document: DomDocument, root: DomElement): readonly unknown[] =>
  [document, document.bodyElement?.layoutBox, document.bodyElement?.computedStyle, root.computedStyle];

/**
 * CSS Backgrounds §2.11.2: the canvas (everything below a short page) takes the root
 * element's background, or <body>'s when the root has none. It used to stay white.
 */
function propagatedCanvasBackground(document: DomDocument): string | null {
  for (const el of [document.htmlElement, document.bodyElement]) {
    const style = el?.computedStyle;
    if (!style) continue;
    let color = style.get('background-color') ?? 'transparent';
    const shorthand = style.get('background');
    if (isTransparent(color) && shorthand && !/url\(|gradient\(/.test(shorthand)) color = shorthand;
    // An unparsable colour would be drawn black over the whole screen; fall back to white.
    if (!isTransparent(color)) return isParsableColor(color) ? color : null;
  }
  return null;
}

function isTransparent(color: string): boolean {
  const c = color.replace(/\s+/g, '').toLowerCase();
  return c === '' || c === 'none' || c === 'transparent' || /^rgba\(\d+,\d+,\d+,0(\.0*)?\)$/.test(c);
}

/**
 * The x where `text-overflow: ellipsis` cuts a box's own text (its content box's right edge), or null.
 * ponytail: text owned by inline children (a <span> inside the clipped box) isn't ellipsized.
 */
function ellipsisEdge(box: LayoutBox, style: ReadonlyMap<string, string>): number | null {
  if ((style.get('text-overflow') ?? 'clip') !== 'ellipsis') return null;
  const ov = style.get('overflow-x') ?? style.get('overflow') ?? 'visible';
  if (ov === 'visible') return null;
  return box.x + box.width - box.borderRight - box.paddingRight;
}

/**
 * text-overflow: ellipsis over a box's own runs: on each line that crosses `edge`, the nearest
 * run at or before the crossing that can hold "…" is shortened to end in it, and every later run on
 * that line is dropped (null). When the crossing run was a space or too close to the edge for "…",
 * nothing was drawn: the line just ended at the clip (seen on the tablet).
 */
function ellipsizeRuns(runs: readonly TextRun[], edge: number): Map<number, TextRun | null> {
  const out = new Map<number, TextRun | null>();
  const lines = new Map<number, number[]>();
  runs.forEach((r, i) => { const l = lines.get(r.y) ?? []; l.push(i); lines.set(r.y, l); });
  for (const idxs of lines.values()) {
    const cross = idxs.findIndex((i) => { const r = runs[i]!; return r.width !== undefined && r.x + r.width > edge + 0.5; });
    if (cross < 0) continue;
    let placed = false;
    for (let k = cross; k >= 0 && !placed; k--) {
      const r = runs[idxs[k]!]!;
      if (!r.text.trim() || r.x >= edge) { out.set(idxs[k]!, null); continue; }
      const fit = fitWithEllipsis(r, edge - r.x);
      if (fit) { out.set(idxs[k]!, fit); placed = true; } else out.set(idxs[k]!, null);
    }
    for (let k = cross + 1; k < idxs.length; k++) out.set(idxs[k]!, null);
  }
  return out;
}

/** `run` shortened to fit `room` px with a trailing "…", or null when not even "…" fits. */
function fitWithEllipsis(run: TextRun, room: number): TextRun | null {
  const m = getTextMeasurer();
  const w = (t: string): number => m.measure(t, run.fontSize, run.fontFamily, run.fontWeight ?? 'normal').width;
  const chars = [...run.text];
  for (let n = chars.length; n >= 0; n--) {
    const text = chars.slice(0, n).join('').trimEnd() + '\u2026';
    const width = w(text);
    if (width <= room || n === 0) return width <= room ? { ...run, text, width, letterSpacing: undefined } : null;
  }
  return null;
}

/** Is `el` a `position: fixed` box or inside one? One inside a transformed ancestor scrolls with it. */
function isInFixedBox(el: DomElement): boolean {
  for (let n: DomNode | null = el; n && n.nodeType === 'element'; n = n.parent) {
    if ((n as DomElement).computedStyle?.get('position') === 'fixed' && !findContainingBlock(n as DomElement, 'fixed')) return true;
  }
  return false;
}

/** Straight-alpha source-over of `src` onto `dst` (same size). */
function blendOver(dst: Uint8ClampedArray, src: Uint8ClampedArray): void {
  for (let i = 0; i < dst.length; i += 4) {
    const a = src[i + 3]!;
    if (a === 0) continue;
    if (a === 255) { dst[i] = src[i]!; dst[i + 1] = src[i + 1]!; dst[i + 2] = src[i + 2]!; dst[i + 3] = 255; continue; }
    const k = a / 255, j = 1 - k;
    dst[i] = src[i]! * k + dst[i]! * j;
    dst[i + 1] = src[i + 1]! * k + dst[i + 1]! * j;
    dst[i + 2] = src[i + 2]! * k + dst[i + 2]! * j;
    dst[i + 3] = Math.max(dst[i + 3]!, a);
  }
}

class PaintEngine implements IPaintEngine {
  private config: PaintConfig;
  private readonly layers: PaintLayer[] = [];
  private readonly eventListeners = new Map<PaintEventType, Set<(e: PaintEventUnion) => void>>();
  private stackingTree: StackingContext | null = null;
  /** The page's elements in document order; the layout they and the painting order were worked out from; whether any was animated. */
  private elements: DomElement[] = [];
  private surveyed: readonly unknown[] = [];
  private animated = false;
  private readonly elementCommands = new Map<DomElement, PaintCommand[]>();
  /** The box and text runs each element's cached commands were recorded from (their coordinates are absolute). */
  private readonly recordedGeometry = new WeakMap<DomElement, { x: number; y: number; w: number; h: number; runs: unknown; pieces: unknown }>();
  /** Made when first used: with a canvas to draw on it never is, and it holds a screenful of pixels. */
  private rasterizer: Rasterizer | GpuRasterizer | null = null;
  /** The page for drawTo(), made once per change: what scrolls, and the fixed boxes over it. */
  private drawn: { readonly page: DrawItem[]; readonly fixed: DrawItem[] } | null = null;
  private scrollY = 0;
  private document: DomDocument | null = null;
  private documentHeight = 0;
  /** The page's own canvas colour (root, else body background); null → config.backgroundColor. */
  private canvasBackground: string | null = null;
  /** A page taller than the viewport is rasterised whole, once, into this (scrolling then only crops it). */
  private tall: { readonly rasterizer: Rasterizer | GpuRasterizer; readonly height: number } | null = null;
  private fullFrame: ImageData | null = null;
  private fullFrameStale = true;
  /**
   * Elements in a `position: fixed` box. On a tall page they are left out of the page bitmap and
   * drawn over each scrolled crop from `fixedOverlay` (laid out in viewport coordinates already),
   * so they stay put. They used to scroll away with the page (httpforever's theme switcher).
   */
  private fixedElements = new Set<DomElement>();
  private fixedOverlay: ImageData | null = null;

  // Compositing layer system
  private layerCompositor: LayerCompositor | null = null;
  private layerTree: LayerTree | null = null;
  private layerPromoter: LayerPromoter = new LayerPromoter();

  /** Overlay opacity resolver for animated values (e.g. CSS animations). */
  private _opacityResolver: ((el: DomElement) => number | null) | null = null;

  /** Overlay transform resolver for animated values (e.g. CSS animations). */
  private _transformResolver: ((el: DomElement) => string | null) | null = null;

  constructor(config?: Partial<PaintConfig>) {
    this.config = { ...DEFAULT_PAINT_CONFIG, ...config };
  }

  paint(document: DomDocument, config?: Partial<PaintConfig>): void {
    if (config) this.config = { ...this.config, ...config };
    this.outdated();
    this.elementCommands.clear();

    // Build the stacking context tree
    const root = document.htmlElement ?? document.bodyElement;
    if (!root) return;

    this.document = document;
    this.survey(document, root);
    this.canvasBackground = propagatedCanvasBackground(document);

    // Build compositing layer tree from stacking context
    if (this.layerCompositor) {
      this.layerTree = LayerTree.fromStackingContext(
        this.stackingTree!,
        this.layerPromoter,
        { enableTiling: true, tileThreshold: 512 },
      );
    }

    for (const el of this.elements) this.getElementPaintCommands(el);
    this.fillContexts(this.stackingTree!);

    // Clear all paint-dirty flags so incremental paint knows what changed
    this.clearAllPaintDirty(root);
  }

  /** Works out everything that follows from the layout: painting order, height, the elements and which of them are fixed. */
  private survey(document: DomDocument, root: DomElement): void {
    this.stackingTree = buildStackingContextTree(root, this.stackingBuildOptions());
    this.documentHeight = measureDocumentHeight(document);
    this.elements = [];
    this.collectElements(root, this.elements);
    this.fixedElements = new Set(this.elements.filter(isInFixedBox));
    this.surveyed = layoutState(document, root);
    this.animated = this.elements.some(this.isAnimated);
  }

  private isAnimated = (el: DomElement): boolean => (this._opacityResolver?.(el) ?? this._transformResolver?.(el) ?? null) !== null;

  private clearAllPaintDirty(node: DomElement): void {
    node._dirtyPaint = false;
    for (const child of boxChildren(node)) {
      if (child.nodeType === 'element') {
        this.clearAllPaintDirty(child as DomElement);
      }
    }
  }

  /**
   * Incremental paint: only re-paint elements whose paint commands are stale
   * (missing or different layout box). Returns a paintDamage tracker.
   */
  paintIncremental(document: DomDocument, layoutDamage: DamageTracker, config?: Partial<PaintConfig>): DamageTracker {
    if (config) this.config = { ...this.config, ...config };
    const paintDamage = new DamageTracker();

    const root = document.htmlElement ?? document.bodyElement;
    if (!root) return paintDamage;

    this.document = document;
    // A picture has arrived, a field was filled in: nothing was laid out and nothing is animated, so what follows from the
    // layout still holds. Worked out again for each photo, it was half of a redraw on NPR.
    const same = layoutState(document, root).every((v, i) => v === this.surveyed[i]) && !this.animated && !this.elements.some(this.isAnimated);
    if (!same) this.survey(document, root);
    this.canvasBackground = propagatedCanvasBackground(document);
    this.outdated();

    for (const el of this.elements) {
      if (same && !el._dirtyPaint) continue;
      const lb = el.layoutBox;
      if (!lb || lb.width === 0 && lb.height === 0) {
        this.elementCommands.delete(el); // a text that a script emptied stayed on the page
        continue;
      }
      const cached = this.elementCommands.get(el);
      // Commands hold absolute coordinates, so an element layout moved or resized is recorded again even when it is
      // not paint-dirty. A flex item shifted by a sibling inserted before it kept its old commands: NPR's
      // "Newsletters" stayed where it was and the "Sign In" put in its place was drawn over it.
      const was = this.recordedGeometry.get(el);
      const moved = !!was && (was.x !== lb.x || was.y !== lb.y || was.w !== lb.width || was.h !== lb.height || was.runs !== lb.textRuns || was.pieces !== lb.pieces);
      if (cached && !el._dirtyPaint && !moved) {
        continue;
      }
      if (moved) paintDamage.addBox({ ...lb, x: was!.x, y: was!.y, width: was!.w, height: was!.h });

      this.elementCommands.delete(el);
      this.getElementPaintCommands(el);
      paintDamage.addBox(lb);
      el._dirtyPaint = false;
    }

    if (!same) {
      const present = new Set(this.elements);
      for (const el of this.elementCommands.keys()) if (!present.has(el)) this.elementCommands.delete(el);
    }

    this.fillContexts(this.stackingTree!);

    if (!paintDamage.isEmpty()) paintDamage.compact();
    return paintDamage;
  }

  /** Everything made from the page as it was: the bitmap, the draw list and the layers. */
  private outdated(): void {
    this.fullFrameStale = true;
    this.drawn = null;
    this.layers.length = 0;
  }

  /**
   * Gives each stacking context the commands of the element that forms it. The tree is new after every paint, so elements
   * that did not change need this too: animated groups painted nothing after the first two frames.
   */
  private fillContexts(ctx: StackingContext): void {
    ctx.bgCommands = this.getElementPaintCommands(ctx.element);
    for (const child of ctx.children) this.fillContexts(child);
  }

  /**
   * The flat layer list, in document order. Only tests ask for it, so it is made when they do: made after every change, it
   * cost a tenth of a second on a news page and was never emptied.
   */
  private buildFlatLayers(root: DomElement): void {
    // Background layer
    this.layers.push({
      id: nextLayerId(),
      zIndex: -1,
      opacity: 1,
      commands: [
        { type: 'setFillStyle', params: [this.canvasBackground ?? this.config.backgroundColor] },
        { type: 'fillRect', params: [0, 0, this.config.width, this.config.height] },
      ],
      bounds: null,
      translate: null,
    });

    const allElements: DomElement[] = [];
    this.collectElements(root, allElements);
    for (const el of allElements) {
      this.paintElement(el);
    }
  }

  private collectElements(node: DomElement, list: DomElement[]): void {
    const style = node.computedStyle ?? new Map();
    const display = style.get('display') ?? 'inline';
    if (display === 'none') return;

    list.push(node);
    for (const child of boxChildren(node)) {
      if (child.nodeType === 'element') {
        this.collectElements(child as DomElement, list);
      }
    }
  }

  getLayers(): readonly PaintLayer[] {
    const root = this.document?.htmlElement ?? this.document?.bodyElement;
    if (this.layers.length === 0 && root) this.buildFlatLayers(root);
    return [...this.layers];
  }

  getLayerById(id: string): PaintLayer | null {
    return this.getLayers().find(l => l.id === id) ?? null;
  }

  /** `part`: 'page' leaves out fixed boxes, 'fixed' draws only them (no background). */
  compositeFrame(part: 'all' | 'page' | 'fixed' = 'all'): PaintCommand[] {
    const height = this.rasterHeight();
    const allCommands: PaintCommand[] = part === 'fixed' ? [] : [
      { type: 'clearRect', params: [0, 0, this.config.width, height] },
      { type: 'setFillStyle', params: [this.canvasBackground ?? this.config.backgroundColor] },
      // One px more than the page: the window it is shown in can be 0.7 px higher.
      { type: 'fillRect', params: [0, 0, this.config.width + 1, height + 1] },
    ];

    if (this.stackingTree) {
      // Render using the stacking context tree (spec-compliant paint order)
      // A stacking context's own background (bgCommands) bypasses the callback: without `include`
      // the animated cards on httpforever (opacity makes them contexts) went into the fixed
      // overlay, opaque, and covered their own text on every frame after the first.
      const include = part === 'all' ? undefined : (el: DomElement) => this.fixedElements.has(el) === (part === 'fixed');
      renderStackingContext(this.stackingTree, (el) => {
        if (include && !include(el)) return [];
        return this.getElementPaintCommands(el);
      }, include, allCommands);
    } else {
      // Fallback: flat sort (shouldn't happen but safe)
      const sortedLayers = [...this.getLayers()].sort((a, b) => a.zIndex - b.zIndex);
      for (const layer of sortedLayers) {
        if (layer.opacity <= 0) continue;

        const hasTranslate = layer.translate && (layer.translate.x !== 0 || layer.translate.y !== 0);
        const needsSave = layer.opacity < 1 || hasTranslate;

        if (needsSave) {
          allCommands.push({ type: 'save', params: [] });
        }
        if (layer.opacity < 1) {
          allCommands.push({ type: 'setGlobalAlpha', params: [layer.opacity] });
        }
        if (hasTranslate) {
          allCommands.push({ type: 'translate', params: [layer.translate!.x, layer.translate!.y] });
        }
        allCommands.push(...layer.commands);
        if (needsSave) {
          allCommands.push({ type: 'restore', params: [] });
        }
      }
    }

    return allCommands;
  }

  /**
   * The bitmap of the page as scrolled: the viewport-sized frame. A page taller than the viewport is rasterised whole
   * (up to MAX_PAGE_HEIGHT rows) the first time and after each change; scrolling only crops a window out of it, so a
   * scroll tick costs a copy, not a repaint. The software rasteriser draws in absolute pixels, which is why the page
   * is not simply shifted.
   */
  rasterize(): ImageData {
    const height = Math.min(MAX_PAGE_HEIGHT, this.rasterHeight());
    if (height <= this.config.height) return this.software().rasterize(this.compositeFrame());

    if (this.fullFrameStale || !this.fullFrame || this.fullFrame.height !== height) {
      // Software, always: a GpuRasterizer's sync rasterize() returns its software fallback's pixels anyway, and
      // it held four page-sized GPU buffers on top (Wikipedia: ~800 MB of GL memory on the OnePlus Pad).
      if (this.tall?.height !== height) this.tall = { rasterizer: this.createRasterizer(height, false), height };
      const split = this.fixedElements.size > 0;
      this.fullFrame = this.tall!.rasterizer.rasterize(this.compositeFrame(split ? 'page' : 'all'));
      this.fixedOverlay = split
        ? new Rasterizer({ width: this.config.width, height: this.config.height, devicePixelRatio: this.config.devicePixelRatio, backgroundColor: 'transparent' })
          .rasterize(this.compositeFrame('fixed'))
        : null;
      this.fullFrameStale = false;
    }
    const { width } = this.fullFrame;
    const from = Math.min(this.getScroll().y, height - this.config.height) * width * 4;
    const frame = new ImageData(this.fullFrame.data.slice(from, from + this.config.height * width * 4), width, this.config.height);
    if (this.fixedOverlay) blendOver(frame.data, this.fixedOverlay.data);
    return frame;
  }

  drawTo(ctx: CanvasRenderingContext2D, density: number): void {
    // On a page that doesn't scroll, fixed boxes keep their place in the painting order.
    const split = this.fixedElements.size > 0 && this.maxScroll() > 0;
    this.drawn ??= { page: toDrawList(this.compositeFrame(split ? 'page' : 'all')), fixed: split ? toDrawList(this.compositeFrame('fixed')) : [] };
    ctx.fillStyle = this.config.backgroundColor;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    drawList(ctx, this.drawn.page, density, this.getScroll().y);
    drawList(ctx, this.drawn.fixed, density, 0);
  }

  /** Rows the page has: the document's height, at least the viewport and, without a canvas to draw on, at most MAX_PAGE_HEIGHT. */
  private rasterHeight(): number {
    return Math.min(hasCanvas() ? Infinity : MAX_PAGE_HEIGHT, Math.max(this.config.height, Math.ceil(this.documentHeight)));
  }

  async rasterizeAsync(): Promise<ImageData> {
    const commands = this.compositeFrame();
    return this.software().rasterizeAsync(commands);
  }

  resize(width: number, height: number): void {
    this.config = { ...this.config, width, height };
    this.replaceRasterizer();
    this.tall = null;
    this.outdated();
  }

  setScroll(y: number): number {
    this.scrollY = Math.max(0, Math.min(Number.isFinite(y) ? Math.round(y) : 0, this.maxScroll()));
    return this.scrollY;
  }

  getScroll(): PageScroll {
    const max = this.maxScroll();
    return {
      document: this.document, y: Math.min(this.scrollY, max), setTo: this.scrollY, max,
      viewportHeight: this.config.height, documentHeight: this.documentHeight,
    };
  }

  private maxScroll(): number {
    return this.rasterHeight() - this.config.height;
  }

  getConfig(): PaintConfig {
    return { ...this.config };
  }

  updateConfig(config: Partial<PaintConfig>): void {
    this.config = { ...this.config, ...config };
    this.outdated();
    if ('hardwareAcceleration' in config || 'width' in config || 'height' in config) {
      this.replaceRasterizer();
      this.tall = null;
    }
  }

  /** A replaced GpuRasterizer's GPU buffers are freed only by dispose(), never by garbage collection. */
  private replaceRasterizer(): void {
    if (this.rasterizer && 'dispose' in this.rasterizer) this.rasterizer.dispose();
    this.rasterizer = null;
  }

  private software(): Rasterizer | GpuRasterizer {
    return (this.rasterizer ??= this.createRasterizer());
  }

  private createRasterizer(height: number = this.config.height, gpu = this.config.hardwareAcceleration): Rasterizer | GpuRasterizer {
    if (gpu) {
      return new GpuRasterizer({
        width: this.config.width,
        height,
        devicePixelRatio: this.config.devicePixelRatio,
        backgroundColor: this.config.backgroundColor,
      });
    }
    return new Rasterizer({
      width: this.config.width,
      height,
      devicePixelRatio: this.config.devicePixelRatio,
      backgroundColor: this.config.backgroundColor,
    });
  }

  on(type: PaintEventType, handler: (event: PaintEventUnion) => void): void {
    if (!this.eventListeners.has(type)) this.eventListeners.set(type, new Set());
    this.eventListeners.get(type)!.add(handler);
  }

  off(type: PaintEventType, handler: (event: PaintEventUnion) => void): void {
    this.eventListeners.get(type)?.delete(handler);
  }

  private emit(event: PaintEventUnion): void {
    const handlers = this.eventListeners.get(event.kind);
    if (!handlers) return;
    for (const h of handlers) {
      try { h(event); } catch (err) {
        console.error(`[PaintEngine] Handler threw on "${event.kind}":`, err);
      }
    }
  }

  // ── ELEMENT PAINTING ──────────────────────────────────────────────────

  /**
   * Generate paint commands for a single element (background, borders, text).
   */
  private getElementPaintCommands(node: DomElement): PaintCommand[] {
    const cached = this.elementCommands.get(node);
    if (cached) return cached;

    let commands: PaintCommand[] = [];
    const style = node.computedStyle ?? new Map();
    const whole: LayoutBox | null = (node as { layoutBox: LayoutBox | null }).layoutBox ?? null;
    // visibility is inherited, so a visible child of a hidden parent still paints itself.
    const visible = style.get('visibility') !== 'hidden' && style.get('visibility') !== 'collapse';
    const outerClip = visible && whole ? clipFromAncestors(node) : null;

    // A table row paints only its background (its cells draw the lines), and most rows have none.
    const emptyRow = /^table-(row|header|footer)/.test(style.get('display') ?? '')
      && ['background-color', 'background-image', 'background'].every((p) => /^(transparent|none)?$/.test(style.get(p) ?? ''));
    const boxes = whole && visible && !emptyRow && outerClip !== EMPTY_CLIP ? (whole.pieces ?? [whole]).filter((b) => b.width > 0 && b.height > 0) : [];
    for (const [nth, layoutBox] of boxes.entries()) {
      const bx = layoutBox.x + layoutBox.borderLeft;
      const by = layoutBox.y + layoutBox.borderTop;
      const bw = layoutBox.width - layoutBox.borderLeft - layoutBox.borderRight;
      const bh = layoutBox.height - layoutBox.borderTop - layoutBox.borderBottom;

      // clip-path: the rasterizer keeps the pixels under the element from here, and applyClipShape
      // (after the element's content) puts them back outside the shape.
      const clipPathStart = style.get('clip-path');
      if (clipPathStart && clipPathStart !== 'none') {
        commands.push({ type: 'beginClipShape', params: [layoutBox.x, layoutBox.y, layoutBox.width, layoutBox.height] });
      }

      // Rounded corners (border-radius) clip this element's background and borders, and round its shadow. The radius was
      // only sent when the element had a border, never cleared, and the rasterizer ignored it, so
      // every rounded button, card and radio button painted square.
      const borderInfo = parseBorders(layoutBox.borders ?? style, layoutBox.width, layoutBox.height);
      // No side line and no round corners where a line break cuts an inline box (box-decoration-break: slice).
      const cut = noBorders();
      if (nth > 0) Object.assign(borderInfo, { left: cut.left, radius: { ...borderInfo.radius, topLeft: cut.radius.topLeft, bottomLeft: cut.radius.topLeft } });
      if (nth < boxes.length - 1) Object.assign(borderInfo, { right: cut.right, radius: { ...borderInfo.radius, topRight: cut.radius.topRight, bottomRight: cut.radius.topRight } });
      const hasRadius = borderInfo.radius.topLeft.w > 0 || borderInfo.radius.topRight.w > 0 ||
        borderInfo.radius.bottomLeft.w > 0 || borderInfo.radius.bottomRight.w > 0;
      if (hasRadius) {
        commands.push({ type: 'setBorderRadius', params: [borderInfo.radius, layoutBox.x, layoutBox.y, layoutBox.width, layoutBox.height] });
      }

      // ── Box shadow: behind the element (before its background), around its border box ──
      // It was painted after the background and over the whole padding box, so the shadow colour
      // veiled the element itself.
      const boxShadowVal = style.get('box-shadow');
      const boxShadows = boxShadowVal && boxShadowVal !== 'none' ? parseBoxShadow(boxShadowVal) : [];
      for (const shadow of boxShadows) {
        if (!shadow.inset) commands.push({ type: 'applyBoxShadow', params: [shadow, layoutBox.x, layoutBox.y, layoutBox.width, layoutBox.height] });
      }

      // ── Background (enhanced with gradients + multi-layer) ────────────
      // The computed-style pipeline always resolves `background-color` (default
      // `transparent`) alongside the `background` shorthand. Fall back to the
      // shorthand when the longhand is transparent so `background:#ff0` paints.
      let bgColor = style.get('background-color') ?? 'transparent';
      if (bgColor === 'transparent') {
        const bgShorthand = style.get('background');
        if (bgShorthand && bgShorthand !== 'none' && bgShorthand !== 'transparent') {
          bgColor = bgShorthand;
        }
      }
      // A mask-image url(): the background colour shows through the mask image's alpha (an icon
      // drawn as a currentColor background through an SVG, MDN's and Wikipedia's icons). Until the
      // image is loaded, or if it can't be, the mask hides everything (CSS Masking §6.4: a
      // transparent black layer). It used to paint the whole box as a solid square.
      // ponytail: only the element's own background is masked, not its borders or children.
      const maskValue = `${style.get('mask-image') ?? ''} ${style.get('-webkit-mask-image') ?? ''} ${style.get('mask') ?? ''}`;
      if (firstCssUrl(maskValue)) {
        const mask = cssImageFor(node, 'mask');
        const color = parseColor(bgColor);
        if (mask && color.a > 0) {
          const g = (p: string): string | undefined => style.get(p) ?? style.get('-webkit-' + p);
          commands.push(...cssImageCommands(tintThroughMask(mask.image, color), mask, g('mask-size'), g('mask-position'), g('mask-repeat') ?? 'repeat', bx, by, bw, bh));
        }
        bgColor = 'transparent';
      }
      const bgImage = style.get('background-image') ?? 'none';
      const bgSize = style.get('background-size') ?? 'auto';
      const bgPos = style.get('background-position') ?? '0% 0%';

      let bgX = bx, bgY = by, bgW = bw, bgH = bh;
      if (bgSize !== 'auto') {
        const sizeParts = bgSize.split(/\s+/);
        if (sizeParts[0] && sizeParts[0] !== 'auto') {
          if (sizeParts[0].endsWith('%')) bgW = bw * parseFloat(sizeParts[0]) / 100;
          else bgW = parseFloat(sizeParts[0]) || bw;
        }
        if (sizeParts[1]) {
          if (sizeParts[1].endsWith('%')) bgH = bh * parseFloat(sizeParts[1]) / 100;
          else bgH = parseFloat(sizeParts[1]) || bh;
        }
      }
      if (bgPos !== '0% 0%') {
        const posParts = bgPos.split(/\s+/);
        if (posParts[0] && posParts[0].endsWith('%')) bgX = bx + (bw - bgW) * parseFloat(posParts[0]) / 100;
        if (posParts[1] && posParts[1].endsWith('%')) bgY = by + (bh - bgH) * parseFloat(posParts[1]) / 100;
      }

      // background-clip: the painted area stops at the padding or content edge (it was ignored).
      const bgClip = (style.get('background-clip') ?? 'border-box').trim();
      let cx = bx, cy = by, cw = bw, ch = bh;
      if (bgClip === 'padding-box' || bgClip === 'content-box') {
        cx += layoutBox.borderLeft; cy += layoutBox.borderTop;
        cw -= layoutBox.borderLeft + layoutBox.borderRight; ch -= layoutBox.borderTop + layoutBox.borderBottom;
        if (bgClip === 'content-box') {
          cx += layoutBox.paddingLeft; cy += layoutBox.paddingTop;
          cw -= layoutBox.paddingLeft + layoutBox.paddingRight; ch -= layoutBox.paddingTop + layoutBox.paddingBottom;
        }
      }
      const clipped = bgClip === 'padding-box' || bgClip === 'content-box';
      // The colour first, then each image layer from the bottom (the first listed is on top). A
      // gradient replaced the colour, so `background: linear-gradient(…transparent…), red` showed
      // white through the gradient, and only one gradient layer was ever drawn.
      if (bgColor !== 'transparent' && !/gradient\(|url\(/i.test(bgColor)) {
        commands.push({ type: 'setFillStyle', params: [bgColor] });
        commands.push({ type: 'fillRect', params: [cx, cy, Math.max(0, cw), Math.max(0, ch)] });
      }
      // A url() background image (photos, sprites, icons set from CSS): it was never painted.
      // ponytail: the first url() layer only, positioned in the border box.
      const bgImg = cssImageFor(node, 'background');
      if (bgImg && firstCssUrl(bgImage === 'none' ? style.get('background') : bgImage)) {
        commands.push(...cssImageCommands(bgImg.image, bgImg, style.get('background-size'), style.get('background-position'),
          style.get('background-repeat') ?? 'repeat', cx, cy, Math.max(0, cw), Math.max(0, ch)));
      }
      for (const layer of splitLayers(bgImage).reverse()) {
        if (!isGradientValue(layer)) continue;
        const grad = parseGradient(layer);
        if (grad) commands.push({ type: 'setFillGradient', params: clipped ? [grad, cx, cy, Math.max(0, cw), Math.max(0, ch)] : [grad, bgX, bgY, bgW, bgH] });
      }


      // ── Borders (enhanced with radius, per-side colors, dashed/dotted) ─
      const hasAnyBorder = borderInfo.top.width > 0 || borderInfo.right.width > 0 ||
        borderInfo.bottom.width > 0 || borderInfo.left.width > 0;
      if (hasAnyBorder) {
        const borderSides: { w: number; x: number; y: number; rw: number; rh: number; color: string; style: string }[] = [
          { w: borderInfo.top.width, x: layoutBox.x, y: layoutBox.y, rw: layoutBox.width, rh: borderInfo.top.width, color: colorToString(borderInfo.top.color), style: borderInfo.top.style },
          { w: borderInfo.bottom.width, x: layoutBox.x, y: layoutBox.y + layoutBox.height - borderInfo.bottom.width, rw: layoutBox.width, rh: borderInfo.bottom.width, color: colorToString(borderInfo.bottom.color), style: borderInfo.bottom.style },
          { w: borderInfo.left.width, x: layoutBox.x, y: layoutBox.y + borderInfo.top.width, rw: borderInfo.left.width, rh: layoutBox.height - borderInfo.top.width - borderInfo.bottom.width, color: colorToString(borderInfo.left.color), style: borderInfo.left.style },
          { w: borderInfo.right.width, x: layoutBox.x + layoutBox.width - borderInfo.right.width, y: layoutBox.y + borderInfo.top.width, rw: borderInfo.right.width, rh: layoutBox.height - borderInfo.top.width - borderInfo.bottom.width, color: colorToString(borderInfo.right.color), style: borderInfo.right.style },
        ];
        // A rounded border is drawn as a ring (outer rounded box minus the inner one): four straight strips clipped to
        // the rounded box left only stubs, radio buttons became four dashes. So is one whose colour changes at a corner:
        // a ring for each colour, with its sides up to the diagonals of their corners. Menu arrows are made of that.
        const t = borderInfo.top, rt = borderInfo.right, b = borderInfo.bottom, lf = borderInfo.left;
        const [top, bottom, left, right] = borderSides as [typeof borderSides[0], typeof borderSides[0], typeof borderSides[0], typeof borderSides[0]];
        const broken = (s: typeof top): boolean => s.style === 'dashed' || s.style === 'dotted';
        const asRing = hasRadius || [top, bottom].some((h) => [left, right].some((v) => h.w > 0 && v.w > 0 && h.color !== v.color));
        const around = [top, right, bottom, left].map((s) => (s.w > 0 && !broken(s) ? s.color : null));
        for (const color of asRing ? new Set(around) : []) {
          if (color === null) continue;
          const only = [top, right, bottom, left].every((s, i) => s.w <= 0 || around[i] === color) ? undefined : around.map((c) => c === color);
          commands.push({ type: 'setFillStyle', params: [color] });
          commands.push({ type: 'fillRoundedRing', params: [borderInfo.radius, layoutBox.x, layoutBox.y, layoutBox.width, layoutBox.height, t.width, rt.width, b.width, lf.width, only] });
        }
        const frame = [layoutBox.x, layoutBox.y, layoutBox.width, layoutBox.height, t.width, b.width, lf.width, rt.width];
        for (const [i, s] of borderSides.entries()) {
          if (s.w <= 0 || (asRing && !broken(s))) continue;
          if (broken(s)) {
            commands.push({ type: 'setFillStyle', params: [s.color] });
            const dashLen = s.style === 'dotted' ? s.w : s.w * 3;
            const gapLen = s.style === 'dotted' ? s.w : s.w * 2;
            const isHoriz = s.rw > s.rh;
            const total = isHoriz ? s.rw : s.rh;
            for (let start = 0; start < total; start += dashLen + gapLen) {
              const segW = isHoriz ? Math.min(dashLen, total - start) : s.rw;
              const segH = isHoriz ? s.rh : Math.min(dashLen, total - start);
              const segX = isHoriz ? s.x + start : s.x;
              const segY = isHoriz ? s.y : s.y + start;
              commands.push({ type: 'fillRect', params: [segX, segY, segW, segH] });
            }
          } else {
            commands.push({ type: 'setFillStyle', params: [s.color] });
            commands.push({ type: 'fillRect', params: [s.x, s.y, s.rw, s.rh, frame, i] }); // the last two for canvas-painter's borderSide()
          }
        }
      }

      if (hasRadius) commands.push({ type: 'setBorderRadius', params: [null, 0, 0, 0, 0] });

      // ── Outline: outside the border box, offset by outline-offset; it was never painted ─
      const outlineStyle = style.get('outline-style') ?? 'none';
      const outlineWidth = parseFloat(style.get('outline-width') ?? '0') || 0;
      if (outlineStyle !== 'none' && outlineStyle !== 'hidden' && outlineWidth > 0) {
        let oc = style.get('outline-color') ?? 'currentcolor';
        if (oc === 'invert' || oc === 'auto' || oc.toLowerCase() === 'currentcolor') oc = style.get('color') ?? '#000000';
        const off = parseFloat(style.get('outline-offset') ?? '0') || 0;
        const ox = layoutBox.x - off - outlineWidth, oy = layoutBox.y - off - outlineWidth;
        const ow = layoutBox.width + 2 * (off + outlineWidth), oh = layoutBox.height + 2 * (off + outlineWidth);
        commands.push({ type: 'setFillStyle', params: [oc] });
        commands.push({ type: 'fillRect', params: [ox, oy, ow, outlineWidth] });
        commands.push({ type: 'fillRect', params: [ox, oy + oh - outlineWidth, ow, outlineWidth] });
        commands.push({ type: 'fillRect', params: [ox, oy + outlineWidth, outlineWidth, oh - 2 * outlineWidth] });
        commands.push({ type: 'fillRect', params: [ox + ow - outlineWidth, oy + outlineWidth, outlineWidth, oh - 2 * outlineWidth] });
      }

      // ── Own content (image, control, text) is clipped by the element's own overflow ──
      const ownClip = overflowClipRect(node);
      commands.push({ type: 'save', params: [] });
      if (ownClip) commands.push({ type: 'clip', params: [ownClip.x, ownClip.y, ownClip.w, ownClip.h, ownClip.r] });

      // ── Image (lazy-loaded or eager) ────────────────────────────────────
      if (node.imageData && node.loadingState === 'loaded') {
        const imgData = node.imageData;
        // A video's poster keeps its ratio inside the box (ponytail: Chrome honours object-fit on video too; add when a site sets it).
        const objectFit = node.tagName.toLowerCase() === 'video' ? 'contain' : style.get('object-fit') ?? 'fill';
        const contentX = layoutBox.x + layoutBox.borderLeft + layoutBox.paddingLeft;
        const contentY = layoutBox.y + layoutBox.borderTop + layoutBox.paddingTop;
        const contentW = layoutBox.width - layoutBox.borderLeft - layoutBox.borderRight - layoutBox.paddingLeft - layoutBox.paddingRight;
        const contentH = layoutBox.height - layoutBox.borderTop - layoutBox.borderBottom - layoutBox.paddingTop - layoutBox.paddingBottom;

        let drawW = contentW;
        let drawH = contentH;
        let drawX = contentX;
        let drawY = contentY;

        if (objectFit === 'contain') {
          const scale = Math.min(contentW / imgData.width, contentH / imgData.height);
          drawW = imgData.width * scale;
          drawH = imgData.height * scale;
          drawX = contentX + (contentW - drawW) / 2;
          drawY = contentY + (contentH - drawH) / 2;
        } else if (objectFit === 'cover') {
          const scale = Math.max(contentW / imgData.width, contentH / imgData.height);
          drawW = imgData.width * scale;
          drawH = imgData.height * scale;
          drawX = contentX + (contentW - drawW) / 2;
          drawY = contentY + (contentH - drawH) / 2;
        } else if (objectFit === 'none') {
          drawW = imgData.width;
          drawH = imgData.height;
        } else if (objectFit === 'scale-down') {
          const scale = Math.min(1, Math.min(contentW / imgData.width, contentH / imgData.height));
          drawW = imgData.width * scale;
          drawH = imgData.height * scale;
          drawX = contentX + (contentW - drawW) / 2;
          drawY = contentY + (contentH - drawH) / 2;
        }
        // 'fill' uses contentW/contentH as-is

        commands.push({
          type: 'drawImage',
          params: [imgData, drawX, drawY, drawW, drawH],
        });
      }

      // ── Placeholder for unloaded lazy images ──────────────────────────
      if (node.loadingState === 'lazy' && node.tagName.toLowerCase() === 'img') {
        const contentX = layoutBox.x + layoutBox.borderLeft + layoutBox.paddingLeft;
        const contentY = layoutBox.y + layoutBox.borderTop + layoutBox.paddingTop;
        const contentW = layoutBox.width - layoutBox.borderLeft - layoutBox.borderRight - layoutBox.paddingLeft - layoutBox.paddingRight;
        const contentH = layoutBox.height - layoutBox.borderTop - layoutBox.borderBottom - layoutBox.paddingTop - layoutBox.paddingBottom;
        commands.push({ type: 'setFillStyle', params: ['#f0f0f0'] });
        commands.push({ type: 'fillRect', params: [contentX, contentY, contentW, contentH] });
        // Draw a placeholder icon (image symbol)
        commands.push({ type: 'setFillStyle', params: ['#cccccc'] });
        const iconW = Math.min(40, contentW * 0.3);
        const iconH = Math.min(30, contentH * 0.3);
        const iconX = contentX + (contentW - iconW) / 2;
        const iconY = contentY + (contentH - iconH) / 2;
        commands.push({ type: 'fillRect', params: [iconX, iconY, iconW, iconH] });
      }

      // ── Video: a ▶ badge where a tap plays it (the page UI lays a real player over the box), not on a backdrop ──
      if (node.tagName.toLowerCase() === 'video' && layoutBox.width >= 24 && layoutBox.height >= 24
        && !node.attributes.has('autoplay') && videoSources(node).length > 0) {
        const s = Math.min(56, layoutBox.width / 3, layoutBox.height / 3);
        const cx = layoutBox.x + layoutBox.width / 2, cy = layoutBox.y + layoutBox.height / 2;
        commands.push({ type: 'setFillStyle', params: ['rgba(0,0,0,0.6)'] });
        commands.push({ type: 'fillRect', params: [cx - s / 2, cy - s / 2, s, s] });
        commands.push({ type: 'setFillStyle', params: ['#fff'] });
        commands.push({ type: 'setFont', params: [`${Math.round(s * 0.6)}px sans-serif`] });
        commands.push({ type: 'setTextAlign', params: ['center'] });
        commands.push({ type: 'fillText', params: ['▶\uFE0E', cx, cy + s * 0.2] }); // FE0E: the text glyph, not a phone's emoji
        commands.push({ type: 'setTextAlign', params: ['left'] });
      }

      // ── Form control content: value/placeholder, tick, chosen option ──
      commands.push(...paintControlContent(node, layoutBox, style));

      // ── Text runs (actual text content from inline formatting context) ───
      const textRuns = nth === boxes.length - 1 ? whole!.textRuns : undefined; // over the background of every piece
      if (textRuns && textRuns.length > 0) {
        const textShadowVal = style.get('text-shadow');
        const textShadows = textShadowVal ? parseTextShadow(textShadowVal) : [];
        const ellipsisAt = ellipsisEdge(whole!, style);
        const ellipsized = ellipsisAt !== null ? ellipsizeRuns(textRuns, ellipsisAt) : null;
        for (let ri = 0; ri < textRuns.length; ri++) {
          let run = textRuns[ri]!;
          // text-overflow: ellipsis (see ellipsizeRuns): a replaced run, or one dropped past the cut.
          if (ellipsized) {
            const r = ellipsized.get(ri);
            if (r === null) continue;
            if (r) run = r;
          }
          const weight = run.fontWeight ?? 'normal';
          if (textShadows.length > 0) {
            for (const ts of textShadows) {
              commands.push({ type: 'applyTextShadow', params: [ts, run.text, run.x, run.y, run.color, `${weight} ${run.fontSize}px ${run.fontFamily}`] });
            }
          }
          commands.push({ type: 'setFillStyle', params: [run.color] });
          commands.push({ type: 'setFont', params: [`${weight} ${run.fontSize}px ${run.fontFamily}`] });
          if (run.letterSpacing) {
            // letter-spacing: each character at its own position (it was ignored). A glyph sits where the
            // measured text before it ends, as layout sized the run from one whole-string measure: summing
            // single-character widths ran past it on a real canvas (kerning, hinting) and ate the word space
            // ("Ad BlockerTest" on the realme tablet).
            // ponytail: measures each prefix, O(n^2) in the run's length; runs are a word and its space.
            const m = getTextMeasurer();
            let before = '';
            let count = 0;
            for (const ch of run.text) {
              const w = m.measure(ch, run.fontSize, run.fontFamily, weight).width;
              const cx = run.x + (before ? m.measure(before, run.fontSize, run.fontFamily, weight).width : 0) + count * run.letterSpacing;
              if (ch.trim()) commands.push({ type: 'fillText', params: [ch, cx, run.y, w] });
              before += ch;
              count++;
            }
          } else {
            commands.push({
              type: 'fillText',
              params: run.width !== undefined ? [run.text, run.x, run.y, run.width] : [run.text, run.x, run.y],
            });
          }
          // text-decoration: was never painted (links had no underline). A whitespace run is
          // decorated only between two decorated runs on its line (the spaces inside one link):
          // skipping every space broke a link's underline into one piece per word.
          const prev = textRuns[ri - 1], next = textRuns[ri + 1];
          const decorates = !!run.text.trim() ||
            (!!prev?.decoration && !!next?.decoration && prev.y === run.y && next.y === run.y);
          if (run.decoration && run.width && decorates) {
            const thickness = Math.max(1, Math.round(run.fontSize / 16));
            commands.push({ type: 'setFillStyle', params: [run.decoration.color] });
            if (run.decoration.underline) commands.push({ type: 'fillRect', params: [run.x, run.y + Math.round(run.fontSize * 0.12), run.width, thickness] });
            if (run.decoration.lineThrough) commands.push({ type: 'fillRect', params: [run.x, run.y - Math.round(run.fontSize * 0.3), run.width, thickness] });
          }
        }
      }
      commands.push({ type: 'restore', params: [] });

      // ── List marker (outside the item's own clip: it sits left of the content box) ──
      if (style.get('display') === 'list-item' && style.get('list-style-position') !== 'inside') commands.push(...listMarkerCommands(node, layoutBox, style));

      // ── Inset box shadows (after content) ─────────────────────────────
      for (const shadow of boxShadows) {
        if (!shadow.inset) continue;
        if (hasRadius) commands.push({ type: 'setBorderRadius', params: [borderInfo.radius, layoutBox.x, layoutBox.y, layoutBox.width, layoutBox.height] });
        commands.push({ type: 'applyBoxShadow', params: [shadow, bx, by, bw, bh] });
        if (hasRadius) commands.push({ type: 'setBorderRadius', params: [null, 0, 0, 0, 0] });
      }

      // ── Filter effects ──────────────────────────────────────────────
      const filterVal = style.get('filter');
      if (filterVal && filterVal !== 'none') {
        const filters = parseFilter(filterVal);
        if (filters.length > 0) {
          commands.push({ type: 'applyFilterList', params: [filters, layoutBox.x, layoutBox.y, layoutBox.width, layoutBox.height] });
        }
      }

      // ── Clip-path ──────────────────────────────────────────────────
      const clipPathVal = style.get('clip-path');
      if (clipPathVal && clipPathVal !== 'none') {
        const clipInfo = parseClipPath(clipPathVal);
        if (clipInfo.shape.type !== 'none') {
          commands.push({ type: 'applyClipShape', params: [clipInfo.shape, layoutBox.x, layoutBox.y, layoutBox.width, layoutBox.height] });
        }
      }

      // ── Mask-image ────────────────────────────────────────────────
      const maskImage = style.get('mask-image');
      if (maskImage && maskImage !== 'none') {
        const maskInfo = parseMask(maskImage);
        if (maskInfo.length > 0 && maskInfo[0].image !== 'none') {
          commands.push({ type: 'applyMask', params: [maskInfo, layoutBox.x, layoutBox.y, layoutBox.width, layoutBox.height] });
        }
      }

      // ── Blend mode ─────────────────────────────────────────────────
      const blendModeVal = style.get('mix-blend-mode');
      if (blendModeVal) {
        commands.push({ type: 'setBlendMode', params: [blendModeVal] });
      }

      // ── Debug outer border (border box outline) ─────────────────────────
      if (this.config.showDebugBorders) {
        commands.push({ type: 'setStrokeStyle', params: ['rgba(0,0,255,0.3)'] });
        commands.push({ type: 'setLineWidth', params: [1] });
        commands.push({
          type: 'strokeRect',
          params: [
            layoutBox.x,
            layoutBox.y,
            layoutBox.width,
            layoutBox.height,
          ],
        });
      }
    }

    // Scope this element's state (border radius, blend mode, clips) to itself: rasterizer state
    // used to carry over, so after one 1px `overflow:hidden` box every later draw was clipped away
    // (Wikipedia painted nothing below its header), and a rounded box rounded what followed it.
    if (commands.length > 0) {
      const head: PaintCommand[] = [{ type: 'save', params: [] }];
      if (outerClip) head.push({ type: 'clip', params: [outerClip.x, outerClip.y, outerClip.w, outerClip.h, outerClip.r] });
      commands = [...head, ...commands, { type: 'restore', params: [] }];
    }

    this.elementCommands.set(node, commands);
    if (whole) this.recordedGeometry.set(node, { x: whole.x, y: whole.y, w: whole.width, h: whole.height, runs: whole.textRuns, pieces: whole.pieces });
    return commands;
  }

  /**
   * Paint a single element into the flat layer list (for backward compat).
   */
  private paintElement(node: DomElement): void {
    const style = node.computedStyle ?? new Map();
    const position = style.get('position') ?? 'static';
    const isPos = position === 'relative' || position === 'absolute'
      || position === 'fixed' || position === 'sticky';
    const zIndex = getZIndex(node);

    let layerZIndex: number;
    if (isPos) {
      layerZIndex = zIndex >= 0 ? 1000 + zIndex : zIndex;
    } else {
      layerZIndex = 0;
    }

    const commands = this.getElementPaintCommands(node);

    const animatedOpacity = this._opacityResolver?.(node);

    // Get animated transform for this element
    let translate: { x: number; y: number } | null = null;
    const animatedTransform = this._transformResolver?.(node);
    if (animatedTransform && animatedTransform !== 'none') {
      const parsed = parseTransform(animatedTransform);
      if (parsed && isPureTranslation4x4(parsed.matrix)) {
        translate = { x: parsed.matrix.m41, y: parsed.matrix.m42 };
      }
    }

    const layer: PaintLayer = {
      id: nextLayerId(),
      zIndex: layerZIndex,
      opacity: animatedOpacity ?? cssOpacity(style.get('opacity')),
      commands,
      bounds: (node as { layoutBox: LayoutBox | null }).layoutBox ?? null,
      translate,
    };

    this.layers.push(layer);
    this.emit({ kind: 'layerPainted', layerId: layer.id, commandCount: commands.length });
  }

  dispose(): void {
    this.outdated();
    this.elementCommands.clear();
    this.document = null;
    this.stackingTree = null;
    this.eventListeners.clear();
    this.layerTree?.dispose();
    this.layerTree = null;
    this.layerCompositor?.dispose();
    this.layerCompositor = null;
    this.replaceRasterizer();
  }

  // ── COMPOSITOR INTEGRATION ───────────────────────────────────────

  /**
   * Set a LayerCompositor for compositing-layer-based rendering.
   * When set, paint() will also build a LayerTree.
   */
  setLayerCompositor(compositor: LayerCompositor): void {
    this.layerCompositor = compositor;
  }

  /**
   * Set an overlay opacity resolver (e.g. CSS animation values). The resolver
   * returns the current animated opacity for an element or null to fall back
   * to the computed style.
   */
  setOpacityResolver(resolver: ((el: DomElement) => number | null) | null): void {
    this._opacityResolver = resolver;
  }

  setTransformResolver(resolver: ((el: DomElement) => string | null) | null): void {
    this._transformResolver = resolver;
  }

  private stackingBuildOptions() {
    const opts: { opacityResolver?: (el: DomElement) => number | null; transformResolver?: (el: DomElement) => string | null } = {};
    if (this._opacityResolver) opts.opacityResolver = this._opacityResolver;
    if (this._transformResolver) opts.transformResolver = this._transformResolver;
    return Object.keys(opts).length ? opts : undefined;
  }

  /**
   * Get the current LayerCompositor, if any.
   */
  getLayerCompositor(): LayerCompositor | null {
    return this.layerCompositor;
  }

  /**
   * Get the current LayerTree (built during paint()).
   */
  getLayerTree(): LayerTree | null {
    return this.layerTree;
  }

  /**
   * Get or set the layer promoter for controlling which elements become layers.
   */
  getLayerPromoter(): LayerPromoter {
    return this.layerPromoter;
  }

  setLayerPromoter(promoter: LayerPromoter): void {
    this.layerPromoter = promoter;
  }

  /**
   * Composite using the LayerCompositor for per-layer textures.
   * Returns an ImageData with composited layers.
   *
   * Falls back to flat compositeFrame() if no compositor is set.
   */
  compositeFrameWithLayers(): ImageData {
    if (!this.layerCompositor || !this.layerTree) {
      // Fallback: use flat compositing
      const commands = this.compositeFrame();
      return this.software().rasterize(commands);
    }
    return this.layerCompositor.composite(this.layerTree);
  }

  /**
   * Incremental composite using layers — only dirty layers are re-rasterized.
   */
  compositeFrameIncrementalLayers(): ImageData {
    if (!this.layerCompositor || !this.layerTree) {
      const commands = this.compositeFrame();
      return this.software().rasterize(commands);
    }
    return this.layerCompositor.compositeIncremental(this.layerTree);
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────

/**
 * How far down the page reaches: the html and body boxes and whatever sticks out of them (the scrollable overflow, CSS
 * Overflow 3 §2.2). `html, body { height: 100% }` with `overflow-y: scroll` on body holds both at one viewport, so by
 * their boxes alone no Wikipedia article could be scrolled on a phone.
 */
function measureDocumentHeight(document: DomDocument): number {
  const roots = [document.htmlElement, document.bodyElement];
  let bottom = 0;
  for (const el of roots) {
    const box = el?.layoutBox;
    if (box) bottom = Math.max(bottom, box.y + box.height);
  }
  // Their overflow is the viewport's: `hidden` (the page behind an open dialog) puts what sticks out beyond reach.
  if (roots.some((el) => /^(hidden|clip)$/.test(el?.computedStyle?.get('overflow-y') ?? el?.computedStyle?.get('overflow') ?? ''))) return bottom;

  // `limit`: how far down the overflow of the boxes around it lets an element show. Handed down, as looking it up for each
  // one was 40% of a frame with 20,000 elements in an inner scroller.
  const visit = (el: DomElement, limit: number): void => {
    const style = el.computedStyle;
    const display = style?.get('display') ?? '';
    const position = style?.get('position');
    // A display:none subtree keeps the boxes of its last layout; a box fixed to the viewport does not scroll.
    if (display === 'none' || (position === 'fixed' && !findContainingBlock(el, 'fixed'))) return;
    if (position === 'absolute' || position === 'fixed') { // only the boxes that contain it clip it
      const clip = clipFromAncestors(el);
      limit = clip ? clip.y + clip.h : Infinity;
    }
    const own = overflowClipRect(el);
    const box = el.layoutBox;
    if (box && box.width > 0 && box.height > 0) {
      let end = box.y + box.height;
      const text = box.textRuns?.[box.textRuns.length - 1];
      if (text && text.y > end && !own) end = text.y + 0.212 * text.fontSize; // bare text in a pinned body
      end = Math.min(end, limit);
      // What lies left of the page can't be scrolled to (a closed slide-in menu). Table rows are not laid out, their cells
      // are: a row's box dates from when it was a block (a responsive table before the phone was turned).
      if (end > bottom && box.x + box.width > 0 && !/^table-(row|column|header|footer)/.test(display)
        && !/^(hidden|collapse)$/.test(style?.get('visibility') ?? '')) bottom = end;
    }
    if (own) limit = Math.min(limit, own.y + own.h);
    for (const child of boxChildren(el)) if (child.nodeType === 'element') visit(child as DomElement, limit);
  };
  const root = document.htmlElement ?? document.bodyElement;
  if (root) visit(root, Infinity);
  return bottom;
}

function getZIndex(element: DomElement): number {
  const style = element.computedStyle ?? new Map();
  const zRaw = style.get('z-index');
  if (!zRaw || zRaw === 'auto') return 0;
  const z = parseInt(zRaw, 10);
  return isNaN(z) ? 0 : z;
}

/** One length or percentage of `of`; null for auto. */
function sizeComponent(v: string | undefined, of: number): number | null {
  if (!v || v === 'auto') return null;
  if (v.endsWith('%')) return parseFloat(v) / 100 * of;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Draw commands for a CSS image layer in the box x,y,w,h: `size` (cover, contain, lengths,
 * percentages, auto), `position` (keywords, lengths, percentages) and `repeat` (CSS Backgrounds
 * 3 §3.4–3.9). Tiles are clipped to the box.
 */
function cssImageCommands(image: ImageData, natural: CssImage, size: string | undefined, position: string | undefined,
  repeat: string, x: number, y: number, w: number, h: number): PaintCommand[] {
  if (w <= 0 || h <= 0) return [];
  const nw = natural.width || image.width, nh = natural.height || image.height;
  let dw = nw, dh = nh;
  const sz = (size ?? 'auto').trim().split(/\s+/);
  if (sz[0] === 'cover' || sz[0] === 'contain') {
    const k = sz[0] === 'cover' ? Math.max(w / nw, h / nh) : Math.min(w / nw, h / nh);
    dw = nw * k; dh = nh * k;
  } else {
    const sw = sizeComponent(sz[0], w), sh = sizeComponent(sz[1] ?? 'auto', h);
    if (sw !== null && sh !== null) { dw = sw; dh = sh; }
    else if (sw !== null) { dw = sw; dh = nh * sw / nw; }
    else if (sh !== null) { dh = sh; dw = nw * sh / nh; }
  }
  if (dw <= 0 || dh <= 0) return [];
  // Position: one or two values; a lone keyword centres the other axis.
  const KW: Record<string, string> = { left: '0%', right: '100%', top: '0%', bottom: '100%', center: '50%' };
  let toks = (position ?? '0% 0%').trim().split(/\s+/);
  if (toks.length === 1) toks = toks[0] === 'top' || toks[0] === 'bottom' ? ['center', toks[0]] : [toks[0]!, 'center'];
  if (toks[0] === 'top' || toks[0] === 'bottom' || toks[1] === 'left' || toks[1] === 'right') toks = [toks[1]!, toks[0]!];
  const off = (t: string | undefined, free: number): number => {
    const v = KW[t ?? 'center'] ?? t ?? '50%';
    return v.endsWith('%') ? free * parseFloat(v) / 100 : parseFloat(v) || 0;
  };
  const px = x + off(toks[0], w - dw), py = y + off(toks[1], h - dh);
  const r = repeat.trim();
  const rx = r === 'repeat' || r === 'repeat-x' || r.startsWith('repeat ') || r === 'space' || r === 'round';
  const ry = r === 'repeat' || r === 'repeat-y' || r.endsWith(' repeat') || r === 'space' || r === 'round';
  const x0 = rx ? px - Math.ceil((px - x) / dw) * dw : px, y0 = ry ? py - Math.ceil((py - y) / dh) * dh : py;
  const cmds: PaintCommand[] = [{ type: 'save', params: [] }, { type: 'clip', params: [x, y, w, h] }];
  let n = 0;
  for (let ty = y0; ty < y + h && n < 2000; ty += dh) {
    for (let tx = x0; tx < x + w && n < 2000; tx += dw) {
      cmds.push({ type: 'drawImage', params: [image, tx, ty, dw, dh] });
      n++;
      if (!rx) break;
    }
    if (!ry) break;
  }
  cmds.push({ type: 'restore', params: [] });
  return cmds;
}

/** Convert RGBA object to CSS rgba() string */
function colorToString(c: { r: number; g: number; b: number; a: number }): string {
  return `rgba(${c.r | 0},${c.g | 0},${c.b | 0},${c.a})`;
}

export { PaintEngine, DEFAULT_PAINT_CONFIG };
export type { IPaintEngine, PaintLayer, PaintCommand, PaintCommandType, PaintConfig, PaintEventUnion, PaintEventType, PageScroll };
