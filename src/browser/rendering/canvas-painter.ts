/**
 * @file canvas-painter.ts
 * Draws a page's paint commands on a real 2D canvas: with every pixel the screen has, and only the part on screen.
 *
 * The software rasterizer fills in the pixels of the whole page in JavaScript, one per CSS px. That made all text soft on
 * a dense screen, and each change to a long page took more than a second on a tablet. Here the browser's own canvas draws,
 * on the graphics chip where there is one. `toDrawList` works out the colour, font, clip and so on of every command, once
 * per change; `drawList` draws the entries on screen, so a scroll step costs what is visible and no more.
 *
 * Left out, as in the software rasterizer: masks, blend modes, drop-shadow() and the moves of a running animation.
 */
import type { PaintCommand } from './paint-engine';
import type { BorderRadius } from './borders-enhanced';
import type { ClipShape } from './clip-mask';
import type { FilterList } from './css-filters';
import type { BoxShadow, TextShadow } from './shadows';
import { gradientGeometry, type ColorStop, type GradientInfo } from './css-gradients';
import { parseColor, type RGBA } from './rasterizer';

type Ctx = CanvasRenderingContext2D;
interface Box { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
/** `density` device pixels per CSS px; the page is scrolled by `top` device pixels. */
interface View { readonly density: number; readonly top: number }

/** Clips nest: what is in one is clipped by the ones around it too. `top` and `bottom`: the rows that leaves. */
interface Clip {
  readonly box: Box;
  readonly radius: BorderRadius | null;
  /** A clip-path instead of the box. It is recorded after the element it clips, so it is filled in later. */
  shape?: ClipShape;
  readonly parent: Clip | null;
  readonly top: number;
  readonly bottom: number;
}

export interface DrawItem {
  /** The rows of the page it can touch, in CSS px. Off screen, it is not drawn. */
  top: number;
  bottom: number;
  readonly clip: Clip | null;
  readonly alpha: number;
  filters: FilterList | null;
  draw: (ctx: Ctx, v: View) => void;
}

interface State {
  /** Null for a colour that would not show. */
  fill: string | null;
  font: string;
  fontSize: number;
  align: CanvasTextAlign;
  alpha: number;
  round: { readonly box: Box; readonly radius: BorderRadius } | null;
  clip: Clip | null;
}

/** The commands with their state worked out, in painting order. */
export function toDrawList(commands: readonly PaintCommand[]): DrawItem[] {
  const list: DrawItem[] = [];
  const saved: { state: State; from: number }[] = [];
  let s: State = { fill: 'rgba(0,0,0,1)', font: '16px sans-serif', fontSize: 16, align: 'start', alpha: 1, round: null, clip: null };

  /** `reach`: how far beyond the rows `y` to `y + h` it can go. */
  const add = (y: number, h: number, draw: DrawItem['draw'], reach = 0): void => {
    const top = Math.max(y - reach, s.clip?.top ?? -Infinity), bottom = Math.min(y + h + reach, s.clip?.bottom ?? Infinity);
    if (bottom > top && s.alpha > 0) list.push({ top, bottom, clip: s.clip, alpha: s.alpha, filters: null, draw });
  };

  for (const { type, params } of commands) {
    switch (type) {
      case 'save':
        saved.push({ state: s, from: list.length });
        s = { ...s };
        break;
      case 'restore':
        s = saved.pop()?.state ?? s;
        break;
      case 'setFillStyle':
        s.fill = canvasColor(params[0] as string);
        break;
      case 'setFont':
        s.font = params[0] as string;
        s.fontSize = fontSizeOf(s.font);
        break;
      case 'setTextAlign':
        s.align = params[0] as CanvasTextAlign;
        break;
      case 'setGlobalAlpha': // an opacity group in another one: both count
        s.alpha *= Math.min(1, Math.max(0, params[0] as number));
        break;
      case 'setBorderRadius': {
        const [radius, x, y, w, h] = params as [BorderRadius | null, number, number, number, number];
        s.round = radius && { radius, box: { x, y, w, h } };
        break;
      }
      case 'clip': {
        const [x, y, w, h, radius] = params as [number, number, number, number, BorderRadius | undefined];
        if (![x, y, w, h].every(Number.isFinite)) break;
        s.clip = {
          box: { x, y, w, h }, radius: radius ?? null, parent: s.clip,
          top: Math.max(y, s.clip?.top ?? -Infinity), bottom: Math.min(y + h, s.clip?.bottom ?? Infinity),
        };
        break;
      }
      case 'beginClipShape': {
        const [x, y, w, h] = params as [number, number, number, number];
        s.clip = { box: { x, y, w, h }, radius: null, shape: { type: 'none' }, parent: s.clip, top: s.clip?.top ?? -Infinity, bottom: s.clip?.bottom ?? Infinity };
        break;
      }
      case 'applyClipShape':
        if (s.clip?.shape) s.clip.shape = params[0] as ClipShape;
        break;
      case 'applyFilterList': { // of the element recorded since the last `save`
        const filters = params[0] as FilterList;
        const blur = filters.reduce((r, f) => (f.name === 'blur' ? r + 3 * f.radius : r), 0);
        for (const item of list.slice(saved[saved.length - 1]?.from ?? 0)) {
          item.filters = filters;
          item.top -= blur;
          item.bottom += blur;
        }
        break;
      }
      case 'fillRect': {
        const [x, y, w, h, frame, side] = params as [number, number, number, number, number[] | undefined, number];
        const { fill, round } = s;
        if (!fill || !(w > 0 && h > 0)) break;
        add(y, h, (ctx, v) => within(ctx, round, v, () => {
          const b = frame ? borderSide(frame, side, v) : snap({ x, y, w, h }, v);
          ctx.fillStyle = fill;
          ctx.fillRect(b.x, b.y, b.w, b.h);
        }));
        break;
      }
      case 'setFillGradient': {
        const [grad, x, y, w, h] = params as [GradientInfo | null, number, number, number, number];
        const { round } = s;
        if (grad && w > 0 && h > 0) add(y, h, (ctx, v) => within(ctx, round, v, () => fillGradient(ctx, grad, { x, y, w, h }, v)));
        break;
      }
      case 'fillRoundedRing': {
        const [radius, x, y, w, h, top, right, bottom, left, only] = params as [BorderRadius, number, number, number, number, number, number, number, number, boolean[] | undefined];
        const { fill } = s;
        if (fill) add(y, h, (ctx, v) => { ctx.fillStyle = fill; fillRing(ctx, { x, y, w, h }, radius, [top, right, bottom, left], v, only); });
        break;
      }
      case 'applyBoxShadow': {
        const [shadow, x, y, w, h] = params as [BoxShadow, number, number, number, number];
        const radius = s.round?.radius ?? null;
        if (shadow.color.a <= 0 || !(w > 0 && h > 0)) break;
        add(y, h, (ctx, v) => drawBoxShadow(ctx, shadow, { x, y, w, h }, radius, v),
          shadow.inset ? 0 : Math.abs(shadow.offsetY) + Math.max(0, shadow.spread) + 2 * shadow.blur);
        break;
      }
      case 'fillText': {
        const [text, x, y, width] = params as [string, number, number, number | undefined];
        const { fill, font, align, fontSize } = s;
        if (!fill || !text.trim()) break;
        add(y - 2 * fontSize, 3 * fontSize, (ctx, v) => {
          ctx.fillStyle = fill;
          drawText(ctx, font, align, text, x, y, width, v);
        });
        break;
      }
      case 'applyTextShadow': {
        const [shadow, text, x, y, , font] = params as [TextShadow, string, number, number, string, string];
        const size = fontSizeOf(font);
        if (shadow.color.a <= 0 || !text.trim()) break;
        add(y - 2 * size, 3 * size, (ctx, v) => scoped(ctx, () => {
          const away = Math.max(0, (x + 2 * size * text.length) * v.density);
          onlyShadow(ctx, shadow, away, v);
          drawText(ctx, font, 'start', text, x, y, undefined, v, -away);
        }), Math.abs(shadow.offsetY) + 2 * shadow.blur);
        break;
      }
      case 'drawImage': {
        const [img, x, y, w, h] = params as [Pixels | null, number, number, number, number];
        const { round } = s;
        if (!img?.data || !(w > 0 && h > 0 && img.width > 0 && img.height > 0)) break;
        add(y, h, (ctx, v) => within(ctx, round, v, () => {
          const b = snap({ x, y, w, h }, v);
          ctx.drawImage(pictureOf(img, b.w, b.h), b.x, b.y, b.w, b.h);
        }));
        break;
      }
    }
  }
  return list;
}

/** Draws what `ctx`'s canvas shows of the page scrolled to `scrollY` (CSS px), at `density` device pixels per CSS px. */
export function drawList(ctx: Ctx, list: readonly DrawItem[], density: number, scrollY: number): void {
  // Scrolled by whole device pixels: everything keeps the pixels it was placed on, and text doesn't shimmer.
  const v: View = { density, top: Math.round(scrollY * density) };
  const from = v.top / density, to = from + ctx.canvas.height / density;
  let clip: Clip | null = null;
  ctx.imageSmoothingQuality = 'high';
  ctx.save();
  for (const item of list) {
    if (item.bottom <= from || item.top >= to) continue;
    if (item.clip !== clip) {
      ctx.restore();
      ctx.save();
      clip = item.clip;
      applyClip(ctx, clip, v);
    }
    ctx.globalAlpha = item.alpha;
    if (item.filters) ctx.filter = filterCss(item.filters, density);
    try {
      item.draw(ctx, v);
    } catch (err) {
      console.warn('[painter] left out of the page:', err);
      item.draw = () => {}; // or it would say so at every scroll step
    }
    if (item.filters) ctx.filter = 'none';
  }
  ctx.restore();
  dropOldPictures();
}

// ── Places and shapes ───────────────────────────────────────────────────

/** In whole device pixels. Each edge is rounded for itself, so boxes that touch on the page touch on the screen. */
function snap(b: Box, { density, top }: View): Box {
  const x = Math.round(b.x * density), y = Math.round(b.y * density);
  const w = Math.round((b.x + b.w) * density) - x, h = Math.round((b.y + b.h) * density) - y;
  return { x, y: y - top, w: b.w > 0 ? Math.max(1, w) : 0, h: b.h > 0 ? Math.max(1, h) : 0 };
}

/** Adds a box to the path. Corners too large for it are shrunk together by the canvas, by the same rule as in CSS. */
function addBox(ctx: Ctx, b: Box, r: BorderRadius | null, density: number): void {
  if (r) ctx.roundRect(b.x, b.y, b.w, b.h, [r.topLeft, r.topRight, r.bottomRight, r.bottomLeft].map((c) => ({ x: c.w * density, y: c.h * density })));
  else ctx.rect(b.x, b.y, b.w, b.h);
}

/** The corners of a box whose sides moved out by these many CSS px (in, when negative). A square corner stays square. */
function growRadius(r: BorderRadius, top: number, right: number, bottom: number, left: number): BorderRadius {
  const grow = (c: { w: number; h: number }, dw: number, dh: number) => (c.w > 0 && c.h > 0 ? { w: Math.max(0, c.w + dw), h: Math.max(0, c.h + dh) } : c);
  return {
    topLeft: grow(r.topLeft, left, top), topRight: grow(r.topRight, right, top),
    bottomRight: grow(r.bottomRight, right, bottom), bottomLeft: grow(r.bottomLeft, left, bottom),
  };
}

/** Runs `draw` and puts the canvas back as it was, whatever happens in it. */
function scoped(ctx: Ctx, draw: () => void): void {
  ctx.save();
  try { draw(); } finally { ctx.restore(); }
}

function within(ctx: Ctx, round: State['round'], v: View, draw: () => void): void {
  if (!round) { draw(); return; }
  scoped(ctx, () => {
    ctx.beginPath();
    addBox(ctx, snap(round.box, v), round.radius, v.density);
    ctx.clip();
    draw();
  });
}

function applyClip(ctx: Ctx, clip: Clip | null, v: View): void {
  if (!clip) return;
  applyClip(ctx, clip.parent, v);
  if (clip.shape?.type === 'none') return;
  ctx.beginPath();
  if (clip.shape) addShape(ctx, clip.shape, clip.box, v);
  else addBox(ctx, snap(clip.box, v), clip.radius, v.density);
  ctx.clip();
}

/** The outline of a clip-path; the shapes and their units are the ones `isInsideClip` tests. */
function addShape(ctx: Ctx, shape: ClipShape, box: Box, v: View): void {
  const k = v.density, x = box.x * k, y = box.y * k - v.top, w = box.w * k, h = box.h * k;
  switch (shape.type) {
    case 'inset':
      ctx.rect(x + shape.left * k, y + shape.top * k, Math.max(0, w - (shape.left + shape.right) * k), Math.max(0, h - (shape.top + shape.bottom) * k));
      break;
    case 'polygon':
      for (const [px, py] of shape.points) ctx.lineTo(x + px * k, y + py * k);
      break;
    case 'circle':
    case 'ellipse': {
      const cx = shape.cxPx ? shape.cx * k : shape.cx * w, cy = shape.cyPx ? shape.cy * k : shape.cy * h;
      let rx: number, ry: number;
      if (shape.type === 'circle') rx = ry = shape.rPct ? (shape.r / 100) * Math.sqrt((w * w + h * h) / 2) : shape.r * k;
      else { rx = shape.rxPct ? (shape.rx / 100) * w : shape.rx * k; ry = shape.ryPct ? (shape.ry / 100) * h : shape.ry * k; }
      ctx.ellipse(x + cx, y + cy, Math.max(0, rx), Math.max(0, ry), 0, 0, 2 * Math.PI);
      break;
    }
  }
}

// ── Kinds of drawing ────────────────────────────────────────────────────

const rgba = (c: RGBA): string => `rgba(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)},${c.a})`;
const colors = new Map<string, string | null>();

/** A page's colour as the canvas takes it, or null when it is transparent. Read with the engine's own parser: a canvas ignores a colour it can't read. */
function canvasColor(color: string): string | null {
  let c = colors.get(color);
  if (c === undefined) {
    const parsed = parseColor(color);
    c = parsed.a > 0 ? rgba(parsed) : null;
    if (colors.size > 5000) colors.clear(); // an animated colour has no end of values
    colors.set(color, c);
  }
  return c;
}

const fontSizeOf = (font: string): number => parseFloat(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? '16');

/**
 * The font keeps the size layout measured it at and the canvas enlarges it: asked for at the larger size, it could space
 * its letters differently and run into the next word. The baseline is on a whole device pixel, as in Chrome.
 */
function drawText(ctx: Ctx, font: string, align: CanvasTextAlign, text: string, x: number, y: number, width: number | undefined, v: View, shift = 0): void {
  const k = v.density;
  ctx.font = font;
  ctx.textAlign = align;
  ctx.setTransform(k, 0, 0, k, x * k + shift, Math.round(y * k) - v.top);
  if (width !== undefined && width > 0) ctx.fillText(text, 0, 0, width);
  else ctx.fillText(text, 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/** How many device pixels a border is thick: whole ones, at least one, and as many wherever the box is. */
const thick = (width: number, density: number): number => (width > 0 ? Math.max(1, Math.floor(width * density + 0.01)) : 0);

/** One side of a square border (0 top, 1 bottom, 2 left, 3 right). `frame`: the box, then how thick each side is. */
function borderSide(frame: readonly number[], side: number, v: View): Box {
  const b = snap({ x: frame[0]!, y: frame[1]!, w: frame[2]!, h: frame[3]! }, v);
  const [top, bottom, left, right] = frame.slice(4).map((w) => thick(w, v.density)) as [number, number, number, number];
  if (side < 2) return { ...b, y: side === 0 ? b.y : b.y + b.h - bottom, h: side === 0 ? top : bottom };
  return { x: side === 2 ? b.x : b.x + b.w - right, y: b.y + top, w: side === 2 ? left : right, h: b.h - top - bottom };
}

/** A border as a ring: the box without the box inside its sides (top, right, bottom, left). Or `only` some of them. */
function fillRing(ctx: Ctx, box: Box, radius: BorderRadius | null, sides: readonly number[], v: View, only?: readonly boolean[]): void {
  const outer = snap(box, v);
  const [top, right, bottom, left] = sides.map((w) => thick(w, v.density)) as [number, number, number, number];
  if (only) {
    // Sides end at the diagonals through the corners of the inner and the outer box, which meet `k` times as far in.
    const k = Math.min(outer.w / (left + right), outer.h / (top + bottom));
    const x = [outer.x, outer.x + left * k, outer.x + outer.w - right * k, outer.x + outer.w] as const;
    const y = [outer.y, outer.y + top * k, outer.y + outer.h - bottom * k, outer.y + outer.h] as const;
    const at = [[0, 0, 3, 0, 2, 1, 1, 1], [3, 0, 3, 3, 2, 2, 2, 1], [3, 3, 0, 3, 1, 2, 2, 2], [0, 3, 0, 0, 1, 1, 1, 2]] as const;
    scoped(ctx, () => {
      ctx.beginPath();
      for (const p of at.filter((_, i) => only[i])) {
        ctx.moveTo(x[p[0]], y[p[1]]);
        ctx.lineTo(x[p[2]], y[p[3]]);
        ctx.lineTo(x[p[4]], y[p[5]]);
        ctx.lineTo(x[p[6]], y[p[7]]);
        ctx.closePath();
      }
      ctx.clip();
      fillRing(ctx, box, radius, sides, v);
    });
    return;
  }
  const inner = { x: outer.x + left, y: outer.y + top, w: outer.w - left - right, h: outer.h - top - bottom };
  ctx.beginPath();
  addBox(ctx, outer, radius, v.density);
  if (inner.w > 0 && inner.h > 0) addBox(ctx, inner, radius && growRadius(radius, -sides[0]!, -sides[1]!, -sides[2]!, -sides[3]!), v.density);
  ctx.fill('evenodd');
}

/** What is drawn `away` device pixels to the left from here on throws its shadow where it would have been. Far enough, and only the shadow shows. */
function onlyShadow(ctx: Ctx, shadow: BoxShadow | TextShadow, away: number, v: View): void {
  ctx.fillStyle = '#000';
  ctx.shadowColor = rgba(shadow.color);
  ctx.shadowBlur = Math.max(0, shadow.blur) * v.density;
  ctx.shadowOffsetX = away + shadow.offsetX * v.density;
  ctx.shadowOffsetY = shadow.offsetY * v.density;
}

/** An outer shadow never shows under its box; an inner one is thrown into the box by everything around a hole in it. */
function drawBoxShadow(ctx: Ctx, shadow: BoxShadow, box: Box, radius: BorderRadius | null, v: View): void {
  const grow = shadow.inset ? -shadow.spread : shadow.spread;
  const edge = snap(box, v);
  const shape = snap({ x: box.x - grow, y: box.y - grow, w: box.w + 2 * grow, h: box.h + 2 * grow }, v);
  const far = 2 * v.density * (Math.abs(shadow.blur) + Math.abs(shadow.spread) + Math.abs(shadow.offsetX) + Math.abs(shadow.offsetY)) + 10;
  const away = Math.max(0, shape.x + shape.w + far);
  const around = (b: Box, dx: number) => ctx.rect(b.x + dx - far, b.y - far, b.w + 2 * far, b.h + 2 * far);
  scoped(ctx, () => {
    ctx.beginPath();
    addBox(ctx, edge, radius, v.density);
    if (!shadow.inset) around(edge, 0);
    ctx.clip('evenodd');
    onlyShadow(ctx, shadow, away, v);
    ctx.beginPath();
    if (shape.w > 0 && shape.h > 0) addBox(ctx, { ...shape, x: shape.x - away }, radius && growRadius(radius, grow, grow, grow, grow), v.density);
    if (shadow.inset) around(shape, -away);
    ctx.fill('evenodd');
  });
}

/** The canvas knows CSS's filter functions; its lengths are device pixels. */
function filterCss(filters: FilterList, density: number): string {
  return filters.map((f) => {
    switch (f.name) {
      case 'blur': return `blur(${f.radius * density}px)`;
      case 'hue-rotate': return `hue-rotate(${f.angle}deg)`;
      case 'drop-shadow': return '';
      default: return `${f.name}(${f.amount})`;
    }
  }).join(' ').trim() || 'none';
}

function fillGradient(ctx: Ctx, grad: GradientInfo, box: Box, v: View): void {
  const k = v.density, x = box.x * k, y = box.y * k - v.top, area = snap(box, v);
  const { stops, line, ellipse } = gradientGeometry(grad, box.w, box.h);
  if (line) {
    const { lo, hi, colors: at } = canvasStops(stops, grad.repetitions, 1);
    const dx = (line.x1 - line.x0) * k, dy = (line.y1 - line.y0) * k, x0 = x + line.x0 * k, y0 = y + line.y0 * k;
    const fill = ctx.createLinearGradient(x0 + dx * lo, y0 + dy * lo, x0 + dx * hi, y0 + dy * hi);
    for (const [offset, color] of at) fill.addColorStop(offset, color);
    ctx.fillStyle = fill;
    ctx.fillRect(area.x, area.y, area.w, area.h);
  } else if (ellipse) {
    const { cx, cy, rx, ry } = ellipse;
    const farthest = Math.hypot(Math.max(cx, box.w - cx) / rx, Math.max(cy, box.h - cy) / ry);
    const { hi, colors: at } = canvasStops(stops, grad.repetitions, farthest);
    const fill = ctx.createRadialGradient(0, 0, 0, 0, 0, hi);
    for (const [offset, color] of at) fill.addColorStop(offset, color);
    // Where the ellipse is the unit circle: a canvas has no elliptical gradients.
    scoped(ctx, () => {
      ctx.setTransform(rx * k, 0, 0, ry * k, x + cx * k, y + cy * k);
      ctx.fillStyle = fill;
      ctx.fillRect((area.x - x - cx * k) / (rx * k), (area.y - y - cy * k) / (ry * k), area.w / (rx * k), area.h / (ry * k));
    });
  }
}

/**
 * The stops for a canvas gradient from offset `lo` to `hi`, whose own offsets run from 0 to 1. A repeating gradient has
 * its stops repeated until `reach`.
 */
function canvasStops(css: readonly ColorStop[], repeat: boolean, reach: number): { lo: number; hi: number; colors: [number, string][] } {
  let stops = css;
  const first = css[0]!.offset, period = css[css.length - 1]!.offset - first;
  if (repeat && period > reach / 2000) { // finer stripes than that are thinner than a pixel
    stops = [];
    for (let at = first - Math.ceil(first / period) * period; at < reach; at += period) {
      (stops as ColorStop[]).push(...css.map((st) => ({ color: st.color, offset: at + st.offset - first })));
    }
  }
  const lo = Math.min(0, stops[0]!.offset), hi = Math.max(reach, 1, stops[stops.length - 1]!.offset);
  const out: [number, string][] = [];
  stops.forEach((st, i) => {
    // CSS fades a colour into `transparent` as it is, a canvas mixes in the black that `transparent` stands for: a grey
    // veil. So a transparent stop takes the colours of its neighbours.
    const sides = st.color.a > 0 ? [st] : [stops[i - 1], stops[i + 1]].filter((n): n is ColorStop => !!n);
    for (const n of sides) out.push([Math.min(1, Math.max(0, (st.offset - lo) / (hi - lo))), rgba({ ...n.color, a: st.color.a })]);
  });
  return { lo, hi, colors: out };
}

// ── Pictures ────────────────────────────────────────────────────────────

interface Pixels { readonly data: Uint8ClampedArray; readonly width: number; readonly height: number }
interface Picture { readonly canvas: HTMLCanvasElement; readonly bytes: number; frame: number }

/** Decoded pictures as canvases, which the graphics chip can draw from. Past the limit, the ones drawn longest ago go. */
const PICTURE_BYTES = 64 * 1024 * 1024;
let pictures = new WeakMap<Uint8ClampedArray, Picture>();
const kept = new Set<Picture>();
let keptBytes = 0;
let frame = 0;

/** `img`, to be drawn w×h device pixels large. A larger one is shrunk once and kept that size: that looks better than shrinking it in every frame, and takes less memory. */
function pictureOf(img: Pixels, w: number, h: number): HTMLCanvasElement {
  const keep = (p: Picture): HTMLCanvasElement => { // as the last to go
    p.frame = frame;
    kept.add(p);
    keptBytes += p.bytes;
    return p.canvas;
  };
  const had = pictures.get(img.data);
  if (had && kept.delete(had)) keptBytes -= had.bytes;
  if (had && had.canvas.width >= Math.min(w, img.width) && had.canvas.height >= Math.min(h, img.height)) return keep(had);
  if (had) had.canvas.width = 0; // gives its memory back now, not when it is garbage-collected

  const blank = (width: number, height: number): [HTMLCanvasElement, Ctx] => {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    return [c, c.getContext('2d')!];
  };
  let [canvas, ctx] = blank(img.width, img.height);
  ctx.putImageData(new ImageData(img.data as unknown as ImageDataArray, img.width, img.height), 0, 0);
  if (w < img.width && h < img.height) {
    const full = canvas;
    [canvas, ctx] = blank(w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(full, 0, 0, w, h);
    full.width = 0;
  }
  const made: Picture = { canvas, bytes: canvas.width * canvas.height * 4, frame };
  pictures.set(img.data, made);
  return keep(made);
}

/** For when the graphics chip's memory was taken away: these canvases are empty then. */
export function forgetPictures(): void {
  pictures = new WeakMap();
  kept.clear();
  keptBytes = 0;
}

function dropOldPictures(): void {
  for (const p of kept) {
    if (keptBytes <= PICTURE_BYTES || p.frame >= frame - 1) break; // never one that is on screen (page and fixed boxes are drawn apart)
    kept.delete(p);
    keptBytes -= p.bytes;
    p.canvas.width = 0; // pictureOf() makes it again when it is needed
  }
  frame++;
}
