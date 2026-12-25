/**
 * @file css5/cascade.ts
 * CSS Cascade engine — resolves competing declarations into computed styles.
 *
 * Supports:
 *   - @media rule evaluation against viewport dimensions
 *   - Specificity + source-order sorting
 *   - Inheritable property propagation
 *   - User-agent defaults for common elements
 *   - Shorthand expansion (margin, padding, border, font, background, etc.)
 */

import type {
  CssRule,
  CssStyleRule,
  CssSelector,
  CssMediaRule,
  CssMediaQuery,
  CssMediaFeature,
  CssDeclaration,
  CssSpecificity,
  CssStylesheet,
  CssLayerRule,
  CssLayerOrderRule,
  CssContainerRule,
  CssKeyframesRule,
} from './types';

import { cssPropName, splitOnSemicolon } from './parser';
import { ancestorsExist, matchesSelectorList, matchesSelectorListForPseudo, selectorPseudoElement } from './selector';
import { getPreferredColorScheme, getPrimaryPointer } from '../color-scheme';
import { controlUaDefaults } from '../form-controls';
import { isInheritedProperty, getInitialValue, getInheritedProperties, getAllPropertyDefinitions } from './property-definitions';
import { processCSSWideKeywords, type KeywordContext } from './css-wide-keywords';
import { resolveComputedValue, resolveAllComputedValues, resolveVarReferences, type ResolutionContext } from './computed-value-resolver';

// ─────────────────────────────────────────────────────────────────────────────
// STYLEABLE ELEMENT
// ─────────────────────────────────────────────────────────────────────────────

export interface StyleableElement {
  tagName: string;
  attributes: ReadonlyMap<string, string>;
  parent: StyleableElement | null;
  children: StyleableElement[];
  hasText?: boolean;
  checked?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// VIEWPORT
// ─────────────────────────────────────────────────────────────────────────────

export interface Viewport {
  width: number;
  height: number;
}

const DEFAULT_VIEWPORT: Viewport = { width: 1920, height: 1080 };

/** The page root's font-size (set when the root is styled, which happens first). ponytail: one per process, not per document. */
let rootFontSizePx = 16;

// ─────────────────────────────────────────────────────────────────────────────
// INHERITABLE PROPERTIES — canonical source: property-definitions.ts
// ─────────────────────────────────────────────────────────────────────────────

const INHERITABLE = new Set(getInheritedProperties());

// ─────────────────────────────────────────────────────────────────────────────
// MEDIA QUERY EVALUATION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A media-feature length in px. `em`/`rem` in a media query are the initial font size, 16px (Media Queries 4 §1.3);
 * parseInt read `(max-width:40em)` as 40px, so a phone never matched it (adblock.turtlecute.org's mobile rules).
 */
function mediaLength(value: string): number {
  const n = parseFloat(value);
  return /r?em\s*$/i.test(value) ? n * 16 : n;
}

function evaluateMediaFeature(
  feature: CssMediaFeature,
  viewport: Viewport,
): boolean {
  const name = feature.name.toLowerCase();

  // Range syntax helper
  const applyRange = (actual: number, target: number, op: string | undefined): boolean => {
    if (!op) return actual === target;
    switch (op) {
      case '>=': return actual >= target;
      case '<=': return actual <= target;
      case '>':  return actual > target;
      case '<':  return actual < target;
      default:   return actual === target;
    }
  };

  // Width/height features
  if (name === 'width' || name === 'min-width' || name === 'max-width') {
    const value = mediaLength(feature.value);
    if (Number.isNaN(value)) return true;
    // Range syntax: (width >= 800px) or (400px <= width <= 800px)
    if (feature.operator) {
      // Double range: (lowerValue lowerOp feature upperOp upperValue)
      // lowerOp is reversed: (400px <= width) means width >= 400
      const flipOp = (op: string): string => {
        switch (op) {
          case '<=': return '>=';
          case '>=': return '<=';
          case '<':  return '>';
          case '>':  return '<';
          default:   return op;
        }
      };
      const lowerOk = feature.lowerOperator && feature.lowerValue !== undefined
        ? applyRange(viewport.width, mediaLength(feature.lowerValue), flipOp(feature.lowerOperator))
        : true;
      const upperOk = applyRange(viewport.width, value, feature.operator);
      return lowerOk && upperOk;
    }
    if (feature.range === 'min') return viewport.width >= value;
    if (feature.range === 'max') return viewport.width <= value;
    return viewport.width === value;
  }
  if (name === 'height' || name === 'min-height' || name === 'max-height') {
    const value = mediaLength(feature.value);
    if (Number.isNaN(value)) return true;
    // Range syntax
    if (feature.operator) {
      const flipOp = (op: string): string => {
        switch (op) {
          case '<=': return '>=';
          case '>=': return '<=';
          case '<':  return '>';
          case '>':  return '<';
          default:   return op;
        }
      };
      const lowerOk = feature.lowerOperator && feature.lowerValue !== undefined
        ? applyRange(viewport.height, mediaLength(feature.lowerValue), flipOp(feature.lowerOperator))
        : true;
      const upperOk = applyRange(viewport.height, value, feature.operator);
      return lowerOk && upperOk;
    }
    if (feature.range === 'min') return viewport.height >= value;
    if (feature.range === 'max') return viewport.height <= value;
    return viewport.height === value;
  }

  // Orientation
  if (name === 'orientation') {
    return viewport.width <= viewport.height
      ? feature.value.toLowerCase() === 'portrait'
      : feature.value.toLowerCase() === 'landscape';
  }

  // Aspect ratio
  if (name === 'aspect-ratio' || name === 'min-aspect-ratio' || name === 'max-aspect-ratio') {
    const parts = feature.value.split('/').map(s => parseInt(s.trim(), 10));
    if (parts.length !== 2 || isNaN(parts[0]!) || isNaN(parts[1]!) || parts[1] === 0) return true;
    const ratio = viewport.width / viewport.height;
    const targetRatio = parts[0]! / parts[1]!;
    if (feature.range === 'min') return ratio >= targetRatio;
    if (feature.range === 'max') return ratio <= targetRatio;
    return Math.abs(ratio - targetRatio) < 0.01;
  }

  // Resolution (dpi/dppx)
  if (name === 'resolution' || name === 'min-resolution' || name === 'max-resolution') {
    // Assume 96dpi (1dppx) for screen
    const deviceDpi = 96;
    const valueStr = feature.value.toLowerCase();
    let targetDpi = parseInt(valueStr, 10);
    if (isNaN(targetDpi)) return true;
    if (valueStr.includes('dppx')) targetDpi *= 96;
    else if (valueStr.includes('cm')) targetDpi *= 2.54;
    if (feature.range === 'min') return deviceDpi >= targetDpi;
    if (feature.range === 'max') return deviceDpi <= targetDpi;
    return deviceDpi === targetDpi;
  }

  // Chromium's own vendor features, which pages pair with standard ones. ponytail: the pixel-ratio family is true at
  // any ratio (as before); compare with the real device pixel ratio if a page's high-density rules misfire.
  if (/^-webkit-(min-|max-)?device-pixel-ratio$/.test(name) || name === '-webkit-transform-3d') return true;

  // Boolean context, `(hover)`: true unless the feature has its "none" value on this screen (Media Queries 4 §2.4.2),
  // so `(forced-colors)`, `(prefers-reduced-motion)`, `(monochrome)` are false. An unknown feature is false.
  if (!feature.value || feature.value === '') {
    if (name === 'hover' || name === 'any-hover') return getPrimaryPointer() === 'fine'; // touch: `hover: none`
    return TRUE_IN_BOOLEAN_CONTEXT.has(name);
  }

  // Color / color-gamut / prefers-color-scheme / prefers-contrast /
  // prefers-reduced-motion / prefers-reduced-transparency /
  // dynamic-range / forced-colors / inverted-colors / pointer / hover / any-pointer / any-hover
  // Simplified: return reasonable defaults for common features.
  const val = feature.value.toLowerCase();
  switch (name) {
    case 'prefers-color-scheme':
      return val === getPreferredColorScheme(); // the user's setting (it was always light)
    case 'prefers-contrast':
      return val === 'no-preference';
    case 'prefers-reduced-motion':
      return val === 'no-preference';
    case 'prefers-reduced-transparency':
      return val === 'no-preference';
    case 'dynamic-range':
      return val === 'standard';
    case 'forced-colors':
      return val === 'none';
    case 'inverted-colors':
      return val === 'none';
    case 'pointer':
    case 'any-pointer':
      return val === getPrimaryPointer(); // the platform's (a mouse on Windows, touch in the Android app)
    case 'hover':
    case 'any-hover':
      return val === (getPrimaryPointer() === 'fine' ? 'hover' : 'none');
    case 'update-frequency':
      return val === 'fast';
    case 'overflow-block':
      return val === 'scroll';
    case 'overflow-inline':
      return val === 'scroll';
    case 'display-mode':
      return val === 'browser'; // or 'window'
    case 'color':
    case 'color-gamut':
      return true;
    default:
      // An unknown feature makes the query false (Media Queries 4 §3.2), as in browsers. It was true, so Bing's
      // `(-ms-high-contrast:black-on-white)` block applied and painted its logo as a black box.
      return false;
  }
}

/** Features that are true in a boolean context on a colour, mouse-driven screen (no value given: `(hover)`). */
const TRUE_IN_BOOLEAN_CONTEXT = new Set([
  'width', 'height', 'aspect-ratio', 'orientation', 'resolution', 'color', 'color-gamut', 'hover', 'any-hover', 'pointer',
  'any-pointer', 'update', 'update-frequency', 'overflow-block', 'overflow-inline', 'display-mode', 'prefers-color-scheme',
  'dynamic-range', 'scan',
]);

function evaluateMediaType(mediaType: string): boolean {
  switch (mediaType) {
    case 'all':
      return true;
    case 'screen':
      return true;   // Nova renders in screen context
    case 'print':
      return false;  // No print rendering
    default:
      return true;
  }
}

function evaluateMediaQuery(
  query: CssMediaQuery,
  viewport: Viewport,
): boolean {
  // 1. Match media type
  const typeMatch = evaluateMediaType(query.mediaType);

  // 2. Evaluate features (AND semantics within a query)
  let featureMatch = true;
  for (const f of query.features) {
    if (!evaluateMediaFeature(f, viewport)) {
      featureMatch = false;
      break;
    }
  }

  // 3. Combine: type AND features
  const result = typeMatch && featureMatch;

  // 4. Apply modifier (not inverts the full result; only is a no-op)
  if (query.modifier === 'not') return !result;
  return result;
}

function evaluateMediaQueries(
  queries: readonly CssMediaQuery[],
  viewport: Viewport,
): boolean {
  if (queries.length === 0) return true;
  return queries.some((q) => evaluateMediaQuery(q, viewport));
}

// ─────────────────────────────────────────────────────────────────────────────
// @SUPPORTS CONDITION EVALUATION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Check if a single `property: value` declaration is supported.
 * "Supported" means the property exists in the property definitions registry.
 * If a value is provided, we do a basic sanity check (not empty).
 */
function evaluateSupportsDeclaration(condition: string): boolean {
  const colonIdx = condition.indexOf(':');
  if (colonIdx === -1) {
    // Boolean form: `(property)` — check if property is known
    const prop = condition.trim().toLowerCase();
    if (!prop) return false;
    const defs = getAllPropertyDefinitions();
    return prop in defs;
  }
  const prop = condition.slice(0, colonIdx).trim().toLowerCase();
  const value = condition.slice(colonIdx + 1).trim();
  if (!prop) return false;
  const defs = getAllPropertyDefinitions();
  if (!(prop in defs)) return false;
  // Basic value check: non-empty and not obviously invalid
  if (!value) return false;
  // Keyword properties: only values Nova lays out. Any value used to pass, so
  // `@supports (display: nonsense)` (and `display: contents`) chose the wrong branch.
  const keywords = SUPPORTED_KEYWORDS[prop];
  if (keywords) return value.toLowerCase().split(/\s+/).every((v) => keywords.has(v));
  return true;
}

const kw = (...v: string[]): ReadonlySet<string> => new Set([...v, 'inherit', 'initial', 'unset', 'revert']);
/** Keyword values Nova actually supports, for @supports. */
const SUPPORTED_KEYWORDS: Readonly<Record<string, ReadonlySet<string>>> = {
  display: kw('none', 'block', 'inline', 'inline-block', 'flex', 'inline-flex', 'grid', 'inline-grid', 'flow-root', 'list-item',
    'table', 'inline-table', 'table-row', 'table-cell', 'table-row-group', 'table-header-group', 'table-footer-group', 'table-caption',
    'table-column', 'table-column-group'),
  position: kw('static', 'relative', 'absolute', 'fixed', 'sticky'),
  float: kw('none', 'left', 'right'),
  clear: kw('none', 'left', 'right', 'both'),
  visibility: kw('visible', 'hidden', 'collapse'),
  'box-sizing': kw('content-box', 'border-box'),
  'flex-direction': kw('row', 'row-reverse', 'column', 'column-reverse'),
  'flex-wrap': kw('nowrap', 'wrap', 'wrap-reverse'),
  'white-space': kw('normal', 'nowrap', 'pre', 'pre-wrap', 'pre-line', 'break-spaces'),
  'text-transform': kw('none', 'uppercase', 'lowercase', 'capitalize'),
  'overflow': kw('visible', 'hidden', 'scroll', 'auto', 'clip'),
  'overflow-x': kw('visible', 'hidden', 'scroll', 'auto', 'clip'),
  'overflow-y': kw('visible', 'hidden', 'scroll', 'auto', 'clip'),
};

/**
 * Evaluate a single @supports condition token (inner content of parentheses).
 * Handles: `(property: value)`, `(property)`, and bare declarations.
 */
function evaluateSupportsAtom(condition: string): boolean {
  const trimmed = condition.trim();
  // selector(<complex-selector>): Nova parses the selectors pages test for (:has, :is, :where…).
  // It was read as a declaration and failed, so `@supports selector(:has(a))` branches were skipped.
  if (/^selector\(/i.test(trimmed)) return true;
  // Strip outer parentheses if present
  const inner = trimmed.startsWith('(') && trimmed.endsWith(')')
    ? trimmed.slice(1, -1).trim()
    : trimmed;
  return evaluateSupportsDeclaration(inner);
}

/**
 * Evaluate a full @supports condition string.
 * Supports: not, and, or, parenthesized grouping.
 *
 * Grammar (simplified):
 *   condition = orExpr
 *   orExpr    = andExpr ('or' andExpr)*
 *   andExpr   = atom ('and' atom)*
 *   atom      = '(' condition ')' | 'not' atom | declaration
 */
export function evaluateSupportsCondition(condition: string): boolean {
  const trimmed = condition.trim();
  if (!trimmed) return true;

  // Try to split on 'or' first (lowest precedence)
  const orParts = splitOnBoolean(trimmed, 'or');
  if (orParts.length > 1) {
    return orParts.some(part => evaluateSupportsCondition(part));
  }

  // Then split on 'and'
  const andParts = splitOnBoolean(trimmed, 'and');
  if (andParts.length > 1) {
    return andParts.every(part => evaluateSupportsCondition(part));
  }

  // Handle 'not'
  if (/^\s*not\s+/i.test(trimmed)) {
    const inner = trimmed.replace(/^\s*not\s+/i, '').trim();
    return !evaluateSupportsCondition(inner);
  }

  // Handle parenthesized group
  if (trimmed.startsWith('(') && findMatchingParen(trimmed, 0) === trimmed.length - 1) {
    return evaluateSupportsCondition(trimmed.slice(1, -1).trim());
  }

  // Bare declaration
  return evaluateSupportsAtom(trimmed);
}

/** Find the index of the matching closing paren for the opening paren at `start`. */
function findMatchingParen(s: string, start: number): number {
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Split a condition string on a boolean keyword (`and` / `or`),
 * respecting parentheses. Returns an array of sub-conditions.
 */
// ─────────────────────────────────────────────────────────────────────────────
// @CONTAINER QUERY EVALUATION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Evaluate a container query condition string.
 * Supports: (min-width: Npx), (max-width: Npx), (width > Npx), 
 *           not, and, or operators.
 * Uses viewport dimensions as a fallback when container dimensions are unknown.
 */
function evaluateContainerQuery(query: string, viewport: Viewport): boolean {
  const trimmed = query.trim();
  if (!trimmed) return true;

  // Handle 'not'
  if (/^\s*not\s+/i.test(trimmed)) {
    return !evaluateContainerQuery(trimmed.replace(/^\s*not\s+/i, '').trim(), viewport);
  }

  // Split on 'or' (lowest precedence)
  const orParts = splitOnKeyword(trimmed, 'or');
  if (orParts.length > 1) {
    return orParts.some(part => evaluateContainerQuery(part.trim(), viewport));
  }

  // Split on 'and'
  const andParts = splitOnKeyword(trimmed, 'and');
  if (andParts.length > 1) {
    return andParts.every(part => evaluateContainerQuery(part.trim(), viewport));
  }

  // Strip outer parentheses
  const inner = trimmed.startsWith('(') && findMatchingParen(trimmed, 0) === trimmed.length - 1
    ? trimmed.slice(1, -1).trim()
    : trimmed;

  // Parse size feature: (min-width: Npx), (width >= Npx), etc.
  const featureMatch = inner.match(/^\s*(min-|max-)?(width|height|inline-size|block-size|aspect-ratio)\s*(:\s*|>=?|<=?)\s*(.+?)\s*$/i);
  if (!featureMatch) return true;

  const prefix = (featureMatch[1] ?? '').toLowerCase();
  const feature = featureMatch[2]!.toLowerCase();
  const op = featureMatch[3]!.trim();
  const rawValue = featureMatch[4]!;

  const value = mediaLength(rawValue);
  if (isNaN(value)) return true;

  const dim = (feature === 'width' || feature === 'inline-size') ? viewport.width : viewport.height;

  if (op === ':') {
    // Traditional syntax: (min-width: 700px)
    if (prefix === 'min-') return dim >= value;
    if (prefix === 'max-') return dim <= value;
    return dim === value;
  }

  // Range syntax: (width >= 700px)
  switch (op) {
    case '>=': return dim >= value;
    case '<=': return dim <= value;
    case '>':  return dim > value;
    case '<':  return dim < value;
    default:   return true;
  }
}

function splitOnKeyword(condition: string, keyword: string): string[] {
  const parts: string[] = [];
  const regex = new RegExp(`\\b${keyword}\\b`, 'gi');
  let lastIndex = 0;
  let depth = 0;
  let m: RegExpExecArray | null;

  while ((m = regex.exec(condition)) !== null) {
    for (let i = lastIndex; i < m.index; i++) {
      if (condition[i] === '(') depth++;
      else if (condition[i] === ')') depth--;
    }
    if (depth === 0) {
      const part = condition.slice(lastIndex, m.index).trim();
      if (part) parts.push(part);
      lastIndex = m.index + m[0].length;
    }
  }
  const remaining = condition.slice(lastIndex).trim();
  if (remaining) parts.push(remaining);
  return parts;
}

function splitOnBoolean(condition: string, keyword: string): string[] {
  const parts: string[] = [];
  const regex = new RegExp(`\\b${keyword}\\b`, 'gi');
  let lastIndex = 0;
  let depth = 0;
  let m: RegExpExecArray | null;

  while ((m = regex.exec(condition)) !== null) {
    // Check if we're inside parentheses
    for (let i = lastIndex; i < m.index; i++) {
      if (condition[i] === '(') depth++;
      else if (condition[i] === ')') depth--;
    }
    if (depth === 0) {
      const part = condition.slice(lastIndex, m.index).trim();
      if (part) parts.push(part);
      lastIndex = m.index + m[0].length;
    }
  }
  const remaining = condition.slice(lastIndex).trim();
  if (remaining) parts.push(remaining);
  return parts;
}

// ─────────────────────────────────────────────────────────────────────────────
// COLLECT STYLE RULES (flattened through @media / @supports / nested)
// ─────────────────────────────────────────────────────────────────────────────

interface CollectContext {
  viewport: Viewport;
  rules: CssStyleRule[];
  sourceOrder: number;
  /** Layer names in declaration order (first declared = lowest priority). */
  layerOrder: string[];
  /** Current layer name (null = unlayered). */
  currentLayer: string | null;
  /** Maps each style rule to its layer name (if any). */
  layerMap: Map<CssStyleRule, string>;
  /** Collected @keyframes rules indexed by name. */
  keyframes: Map<string, CssKeyframesRule>;
}

function collectStyleRules(rule: CssRule, ctx: CollectContext): void {
  switch (rule.type) {
    case 'style': {
      ctx.rules.push(rule);
      if (ctx.currentLayer) {
        ctx.layerMap.set(rule, ctx.currentLayer);
      }
      break;
    }
    case 'media': {
      if (!evaluateMediaQueries(rule.mediaQueries, ctx.viewport)) return;
      for (const nested of rule.rules) {
        collectStyleRules(nested, ctx);
      }
      break;
    }
    case 'supports': {
      if (!evaluateSupportsCondition(rule.condition)) break;
      for (const nested of rule.rules) {
        collectStyleRules(nested, ctx);
      }
      break;
    }
    case 'layer': {
      // @layer name { ... } — nested rules inherit this layer context.
      // Register layer names in declaration order if not already present.
      for (const name of rule.names) {
        if (name && !ctx.layerOrder.includes(name)) {
          ctx.layerOrder.push(name);
        }
      }
      const layerName = rule.names.length > 0 ? rule.names[0]! : ctx.currentLayer;
      const prevLayer = ctx.currentLayer;
      ctx.currentLayer = layerName;
      for (const nested of rule.rules) {
        collectStyleRules(nested, ctx);
      }
      ctx.currentLayer = prevLayer;
      break;
    }
    case 'container': {
      if (!evaluateContainerQuery(rule.query, ctx.viewport)) return;
      for (const nested of rule.rules) {
        collectStyleRules(nested, ctx);
      }
      break;
    }
    case 'layer-order': {
      // @layer a, b, c; — layers rank by first declaration, earliest lowest. They were unshifted,
      // which put names declared after any earlier layer below it.
      for (const name of rule.names) {
        if (name && !ctx.layerOrder.includes(name)) ctx.layerOrder.push(name);
      }
      break;
    }
    case 'import': {
      // Evaluate media queries — if they don't match, skip the import entirely.
      // When the imported stylesheet's rules are available (via network layer),
      // they will be nested inside this rule. If the media queries match, we
      // recurse into those nested rules; otherwise we skip.
      if (rule.mediaQueries.length > 0 &&
          !evaluateMediaQueries(rule.mediaQueries, ctx.viewport)) {
        break;
      }
      // If the import has pre-resolved rules (embedded or pre-fetched), apply them.
      const importRules = (rule as any).rules as CssRule[] | undefined;
      if (importRules) {
        for (const nested of importRules) {
          collectStyleRules(nested, ctx);
        }
      }
      break;
    }
    case 'keyframes': {
      ctx.keyframes.set(rule.name, rule);
      break;
    }
    // Ignore @font-face, @charset, @namespace, unknown
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SPECIFICITY COMPARISON
// ─────────────────────────────────────────────────────────────────────────────

function specificityWeight(s: CssSpecificity): number {
  return s.id * 1_000_000 + s.a * 10_000 + s.b;
}

// ─────────────────────────────────────────────────────────────────────────────
// SHORTHAND EXPANSION
// ─────────────────────────────────────────────────────────────────────────────

/** Whitespace-separated tokens, keeping functions whole: "1px solid rgb(1, 2, 3)" is 3 tokens, not 5. */
function splitTokenList(value: string): string[] {
  return splitTopLevel(value, false);
}

function expandBoxShorthand(
  property: string,
  value: string,
): Map<string, string> {
  const parts = splitTokenList(value);
  const result = new Map<string, string>();

  let top: string, right: string, bottom: string, left: string;
  switch (parts.length) {
    case 1:
      top = right = bottom = left = parts[0];
      break;
    case 2:
      top = bottom = parts[0];
      left = right = parts[1];
      break;
    case 3:
      top = parts[0];
      left = right = parts[1];
      bottom = parts[2];
      break;
    case 4:
      top = parts[0];
      right = parts[1];
      bottom = parts[2];
      left = parts[3];
      break;
    default:
      return result;
  }

  result.set(`${property}-top`, top);
  result.set(`${property}-right`, right);
  result.set(`${property}-bottom`, bottom);
  result.set(`${property}-left`, left);
  return result;
}

function expandBorderShorthand(
  value: string,
): Map<string, string> {
  const parts = splitTokenList(value);
  const result = new Map<string, string>();

  let width = 'medium';
  let style = 'none';
  let color = 'currentcolor';

  for (const part of parts) {
    if (/^(inherit|initial|unset|revert|revert-layer)$/i.test(part)) {
      width = style = color = part; // the keyword is for all three: it was taken for a colour
    } else if (
      /^(none|hidden|dotted|dashed|solid|double|groove|ridge|inset|outset)$/i.test(
        part,
      )
    ) {
      style = part;
    } else if (/^(\.?\d|(calc|min|max|clamp)\()/i.test(part) || /^(thin|medium|thick)$/i.test(part)) { // .25rem was taken for a colour
      width = part;
    } else {
      color = part;
    }
  }

  // Expand directly to longhand (border-top-*, border-right-*, etc.)
  const sides = ['border-top', 'border-right', 'border-bottom', 'border-left'];
  for (const side of sides) {
    result.set(`${side}-width`, width);
    result.set(`${side}-style`, style);
    result.set(`${side}-color`, color);
  }
  return result;
}

function expandBorderWidthShorthand(value: string): Map<string, string> {
  const parts = splitTokenList(value);
  const result = new Map<string, string>();

  let top: string, right: string, bottom: string, left: string;
  switch (parts.length) {
    case 1:
      top = right = bottom = left = parts[0];
      break;
    case 2:
      top = bottom = parts[0];
      left = right = parts[1];
      break;
    case 3:
      top = parts[0];
      left = right = parts[1];
      bottom = parts[2];
      break;
    case 4:
      top = parts[0];
      right = parts[1];
      bottom = parts[2];
      left = parts[3];
      break;
    default:
      return result;
  }

  result.set('border-top-width', top);
  result.set('border-right-width', right);
  result.set('border-bottom-width', bottom);
  result.set('border-left-width', left);
  return result;
}

function expandBorderStyleShorthand(value: string): Map<string, string> {
  const parts = splitTokenList(value);
  const result = new Map<string, string>();

  let top: string, right: string, bottom: string, left: string;
  switch (parts.length) {
    case 1:
      top = right = bottom = left = parts[0];
      break;
    case 2:
      top = bottom = parts[0];
      left = right = parts[1];
      break;
    case 3:
      top = parts[0];
      left = right = parts[1];
      bottom = parts[2];
      break;
    case 4:
      top = parts[0];
      right = parts[1];
      bottom = parts[2];
      left = parts[3];
      break;
    default:
      return result;
  }

  result.set('border-top-style', top);
  result.set('border-right-style', right);
  result.set('border-bottom-style', bottom);
  result.set('border-left-style', left);
  return result;
}

function expandBorderColorShorthand(value: string): Map<string, string> {
  const parts = splitTokenList(value);
  const result = new Map<string, string>();

  let top: string, right: string, bottom: string, left: string;
  switch (parts.length) {
    case 1:
      top = right = bottom = left = parts[0];
      break;
    case 2:
      top = bottom = parts[0];
      left = right = parts[1];
      break;
    case 3:
      top = parts[0];
      left = right = parts[1];
      bottom = parts[2];
      break;
    case 4:
      top = parts[0];
      right = parts[1];
      bottom = parts[2];
      left = parts[3];
      break;
    default:
      return result;
  }

  result.set('border-top-color', top);
  result.set('border-right-color', right);
  result.set('border-bottom-color', bottom);
  result.set('border-left-color', left);
  return result;
}

function expandBorderRadiusShorthand(value: string): Map<string, string> {
  const parts = splitTokenList(value);
  const result = new Map<string, string>();

  let tl: string, tr: string, br: string, bl: string;
  switch (parts.length) {
    case 1:
      tl = tr = br = bl = parts[0];
      break;
    case 2:
      tl = br = parts[0];
      tr = bl = parts[1];
      break;
    case 3:
      tl = parts[0];
      tr = bl = parts[1];
      br = parts[2];
      break;
    case 4:
      tl = parts[0];
      tr = parts[1];
      br = parts[2];
      bl = parts[3];
      break;
    default:
      return result;
  }

  result.set('border-top-left-radius', tl);
  result.set('border-top-right-radius', tr);
  result.set('border-bottom-right-radius', br);
  result.set('border-bottom-left-radius', bl);
  return result;
}

function expandBackgroundShorthand(value: string): Map<string, string> {
  const result = new Map<string, string>();
  const trimmed = value.trim();
  if (/^(inherit|initial|unset|revert|revert-layer)$/i.test(trimmed)) {
    for (const k of ['background-color', 'background-image', 'background-position', 'background-size', 'background-repeat', 'background-attachment']) result.set(k, trimmed);
    return result;
  }

  // Position / size / repeat / attachment / origin / clip / color / image
  // Simplified: pick out obvious tokens.
  let color: string | null = null;
  let image: string | null = null;
  const position: string[] = [];
  let repeat = 'repeat';
  let attachment = 'scroll';

  // Split on spaces/commas outside parentheses: a plain split broke rgb(1, 2, 3),
  // linear-gradient(to right, …) and light-dark(#eee,#222) into fragments ("#222)").
  // `position / size` (CSS Backgrounds §3.10): the slash, spaced or not, was read as the colour
  // and the size as more position ("right bottom 10px 10px").
  const tokens = splitTopLevel(trimmed).flatMap((t) => (t.includes('/') && !t.includes('(') ? t.split(/(\/)/).filter(Boolean) : [t]));
  const size: string[] = [];
  let afterSlash = false;
  for (const t of tokens) {
    if (t === '/') { afterSlash = true; continue; }
    if (afterSlash && /^(cover|contain|auto|-?[\d.]+[a-z%]*)$/i.test(t)) { size.push(t); continue; }
    afterSlash = false;
    if (t.startsWith('url(') || t.startsWith('linear-') || t.startsWith('radial-') || t.startsWith('repeating-') || t.startsWith('conic-')) {
      image = t;
    } else if (/^(repeat|no-repeat|repeat-x|repeat-y|space|round)$/i.test(t)) {
      repeat = t;
    } else if (/^(scroll|fixed|local)$/i.test(t)) {
      attachment = t;
    } else {
      // Treat as position or color
      if (/^(center|left|right|top|bottom|-?[\d.])/.test(t)) {
        position.push(t);
      } else {
        color = t;
      }
    }
  }

  // Every longhand the shorthand leaves out is reset to its initial value (CSS Backgrounds §3.10). Only the ones
  // named were set, so NPR's `background: transparent` over an earlier `background: … url(i.svg) …; background-size:
  // 3px` kept the icon at 3px with `repeat`, and a striped square was drawn over the corner of every photo.
  result.set('background-color', color && color !== 'none' ? color : 'transparent');
  result.set('background-image', image ?? 'none');
  result.set('background-position', position.length > 0 ? position.join(' ') : '0% 0%');
  result.set('background-size', size.length > 0 ? size.join(' ') : 'auto');
  result.set('background-repeat', repeat);
  result.set('background-attachment', attachment);
  return result;
}

/** Splits a value on whitespace (and, by default, commas) that are not inside parentheses. */
function splitTopLevel(value: string, commas = true): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of value) {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && ((commas && ch === ',') || /\s/.test(ch))) {
      if (cur) out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function expandFontShorthand(value: string): Map<string, string> {
  // `font: inherit` was read as "normal, medium": headings and fields that take their font from around them were not
  // bold and 16px (the "Contents" of Wikipedia's articles).
  if (/^\s*(inherit|initial|unset|revert|revert-layer)\s*$/i.test(value)) {
    return new Map(['font-family', 'font-style', 'font-variant', 'font-weight', 'font-size', 'line-height'].map((p) => [p, value.trim()]));
  }
  const result = new Map<string, string>();

  let fontStyle = 'normal';
  let fontVariant = 'normal';
  let fontWeight = 'normal';
  let fontSize = 'medium';
  let lineHeight = 'normal';
  let familyStart = -1;

  // Tokenize respecting quoted strings and slashes for line-height
  const tokens: string[] = [];
  let i = 0;
  const trimmed = value.trim();
  while (i < trimmed.length) {
    // Skip whitespace
    while (i < trimmed.length && /\s/.test(trimmed[i]!)) i++;
    if (i >= trimmed.length) break;

    // Quoted string
    if (trimmed[i] === '"' || trimmed[i] === "'") {
      const quote = trimmed[i]!;
      let token = quote;
      i++;
      while (i < trimmed.length && trimmed[i] !== quote) {
        if (trimmed[i] === '\\') { i++; }
        if (i < trimmed.length) { token += trimmed[i]!; i++; }
      }
      if (i < trimmed.length) { token += trimmed[i]!; i++; } // closing quote
      tokens.push(token);
      continue;
    }

    // Slash (for font-size/line-height)
    if (trimmed[i] === '/') {
      tokens.push('/');
      i++;
      continue;
    }

    // Regular token
    let token = '';
    while (i < trimmed.length && !/\s/.test(trimmed[i]!) && trimmed[i] !== '/' &&
           trimmed[i] !== '"' && trimmed[i] !== "'") {
      token += trimmed[i]!;
      i++;
    }
    if (token) tokens.push(token);
  }

  for (let j = 0; j < tokens.length; j++) {
    const t = tokens[j]!;
    if (/^(italic|oblique)$/i.test(t)) {
      fontStyle = t;
    } else if (/^(small-caps)$/i.test(t)) {
      fontVariant = t;
    } else if (/^(bold|bolder|lighter|[1-9]00)$/i.test(t)) {
      fontWeight = t;
    } else if (
      /^\d/.test(t) ||
      /^(xx-small|x-small|small|medium|large|x-large|xx-large|larger|smaller)$/i.test(t)
    ) {
      fontSize = t;
      // Check for /line-height
      if (tokens[j + 1] === '/') {
        lineHeight = tokens[j + 2] || 'normal';
        j += 2;
      }
      familyStart = j + 1;
      break;
    }
  }

  if (familyStart >= 0) {
    // Join remaining tokens as font-family (handles quoted names and commas)
    // Don't add space after commas for proper "Arial", sans-serif formatting
    const familyTokens = tokens.slice(familyStart);
    let families = '';
    for (let k = 0; k < familyTokens.length; k++) {
      const t = familyTokens[k]!;
      if (t === ',') {
        families += ', ';
      } else if (k > 0 && familyTokens[k - 1] !== ',') {
        families += ' ' + t;
      } else {
        families += t;
      }
    }
    result.set('font-family', families.trim());
  }

  result.set('font-style', fontStyle);
  result.set('font-variant', fontVariant);
  result.set('font-weight', fontWeight);
  result.set('font-size', fontSize);
  result.set('line-height', lineHeight);
  return result;
}

function expandAnimationShorthand(value: string): Map<string, string> {
  const result = new Map<string, string>();
  const tokens = splitTokenList(value);
  if (tokens.length === 0) return result;

  // animation: name duration timing-function delay iteration-count direction fill-mode play-state
  // The only required value is the animation-name; everything else is optional and positional.
  // We use a simple heuristic: known keywords are matched to their property.
  let name = 'none', duration = '0s', timing = 'ease', delay = '0s';
  let iteration = '1', direction = 'normal', fill = 'none', playState = 'running';
  let parsedDuration = false, parsedTiming = false, parsedDelay = false;
  let parsedIteration = false, parsedDirection = false, parsedFill = false, parsedPlayState = false;

  for (const t of tokens) {
    const tl = t.toLowerCase();
    // Directions
    if (!parsedDirection && /^(normal|reverse|alternate|alternate-reverse)$/i.test(t)) {
      direction = tl === 'alternate' ? 'alternate' : tl;
      parsedDirection = true;
      continue;
    }
    // Fill modes
    if (!parsedFill && /^(none|forwards|backwards|both)$/i.test(t)) {
      fill = tl;
      parsedFill = true;
      continue;
    }
    // Play state
    if (!parsedPlayState && /^(running|paused)$/i.test(t)) {
      playState = tl;
      parsedPlayState = true;
      continue;
    }
    // Timing functions
    if (!parsedTiming && /^(ease|ease-in|ease-out|ease-in-out|linear|step-start|step-end|cubic-bezier|steps)/i.test(t)) {
      timing = t;
      parsedTiming = true;
      continue;
    }
    // Durations/delays (time values with s or ms)
    if (/^[\d.]+(ms|s)$/i.test(t)) {
      if (!parsedDuration) {
        duration = t;
        parsedDuration = true;
        continue;
      }
      if (!parsedDelay) {
        delay = t;
        parsedDelay = true;
        continue;
      }
    }
    // Iteration count (numbers, including infinite)
    if (!parsedIteration && /^(\d+(\.\d+)?|infinite)$/i.test(t)) {
      iteration = t;
      parsedIteration = true;
      continue;
    }
    // Fallback: treat as animation-name (first unrecognized token)
    if (name === 'none') {
      name = t;
    }
  }

  result.set('animation-name', name);
  result.set('animation-duration', duration);
  result.set('animation-timing-function', timing);
  result.set('animation-delay', delay);
  result.set('animation-iteration-count', iteration);
  result.set('animation-direction', direction);
  result.set('animation-fill-mode', fill);
  result.set('animation-play-state', playState);
  return result;
}

function expandListStyleShorthand(value: string): Map<string, string> {
  const result = new Map<string, string>();
  const tokens = splitTokenList(value);

  let type = 'disc';
  let position = 'outside';
  let image = 'none';

  for (const t of tokens) {
    if (t.startsWith('url(')) {
      image = t;
    } else if (/^(inside|outside)$/i.test(t)) {
      position = t;
    } else {
      type = t;
    }
  }

  result.set('list-style-type', type);
  result.set('list-style-position', position);
  result.set('list-style-image', image);
  return result;
}

/** Expands shorthand declarations into longhand equivalents. */
const LENGTH_PROPS = new Set([
  'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height', 'inline-size', 'block-size',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'top', 'right', 'bottom', 'left', 'gap', 'row-gap', 'column-gap', 'font-size', 'flex-basis',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width', 'margin', 'padding', 'inset',
]);
const LENGTH_TOKEN = /^(-?(\d+\.?\d*|\.\d+)(e-?\d+)?(px|em|rem|%|vw|vh|vmin|vmax|svh|lvh|dvh|svw|lvw|dvw|ch|ex|cap|ic|lh|rlh|pt|pc|in|cm|mm|q|cqw|cqh|cqi|cqb|cqmin|cqmax)?|auto|none|normal|inherit|initial|unset|revert|revert-layer|fit-content|min-content|max-content|stretch|thin|medium|thick|xx-small|x-small|small|large|x-large|xx-large|xxx-large|smaller|larger|content|math)$/i;

/**
 * Is `value` not a valid value for a length-type property? Values with var() can't be checked
 * before substitution (they are valid at parse time); functions (calc, min, clamp, env…) pass.
 */
export function isInvalidLengthValue(prop: string, value: string): boolean {
  if (!LENGTH_PROPS.has(prop)) return false;
  const v = value.trim();
  if (v === '' ) return true;
  if (/var\(|env\(|attr\(/i.test(v)) return false;
  return splitTopLevel(v, false).some((t) => !/^[a-z-]+\(/i.test(t) && !LENGTH_TOKEN.test(t));
}

/**
 * A var() that substitutes to nothing makes the declaration invalid at computed-value time: it acts
 * as `unset` (inherit or initial). The empty result was kept, so `color: var(--missing)` dropped the
 * inherited colour.
 */
function invalidAtComputedTime(resolved: string, original: string): string {
  return /var\(/i.test(original) && resolved.trim() === '' ? 'unset' : resolved;
}

/** Logical box shorthands → their physical start/end longhands (horizontal-tb, ltr). */
const LOGICAL_PAIRS: Record<string, [string, string]> = {
  'padding-inline': ['padding-left', 'padding-right'], 'padding-block': ['padding-top', 'padding-bottom'],
  'margin-inline': ['margin-left', 'margin-right'], 'margin-block': ['margin-top', 'margin-bottom'],
  'inset-inline': ['left', 'right'], 'inset-block': ['top', 'bottom'],
  'border-inline-width': ['border-left-width', 'border-right-width'], 'border-block-width': ['border-top-width', 'border-bottom-width'],
  'border-inline-style': ['border-left-style', 'border-right-style'], 'border-block-style': ['border-top-style', 'border-bottom-style'],
  'border-inline-color': ['border-left-color', 'border-right-color'], 'border-block-color': ['border-top-color', 'border-bottom-color'],
};

/** Logical longhands → physical ones (horizontal-tb, ltr). */
const LOGICAL_LONGHANDS: Record<string, string> = (() => {
  const m: Record<string, string> = {
    'inline-size': 'width', 'block-size': 'height', 'min-inline-size': 'min-width', 'max-inline-size': 'max-width',
    'min-block-size': 'min-height', 'max-block-size': 'max-height',
    'inset-inline-start': 'left', 'inset-inline-end': 'right', 'inset-block-start': 'top', 'inset-block-end': 'bottom',
    'border-start-start-radius': 'border-top-left-radius', 'border-start-end-radius': 'border-top-right-radius',
    'border-end-start-radius': 'border-bottom-left-radius', 'border-end-end-radius': 'border-bottom-right-radius',
  };
  const side: Record<string, string> = { 'inline-start': 'left', 'inline-end': 'right', 'block-start': 'top', 'block-end': 'bottom' };
  for (const [l, ph] of Object.entries(side)) {
    m[`padding-${l}`] = `padding-${ph}`;
    m[`margin-${l}`] = `margin-${ph}`;
    for (const part of ['width', 'style', 'color']) m[`border-${l}-${part}`] = `border-${ph}-${part}`;
  }
  return m;
})();

/** The sides that border-<name> is the shorthand of. */
const BORDER_SIDES: Record<string, string[]> = {
  top: ['top'], right: ['right'], bottom: ['bottom'], left: ['left'],
  inline: ['left', 'right'], block: ['top', 'bottom'], 'inline-start': ['left'], 'inline-end': ['right'], 'block-start': ['top'], 'block-end': ['bottom'],
};

/** flex shorthand → [flex-grow, flex-shrink, flex-basis] longhands (CSS Flexbox §7.2). */
function expandFlexShorthand(value: string): Array<[string, string]> | null {
  const v = value.trim().toLowerCase();
  const out = (g: string, sh: string, b: string): Array<[string, string]> => [['flex-grow', g], ['flex-shrink', sh], ['flex-basis', b]];
  if (v === 'none') return out('0', '0', 'auto');
  if (v === 'auto') return out('1', '1', 'auto');
  if (v === 'initial') return out('0', '1', 'auto');
  if (/var\(/.test(v)) return null;
  const nums: string[] = []; let basis: string | null = null;
  for (const t of v.split(/\s+/)) {
    if (/^[\d.]+$/.test(t) && nums.length < 2) nums.push(t);
    else basis = t;
  }
  if (nums.length === 0 && basis === null) return null;
  return out(nums[0] ?? '1', nums[1] ?? '1', basis ?? (nums.length ? '0%' : 'auto'));
}

export function expandShorthands(
  declarations: readonly CssDeclaration[],
): CssDeclaration[] {
  const result: CssDeclaration[] = [];
  const order = 0;

  for (const decl of declarations) {
    const prop = cssPropName(decl.property);
    let expanded: Map<string, string> | null = null;

    if (prop === 'margin') {
      expanded = expandBoxShorthand('margin', decl.value);
    } else if (prop === 'padding') {
      expanded = expandBoxShorthand('padding', decl.value);
    } else if (prop === 'outline') {
      // outline: <width> || <style> || <color> — never expanded, so outlines had no style or width.
      const out = new Map<string, string>();
      for (const t of splitTopLevel(decl.value.trim(), false)) {
        if (/^(none|hidden|dotted|dashed|solid|double|groove|ridge|inset|outset|auto)$/i.test(t)) out.set('outline-style', t);
        else if (/^(thin|medium|thick)$/i.test(t) || /^-?[\d.]+[a-z%]*$/i.test(t)) out.set('outline-width', t);
        else out.set('outline-color', t);
      }
      expanded = out.size > 0 ? out : null;
    } else if (prop === 'inset') {
      // inset: 0 never reached top/right/bottom/left, so `position:absolute; inset:0` overlays and
      // backdrops were 0x0 at their static position.
      expanded = new Map([...expandBoxShorthand('inset', decl.value)].map(([k, v]) => [k.slice('inset-'.length), v]));
    } else if (prop === 'border') {
      expanded = expandBorderShorthand(decl.value);
    } else if (prop === 'border-width') {
      expanded = expandBorderWidthShorthand(decl.value);
    } else if (prop === 'border-style') {
      expanded = expandBorderStyleShorthand(decl.value);
    } else if (prop === 'border-color') {
      expanded = expandBorderColorShorthand(decl.value);
    } else if (prop === 'border-radius') {
      expanded = expandBorderRadiusShorthand(decl.value);
    } else if (prop === 'background') {
      expanded = expandBackgroundShorthand(decl.value);
    } else if (prop === 'font') {
      expanded = expandFontShorthand(decl.value);
    } else if (prop === 'list-style') {
      expanded = expandListStyleShorthand(decl.value);
    } else if (prop === 'animation') {
      expanded = expandAnimationShorthand(decl.value);
    } else if (prop === 'overflow') {
      // `overflow: hidden` never reached overflow-x/-y, which stayed `visible`: nothing that reads
      // the longhands (clipping, BFC roots, hit testing) saw it. Keep the shorthand too.
      const [x, y = x] = decl.value.trim().split(/\s+/);
      if (x) expanded = new Map([['overflow', decl.value], ['overflow-x', x], ['overflow-y', y]]);
    } else if (prop === 'gap' || prop === 'grid-gap') {
      // gap: <row> [<column>]. Never expanded: column-gap stayed `normal` (0), so flex layouts
      // that spaced their items with `gap` had them touching.
      const [row, column = row] = decl.value.trim().split(/\s+/);
      if (row) expanded = new Map([['gap', decl.value], ['row-gap', row], ['column-gap', column!]]);
    } else if (prop === 'place-items' || prop === 'place-content' || prop === 'place-self') {
      // `place-items: center` (align, then justify) was never expanded, so grid/flex items that
      // relied on it sat in the corner (httpforever's theme icon in its button).
      const kind = prop.slice('place-'.length);
      const [align, justify = align] = decl.value.trim().split(/\s+/);
      if (align) expanded = new Map([[`align-${kind}`, align], [`justify-${kind}`, justify!]]);
    } else if (prop === 'all') {
      // all: unset | initial | inherit | revert resets every property but direction/unicode-bidi
      // (CSS Cascade §3.2). It was unknown, so `button { all: unset }` resets kept the UA styles.
      expanded = new Map(Object.keys(getAllPropertyDefinitions())
        .filter((p) => p !== 'direction' && p !== 'unicode-bidi' && !p.startsWith('--'))
        .map((p) => [p, decl.value.trim()] as [string, string]));
    } else if (prop === 'flex-flow') {
      // flex-flow: <direction> || <wrap>. Never expanded, so `body { flex-flow: column wrap }` laid its
      // children out as a row (the ad-block test page's content ended up in an off-screen column).
      const f = new Map<string, string>([['flex-flow', decl.value]]);
      for (const t of decl.value.trim().split(/\s+/)) {
        if (/^(row|column)(-reverse)?$/i.test(t)) f.set('flex-direction', t.toLowerCase());
        else if (/^(nowrap|wrap)(-reverse)?$/i.test(t)) f.set('flex-wrap', t.toLowerCase());
      }
      if (f.size > 1) expanded = f;
    } else if (prop === 'flex') {
      // flex: none | auto | <grow> <shrink>? || <basis>. Layout reads the shorthand itself; the
      // longhands are for getComputedStyle and selectors' consumers (flex-shrink stayed 1 for none).
      const f = expandFlexShorthand(decl.value);
      if (f) expanded = new Map([['flex', decl.value], ...f]);
    } else if (LOGICAL_PAIRS[prop]) {
      // Logical shorthands for horizontal, left-to-right text: padding-inline = left/right,
      // margin-block = top/bottom … They were unknown and dropped, so Tailwind 4's px-*/py-*/mx-*
      // (padding-inline, margin-block …) and `margin-inline: auto` centring did nothing.
      const [start, end] = LOGICAL_PAIRS[prop]!;
      const parts = splitTopLevel(decl.value.trim(), false);
      if (parts.length > 0) expanded = new Map([[start, parts[0]!], [end, parts[1] ?? parts[0]!]]);
    } else if (LOGICAL_LONGHANDS[prop]) {
      expanded = new Map([[LOGICAL_LONGHANDS[prop]!, decl.value]]);
    } else if (prop.startsWith('border-') && BORDER_SIDES[prop.slice('border-'.length)]) {
      // border-bottom: 1px solid … → border-bottom-width, -style and -color. Only the logical ones were expanded, so
      // the lines under headings and table rows, beside quotes and between menu items were missing on every site.
      // border-inline-start → left; border-block → top and bottom.
      const sides = BORDER_SIDES[prop.slice('border-'.length)]!;
      const all = expandBorderShorthand(decl.value);
      expanded = new Map([...all].filter(([k]) => sides.some((side) => k.startsWith(`border-${side}-`))));
    }

    if (expanded && expanded.size > 0) {
      for (const [longhand, longValue] of expanded) {
        result.push({
          property: longhand,
          value: longValue,
          important: decl.important,
        });
      }
    } else {
      result.push({
        property: decl.property,
        value: decl.value,
        important: decl.important,
      });
    }
  }

  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// USER-AGENT DEFAULTS
// ─────────────────────────────────────────────────────────────────────────────

const BLOCK_ELEMENTS = new Set([
  'html',
  'body',
  'div',
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'section',
  'article',
  'nav',
  'header',
  'footer',
  'main',
  'aside',
  'table',
  'form',
  'blockquote',
  'hr',
  'pre',
  'figure',
  'details',
  'summary',
  'dialog',
  'dl',
  'dt',
  'dd',
  'address',
  'fieldset',
  'figcaption',
  'legend',
  'center',
]);

/** CSS Display §2.7 blockification of inline-level display types. */
/** Intrinsic sizing keywords; in the block axis they behave as the property's initial value (CSS Sizing 3 §3.2). */
const INTRINSIC_SIZE_KEYWORD = /^\s*(-webkit-|-moz-)?(fit-content|min-content|max-content)(\(.*\))?\s*$/;
const BLOCK_AXIS_SIZES: ReadonlyArray<readonly [string, string]> = [['height', 'auto'], ['min-height', 'auto'], ['max-height', 'none']];

const BLOCKIFY: Readonly<Record<string, string>> = {
  'inline': 'block', 'inline-block': 'block', 'run-in': 'block', 'inline-flex': 'flex', 'inline-grid': 'grid',
  'inline-table': 'table', 'table-row-group': 'block', 'table-header-group': 'block', 'table-footer-group': 'block',
  'table-row': 'block', 'table-cell': 'block', 'table-caption': 'block', 'table-column': 'block', 'table-column-group': 'block',
};

/** HTML §15.3.8 table element displays. */
const TABLE_DISPLAYS: Readonly<Record<string, string>> = {
  table: 'table', caption: 'table-caption', colgroup: 'table-column-group', col: 'table-column',
  thead: 'table-header-group', tbody: 'table-row-group', tfoot: 'table-footer-group', tr: 'table-row',
  td: 'table-cell', th: 'table-cell',
};

const INLINE_ELEMENTS = new Set([
  'span',
  'a',
  'em',
  'strong',
  'b',
  'i',
  'u',
  'code',
  'img',
  'small',
  'sub',
  'sup',
  'mark',
  'abbr',
  'cite',
  'q',
  'time',
  'var',
  'kbd',
  'samp',
  'del',
  'ins',
  'ruby',
  'rt',
  'rp',
  'wbr',
  'br',
  'video',
  'audio',
  'source',
  'picture',
]);

/**
 * HTML §15.3.1 "Hidden elements": never rendered. Without this, any of them that ended up
 * in <body> (or a page styling `head` visible) had their text painted as page content.
 * noscript is included because Nova runs page scripts.
 */
const NON_RENDERED_ELEMENTS = new Set([
  'head', 'title', 'style', 'script', 'meta', 'link', 'base', 'basefont', 'template',
  'noscript', 'datalist', 'noembed', 'noframes', 'param', 'rp', 'area',
]);

/** A legacy colour attribute value: names and #hex as they are, bare hex ("ff6600") given its '#'. */
function legacyColor(v: string): string {
  const t = v.trim();
  return /^[\da-f]{3}$|^[\da-f]{6}$/i.test(t) ? `#${t}` : t;
}

/** A dimension attribute: `100` → 100px, `85%` → 85%; anything else is ignored (null). */
function legacyLength(v: string | undefined): string | null {
  const t = (v ?? '').trim();
  const m = /^(\d+(?:\.\d+)?)(%?)/.exec(t);
  return m ? (m[2] ? `${m[1]}%` : `${m[1]}px`) : null;
}

const LEGACY_FONT_SIZES = ['x-small', 'small', 'medium', 'large', 'x-large', 'xx-large', 'xxx-large'];

/**
 * The CSS that presentational HTML attributes map to (HTML §15.3 "presentational hints"). They were
 * all ignored, so table-built pages lost their layout: Hacker News' `<table width="85%">` shrank to
 * its content, its orange `bgcolor` header was missing, `cellspacing="0"` left 2px gaps between
 * cells and `align="right"` rank numbers stayed left.
 */
function presentationalHints(element: StyleableElement): Map<string, string> {
  const hints = new Map<string, string>();
  const tag = element.tagName.toLowerCase();
  const attr = (n: string) => element.attributes.get(n);
  const cellLike = tag === 'td' || tag === 'th';
  const rowLike = cellLike || tag === 'tr' || tag === 'thead' || tag === 'tbody' || tag === 'tfoot';

  const bg = attr('bgcolor');
  if (bg && (tag === 'body' || tag === 'table' || rowLike)) hints.set('background-color', legacyColor(bg));
  if (tag === 'body' && attr('text')) hints.set('color', legacyColor(attr('text')!));

  if (tag === 'table' || cellLike || tag === 'col' || tag === 'colgroup' || tag === 'hr') {
    const w = legacyLength(attr('width'));
    if (w) hints.set('width', w);
  }
  if (tag === 'table' || cellLike || tag === 'tr') {
    const h = legacyLength(attr('height'));
    if (h) hints.set('height', h);
  }

  // An image's or a frame's `width="100%"` (HTML §15.4.3). It was ignored, and right only because an image with no size filled the line.
  // A length stays an attribute: layout reads both together, as the ratio.
  if (tag === 'img' || tag === 'video' || tag === 'iframe' || tag === 'embed' || tag === 'object') {
    for (const side of ['width', 'height']) { const v = legacyLength(attr(side)); if (v?.endsWith('%')) hints.set(side, v); }
  }

  const align = attr('align')?.trim().toLowerCase();
  if (align) {
    if (tag === 'table') {
      if (align === 'center') { hints.set('margin-left', 'auto'); hints.set('margin-right', 'auto'); }
      else if (align === 'left' || align === 'right') hints.set('float', align);
    } else if (rowLike || ['div', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'caption'].includes(tag)) {
      const map: Record<string, string> = { left: 'left', right: 'right', center: '-webkit-center', middle: '-webkit-center', justify: 'justify' };
      if (map[align]) hints.set('text-align', map[align]!);
    }
  }
  const valign = attr('valign')?.trim().toLowerCase();
  if (valign && rowLike && ['top', 'middle', 'bottom', 'baseline'].includes(valign)) hints.set('vertical-align', valign);
  if (cellLike && attr('nowrap') !== undefined) hints.set('white-space', 'nowrap');

  if (tag === 'table') {
    const spacing = legacyLength(attr('cellspacing'));
    if (spacing && !spacing.endsWith('%')) hints.set('border-spacing', spacing);
    const border = parseInt(attr('border') ?? '', 10);
    if (border > 0) {
      for (const side of ['top', 'right', 'bottom', 'left']) {
        hints.set(`border-${side}-width`, `${border}px`); hints.set(`border-${side}-style`, 'outset'); hints.set(`border-${side}-color`, '#808080');
      }
    }
  }
  if (cellLike) {
    // cellpadding / border belong to the cell's table.
    let table: StyleableElement | null = element.parent;
    while (table && table.tagName.toLowerCase() !== 'table') table = table.parent;
    if (table) {
      const pad = legacyLength(table.attributes.get('cellpadding'));
      if (pad && !pad.endsWith('%')) for (const side of ['top', 'right', 'bottom', 'left']) hints.set(`padding-${side}`, pad);
      if (parseInt(table.attributes.get('border') ?? '', 10) > 0) {
        for (const side of ['top', 'right', 'bottom', 'left']) {
          hints.set(`border-${side}-width`, '1px'); hints.set(`border-${side}-style`, 'inset'); hints.set(`border-${side}-color`, '#808080');
        }
      }
    }
  }

  if (tag === 'font') {
    if (attr('color')) hints.set('color', legacyColor(attr('color')!));
    if (attr('face')) hints.set('font-family', attr('face')!);
    const size = attr('size')?.trim();
    if (size) {
      const rel = /^[+-]/.test(size);
      const n = Math.min(7, Math.max(1, (rel ? 3 : 0) + parseInt(size, 10)));
      if (Number.isFinite(n)) hints.set('font-size', LEGACY_FONT_SIZES[n - 1]!);
    }
  }
  return hints;
}

/**
 * Quirks mode (a document without a doctype, as Hacker News is): tables don't inherit text-align
 * (HTML §15.3.8 quirks rules), so `<center><table>` cells stay left-aligned like in other browsers.
 * Set by the page renderer for each document. ponytail: legacy public-id quirks aren't detected.
 */
let quirksMode = false;
export function setQuirksMode(quirks: boolean): void { quirksMode = quirks; }
export function inQuirksMode(): boolean { return quirksMode; }

/** Returns user-agent default declarations for a given element tag. */
export function getUserAgentDefaults(
  tagName: string,
  inputType = '',
): Map<string, string> {
  const tag = tagName.toLowerCase();
  const styles = new Map<string, string>();
  // Form controls: bordered boxes with a background (they rendered as nothing at all).
  const control = controlUaDefaults(tag, inputType.trim().toLowerCase());
  if (control) {
    for (const [k, v] of Object.entries(control)) styles.set(k, v);
    styles.set('color-scheme', 'light dark');
    return styles;
  }

  // Display
  if (NON_RENDERED_ELEMENTS.has(tag)) {
    styles.set('display', 'none');
  } else if (tag === 'li') {
    styles.set('display', 'list-item'); // it was a plain block: no list had a bullet or number
  } else if (TABLE_DISPLAYS[tag]) {
    // HTML §15.3.8. <table> was a block and its rows and cells inline, so plain HTML tables were
    // never laid out as tables: cells ran together as one line of text.
    styles.set('display', TABLE_DISPLAYS[tag]!);
    if (tag === 'table') { styles.set('border-spacing', '2px'); styles.set('box-sizing', 'border-box'); }
    if (tag === 'table' && quirksMode) styles.set('text-align', 'start');
    if (tag === 'td' || tag === 'th') {
      for (const side of ['top', 'right', 'bottom', 'left']) styles.set(`padding-${side}`, '1px');
      styles.set('vertical-align', 'inherit');
    }
    if (tag === 'th') { styles.set('font-weight', 'bold'); styles.set('text-align', 'center'); }
    if (tag === 'caption') styles.set('text-align', 'center');
  } else if (BLOCK_ELEMENTS.has(tag)) {
    styles.set('display', 'block');
    // <center> (HTML §15.3.3): `text-align: -webkit-center` centres its inline content and its block
    // children. It had no UA style at all, so it was an inline element and a table in it (Hacker News
    // wraps its whole page in <center>) was flowed as inline content.
    if (tag === 'center') styles.set('text-align', '-webkit-center');
  } else if (INLINE_ELEMENTS.has(tag)) {
    styles.set('display', 'inline');
  }

  // Shared defaults. box-sizing is left at its initial content-box: every element used to be
  // border-box, so pages without a `* { box-sizing: border-box }` reset lost their padding and
  // borders from every width (a 100px box with 10px padding was 100 wide, not 120).
  // color-scheme is not set here: it inherits from what the page declares, else its initial `normal` (light only).
  // Every element got `light dark`, so every page counted as opting into dark: on a phone in dark mode BBC's
  // header, which sets no colour of its own, inherited white default text onto its white bar and vanished.

  switch (tag) {
    case 'body':
      styles.set('margin-top', '8px');
      styles.set('margin-right', '8px');
      styles.set('margin-bottom', '8px');
      styles.set('margin-left', '8px');
      styles.set('line-height', '1.5');
      break;

    case 'p':
      styles.set('margin-top', '1em');
      styles.set('margin-bottom', '1em');
      break;

    case 'h1':
      styles.set('font-size', '2em');
      styles.set('font-weight', 'bold');
      styles.set('margin-top', '0.67em');
      styles.set('margin-bottom', '0.67em');
      break;
    case 'h2':
      styles.set('font-size', '1.5em');
      styles.set('font-weight', 'bold');
      styles.set('margin-top', '0.83em');
      styles.set('margin-bottom', '0.83em');
      break;
    case 'h3':
      styles.set('font-size', '1.17em');
      styles.set('font-weight', 'bold');
      styles.set('margin-top', '1em');
      styles.set('margin-bottom', '1em');
      break;
    case 'h4':
      styles.set('font-size', '1em');
      styles.set('font-weight', 'bold');
      styles.set('margin-top', '1.33em');
      styles.set('margin-bottom', '1.33em');
      break;
    case 'h5':
      styles.set('font-size', '0.83em');
      styles.set('font-weight', 'bold');
      styles.set('margin-top', '1.67em');
      styles.set('margin-bottom', '1.67em');
      break;
    case 'h6':
      styles.set('font-size', '0.67em');
      styles.set('font-weight', 'bold');
      styles.set('margin-top', '2.33em');
      styles.set('margin-bottom', '2.33em');
      break;

    case 'ul':
    case 'ol':
    case 'menu':
      styles.set('list-style-type', tag === 'ol' ? 'decimal' : 'disc');
      styles.set('padding-left', '40px');
      styles.set('margin-top', '1em');
      styles.set('margin-bottom', '1em');
      break;

    case 'li':
      styles.set('margin-top', '0');
      styles.set('margin-bottom', '0');
      break;

    case 'a':
      styles.set('color', '-webkit-link');
      styles.set('text-decoration', 'underline');
      styles.set('cursor', 'pointer');
      break;

    case 'img':
      styles.set('display', 'inline');
      styles.set('vertical-align', 'baseline');
      break;

    case 'blockquote':
      styles.set('margin-top', '1em');
      styles.set('margin-bottom', '1em');
      styles.set('margin-left', '40px');
      styles.set('margin-right', '40px');
      break;

    case 'pre':
      styles.set('font-family', 'monospace');
      styles.set('margin-top', '1em');
      styles.set('margin-bottom', '1em');
      styles.set('white-space', 'pre');
      break;

    case 'hr':
      styles.set('border-top-width', '1px');
      styles.set('border-top-style', 'inset');
      styles.set('margin-top', '0.5em');
      styles.set('margin-bottom', '0.5em');
      break;

    case 'table':
      // HTML §15.3.8. `separate` is set, not only the initial value: a table in a cell of a collapsed table inherited
      // `collapse`, and lost the room between its cells.
      styles.set('border-collapse', 'separate');
      styles.set('border-spacing', '2px');
      styles.set('text-indent', '0px');
      break;
    case 'thead': case 'tbody': case 'tfoot': case 'tr':
      // HTML §15.3.8: cells inherit middle alignment through their rows (they were top-aligned).
      styles.set('vertical-align', 'middle');
      break;

    case 'details':
      styles.set('display', 'block');
      break;

    case 'summary':
      styles.set('display', 'block');
      styles.set('cursor', 'pointer');
      break;

    case 'small':
      styles.set('font-size', 'smaller'); // HTML §15.3.4; <small> was full size
      break;

    case 'sup':
    case 'sub':
      // vertical-align and a smaller size (they were plain inline text on the baseline)
      styles.set('vertical-align', tag === 'sup' ? 'super' : 'sub');
      styles.set('font-size', '0.83em');
      break;

    case 'code':
    case 'kbd':
    case 'samp':
    case 'tt':
      styles.set('font-family', 'monospace');
      break;

    // The other text tags of HTML §15.3.4: none of them looked any different from the text around it.
    case 'b':
    case 'strong':
      styles.set('font-weight', 'bold');
      break;

    case 'i':
    case 'em':
    case 'cite':
    case 'dfn':
    case 'var':
    case 'address':
      styles.set('font-style', 'italic');
      break;

    case 'u':
    case 'ins':
      styles.set('text-decoration', 'underline');
      break;

    case 's':
    case 'strike':
    case 'del':
      styles.set('text-decoration', 'line-through');
      break;

    case 'mark':
      styles.set('background-color', 'yellow');
      styles.set('color', 'black');
      break;

    case 'big':
      styles.set('font-size', 'larger');
      break;

    case 'dialog':
      styles.set('display', 'block');
      break;

    default:
      break;
  }

  return styles;
}

// ─────────────────────────────────────────────────────────────────────────────
// CASCADE SORTING
// ─────────────────────────────────────────────────────────────────────────────

interface CascadeEntry {
  property: string;
  value: string;
  important: boolean;
  specificity: number;
  sourceOrder: number;
  inlineStyle: boolean;
  /** Layer index: -1 = unlayered (highest priority), >= 0 = layer declaration order. */
  layerIndex: number;
  /** Layer name for revert-layer tracking, or null for unlayered. */
  layerName: string | null;
}

/**
 * Takes pre-evaluated rules (already filtered by @media) and an element,
 * returns sorted declarations with specificity metadata (lowest first,
 * inline styles last).
 *
 * Layer ordering (CSS Cascading Level 5):
 *   - Unlayered styles beat all layered styles.
 *   - Within layers, later-declared layers beat earlier-declared layers.
 *   - Within the same layer, normal specificity + source order applies.
 */
export function computeCascade(
  element: StyleableElement,
  rules: readonly CssStyleRule[],
  layerOrder?: readonly string[],
  layerMap?: ReadonlyMap<CssStyleRule, string>,
  pseudo?: string,
): CascadeEntry[] {
  const entries: CascadeEntry[] = [];

  for (const rule of rules) {
    if (pseudo ? !matchesSelectorListForPseudo(element, rule.selectors, pseudo) : !matchesSelectorList(element, rule.selectors)) continue;

    // Determine layer index: -1 = unlayered (wins over all layers)
    let layerIndex = -1;
    let layerName: string | null = null;
    if (layerMap) {
      const ln = layerMap.get(rule);
      if (ln && layerOrder) {
        const idx = layerOrder.indexOf(ln);
        if (idx >= 0) layerIndex = idx;
        layerName = ln;
      }
    }

    for (const decl of rule.declarations) {
      // An invalid value drops the declaration (CSS Syntax §8), so an earlier one in the rule or
      // cascade still applies: `width: 100%; width: -webkit-fill-available` and typos used to win
      // and lay out as 0.
      if (isInvalidLengthValue(decl.property.toLowerCase(), decl.value)) continue;
      entries.push({
        property: cssPropName(decl.property),
        value: decl.value,
        important: decl.important,
        specificity: specificityWeight(rule.specificity),
        sourceOrder: rule.sourceOrder,
        inlineStyle: false,
        layerIndex,
        layerName,
      });
    }
  }

  // Sort ascending — later entries override earlier ones.
  // Order: non-important < important; unlayered (-1) beats layered (>=0);
  //   within same layer: lower specificity < higher; lower source < higher.
  entries.sort((a, b) => {
    if (a.important !== b.important) return a.important ? 1 : -1;
    // Unlayered (-1) beats layered (>=0) — unlayered sorts AFTER layered
    // so it overrides when iterating ascending.
    if (a.layerIndex !== b.layerIndex) {
      // Normal: unlayered beats layered, later layers beat earlier. !important reverses both
      // (CSS Cascade 5 §6.4): an early layer's !important wins.
      const rank = (e: CascadeEntry): number => (e.layerIndex === -1 ? Infinity : e.layerIndex);
      const d = rank(a) - rank(b);
      return a.important ? -d : d;
    }
    if (a.specificity !== b.specificity) return a.specificity - b.specificity;
    if (a.sourceOrder !== b.sourceOrder) return a.sourceOrder - b.sourceOrder;
    if (a.inlineStyle !== b.inlineStyle) return a.inlineStyle ? 1 : -1;
    return 0;
  });

  return entries;
}

// ─────────────────────────────────────────────────────────────────────────────
// INHERITANCE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Propagates inheritable properties from parent to child when they haven't
 * been explicitly set on the child.
 */
export function applyInheritance(
  element: StyleableElement,
  computed: Map<string, string>,
  parentComputed: Map<string, string> | null,
): void {
  if (!parentComputed) return;

  for (const prop of INHERITABLE) {
    if (!computed.has(prop)) {
      const inherited = parentComputed.get(prop);
      if (inherited !== undefined) {
        computed.set(prop, inherited);
      }
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// MAIN ENTRY POINT
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Produces a computed style map for `element` given a full stylesheet.
 *
 * 1. Flattens @media / @supports against the viewport.
 * 2. Matches style rules against the element.
 * 3. Sorts by specificity → source order (lowest first, inline last).
 * 4. Expands shorthands.
 * 5. Applies user-agent defaults.
 * 6. Propagates inheritable properties from parent.
 */
// ─────────────────────────────────────────────────────────────────────────────
// INLINE STYLE PARSING
// ─────────────────────────────────────────────────────────────────────────────

function parseInlineDeclarations(raw: string): CssDeclaration[] {
  const declarations: CssDeclaration[] = [];
  // Not raw.split(';'): a ';' inside url(data:…;base64,…) or a string belongs to the value.
  const parts = splitOnSemicolon(raw);
  for (const part of parts) {
    const colon = part.indexOf(':');
    if (colon === -1) continue;
    const prop = cssPropName(part.slice(0, colon).trim());
    let value = part.slice(colon + 1).trim();
    if (!prop || !value) continue;
    let important = false;
    if (value.endsWith('!important') || value.endsWith('! important')) {
      important = true;
      value = value.replace(/!\s*important\s*$/, '').trim();
    }
    if (isInvalidLengthValue(prop, value)) continue;
    declarations.push({ property: prop, value, important });
  }
  return declarations;
}

// ─────────────────────────────────────────────────────────────────────────────
// PARENT RESOLUTION HELPERS
// ─────────────────────────────────────────────────────────────────────────────

function resolveParentFontSize(parentComputed: Map<string, string> | undefined): number {
  if (!parentComputed) return 16;
  const raw = parentComputed.get('font-size');
  if (!raw) return 16;
  const n = parseFloat(raw);
  return isFinite(n) && n > 0 ? n : 16;
}

function resolveParentFontWeight(parentComputed: Map<string, string> | undefined): number {
  if (!parentComputed) return 400;
  const raw = parentComputed.get('font-weight');
  if (!raw) return 400;
  const n = parseInt(raw, 10);
  return isFinite(n) && n >= 100 && n <= 900 ? n : 400;
}

// ─────────────────────────────────────────────────────────────────────────────
// RULE INDEX (selector bucketing by rightmost compound)
// ─────────────────────────────────────────────────────────────────────────────

interface RuleIndex {
  ctx: CollectContext;
  /** Rules that could match `element`, in stylesheet order; each is still fully matched. */
  candidates(element: StyleableElement): CssStyleRule[];
  /** Rules for `element`'s ::before / ::after that set `content` (only these can make the box exist). */
  contentCandidates(element: StyleableElement, pseudo: 'before' | 'after'): CssStyleRule[];
}

/** Rules bucketed by the rightmost compound's id, first class or tag (else universal). */
function bucketRules(rules: readonly CssStyleRule[], keep: (rule: CssStyleRule, sel: CssSelector) => boolean) {
  const universal: number[] = [];
  const byId = new Map<string, number[]>();
  const byClass = new Map<string, number[]>();
  const byTag = new Map<string, number[]>();
  const add = (map: Map<string, number[]>, k: string, i: number): void => {
    const list = map.get(k);
    if (!list) map.set(k, [i]);
    else if (list[list.length - 1] !== i) list.push(i);
  };
  rules.forEach((rule, i) => {
    for (const sel of rule.selectors) {
      if (!keep(rule, sel)) continue;
      const right = sel.type === 'complex' ? sel.right : sel;
      if (right.id) add(byId, right.id, i);
      else if (right.classes.length > 0) add(byClass, right.classes[0]!.toLowerCase(), i); // matched case-insensitively
      else if (right.tagName && right.tagName !== '*') add(byTag, right.tagName.toLowerCase(), i);
      else if (universal[universal.length - 1] !== i) universal.push(i);
    }
  });
  return (element: StyleableElement): CssStyleRule[] => {
    const picked = new Set<number>(universal);
    const take = (list: number[] | undefined): void => { if (list) for (const i of list) picked.add(i); };
    take(byTag.get(element.tagName.toLowerCase()));
    const id = element.attributes.get('id');
    if (id) take(byId.get(id));
    const cls = element.attributes.get('class');
    if (cls) for (const c of cls.split(/\s+/)) if (c) take(byClass.get(c.toLowerCase()));
    return [...picked].filter((i) => rules[i]!.selectors.some((s) => ancestorsExist(element, s))).sort((a, b) => a - b).map((i) => rules[i]!);
  };
}

const ruleIndexCache = new WeakMap<CssStylesheet, { key: string; index: RuleIndex }>();

function ruleIndexFor(stylesheet: CssStylesheet, vp: Viewport): RuleIndex {
  const key = `${vp.width}x${vp.height}:${stylesheet.rules.length}`;
  const cached = ruleIndexCache.get(stylesheet);
  if (cached && cached.key === key) return cached.index;

  const ctx: CollectContext = {
    viewport: vp,
    rules: [],
    sourceOrder: 0,
    layerOrder: [],
    currentLayer: null,
    layerMap: new Map(),
    keyframes: new Map(),
  };
  for (const rule of stylesheet.rules) collectStyleRules(rule, ctx);
  const all = bucketRules(ctx.rules, () => true);
  const setsContent = (r: CssStyleRule) => r.declarations.some((d) => d.property === 'content' || d.property === 'all');
  const before = bucketRules(ctx.rules, (r, sel) => selectorPseudoElement(sel) === 'before' && setsContent(r));
  const after = bucketRules(ctx.rules, (r, sel) => selectorPseudoElement(sel) === 'after' && setsContent(r));
  const index: RuleIndex = {
    ctx,
    candidates: all,
    contentCandidates: (element, pseudo) => (pseudo === 'before' ? before : after)(element),
  };
  ruleIndexCache.set(stylesheet, { key, index });
  return index;
}

// ─────────────────────────────────────────────────────────────────────────────
// COMPUTED STYLES
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The style of `element`'s ::before / ::after box (its parent is the element), or null when no
 * rule gives it `content` (no box is generated).
 */
export function computePseudoElementStyles(
  element: StyleableElement,
  pseudo: 'before' | 'after',
  stylesheet: CssStylesheet,
  viewport: Viewport | undefined,
  elementComputed: Map<string, string>,
): Map<string, string> | null {
  const index = ruleIndexFor(stylesheet, viewport ?? DEFAULT_VIEWPORT);
  // No box without `content` (its initial value, normal, generates none for ::before/::after), so the full cascade only
  // runs when a rule that sets it matches. Every element used to run two full pseudo-element cascades: a universal
  // `*::before, *::after { box-sizing: border-box }` (GitHub, most resets) makes every element a candidate. The
  // content-setting rules have their own small index; ~30% of GitHub's style time went here.
  if (!index.contentCandidates(element, pseudo).some((r) => matchesSelectorListForPseudo(element, r.selectors, pseudo))) return null;
  const rules = index.candidates(element).filter((r) => r.selectors.some((sel) => selectorPseudoElement(sel) === pseudo));
  const style = computeComputedStyles(element, stylesheet, viewport, elementComputed, pseudo, rules);
  const content = (style.get('content') ?? 'normal').trim();
  if (content === 'none' || content === 'normal' || style.get('display') === 'none') return null;
  return style;
}

/**
 * The custom properties (--*) of a computed style, collected once per map. Every child scanned its
 * parent's whole computed style for them, three times: on CNN (1,782 custom properties inherited
 * into every element's style) that was millions of map visits per page.
 */
/** Custom properties an element sees: read one by one (var()), or all at once (toMap). */
interface CustomPropSource {
  get(name: string): string | undefined;
  toMap(): ReadonlyMap<string, string>;
}

/**
 * An element's custom properties: its own declarations over its parent's, without copying the
 * parent's. Each element copied all inherited ones before resolving var(): on CNN (1,782 custom
 * properties) that copy was ~6 of ~31 s of style computation. `toMap()` flattens once and is
 * shared by every child that needs the full list.
 */
class CustomPropScope implements CustomPropSource {
  private readonly own = new Map<string, string>();
  private removed: Set<string> | null = null;
  private flat: Map<string, string> | null = null;
  constructor(private readonly parent: CustomPropSource | null) {}
  get(name: string): string | undefined {
    const v = this.own.get(name);
    if (v !== undefined) return v;
    if (this.removed?.has(name)) return undefined;
    return this.parent?.get(name);
  }
  set(name: string, value: string): void {
    this.own.set(name, value);
    this.removed?.delete(name);
    this.flat = null;
  }
  delete(name: string): void {
    this.own.delete(name);
    (this.removed ??= new Set()).add(name);
    this.flat = null;
  }
  toMap(): ReadonlyMap<string, string> {
    if (!this.flat) {
      const m = new Map<string, string>(this.parent?.toMap() ?? undefined);
      if (this.removed) for (const k of this.removed) m.delete(k);
      for (const [k, v] of this.own) m.set(k, v);
      this.flat = m;
    }
    return this.flat;
  }
}

const customPropsCache = new WeakMap<Map<string, string>, CustomPropSource>();
function customPropsOf(computed: Map<string, string>): CustomPropSource {
  let customs = customPropsCache.get(computed);
  if (!customs) {
    // A style not built here (or by an older pass): scan it once.
    const map = new Map<string, string>();
    for (const [prop, val] of computed) if (prop.charCodeAt(0) === 45 && prop.charCodeAt(1) === 45) map.set(prop, val);
    customs = { get: (name) => map.get(name), toMap: () => map };
    customPropsCache.set(computed, customs);
  }
  return customs;
}

export function computeComputedStyles(
  element: StyleableElement,
  stylesheet: CssStylesheet,
  viewport?: Viewport,
  parentComputed?: Map<string, string>,
  pseudo?: 'before' | 'after',
  pseudoRules?: readonly CssStyleRule[],
): Map<string, string> {
  const vp = viewport ?? DEFAULT_VIEWPORT;

  // 1. The stylesheet flattened through media/supports/layers, and its rules bucketed by the key
  //    of each selector's rightmost compound — built once per stylesheet + viewport. This used to
  //    re-flatten every rule and test every selector for every element: Wikipedia's 3,142 rules ×
  //    666 elements took ~4.5 s per page here and ~15 s on a tablet.
  const index = ruleIndexFor(stylesheet, vp);

  // 2. Sort via computeCascade (specificity + source order + layer order).
  const cascade = computeCascade(element, pseudoRules ?? index.candidates(element), index.ctx.layerOrder, index.ctx.layerMap, pseudo);

  // 3. Build custom properties map early (parent + local --* declarations + inline --*)
  //    so we can resolve var() BEFORE shorthand expansion.
  // Inherit from parent first (its custom properties, collected once per parent map).
  const parentCustoms = parentComputed ? customPropsOf(parentComputed) : null;
  const earlyCustomProps = new CustomPropScope(parentCustoms);
  const varScope = earlyCustomProps as unknown as ReadonlyMap<string, string>; // var() only reads .get
  // A CSS-wide keyword on a custom property (CSS Variables §2.2): `initial` makes it invalid, so
  // var() takes its fallback; inherit/unset/revert keep the parent's value. The keyword itself was
  // substituted: `--w: initial; width: var(--w, 7px)` became `width: initial` (auto).
  const setCustom = (prop: string, value: string): void => {
    const k = value.trim().toLowerCase();
    if (k === 'initial') earlyCustomProps.delete(prop);
    else if (k === 'inherit' || k === 'unset' || k === 'revert' || k === 'revert-layer') {
      const inherited = parentCustoms?.get(prop);
      if (inherited === undefined) earlyCustomProps.delete(prop); else earlyCustomProps.set(prop, inherited);
    } else earlyCustomProps.set(prop, value);
  };
  // Apply local --* declarations in cascade order (later wins).
  for (const e of cascade) {
    if (e.property.startsWith('--')) setCustom(e.property, e.value);
  }
  // Also include inline style --* declarations (they override cascade).
  const styleAttr = pseudo ? undefined : element.attributes.get('style'); // inline style is the element's own
  const inlineDecls = styleAttr ? parseInlineDeclarations(styleAttr) : [];
  for (const d of inlineDecls) {
    if (d.property.startsWith('--')) setCustom(d.property, d.value);
  }

  // 4. Resolve var() in all declarations BEFORE shorthand expansion.
  const resolvedDeclarations: CssDeclaration[] = cascade.map((e) => ({
    property: e.property,
    value: e.property.startsWith('--') ? e.value : invalidAtComputedTime(resolveVarReferences(e.value, varScope), e.value),
    important: e.important,
  }));

  // 5. Expand shorthands (var() already resolved, so multi-token values work).
  const longhand = expandShorthands(resolvedDeclarations);

  // Starts from the inherited custom properties (a native map copy; local --* declarations below
  // replace theirs). They were added one by one after the cascade: ~1,800 has/set per element on CNN.
  const computed = new Map<string, string>(parentCustoms?.toMap() ?? undefined);

  // Apply user-agent defaults first. A ::before/::after box gets none of its host's (they made
  // `div::before` a block with the div's margins and `li::before` a second list item).
  const uaDefaults = pseudo ? new Map<string, string>() : getUserAgentDefaults(element.tagName, element.attributes.get('type') ?? '');
  if (!pseudo) {
    for (const [prop, val] of uaDefaults) {
      computed.set(prop, val);
    }
    // Presentational attributes (bgcolor, width, align, cellpadding …) as their CSS hints, above
    // the UA styles and below every author rule (HTML §15.1).
    for (const [prop, val] of presentationalHints(element)) {
      computed.set(prop, val);
    }
    // HTML §15.3.1 `[hidden] { display: none }` and §15.5.4 a closed <details> shows only its
    // first <summary>: both were rendered (hidden banners and menus, collapsed answers).
    if (element.attributes.has('hidden') && (element.attributes.get('hidden') ?? '').toLowerCase() !== 'until-found') {
      computed.set('display', 'none');
    }
    const parent = element.parent;
    if (parent && parent.tagName.toLowerCase() === 'details' && !parent.attributes.has('open')) {
      const firstSummary = parent.children.find((c) => c.tagName.toLowerCase() === 'summary');
      if (element !== firstSummary) computed.set('display', 'none');
    }
    // HTML §15.3.6: dir="rtl"/"ltr" sets direction (inherited), so start/end alignment follows it.
    const dir = element.attributes.get('dir')?.toLowerCase();
    if (dir === 'rtl' || dir === 'ltr') computed.set('direction', dir);
    // HTML §15.5.4: a details' summary is a list item with a ▸ / ▾ marker inside it.
    if (parent && parent.tagName.toLowerCase() === 'details' && element.tagName.toLowerCase() === 'summary') {
      computed.set('display', 'list-item');
      computed.set('list-style-type', parent.attributes.has('open') ? 'disclosure-open' : 'disclosure-closed');
      computed.set('list-style-position', 'inside');
    }
  }

  // Apply declarations in cascade order (later wins because ascending sort).
  for (const decl of longhand) {
    computed.set(decl.property, decl.value);
  }

  // Apply inline styles — split into important and non-important.
  // Per CSS spec, inline !important beats stylesheet !important.
  if (inlineDecls.length > 0) {
    // Resolve var() in inline declarations using the custom properties collected so far.
    // Inline shorthands (style="margin: 0 auto; background: red") are expanded like stylesheet
    // ones; they used to be stored as-is, so layout and paint never saw their longhands.
    const inlineResolved = expandShorthands(inlineDecls.map((d) => ({
      property: cssPropName(d.property),
      value: d.property.startsWith('--') ? d.value : invalidAtComputedTime(resolveVarReferences(d.value, varScope), d.value),
      important: d.important,
    })));
    // Non-important inline styles apply first (override cascade but can be overridden by stylesheet !important)
    for (const decl of inlineResolved) {
      if (!decl.important) {
        computed.set(cssPropName(decl.property), decl.value);
      }
    }
    // Re-apply stylesheet !important declarations that should beat non-important inline.
    for (const decl of longhand) {
      if (decl.important) {
        computed.set(decl.property, decl.value);
      }
    }
    // Finally, inline !important wins over everything.
    for (const decl of inlineResolved) {
      if (decl.important) {
        computed.set(cssPropName(decl.property), decl.value);
      }
    }
  }

  // 6. Process CSS-wide keywords (inherit/initial/unset/revert).
  //    Skip custom properties (--*) — they store raw token values, not keywords.
  const kwCtx: KeywordContext = {
    parentComputed: parentComputed ?? null,
    uaDefaults,
    cascadeEntries: cascade,
    layerOrder: index.ctx.layerOrder,
  };
  processCSSWideKeywords(computed, kwCtx);

  // 7. Inheritance from parent (also inherits custom properties). A Map keeps insertion order, so the entries before
  //    `ownEnd` are this element's own (and its inherited custom properties), the ones up to `inheritedEnd` came
  //    from the parent already computed, and the rest are initial values (step 8). Step 10 resolves only what needs it.
  const ownEnd = computed.size;
  applyInheritance(element, computed, parentComputed ?? null);
  const inheritedEnd = computed.size;

  // 8. Set initial values for properties still unset (already resolved; see resolvedInitial).
  setInitialValues(computed);

  // 9. Custom properties for computed value resolution (var() in inherited values): the inherited
  //    ones plus this element's own, as they came out of the keyword pass (`--x: initial` …).
  //    Rebuilt from a scan of the whole computed style for every element before.
  const customProps = earlyCustomProps;
  const ownCustom = (prop: string): void => {
    const v = computed.get(prop);
    if (v === undefined) customProps.delete(prop); else setCustom(prop, v); // computed keeps the keyword as written
  };
  for (const e of cascade) if (e.property.startsWith('--')) ownCustom(e.property);
  for (const d of inlineDecls) if (d.property.startsWith('--')) ownCustom(d.property);
  customPropsCache.set(computed, customProps); // this element's children inherit exactly these

  // 10. Resolve computed values (named colors → hex, font-size keywords → px, etc.)
  //     var() is already resolved at this point.
  const parentFontSize = resolveParentFontSize(parentComputed);
  const parentFontWeight = resolveParentFontWeight(parentComputed);

  // First pass: resolve color to get the resolved currentcolor value.
  const colorVal = computed.get('color');
  if (colorVal !== undefined) {
    computed.set('color', resolveComputedValue('color', colorVal, { parentFontSize, parentFontWeight, customProperties: varScope }));
  }
  const currentColor = computed.get('color') ?? 'canvastext';

  // Second pass: resolve all remaining values with the resolved currentcolor.
  // The real viewport and root font size: without them, math was evaluated for a 1920 px screen
  // with rem = the parent's size (httpforever's clamp(2.2rem, 6vw, 3rem) logo was 12 px wide).
  if (!parentComputed) rootFontSizePx = 16; // the root's own rem is the initial font size
  const resCtx: ResolutionContext = {
    parentFontSize, parentFontWeight, currentColor, customProperties: varScope,
    viewportWidth: vp.width, viewportHeight: vp.height, rootFontSize: rootFontSizePx,
  };
  resolveAllComputedValues(computed, resCtx, ownEnd, inheritedEnd);
  if (!parentComputed) rootFontSizePx = parseFloat(computed.get('font-size') ?? '') || 16;

  // CSS 2.2 §9.7: an absolutely positioned or floated box is blockified (inline → block,
  // inline-flex → flex …). Nova kept `inline`, so an empty absolutely positioned ::before with a
  // height was a line tall.
  const pos = computed.get('position');
  const fl = computed.get('float');
  // A flex or grid item is blockified too (CSS Display §2.7, Flexbox §4). A `<span>` item stayed
  // inline, so its height was ignored: Python docs' 2px hamburger bar was a 24×20 black square.
  // ponytail: the parent is the DOM parent; a display:contents parent's own parent isn't checked.
  const itemOf = /^(inline-)?(flex|grid)$/.test(parentComputed?.get('display') ?? '');
  if (itemOf || pos === 'absolute' || pos === 'fixed' || (fl !== undefined && fl !== 'none')) {
    const d = computed.get('display') ?? 'inline';
    const blockified = BLOCKIFY[d];
    if (blockified) computed.set('display', blockified);
  }
  // HTML §15.3.8, `!important` there: a <form> straight in a table has no box. The parser put its fields in the cells.
  if (/^form$/i.test(element.tagName) && /^(table|thead|tbody|tfoot|tr)$/i.test(element.parent?.tagName ?? '')) computed.set('display', 'none');
  // <center> centres a table, not the text in it: the cells inherited its alignment.
  if (/^table$/i.test(element.tagName) && /^-(webkit|moz)-/.test(computed.get('text-align') ?? '')) computed.set('text-align', 'start');
  // Fixed layout is for a table with a width of its own (CSS 2.2 §17.5.2.1), not one that a flex or grid container gives it.
  if (computed.get('table-layout') === 'fixed' && (computed.get('width') ?? 'auto') === 'auto') computed.set('table-layout', 'auto');
  // A table with collapsed borders has no padding (CSS 2.2 §17.6.2).
  if (computed.get('border-collapse') === 'collapse' && /^(inline-)?table$/.test(computed.get('display') ?? '')) {
    for (const side of ['top', 'right', 'bottom', 'left']) computed.set(`padding-${side}`, '0px');
  }

  // CSS Sizing 3 §3.2: in the block axis, min-content / max-content / fit-content heights behave as their
  // initial value (height and min-height auto, max-height none). Layout resolved them as lengths, to 0:
  // CNN's sticky header (`height: fit-content; min-height: 40px`) was 40 px tall, not its 318 px of content,
  // so the page started under its 276 px ad slot and the top of the home page was blank on the tablet.
  for (const [prop, initial] of BLOCK_AXIS_SIZES) {
    const v = computed.get(prop);
    if (v !== undefined && INTRINSIC_SIZE_KEYWORD.test(v)) computed.set(prop, initial);
  }

  // CSS Backgrounds §3.3: a border-*-width computes to 0 when its style is none or hidden.
  // Layout and paint read these widths directly; leaving the initial `medium` (3px) here
  // painted a 3px currentColor frame around every box on every page.
  for (const side of ['top', 'right', 'bottom', 'left']) {
    const borderStyle = computed.get(`border-${side}-style`) ?? 'none';
    if (borderStyle === 'none' || borderStyle === 'hidden') computed.set(`border-${side}-width`, '0px');
  }

  return computed;
}

// ─────────────────────────────────────────────────────────────────────────────
// INITIAL VALUES — delegated to property-definitions.ts registry
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Collect all @keyframes rules from a stylesheet into a name-indexed map.
 */
export function collectKeyframes(stylesheet: CssStylesheet): Map<string, CssKeyframesRule> {
  const keyframes = new Map<string, CssKeyframesRule>();
  function walk(rules: readonly CssRule[]): void {
    for (const rule of rules) {
      if (rule.type === 'keyframes') {
        keyframes.set(rule.name, rule);
      } else if (rule.type === 'media' || rule.type === 'supports' || rule.type === 'layer' || rule.type === 'container') {
        walk((rule as any).rules ?? []);
      }
    }
  }
  walk(stylesheet.rules);
  return keyframes;
}

/**
 * Every property layout and paint read, so each computed style has a value for it. Built once: it was an array literal
 * inside setInitialValues, which also copied all ~350 keys of every element's style into an array it never used.
 */
const ALL_PROPERTIES: readonly string[] = [
    'display', 'position', 'float', 'clear', 'box-sizing',
    'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
    'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
    'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
    'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
    'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
    'border-collapse', 'border-spacing',
    'top', 'right', 'bottom', 'left', 'z-index',
    'overflow', 'overflow-x', 'overflow-y', 'overflow-wrap', 'word-break',
    'visibility', 'opacity',
    'color', 'background-color', 'background-image', 'background-repeat',
    'background-attachment', 'background-position', 'background-size',
    'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant',
    'line-height', 'letter-spacing', 'word-spacing',
    'text-align', 'text-align-last', 'text-decoration', 'text-decoration-line',
    'text-decoration-style', 'text-decoration-color',
    'text-transform', 'text-indent', 'text-shadow',
    'white-space', 'direction', 'writing-mode',
    'tab-size', 'hyphens', 'cursor', 'color-scheme', 'accent-color',
    'list-style-type', 'list-style-position', 'list-style-image',
    'caption-side', 'empty-cells', 'table-layout', 'vertical-align',
    'flex-direction', 'flex-wrap', 'flex-grow', 'flex-shrink', 'flex-basis',
    'order', 'justify-content', 'align-items', 'align-self', 'align-content',
    'gap', 'row-gap', 'column-gap',
    'grid-template-columns', 'grid-template-rows', 'grid-template-areas',
    'grid-auto-columns', 'grid-auto-rows', 'grid-auto-flow',
    'grid-column', 'grid-row',
    'transform', 'transform-origin',
    'transition-property', 'transition-duration', 'transition-timing-function', 'transition-delay',
    'animation-name', 'animation-duration', 'animation-timing-function', 'animation-delay',
    'animation-iteration-count', 'animation-direction', 'animation-fill-mode', 'animation-play-state',
    'content', 'resize',
    'outline-width', 'outline-style', 'outline-color',
    'box-shadow', 'clip-path', 'filter',
    'orphans', 'widows', 'quotes',
];

/** Fills every property in ALL_PROPERTIES that is still unset with its initial value. */
function setInitialValues(computed: Map<string, string>): void {
  for (const prop of ALL_PROPERTIES) {
    if (!computed.has(prop)) {
      computed.set(prop, resolvedInitial(prop));
    }
  }
}

/**
 * A property's initial value, resolved once: it is the same keyword or length for every element. Every element
 * resolved ~100 of them again (with the ~50 it inherits, already computed by its parent): ~1 s of Wikipedia's
 * Moon article's style pass. currentcolor and font-size stay as written; they depend on the element.
 */
const resolvedInitials = new Map<string, string>();
function resolvedInitial(prop: string): string {
  let v = resolvedInitials.get(prop);
  if (v === undefined) {
    const raw = getInitialValue(prop);
    v = prop === 'font-size' || /currentcolor|\(/i.test(raw) ? raw : resolveComputedValue(prop, raw);
    resolvedInitials.set(prop, v);
  }
  return v;
}

export function evaluatePrefersReducedMotion(viewport?: Viewport): boolean {
  const vp: Viewport = viewport ?? DEFAULT_VIEWPORT;
  const feature: CssMediaFeature = { name: 'prefers-reduced-motion', value: 'no-preference', range: null };
  return !evaluateMediaFeature(feature, vp);
}
