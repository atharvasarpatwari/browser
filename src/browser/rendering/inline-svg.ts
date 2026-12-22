/**
 * Inline `<svg>` drawn through the platform's SVG decoder.
 *
 * The engine has no vector renderer, so inline SVG (logos, icons) painted nothing. Each outermost
 * `<svg>` with a box is serialized as a standalone image (case restored, `currentColor` and the
 * inherited fill/stroke resolved), rasterized at its box size × DPR by the same decoder `<img>`
 * uses, and painted as the element's image.
 * Redrawn when shown, resized, recoloured or edited by a script.
 */
import type { DomElement, DomNode } from './dom-tree';
import { getInitialValue, isInheritedProperty } from './css5/property-definitions';
import { resolveVarReferences } from './css5/computed-value-resolver';

/** HTML lowercases names; SVG needs them back (HTML spec, "adjust SVG attributes / tag names"). */
const CASED = new Map(
  ('attributeName attributeType baseFrequency baseProfile calcMode clipPathUnits diffuseConstant edgeMode filterUnits ' +
   'glyphRef gradientTransform gradientUnits kernelMatrix kernelUnitLength keyPoints keySplines keyTimes lengthAdjust ' +
   'limitingConeAngle markerHeight markerUnits markerWidth maskContentUnits maskUnits numOctaves pathLength ' +
   'patternContentUnits patternTransform patternUnits pointsAtX pointsAtY pointsAtZ preserveAlpha preserveAspectRatio ' +
   'primitiveUnits refX refY repeatCount repeatDur requiredExtensions requiredFeatures specularConstant ' +
   'specularExponent spreadMethod startOffset stdDeviation stitchTiles surfaceScale systemLanguage tableValues targetX ' +
   'targetY textLength viewBox viewTarget xChannelSelector yChannelSelector zoomAndPan ' +
   'altGlyph altGlyphDef altGlyphItem animateColor animateMotion animateTransform clipPath feBlend feColorMatrix ' +
   'feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow ' +
   'feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode feMorphology feOffset ' +
   'fePointLight feSpecularLighting feSpotLight feTile feTurbulence foreignObject glyphRef linearGradient ' +
   'radialGradient textPath').split(' ').map((n) => [n.toLowerCase(), n] as const),
);
const cased = (name: string): string => CASED.get(name) ?? name;

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function serializeChildren(el: DomElement): string {
  let out = '';
  for (const child of el.children) {
    if (child.nodeType === 'text') out += esc((child as DomNode & { text?: string }).text ?? '');
    else if (child.nodeType === 'element') out += serializeElement(child as DomElement);
  }
  return out;
}

/** What a shape's stylesheet rules set. An image has no stylesheet, so they are written on the element. */
const SHAPE_PROPS = ['stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'fill', 'opacity', 'transform', 'transform-origin'];

/**
 * `prop:value` for each SHAPE_PROPS value the cascade gave `el` that differs from what it would have anyway
 * (the parent's value for an inherited property, the initial value otherwise): a shape styled only by its
 * attributes gets nothing, so the attributes still apply. A style rule beats a presentation attribute, as in a browser.
 * It was not written at all, so `nav>button>svg line { stroke: currentColor }` (a hamburger icon) drew nothing.
 */
function ruleStyle(el: DomElement): string {
  const cs = el.computedStyle;
  if (!cs) return '';
  const parent = (el.parent as DomElement | null)?.computedStyle;
  const out: string[] = [];
  for (const p of SHAPE_PROPS) {
    const v = cs.get(p);
    if (!v || v === 'initial') continue;
    const base = isInheritedProperty(p) ? parent?.get(p) ?? getInitialValue(p) : getInitialValue(p);
    if (v !== base) out.push(`${p}:${v}`);
  }
  return out.join(';');
}

function serializeElement(el: DomElement, extra = '', defs = ''): string {
  const tag = cased(el.tagName.toLowerCase());
  if (tag === 'script' || tag === 'foreignObject') return '';
  let attrs = '';
  let own = '';
  for (const [k, v] of el.attributes) {
    // A var() in an attribute (`fill="var(--masthead-nav-link-text)"`) is the page's value: the image has no page
    // variables, so the fill failed and the Guardian's white logo was drawn black.
    const val = v.includes('var(') && el.computedStyle ? resolveVarReferences(v, el.computedStyle) : v;
    if (k === 'style' && !extra) own = val; else attrs += ` ${cased(k)}="${esc(val)}"`;
  }
  // The root's style comes in `extra`; a shape's is its rules' values, then its own style attribute (which wins).
  const style = extra ? '' : [ruleStyle(el), own].filter(Boolean).join(';');
  return `<${tag}${attrs}${style ? ` style="${esc(style)}"` : ''}${extra}>${defs}${serializeChildren(el)}</${tag}>`;
}

/**
 * The elements outside `svg` that its `<use href="#id">`s point at (an icon sprite elsewhere in the page), and those
 * they point at in turn. The image is a standalone document, so without them it drew nothing: NPR's play buttons.
 * ponytail: walks the page once per such reference; index the ids if pages with many sprite icons get slow.
 */
function externalRefs(svg: DomElement): DomElement[] {
  const refs = (el: DomElement, out: string[]): string[] => {
    const href = el.tagName.toLowerCase() === 'use' ? el.attributes.get('href') ?? el.attributes.get('xlink:href') : undefined;
    if (href?.startsWith('#')) out.push(href.slice(1));
    for (const c of el.children) if (c.nodeType === 'element') refs(c as DomElement, out);
    return out;
  };
  const byId = (n: DomNode, id: string): DomElement | null => {
    if (n.nodeType === 'element' && (n as DomElement).attributes.get('id') === id) return n as DomElement;
    for (const c of (n as DomElement).children ?? []) { const f = byId(c, id); if (f) return f; }
    return null;
  };
  let top: DomNode = svg;
  while (top.parent) top = top.parent;
  const todo = refs(svg, []);
  const seen = new Set<string>();
  const found: DomElement[] = [];
  while (todo.length > 0) {
    const id = todo.pop()!;
    if (seen.has(id) || byId(svg, id)) continue;
    seen.add(id);
    const el = byId(top, id);
    if (el) { found.push(el); refs(el, todo); }
  }
  return found;
}

/**
 * The `<svg>` as a standalone document `width` × `height` px. An image has no CSS context, so the
 * colour and the inherited fill/stroke the page gave it go on the root.
 */
export function serializeInlineSvg(svg: DomElement, width: number, height: number): string {
  const style = svg.computedStyle;
  const root: DomElement = {
    ...svg,
    attributes: new Map([...svg.attributes].filter(([k]) => !['width', 'height', 'style', 'xmlns', 'class'].includes(k))),
  };
  const css = ['color', 'fill', 'stroke', 'stroke-width', 'opacity']
    .map((p) => [p, style?.get(p)] as const)
    .filter(([, v]) => v && v !== 'initial')
    .map(([p, v]) => `${p}:${v}`).join(';');
  const ns = ' xmlns="http://www.w3.org/2000/svg"';
  const extra = `${ns} width="${width}" height="${height}"${css ? ` style="${esc(css)}"` : ''}`;
  const defs = externalRefs(svg).map((el) => serializeElement(el)).join('');
  const out = serializeElement(root, extra, defs ? `<defs>${defs}</defs>` : '');
  // xlink:href needs its namespace declared in a standalone document, which HTML never asked for: the image failed to parse.
  return out.includes(' xlink:') && !out.includes('xmlns:xlink') ? out.replace(ns, `${ns} xmlns:xlink="http://www.w3.org/1999/xlink"`) : out;
}

/** Outermost `<svg>` elements in document order. */
function outermostSvgs(nodes: readonly DomNode[], out: DomElement[] = []): DomElement[] {
  for (const node of nodes) {
    if (node.nodeType !== 'element') continue;
    const el = node as DomElement;
    if (el.tagName.toLowerCase() === 'svg') out.push(el);
    else outermostSvgs(el.children, out);
  }
  return out;
}

export type SvgDecode = (markup: string) => Promise<{ data: Uint8ClampedArray; width: number; height: number } | null>;

/** The size and colour each svg was last rasterized at: it is redrawn when they change. */
const rasterKeys = new WeakMap<DomElement, string>();

/** A script changed `node`: if it is inside an `<svg>`, that svg is redrawn on the next pass. */
export function invalidateInlineSvgAt(node: DomNode | null): void {
  let svg: DomElement | null = null;
  for (let n = node; n; n = n.parent) {
    if (n.nodeType === 'element' && (n as DomElement).tagName.toLowerCase() === 'svg') svg = n as DomElement;
  }
  if (svg) rasterKeys.delete(svg);
}

/**
 * Rasterizes every laid-out inline `<svg>` into its `imageData`. Returns how many were drawn.
 * Called after load and after each reflow frame: svgs hidden at load (a theme button's other
 * icons), inserted by scripts, resized or recoloured (currentColor) were never drawn again.
 */
export async function renderInlineSvgs(root: readonly DomNode[], decode: SvgDecode, dpr: number): Promise<number> {
  const jobs = outermostSvgs(root).map(async (svg) => {
    const box = svg.layoutBox;
    if (!box || box.width <= 0 || box.height <= 0 || svg.computedStyle?.get('display') === 'none') return 0;
    const w = Math.max(1, Math.round((box.width - box.borderLeft - box.borderRight - box.paddingLeft - box.paddingRight) * dpr));
    const h = Math.max(1, Math.round((box.height - box.borderTop - box.borderBottom - box.paddingTop - box.paddingBottom) * dpr));
    const key = `${w}x${h} ${svg.computedStyle?.get('color') ?? ''}`;
    if (rasterKeys.get(svg) === key) return 0;
    rasterKeys.set(svg, key);
    try {
      const img = await decode(serializeInlineSvg(svg, w, h));
      if (!img) return 0;
      svg.imageData = { data: img.data as unknown as ImageDataArray, width: img.width, height: img.height, colorSpace: 'srgb' } as ImageData;
      svg.loadingState = 'loaded';
      svg._dirtyPaint = true;
      return 1;
    } catch {
      return 0; // an SVG the platform can't read stays blank, as before
    }
  });
  return (await Promise.all(jobs)).reduce<number>((a, b) => a + b, 0);
}
