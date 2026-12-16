import type { IDisposable } from '../../app/dependency-container';
import type { DomElement } from '../rendering/dom-tree';
import type { ILayoutEngine } from '../rendering/layout-engine';
import type { ResourceLoader } from '../networking/resource-loader';
import type { ICacheManager } from '../networking/cache-manager';
import type { ITrackerBlocker } from '../security/tracker-blocker';
import type { IAdBlocker } from '../security/ad-blocker';
import type { ICorsService } from '../media/cors';
import type { SecurityLayer } from '../media/security-layer';

type MatchHighlight = {
  readonly offset: number;
  readonly length: number;
  readonly class: string;
};

type SearchQuery = {
  readonly term: string;
  readonly caseSensitive: boolean;
  readonly regex: boolean;
};

export class FindController implements IDisposable {
  private allMatches: Array<{ offset: number; length: number; element: Element }> = [];
  private currentMatchIndex = -1;
  private highlightedElements: Element[] = [];

  constructor() {}

  async find(query: string, caseSensitive = false, regex = false): Promise<void> {
    this.allMatches.length = 0;
    this.currentMatchIndex = -1;
    this.clearHighlightAll();

    if (!query.trim()) {
      return;
    }

    // Simple text-based find for now
    const text = document.body.textContent || '';
    const matches = this.searchText(text, query, caseSensitive, regex);

    if (matches.length === 0) {
      return;
    }

    // Store match positions
    this.allMatches = matches.map(m => ({
      offset: m.offset,
      length: m.length,
      element: document.body,
    }));

    if (this.allMatches.length > 0) {
      this.currentMatchIndex = 0;
      this.highlightMatch(this.currentMatchIndex);
    }
  }

  private searchText(
    text: string,
    query: string,
    caseSensitive: boolean,
    regex: boolean
  ): Array<{ offset: number; length: number }> {
    const results: Array<{ offset: number; length: number }> = [];
    const flags = caseSensitive ? '' : 'i';
    const pattern = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regexObj = new RegExp(pattern, flags);

    let match: RegExpExecArray | null;
    while ((match = regexObj.exec(text)) !== null) {
      results.push({
        offset: match.index,
        length: match[0].length,
      });
      regexObj.lastIndex = match.index + match[0].length;
    }

    return results;
  }

  private highlightMatch(index: number): void {
    const match = this.allMatches[index];
    if (!match) return;

    const element = match.element as HTMLElement;
    const style = document.createElement('style');
    style.textContent = '.nova-find-highlight { background-color: #ffff99; color: #000; padding: 0 2px; border-radius: 2px; }';
    document.head.appendChild(style);

    const before = element.textContent?.substring(0, match.offset) || '';
    const matched = element.textContent?.substring(match.offset, match.offset + match.length) || '';
    const after = element.textContent?.substring(match.offset + match.length) || '';

    const span = document.createElement('span');
    span.className = 'nova-find-highlight';
    span.textContent = matched;
    element.innerHTML = `${before}${span.innerHTML}${after}`;

    this.highlightedElements.push(element);
  }

  private clearHighlightAll(): void {
    for (const el of this.highlightedElements) {
      const existing = el.querySelector('.nova-find-highlight');
      if (existing) existing.parentNode?.replaceChild(document.createTextNode(existing.textContent || ''), existing);
    }
    this.highlightedElements = [];
  }

  nextMatch(direction: 'next' | 'prev' = 'next'): void {
    if (this.allMatches.length === 0) return;

    if (direction === 'next') {
      this.currentMatchIndex = (this.currentMatchIndex + 1) % this.allMatches.length;
    } else {
      this.currentMatchIndex = (this.currentMatchIndex - 1 + this.allMatches.length) % this.allMatches.length;
    }

    this.clearHighlightAll();
    if (this.allMatches[this.currentMatchIndex]) {
      this.highlightMatch(this.currentMatchIndex);
    }
  }

  prevMatch(): void {
    this.nextMatch('prev');
  }

  dispose(): void {
    this.clearHighlightAll();
  }
}