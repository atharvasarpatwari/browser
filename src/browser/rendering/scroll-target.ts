import type { DomDocument, DomElement, DomNode } from './dom-tree';
import { overflowClipRect } from './clip';
import { resolveMathFunctions } from './css5/math-functions';
import { descendants } from './form-controls';
import { inFixedBox } from './layout-engine';
import { parseLength, resolveFontSize } from './positioning';

/** The `block` option of scrollIntoView(). */
export type ScrollBlock = 'start' | 'center' | 'end' | 'nearest';

/** A page without an <html> tag has its body for its root: the parser does not add the element. */
const rootOf = (document: DomDocument | null): DomElement | null => document?.htmlElement ?? document?.bodyElement ?? null;

/**
 * The element an address points at on its page (HTML §7.4.6.4): one with the #fragment as its id, else an <a> with that
 * name. The root element stands for the top of the page: no #fragment, "#" and "#top". Null: the page has no such place.
 */
export function fragmentTarget(document: DomDocument | null, url: string): DomElement | null {
  const root = rootOf(document);
  const at = url.indexOf('#');
  const written = at < 0 ? '' : url.slice(at + 1);
  if (!root || !written) return root;
  let decoded = written;
  try { decoded = decodeURIComponent(written); } catch { /* "#50%" */ }
  const elements = [root, ...descendants(root)];
  for (const name of [written, decoded]) {
    const found = elements.find((el) => el.attributes.get('id') === name)
      ?? elements.find((el) => el.tagName.toLowerCase() === 'a' && el.attributes.get('name') === name);
    if (found) return found;
  }
  return decoded.toLowerCase() === 'top' ? root : null;
}

/**
 * How far the page scrolls to bring an element to the start, centre or end of the screen, or the nearest way onto it.
 * Null if it has no place on the page on screen: removed, display:none, in an iframe, or in a fixed box.
 */
export function offsetTo(
  el: DomElement, block: ScrollBlock, scroll: { document: DomDocument | null; y: number; viewportHeight: number },
): number | null {
  const chain: DomElement[] = [];
  for (let n: DomNode | null = el; n?.nodeType === 'element'; n = n.parent) chain.push(n as DomElement);
  const root = chain[chain.length - 1]!;
  if (root !== rootOf(scroll.document) || inFixedBox(el)) return null;
  if (chain.some((n) => n.computedStyle?.get('display') === 'none')) return null;
  if (el === root && block === 'start') return 0;

  // A table row or a display:contents element has no box: it is where its first child with one is.
  let box = el.layoutBox ?? descendants(el).find((n) => n.layoutBox)?.layoutBox;
  if (!box) return null;
  // Nova does not scroll a box within the page: what such a box, or a closed one, hides is as near as the box itself.
  for (const around of chain.slice(1)) {
    const clip = overflowClipRect(around);
    if (clip && (box.y > clip.y + clip.h || box.y + box.height < clip.y)) box = around.layoutBox!;
  }

  const start = box.y - roomAbove(el, 'scroll-margin', root, scroll.viewportHeight) - roomAbove(root, 'scroll-padding', root, scroll.viewportHeight);
  const end = box.y + box.height - scroll.viewportHeight;
  if (block === 'start') return start;
  if (block === 'end') return end;
  if (block === 'center') return (start + end) / 2;
  // Between the two it is all on screen, or fills it.
  return Math.min(Math.max(scroll.y, Math.min(start, end)), Math.max(start, end));
}

/** The room a page asks for above a target, for a header that stays on screen, in px. ponytail: only at the top. */
function roomAbove(el: DomElement, prop: 'scroll-margin' | 'scroll-padding', root: DomElement, viewportHeight: number): number {
  const style = el.computedStyle;
  const raw = style?.get(`${prop}-top`) ?? style?.get(`${prop}-block-start`) ?? style?.get(prop);
  if (!style || !raw) return 0;
  const fontSize = resolveFontSize(style);
  const rootFontSize = resolveFontSize(root.computedStyle ?? style);
  const px = resolveMathFunctions(raw, { fontSize, rootFontSize, viewportHeight, percentageBasis: viewportHeight });
  const { kind, value } = parseLength(px.trim().split(/\s+/)[0], fontSize, 0);
  return kind === 'percent' ? (value / 100) * viewportHeight : value; // % and vh
}
