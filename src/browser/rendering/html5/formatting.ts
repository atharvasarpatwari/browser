/**
 * @file html5/formatting.ts
 * Active Formatting Elements list (§13.2.6.4)
 *
 * Maintains the list of active formatting elements (<a>, <b>, <i>, etc.)
 * used by the adoption agency algorithm and reconstruction.
 */

import type { HtmlElement, MutableElement } from './dom';
import { MARKER, FORMATTING_ELEMENTS } from './constants';

type FormattingEntry = HtmlElement | typeof MARKER;

export class ActiveFormattingElements {
  private entries: FormattingEntry[] = [];

  /**
   * Push a formatting element onto the list.
   * If the last 3 entries (before this one) have the same tag name and
   * identical attributes, remove the oldest to enforce the "at most 3"
   * rule (§13.2.6.4 step 4).
   */
  push(el: HtmlElement): void {
    const count = this.entries.length;
    if (count >= 3) {
      let same = 0;
      for (let i = count - 1; i >= count - 3; i--) {
        const entry = this.entries[i];
        if (
          entry !== MARKER &&
          (entry as HtmlElement).tagName === el.tagName &&
          attrsEqual((entry as HtmlElement).attributes, el.attributes)
        ) {
          same++;
        } else {
          break;
        }
      }
      if (same === 3) {
        // Remove the oldest of the matching three
        const removeIdx = count - 3;
        this.entries.splice(removeIdx, 1);
      }
    }
    this.entries.push(el);
  }

  remove(el: HtmlElement): void {
    const idx = this.entries.indexOf(el);
    if (idx >= 0) this.entries.splice(idx, 1);
  }

  /** Remove the last entry with the given tag name (stopping at markers). */
  removeLast(tagName: string): void {
    const lower = tagName.toLowerCase();
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i];
      if (entry === MARKER) break;
      if ((entry as HtmlElement).tagName === lower) {
        this.entries.splice(i, 1);
        return;
      }
    }
  }

  /** Check if a tag name exists in the list (stopping at markers). */
  has(tagName: string): boolean {
    const lower = tagName.toLowerCase();
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i];
      if (entry === MARKER) return false;
      if ((entry as HtmlElement).tagName === lower) return true;
    }
    return false;
  }

  /** Check if a specific element is in the list (stopping at markers). */
  hasElement(el: HtmlElement): boolean {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i];
      if (entry === MARKER) return false;
      if (entry === el) return true;
    }
    return false;
  }

  indexOf(el: HtmlElement): number {
    return this.entries.indexOf(el);
  }

  /** Pop all entries from the end until (and including) the last marker. */
  clearUpToMarker(): void {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i];
      this.entries.pop();
      if (entry === MARKER) break;
    }
  }

  clear(): void {
    this.entries.length = 0;
  }

  pushMarker(): void {
    this.entries.push(MARKER);
  }

  get length(): number {
    return this.entries.length;
  }

  get last(): HtmlElement | null {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i];
      if (entry !== MARKER) return entry as HtmlElement;
    }
    return null;
  }

  /** Get the raw entries array (for iteration). */
  get array(): readonly FormattingEntry[] {
    return this.entries;
  }

  /**
   * Reconstruct the active formatting elements (§13.2.6.4): the last ones, back to a marker or one that is still open, are
   * opened again. (It began after the first one that was not open, so nothing ever was: `<p><b>one</p>two` lost its bold.)
   */
  reconstruct(
    openElementsContains: (el: HtmlElement) => boolean,
    createAndInsert: (el: HtmlElement) => HtmlElement,
  ): void {
    let i = this.entries.length;
    while (i > 0 && this.entries[i - 1] !== MARKER && !openElementsContains(this.entries[i - 1] as HtmlElement)) i--;
    for (; i < this.entries.length; i++) this.entries[i] = createAndInsert(this.entries[i] as HtmlElement);
  }
}

/** Compare two ReadonlyMaps for equality. */
function attrsEqual(
  a: ReadonlyMap<string, string>,
  b: ReadonlyMap<string, string>,
): boolean {
  if (a.size !== b.size) return false;
  let equal = true;
  a.forEach((val, key) => {
    if (equal && b.get(key) !== val) equal = false;
  });
  return equal;
}
