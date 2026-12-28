/**
 * @file css5/computed-value-resolver.ts
 * Resolves CSS specified values to computed values.
 *
 * After the cascade + inheritance pipeline produces a Map<string, string>
 * of specified values, this module resolves each value to its computed form:
 *
 *   - Named colors → hex (red → #ff0000)
 *   - Font-size keywords → px (small → 13px, large → 18px)
 *   - Font-weight keywords → numeric (bold → 700, lighter → inherited - 100)
 *   - Border-width keywords → px (thin → 1px, thick → 5px)
 *   - Opacity clamping (2 → 1)
 *   - Display/visibility/overflow keyword normalization
 *   - `auto` pass-through for dimensions (resolved later by layout)
 *
 * Values that require layout context (em, rem, %, vw, vh) are left as-is
 * for the layout engine to resolve.
 * calc(), min(), max(), clamp() are evaluated when operands share the same unit.
 */

import { hasMathFunctions, resolveMathFunctions, type MathResolutionContext } from './math-functions.js';
import { getPreferredColorScheme } from '../color-scheme';
import { parseColor } from '../rasterizer';

/**
 * Replaces each color-mix() with its rgba() result. ponytail: mixed in sRGB whatever the
 * interpolation space (oklab/oklch mixes come out slightly different from browsers).
 */
function resolveColorMix(value: string): string {
  let out = value;
  for (let guard = 0; guard < 8; guard++) {
    const at = out.toLowerCase().indexOf('color-mix(');
    if (at < 0) break;
    let depth = 0, end = -1;
    for (let i = at + 'color-mix'.length; i < out.length; i++) {
      if (out[i] === '(') depth++;
      else if (out[i] === ')' && --depth === 0) { end = i; break; }
    }
    if (end < 0) break;
    const args: string[] = [];
    let d = 0, cur = '';
    for (const ch of out.slice(at + 'color-mix('.length, end)) {
      if (ch === '(') d++;
      else if (ch === ')') d--;
      if (ch === ',' && d === 0) { args.push(cur.trim()); cur = ''; } else cur += ch;
    }
    args.push(cur.trim());
    const parts = args.slice(1).map((a) => {
      const m = /^(.*?)\s+(-?[\d.]+)%$/.exec(a) ?? /^(-?[\d.]+)%\s+(.*)$/.exec(a);
      if (!m) return { color: a, pct: null as number | null };
      return /%$/.test(a) ? { color: m[1]!, pct: parseFloat(m[2]!) } : { color: m[2]!, pct: parseFloat(m[1]!) };
    });
    if (parts.length !== 2) break;
    let p1 = parts[0]!.pct, p2 = parts[1]!.pct;
    if (p1 === null && p2 === null) { p1 = 50; p2 = 50; } else if (p1 === null) p1 = 100 - p2!; else if (p2 === null) p2 = 100 - p1;
    const total = p1 + p2! || 100;
    const w1 = p1 / total, w2 = p2! / total;
    const a = parseColor(parts[0]!.color), b = parseColor(parts[1]!.color);
    const mix = (x: number, y: number): number => Math.round(x * w1 + y * w2);
    const alpha = Math.round((a.a * w1 + b.a * w2) * 1000) / 1000 * Math.min(1, total / 100);
    out = `${out.slice(0, at)}rgba(${mix(a.r, b.r)}, ${mix(a.g, b.g)}, ${mix(a.b, b.b)}, ${alpha})${out.slice(end + 1)}`;
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// NAMED COLOR TABLE (CSS Color Level 4 — 148 named colors)
// ─────────────────────────────────────────────────────────────────────────────

const NAMED_COLORS: Record<string, string> = {
  // A
  'aliceblue':            '#f0f8ff',
  'antiquewhite':         '#faebd7',
  'aqua':                 '#00ffff',
  'aquamarine':           '#7fffd4',
  'azure':                '#f0ffff',
  // B
  'beige':                '#f5f5dc',
  'bisque':               '#ffe4c4',
  'black':                '#000000',
  'blanchedalmond':       '#ffebcd',
  'blue':                 '#0000ff',
  'blueviolet':           '#8a2be2',
  'brown':                '#a52a2a',
  'burlywood':            '#deb887',
  // C
  'cadetblue':            '#5f9ea0',
  'chartreuse':           '#7fff00',
  'chocolate':            '#d2691e',
  'coral':                '#ff7f50',
  'cornflowerblue':       '#6495ed',
  'cornsilk':             '#fff8dc',
  'crimson':              '#dc143c',
  'cyan':                 '#00ffff',
  // D
  'darkblue':             '#00008b',
  'darkcyan':             '#008b8b',
  'darkgoldenrod':        '#b8860b',
  'darkgray':             '#a9a9a9',
  'darkgreen':            '#006400',
  'darkgrey':             '#a9a9a9',
  'darkkhaki':            '#bdb76b',
  'darkmagenta':          '#8b008b',
  'darkolivegreen':       '#556b2f',
  'darkorange':           '#ff8c00',
  'darkorchid':           '#9932cc',
  'darkred':              '#8b0000',
  'darksalmon':           '#e9967a',
  'darkseagreen':         '#8fbc8f',
  'darkslateblue':        '#483d8b',
  'darkslategray':        '#2f4f4f',
  'darkslategrey':        '#2f4f4f',
  'darkturquoise':        '#00ced1',
  'darkviolet':           '#9400d3',
  'deeppink':             '#ff1493',
  'deepskyblue':          '#00bfff',
  'dimgray':              '#696969',
  'dimgrey':              '#696969',
  'dodgerblue':           '#1e90ff',
  // F
  'firebrick':            '#b22222',
  'floralwhite':          '#fffaf0',
  'forestgreen':          '#228b22',
  'fuchsia':              '#ff00ff',
  // G
  'gainsboro':            '#dcdcdc',
  'ghostwhite':           '#f8f8ff',
  'gold':                 '#ffd700',
  'goldenrod':            '#daa520',
  'gray':                 '#808080',
  'green':                '#008000',
  'greenyellow':          '#adff2f',
  'grey':                 '#808080',
  // H
  'honeydew':             '#f0fff0',
  'hotpink':              '#ff69b4',
  // I
  'indianred':            '#cd5c5c',
  'indigo':               '#4b0082',
  'ivory':                '#fffff0',
  // K
  'khaki':                '#f0e68c',
  // L
  'lavender':             '#e6e6fa',
  'lavenderblush':        '#fff0f5',
  'lawngreen':            '#7cfc00',
  'lemonchiffon':         '#fffacd',
  'lightblue':            '#add8e6',
  'lightcoral':           '#f08080',
  'lightcyan':            '#e0ffff',
  'lightgoldenrodyellow': '#fafad2',
  'lightgray':            '#d3d3d3',
  'lightgreen':           '#90ee90',
  'lightgrey':            '#d3d3d3',
  'lightpink':            '#ffb6c1',
  'lightsalmon':          '#ffa07a',
  'lightseagreen':        '#20b2aa',
  'lightskyblue':         '#87cefa',
  'lightslategray':       '#778899',
  'lightslategrey':       '#778899',
  'lightsteelblue':       '#b0c4de',
  'lightyellow':          '#ffffe0',
  'lime':                 '#00ff00',
  'limegreen':            '#32cd32',
  'linen':                '#faf0e6',
  // M
  'magenta':              '#ff00ff',
  'maroon':               '#800000',
  'mediumaquamarine':     '#66cdaa',
  'mediumblue':           '#0000cd',
  'mediumorchid':         '#ba55d3',
  'mediumpurple':         '#9370db',
  'mediumseagreen':       '#3cb371',
  'mediumslateblue':      '#7b68ee',
  'mediumspringgreen':    '#00fa9a',
  'mediumturquoise':      '#48d1cc',
  'mediumvioletred':      '#c71585',
  'midnightblue':         '#191970',
  'mintcream':            '#f5fffa',
  'mistyrose':            '#ffe4e1',
  'moccasin':             '#ffe4b5',
  // N
  'navajowhite':          '#ffdead',
  'navy':                 '#000080',
  // O
  'oldlace':              '#fdf5e6',
  'olive':                '#808000',
  'olivedrab':            '#6b8e23',
  'orange':               '#ffa500',
  'orangered':            '#ff4500',
  'orchid':               '#da70d6',
  // P
  'palegoldenrod':        '#eee8aa',
  'palegreen':            '#98fb98',
  'paleturquoise':        '#afeeee',
  'palevioletred':        '#db7093',
  'papayawhip':           '#ffefd5',
  'peachpuff':            '#ffdab9',
  'peru':                 '#cd853f',
  'pink':                 '#ffc0cb',
  'plum':                 '#dda0dd',
  'powderblue':           '#b0e0e6',
  'purple':               '#800080',
  // R
  'rebeccapurple':        '#663399',
  'red':                  '#ff0000',
  'rosybrown':            '#bc8f8f',
  'royalblue':            '#4169e1',
  // S
  'saddlebrown':          '#8b4513',
  'salmon':               '#fa8072',
  'sandybrown':           '#f4a460',
  'seagreen':             '#2e8b57',
  'seashell':             '#fff5ee',
  'sienna':               '#a0522d',
  'silver':               '#c0c0c0',
  'skyblue':              '#87ceeb',
  'slateblue':            '#6a5acd',
  'slategray':            '#708090',
  'slategrey':            '#708090',
  'snow':                 '#fffafa',
  'springgreen':          '#00ff7f',
  'steelblue':            '#4682b4',
  // T
  'tan':                  '#d2b48c',
  'teal':                 '#008080',
  'thistle':              '#d8bfd8',
  'tomato':               '#ff6347',
  'turquoise':            '#40e0d0',
  // V
  'violet':               '#ee82ee',
  // W
  'wheat':                '#f5deb3',
  'white':                '#ffffff',
  'whitesmoke':           '#f5f5f5',
  // Y
  'yellow':               '#ffff00',
  'yellowgreen':          '#9acd32',
  // Special
  'currentcolor':         'currentcolor',
  'transparent':          'transparent',
};

// ─────────────────────────────────────────────────────────────────────────────
// FONT-SIZE KEYWORD TABLE
// ─────────────────────────────────────────────────────────────────────────────

const FONT_SIZE_KEYWORDS: Record<string, number> = {
  'xx-small': 7,
  'x-small':  9,
  'small':    13,
  'medium':   16,
  'large':    18,
  'x-large':  24,
  'xx-large': 32,
};

/**
 * Absolute font-size keywords → pixel value.
 * `smaller` and `larger` are relative and need parent context.
 */
export function resolveFontSizeKeyword(value: string, parentFontSize: number): string | null {
  const px = FONT_SIZE_KEYWORDS[value.toLowerCase()];
  if (px !== undefined) return `${px}px`;

  const v = value.toLowerCase();
  if (v === 'smaller') return `${Math.round(parentFontSize * 0.8)}px`;
  if (v === 'larger') return `${Math.round(parentFontSize * 1.2)}px`;

  // Percentages and em are relative to the parent's font size; the computed value is px.
  // Left as "100%", layout read it as parseFloat → a 100px font (iana.org's giant text).
  const rel = /^(-?\d*\.?\d+)(%|em)$/.exec(v);
  if (rel) {
    const n = parseFloat(rel[1]!);
    const px = rel[2] === '%' ? (n / 100) * parentFontSize : n * parentFontSize;
    return `${Math.round(px * 100) / 100}px`;
  }

  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// FONT-WEIGHT KEYWORD TABLE
// ─────────────────────────────────────────────────────────────────────────────

const FONT_WEIGHT_KEYWORDS: Record<string, number> = {
  'thin':       100,
  'hairline':   100,
  'extra-light': 200,
  'ultra-light': 200,
  'light':      300,
  'normal':     400,
  'regular':    400,
  'book':       400,
  'medium':     500,
  'semi-bold':  600,
  'demi-bold':  600,
  'bold':       700,
  'extra-bold': 800,
  'ultra-bold': 800,
  'black':      900,
  'heavy':      900,
  'extra-black': 900,
  'ultra-black': 900,
};

/**
 * Resolves a font-weight keyword to its numeric equivalent.
 * `bolder` and `lighter` are relative and need parent context.
 */
export function resolveFontWeightKeyword(
  value: string,
  parentWeight: number,
): string | null {
  const v = value.toLowerCase();

  const absolute = FONT_WEIGHT_KEYWORDS[v];
  if (absolute !== undefined) return String(absolute);

  if (v === 'bolder') {
    return String(Math.min(900, parentWeight + 100));
  }
  if (v === 'lighter') {
    return String(Math.max(100, parentWeight - 100));
  }

  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// BORDER-WIDTH KEYWORD TABLE
// ─────────────────────────────────────────────────────────────────────────────

const BORDER_WIDTH_KEYWORDS: Record<string, number> = {
  'thin':   1,
  'medium': 3,
  'thick':  5,
};

/**
 * Resolves a border-width keyword to pixels.
 */
export function resolveBorderWidthKeyword(value: string): string | null {
  const px = BORDER_WIDTH_KEYWORDS[value.toLowerCase()];
  return px !== undefined ? `${px}px` : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// COMPUTED VALUE RESOLUTION
// ─────────────────────────────────────────────────────────────────────────────

export interface ResolutionContext {
  /** Parent element's computed font-size in px (default: 16). */
  readonly parentFontSize: number;
  /** Parent element's computed font-weight (default: 400). */
  readonly parentFontWeight: number;
  /** The element's computed `color` value (for resolving `currentcolor`). */
  readonly currentColor?: string;
  /** Custom property values (--my-prop: value) collected from the element and ancestors. */
  readonly customProperties?: ReadonlyMap<string, string>;
  /** Viewport width in px (default: 1920). */
  readonly viewportWidth?: number;
  /** Viewport height in px (default: 1080). */
  readonly viewportHeight?: number;
  /** The root element's font-size in px, for rem (default: 16). */
  readonly rootFontSize?: number;
  /** The element's own computed font-size in px: `em` in every property but font-size itself. */
  readonly fontSize?: number;
}

const DEFAULT_CTX: ResolutionContext = { parentFontSize: 16, parentFontWeight: 400 };

/** A length in any unit but % as px, `em` being `emPx`; null when it isn't one (or is px already). */
function lengthToPx(v: string, emPx: number, ctx: ResolutionContext): string | null {
  const m = /^(-?\d*\.?\d+)(em|rem|ex|ch|pt|pc|in|cm|mm|q|vw|vh|vmin|vmax)$/i.exec(v);
  if (!m) return null;
  const vw = ctx.viewportWidth ?? 0, vh = ctx.viewportHeight ?? 0;
  const per: Record<string, number> = {
    em: emPx, rem: ctx.rootFontSize ?? 16, ex: emPx / 2, ch: emPx / 2,
    pt: 4 / 3, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6,
    vw: vw / 100, vh: vh / 100, vmin: Math.min(vw, vh) / 100, vmax: Math.max(vw, vh) / 100,
  };
  return `${Math.round(parseFloat(m[1]!) * per[m[2]!.toLowerCase()]! * 100) / 100}px`;
}

/**
 * Resolves a specified value to its computed form for a given property.
 *
 * Handles:
 *   - Named colors → hex
 *   - Font-size keywords → px
 *   - Font-weight keywords → numeric
 *   - Border widths → px
 *   - Opacity clamping (values outside [0,1])
 *   - Display/visibility/overflow/position normalization
 *   - `auto` pass-through for dimensions
 *
 * Values with em/rem/%/vw/vh are left as-is for the layout engine.
 * calc(), min(), max(), clamp() are evaluated when operands share the same unit.
 *
 * @param property  - CSS property name
 * @param value     - Specified value string
 * @param context   - Resolution context (parent font size, etc.)
 * @returns         - Resolved computed value string
 */
export function resolveComputedValue(
  property: string,
  value: string,
  context?: ResolutionContext,
): string {
  const ctx = context ?? DEFAULT_CTX;
  const prop = property.toLowerCase();
  let v = value.trim();

  // Skip custom properties — they are collected but not themselves computed
  if (prop.startsWith('--')) return v;

  // Resolve var() references first if present
  if (v.includes('var(')) {
    v = resolveVarReferences(v, ctx.customProperties ?? new Map());
  }

  // Resolve math functions (calc, min, max, clamp) if present
  if (hasMathFunctions(v)) {
    const mathCtx: MathResolutionContext = {
      // em is the element's own font size, except in font-size itself (the parent's). It was always
      // the parent's, so `font-size: 10px; width: calc(2em + 5px)` was 37px wide instead of 25px.
      fontSize: prop === 'font-size' ? ctx.parentFontSize : (ctx.fontSize ?? ctx.parentFontSize),
      rootFontSize: ctx.rootFontSize ?? 16, // rem is the root's size, not the parent's
      viewportWidth: ctx.viewportWidth,
      viewportHeight: ctx.viewportHeight,
    };
    const resolved = resolveMathFunctions(v, mathCtx);
    if (resolved !== v) {
      v = resolved;
    }
  }

  // color-mix(in <space>, a [p], b [p]) (CSS Color 5) as an rgba(): it painted black.
  if (/color-mix\(/i.test(v)) v = resolveColorMix(v);

  // light-dark(a, b) (CSS Color 5): the dark value when the user prefers dark.
  if (v.includes('light-dark(')) v = resolveLightDark(v, getPreferredColorScheme() === 'dark');

  // ── Special values ──────────────────────────────────────────────────
  if (v === '' || v === 'initial') return v;
  if (v === 'auto' || v === 'normal' || v === 'none') return v;
  if (v === 'inherit') return v;
  // currentColor is case-insensitive and can sit inside a value (box-shadow, gradients, the border
  // shorthand). Only the lower-case whole value was resolved, so the usual camel-case
  // `border: 1px solid currentColor` painted black.
  if (prop !== 'color' && /\bcurrentcolor\b/i.test(v)) {
    if (v.toLowerCase() === 'currentcolor') return ctx.currentColor ?? 'canvastext';
    if (ctx.currentColor) v = v.replace(/\bcurrentcolor\b/gi, ctx.currentColor);
  }
  if (v.toLowerCase() === 'currentcolor') {
    // Resolve currentcolor to the element's computed color value.
    return ctx.currentColor ?? 'canvastext';
  }

  // ── Color resolution ────────────────────────────────────────────────
  if (prop.endsWith('color') || prop === 'color' || prop === 'background-color' ||
      prop === 'border-top-color' || prop === 'border-right-color' ||
      prop === 'border-bottom-color' || prop === 'border-left-color' ||
      prop === 'outline-color' || prop === 'text-decoration-color') {
    return resolveColor(v);
  }

  // ── Font-size ───────────────────────────────────────────────────────
  if (prop === 'font-size') {
    const resolved = resolveFontSizeKeyword(v, ctx.parentFontSize);
    if (resolved) return resolved;
    // The computed font-size is px (children's em and % resolve against it). rem and the other
    // units were left as written, so a child's `0.75em` of a `1rem` parent read parseFloat("1rem")
    // = 1 and became 0.75px: Wikipedia's citation markers ([1]) were invisible dots.
    const px = lengthToPx(v, ctx.parentFontSize, ctx);
    if (px) return px;
  }

  // ── Font-weight ─────────────────────────────────────────────────────
  if (prop === 'font-weight') {
    const resolved = resolveFontWeightKeyword(v, ctx.parentFontWeight);
    if (resolved) return resolved;
  }

  // ── Border-width keywords ───────────────────────────────────────────
  if (prop.endsWith('-width') || prop === 'border-width' || prop === 'outline-width') {
    const resolved = resolveBorderWidthKeyword(v);
    if (resolved) return resolved;
    // Painting reads px: a `.25rem` line was drawn a quarter of a pixel thick.
    if (/^(border|outline|column-rule)/.test(prop)) return lengthToPx(v, ctx.fontSize ?? ctx.parentFontSize, ctx) ?? v;
  }

  // ── Opacity clamping ────────────────────────────────────────────────
  if (prop === 'opacity') {
    const n = parseFloat(v);
    if (isFinite(n)) return String(Math.max(0, Math.min(1, n)));
  }

  // ── z-index: integer ────────────────────────────────────────────────
  if (prop === 'z-index' && v !== 'auto') {
    const n = parseInt(v, 10);
    if (!isNaN(n)) return String(n);
  }

  // ── Flex grow/shrink/order: number ──────────────────────────────────
  if (prop === 'flex-grow' || prop === 'flex-shrink') {
    const n = parseFloat(v);
    if (isFinite(n) && n >= 0) return String(n);
  }
  if (prop === 'order') {
    const n = parseInt(v, 10);
    if (!isNaN(n)) return String(n);
  }

  // ── Line-height: number multiplier vs keyword ───────────────────────
  if (prop === 'line-height') {
    if (v === 'normal') return 'normal';
    // Only a bare number is a multiplier. Any other unit was stripped too (`12pt` → `12`), so Hacker
    // News' `line-height: 12pt` header became 12 × the font size, a 120px-tall bar.
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(v.trim())) return String(parseFloat(v));
  }

  // ── Visibility: normalize ───────────────────────────────────────────
  if (prop === 'visibility') {
    if (v === 'visible' || v === 'hidden' || v === 'collapse') return v;
  }

  // ── Overflow: normalize ─────────────────────────────────────────────
  if (prop === 'overflow' || prop === 'overflow-x' || prop === 'overflow-y') {
    if (['visible', 'hidden', 'scroll', 'auto', 'clip'].includes(v)) return v;
  }

  // ── Display: normalize ──────────────────────────────────────────────
  if (prop === 'display') {
    const lower = v.toLowerCase();
    if (['block', 'inline', 'inline-block', 'flex', 'inline-flex',
         'grid', 'inline-grid', 'none', 'table', 'inline-table',
         'table-row', 'table-cell', 'table-column', 'table-caption',
         'list-item', 'run-in', 'contents'].includes(lower)) {
      return lower;
    }
  }

  // ── Position: normalize ─────────────────────────────────────────────
  if (prop === 'position') {
    const lower = v.toLowerCase();
    if (['static', 'relative', 'absolute', 'fixed', 'sticky'].includes(lower)) {
      return lower;
    }
  }

  // ── Text-align: normalize ───────────────────────────────────────────
  if (prop === 'text-align') {
    const lower = v.toLowerCase();
    if (['left', 'right', 'center', 'justify', 'start', 'end',
         'match-parent', 'justify-all'].includes(lower)) {
      return lower;
    }
  }

  // ── Float: normalize ────────────────────────────────────────────────
  if (prop === 'float') {
    const lower = v.toLowerCase();
    if (['none', 'left', 'right', 'inline-start', 'inline-end'].includes(lower)) {
      return lower;
    }
  }

  // ── Clear: normalize ────────────────────────────────────────────────
  if (prop === 'clear') {
    const lower = v.toLowerCase();
    if (['none', 'left', 'right', 'both', 'inline-start', 'inline-end'].includes(lower)) {
      return lower;
    }
  }

  // ── Direction: normalize ────────────────────────────────────────────
  if (prop === 'direction') {
    const lower = v.toLowerCase();
    if (lower === 'ltr' || lower === 'rtl') return lower;
  }

  // ── White-space: normalize ──────────────────────────────────────────
  if (prop === 'white-space') {
    const lower = v.toLowerCase();
    if (['normal', 'pre', 'nowrap', 'pre-wrap', 'pre-line', 'break-spaces'].includes(lower)) {
      return lower;
    }
  }

  // ── Vertical-align: normalize ───────────────────────────────────────
  if (prop === 'vertical-align') {
    const lower = v.toLowerCase();
    if (['baseline', 'sub', 'super', 'text-top', 'text-bottom',
         'middle', 'top', 'bottom'].includes(lower)) {
      return lower;
    }
  }

  // ── Pass through everything else (em, rem, %, px, etc.) ────────────
  return v;
}

// ─────────────────────────────────────────────────────────────────────────────
// CUSTOM PROPERTY (var()) RESOLUTION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Resolves `var()` references in a CSS value string.
 *
 * Syntax: `var(--custom-name, fallback)`
 * - `--custom-name`: The custom property to substitute (required)
 * - `fallback`: Optional fallback value if the custom property is not defined
 *
 * Supports multiple var() references in a single value and nested var().
 */
export function resolveVarReferences(
  value: string,
  customProperties: ReadonlyMap<string, string>,
  maxDepth: number = 10,
): string {
  if (!value.includes('var(')) return value;
  if (maxDepth <= 0) return value; // Prevent infinite recursion

  // Find var( and match the closing paren
  const idx = value.indexOf('var(');
  if (idx === -1) return value;

  // Find matching closing paren
  let depth = 0;
  const start = idx + 4; // after "var("
  let end = -1;
  for (let i = start; i < value.length; i++) {
    if (value[i] === '(') depth++;
    else if (value[i] === ')') {
      if (depth === 0) { end = i; break; }
      depth--;
    }
  }
  if (end === -1) return value; // Malformed — leave as-is

  const inner = value.slice(start, end).trim();
  // Split on first comma to get name and fallback
  let name = '';
  let fallback = '';
  let parenDepth = 0;
  let inQuote: string | null = null;
  let splitIdx = -1;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (inQuote) {
      if (ch === inQuote && inner[i - 1] !== '\\') inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { inQuote = ch; continue; }
    if (ch === '(') parenDepth++;
    if (ch === ')') parenDepth--;
    if (ch === ',' && parenDepth === 0) { splitIdx = i; break; }
  }
  if (splitIdx >= 0) {
    name = inner.slice(0, splitIdx).trim();
    fallback = inner.slice(splitIdx + 1).trim();
  } else {
    name = inner.trim();
  }

  // Resolve the custom property
  let resolved = customProperties.get(name) ?? fallback;

  // Recurse in case fallback also contains var()
  if (resolved && resolved.includes('var(')) {
    resolved = resolveVarReferences(resolved, customProperties, maxDepth - 1);
  }

  // Replace the var() token in the original value and recurse for remaining var()
  const result = value.slice(0, idx) + resolved + value.slice(end + 1);
  return resolveVarReferences(result, customProperties, maxDepth - 1);
}

// ─────────────────────────────────────────────────────────────────────────────
// VALUE RESOLUTION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Replaces each light-dark(a, b) with a, or b when `dark`.
 * ponytail: follows the user's preference without checking the element's color-scheme property
 * (pages that use light-dark() declare `color-scheme: light dark`); check it if a page needs that.
 */
function resolveLightDark(value: string, dark = false): string {
  let out = value;
  for (let i = out.indexOf('light-dark('); i !== -1; i = out.indexOf('light-dark(')) {
    const start = i + 'light-dark('.length;
    let depth = 1;
    let comma = -1;
    let j = start;
    for (; j < out.length && depth > 0; j++) {
      if (out[j] === '(') depth++;
      else if (out[j] === ')') depth--;
      else if (out[j] === ',' && depth === 1 && comma === -1) comma = j;
    }
    const end = j - 1; // index of the closing paren
    const light = out.slice(start, comma === -1 ? end : comma).trim();
    const darkValue = comma === -1 ? light : out.slice(comma + 1, end).trim();
    out = out.slice(0, i) + (dark ? darkValue : light) + out.slice(end + 1);
  }
  return out;
}

/**
 * Resolves a color value — named colors to hex, hex/rgb/hsl pass through.
 */
function resolveColor(value: string): string {
  const v = value.trim().toLowerCase();

  // Named color
  const hex = NAMED_COLORS[v];
  if (hex !== undefined) return hex;

  // UA link colours (CSS Color 4 system colours): unresolved, the rasterizer drew links black.
  if (v === '-webkit-link' || v === 'linktext') return '#0000ee';
  if (v === 'visitedtext' || v === '-webkit-visited-link') return '#551a8b';

  // Pass through hex, rgb(), rgba(), hsl(), hsla(), currentcolor, transparent
  return v;
}

// ─────────────────────────────────────────────────────────────────────────────
// BATCH RESOLUTION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Resolves all values in a computed style map to their computed forms.
 * Mutates the map in place.
 *
 * @param computed  - Computed style map
 * @param context   - Resolution context
 * @returns         - The same map (mutated)
 */
export function resolveAllComputedValues(
  computed: Map<string, string>,
  context?: ResolutionContext,
  /** Entries from this index on are not the element's own: inherited (already computed) up to `inheritedEnd`, then initial. */
  ownEnd = Infinity,
  inheritedEnd = ownEnd,
): Map<string, string> {
  let ctx = context ?? DEFAULT_CTX;
  // font-size first: the other properties' em (in calc()/min()/max()) are relative to it.
  const fs = computed.get('font-size');
  if (fs !== undefined) {
    const px = resolveComputedValue('font-size', fs, ctx);
    computed.set('font-size', px);
    const n = parseFloat(px);
    if (px.trim().endsWith('px') && isFinite(n)) ctx = { ...ctx, fontSize: n };
  }
  let i = -1;
  for (const [prop, value] of computed) {
    i++;
    if (prop === 'font-size') continue;
    // Inherited values are the parent's computed values; initial ones come resolved, all but currentcolor (and any
    // function) which depend on this element.
    if (i >= ownEnd && (i < inheritedEnd || !(value.includes('(') || /currentcolor/i.test(value)))) continue;
    // Custom properties keep their tokens (resolveComputedValue returns them as is). Skipped here:
    // CNN's 1,782 inherited ones made this ~9 million calls per page.
    if (prop.charCodeAt(0) === 45 && prop.charCodeAt(1) === 45) continue;
    const resolved = resolveComputedValue(prop, value, ctx);
    if (resolved !== value) {
      computed.set(prop, resolved);
    }
  }
  return computed;
}
