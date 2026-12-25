// ─────────────────────────────────────────────────────────────────────────────
// TEXT MEASUREMENT
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Metrics for a measured text run.
 */
export interface TextMetrics {
  /** Width of the text in pixels. */
  width: number;
  /** Height of the text in pixels (typically line-height). */
  height: number;
  /** Baseline offset from the top of the text box. */
  baseline: number;
}

/**
 * The start of a canvas font, before its size: `700`, or `italic 700`. Text is measured and painted with the same one,
 * or it would be squeezed into the width of another. font-style was read nowhere: no page showed italic text.
 */
export function fontStyleAndWeight(style: ReadonlyMap<string, string> | null | undefined): string {
  const weight = style?.get('font-weight') ?? 'normal';
  return /^(italic|oblique)\b/i.test(style?.get('font-style') ?? '') ? `italic ${weight}` : weight;
}

/**
 * Text measurement strategy.
 *
 * In a browser environment, this would use Canvas.measureText().
 * For our Node.js/bundler environment, we use heuristic-based measurement
 * that approximates real font metrics.
 */
export interface TextMeasurer {
  /** Measure a text string with given font properties. `fontWeight` is what `fontStyleAndWeight` makes. */
  measure(text: string, fontSize: number, fontFamily: string, fontWeight?: string): TextMetrics;
}

/**
 * Pluggable font metrics provider.
 *
 * Extends {@link TextMeasurer} with a stable identity (`name`) and an
 * availability probe so a registry can pick the best implementation for the
 * current environment (canvas in a browser, heuristic in Node/bundlers).
 */
export interface FontMetricsProvider extends TextMeasurer {
  /** Stable identifier used for diagnostics and tests. */
  readonly name: string;
  /** Whether this provider can measure text in the current environment. */
  isAvailable(): boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// HEURISTIC MEASUREMENT
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Width factors per font family (approximate average character width / font size).
 * These are calibrated to produce reasonable line breaking behavior.
 */
const FONT_WIDTH_FACTORS: Record<string, number> = {
  'serif': 0.53,
  'sans-serif': 0.55,
  'monospace': 0.6,
  'arial': 0.55,
  'helvetica': 0.55,
  'times new roman': 0.53,
  'courier new': 0.6,
  'georgia': 0.53,
  'verdana': 0.58,
  'tahoma': 0.55,
  'trebuchet ms': 0.55,
};

/**
 * Width adjustment per character category.
 * Different characters have different widths even in the same font.
 */
function getCharWidthFactor(code: number): number {
  // ASCII fast path
  if (code < 128) {
    // Narrow characters (~0.4 * fontSize)
    if (code === 0x69 || code === 0x6C || code === 0x31 // i l 1
      || code === 0x2E || code === 0x2C || code === 0x27 // . , '
      || code === 0x21 || code === 0x7C // ! |
    ) return 0.35;

    // Wide characters (~0.7 * fontSize)
    if (code === 0x4D || code === 0x57 || code === 0x6D || code === 0x77 // M W m w
      || code === 0x40 // @
    ) return 0.72;

    // Normal width
    if (code === 0x20) return 0.25; // space
    if (code === 0x09) return 0.25 * 4; // tab (~4 spaces)
    if (code === 0x2D) return 0.4; // hyphen
    if (code === 0x28 || code === 0x29) return 0.35; // ( )
    return 0.6; // default Latin
  }

  // CJK characters are typically full-width
  if (code >= 0x4E00 && code <= 0x9FFF) return 1.0; // CJK Unified
  if (code >= 0x3400 && code <= 0x4DBF) return 1.0; // CJK Extension A
  if (code >= 0xF900 && code <= 0xFAFF) return 1.0; // CJK Compat
  if (code >= 0x3000 && code <= 0x303F) return 1.0; // CJK Symbols
  if (code >= 0x3040 && code <= 0x309F) return 1.0; // Hiragana
  if (code >= 0x30A0 && code <= 0x30FF) return 1.0; // Katakana
  if (code >= 0xFF00 && code <= 0xFFEF) return 1.0; // Fullwidth
  if (code >= 0xAC00 && code <= 0xD7A3) return 1.0; // Hangul syllables
  if (code >= 0x0E00 && code <= 0x0E7F) return 0.9; // Thai (approximation)

  // Cyrillic, Arabic, Latin Extended — slightly wider
  if (code >= 0x0400 && code <= 0x06FF) return 0.58;

  // Default
  return 0.6;
}

/**
 * Heuristic text measurement.
 *
 * Uses character-by-character width estimation based on font family
 * and character categories. This produces reasonable line breaking
 * without access to a real font engine.
 *
 * In a real browser, you would use:
 *   canvas.font = `${fontSize}px ${fontFamily}`;
 *   const metrics = canvas.measureText(text);
 */
export class HeuristicTextMeasurer implements TextMeasurer {
  measure(text: string, fontSize: number, fontFamily: string, fontWeight?: string): TextMetrics {
    if (!text || text.length === 0) {
      return { width: 0, height: fontSize * 1.2, baseline: fontSize * 0.8 };
    }

    // Get the base width factor for this font family
    const familyLower = fontFamily.toLowerCase().split(',')[0]!.trim();
    const baseFactor = FONT_WIDTH_FACTORS[familyLower] ?? 0.55;

    // Bold text is slightly wider
    const boldFactor = /\b(bold|700)$/.test(fontWeight ?? '') ? 1.05 : 1.0;

    // Sum character widths
    let totalWidth = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      const charFactor = getCharWidthFactor(code);
      totalWidth += charFactor * baseFactor * boldFactor;
    }

    const width = totalWidth * fontSize;

    // Baseline: typically ~80% of font size from top
    const baseline = fontSize * 0.8;

    return {
      width,
      height: fontSize * 1.2,
      baseline,
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// CANVAS-BASED MEASUREMENT (browser only)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Canvas-based text measurement for browser environments.
 * Falls back to heuristic if canvas is not available.
 */
export class CanvasTextMeasurer implements TextMeasurer {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private fallback = new HeuristicTextMeasurer();
  /** What was measured, by font and text: every layout of a page measured all its words again (2.5 s of NPR's load on a tablet). */
  private readonly known = new Map<string, TextMetrics>();

  constructor() {
    if (typeof document !== 'undefined') {
      this.canvas = document.createElement('canvas');
      this.ctx = this.canvas.getContext('2d');
    }
  }

  /** True when a 2D canvas context is available for real measurement. */
  isAvailable(): boolean {
    return this.ctx !== null;
  }

  measure(text: string, fontSize: number, fontFamily: string, fontWeight?: string): TextMetrics {
    if (!this.ctx) {
      return this.fallback.measure(text, fontSize, fontFamily, fontWeight);
    }

    const font = `${fontWeight ?? 'normal'} ${fontSize}px ${fontFamily}`;
    const key = `${font}|${text}`;
    let metrics = this.known.get(key);
    if (!metrics) {
      this.ctx.font = font;
      const tm = this.ctx.measureText(text);
      metrics = { width: tm.width, height: fontSize * 1.2, baseline: tm.actualBoundingBoxAscent ?? fontSize * 0.8 };
      if (this.known.size >= 50_000) this.known.clear();
      this.known.set(key, metrics);
    }
    return metrics;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// FONT METRICS PROVIDERS  (pluggable)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Heuristic provider — always available, works in every environment.
 */
export class HeuristicFontMetricsProvider implements FontMetricsProvider {
  readonly name = 'heuristic';
  private readonly measurer = new HeuristicTextMeasurer();

  isAvailable(): boolean {
    return true;
  }

  measure(text: string, fontSize: number, fontFamily: string, fontWeight?: string): TextMetrics {
    return this.measurer.measure(text, fontSize, fontFamily, fontWeight);
  }
}

/**
 * Canvas provider — preferred in browsers, unavailable in Node/bundlers.
 */
export class CanvasFontMetricsProvider implements FontMetricsProvider {
  readonly name = 'canvas';
  private readonly measurer = new CanvasTextMeasurer();

  isAvailable(): boolean {
    return this.measurer.isAvailable();
  }

  measure(text: string, fontSize: number, fontFamily: string, fontWeight?: string): TextMetrics {
    return this.measurer.measure(text, fontSize, fontFamily, fontWeight);
  }
}

/**
 * Registry that selects the first available provider.
 *
 * Consumers can plug in custom providers (measurement overrides, test mocks,
 * native font engines) via {@link register} without touching measurement call
 * sites. The best available provider is cached until the registry changes.
 */
export class FontMetricsRegistry {
  private providers: FontMetricsProvider[] = [];
  private selected: FontMetricsProvider | null = null;

  /** Register a provider. Later registrations are lower priority. */
  register(provider: FontMetricsProvider): void {
    this.providers.push(provider);
    this.selected = null;
  }

  /** All registered providers, in priority order. */
  getProviders(): readonly FontMetricsProvider[] {
    return this.providers;
  }

  /** The first available provider; falls back to the heuristic default. */
  getBest(): FontMetricsProvider {
    if (this.selected) return this.selected;
    this.selected = this.providers.find(p => p.isAvailable())
      ?? new HeuristicFontMetricsProvider();
    return this.selected;
  }

  clear(): void {
    this.providers = [];
    this.selected = null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// GLOBAL SINGLETON
// ─────────────────────────────────────────────────────────────────────────────

let _globalMeasurer: TextMeasurer | null = null;

const _globalRegistry = new FontMetricsRegistry();
_globalRegistry.register(new CanvasFontMetricsProvider());
_globalRegistry.register(new HeuristicFontMetricsProvider());

/**
 * Get the global text measurer.
 * Uses the best available FontMetricsProvider from the global registry
 * (canvas in browsers, heuristic otherwise).
 */
export function getTextMeasurer(): TextMeasurer {
  if (!_globalMeasurer) {
    _globalMeasurer = _globalRegistry.getBest();
  }
  return _globalMeasurer;
}

/**
 * Override the global text measurer (useful for testing).
 */
export function setTextMeasurer(measurer: TextMeasurer): void {
  _globalMeasurer = measurer;
}

/**
 * Get the global font metrics registry.
 *
 * Plug in custom providers with `getFontMetricsRegistry().register(provider)`.
 * The highest-priority available provider is selected automatically.
 */
export function getFontMetricsRegistry(): FontMetricsRegistry {
  return _globalRegistry;
}

/**
 * Plug a custom provider into the global registry and refresh the selected
 * measurer. Returns the registry for chaining.
 */
export function setFontMetricsProvider(provider: FontMetricsProvider): FontMetricsRegistry {
  _globalRegistry.register(provider);
  _globalMeasurer = null;
  return _globalRegistry;
}
