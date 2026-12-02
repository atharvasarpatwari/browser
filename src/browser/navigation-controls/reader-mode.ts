import type { IDisposable } from '../../app/dependency-container';
import type { DomDocument, DomElement, DomNode } from '../rendering/dom-tree';
import { SKIP_TAGS, isElement, isText, isHidden, textOf, collapse } from '../search/content-extractor';

interface ReaderContent {
  readonly title: string;
  readonly author: string;
  readonly content: string;
  readonly textLength: number;
  readonly readingTimeMinutes: number;
}

interface IReaderMode extends IDisposable {
  enter(doc: DomDocument, baseUrl?: string): ReaderContent | null;
  exit(): void;
  isActive(): boolean;
  getContent(): ReaderContent | null;
  onEvent(handler: ReaderModeEventHandler): () => void;
}

type ReaderModeEventKind = 'entered' | 'exited';
interface ReaderModeEvent {
  readonly kind: ReaderModeEventKind;
  readonly content?: ReaderContent;
}

type ReaderModeEventHandler = (event: ReaderModeEvent) => void;

const WORDS_PER_MINUTE = 200;

/** Tags kept in the reader view. Anything else is unwrapped (children kept); SKIP_TAGS/hidden are dropped. */
const READABLE_TAGS: ReadonlySet<string> = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code',
  'figure', 'figcaption', 'img', 'a', 'em', 'strong', 'b', 'i', 'br', 'hr',
  'sub', 'sup', 'mark', 'time', 'cite', 'q', 'del', 'ins', 'u', 's', 'small', 'abbr',
]);
const VOID_TAGS: ReadonlySet<string> = new Set(['img', 'br', 'hr']);
/** Below this, the <article>/<main> is treated as not a real article (menu stays hidden). */
const MIN_ARTICLE_CHARS = 250;

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/"/g, '&quot;');
}

/** First element with `tag` anywhere under `root`, document order. */
function firstByTag(root: DomNode, tag: string): DomElement | null {
  const stack: DomNode[] = [root];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (isElement(n) && n.tagName === tag) return n;
    for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]!);
  }
  return null;
}

// ponytail: only semantic <article>/<main> is detected as an article root — no block-scoring
// fallback. Upgrade path: add text-density scoring if real pages that lack those tags need reader mode.
function articleRoot(doc: DomDocument): DomElement | null {
  return firstByTag(doc, 'article') ?? firstByTag(doc, 'main');
}

function extractTitle(doc: DomDocument): string {
  const title = firstByTag(doc, 'title');
  if (title) { const s = textOf(title, 300); if (s) return s; }
  const h1 = firstByTag(doc, 'h1');
  if (h1) { const s = textOf(h1, 300); if (s) return s; }
  return '';
}

function extractAuthor(doc: DomDocument): string {
  const stack: DomNode[] = [doc];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (isElement(n)) {
      if (n.tagName === 'meta') {
        const name = (n.attributes.get('name') ?? '').toLowerCase();
        const prop = (n.attributes.get('property') ?? '').toLowerCase();
        if (name === 'author' || prop === 'article:author') {
          const c = n.attributes.get('content');
          if (c) return collapse(c);
        }
      } else if (n.tagName === 'a' && (n.attributes.get('rel') ?? '').toLowerCase().includes('author')) {
        const s = textOf(n, 120);
        if (s) return s;
      }
    }
    for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]!);
  }
  return '';
}

function countWords(text: string): number {
  const clean = collapse(text);
  return clean ? clean.split(' ').length : 0;
}

/** Serialize a node into the reader view: keep READABLE_TAGS, unwrap other containers, drop boilerplate. */
function serializeNode(node: DomNode, out: string[]): void {
  if (isText(node)) {
    if (node.text) out.push(escapeHtml(node.text));
    return;
  }
  if (!isElement(node)) return;
  const tag = node.tagName;
  if (SKIP_TAGS.has(tag) || isHidden(node)) return;

  if (tag === 'img') {
    const src = node.attributes.get('src');
    if (!src) return;
    out.push(`<img src="${escapeAttr(src)}" alt="${escapeAttr(node.attributes.get('alt') ?? '')}">`);
    return;
  }
  if (READABLE_TAGS.has(tag)) {
    if (VOID_TAGS.has(tag)) { out.push(`<${tag}>`); return; }
    if (tag === 'a') {
      const href = node.attributes.get('href');
      out.push(href ? `<a href="${escapeAttr(href)}">` : '<a>');
    } else {
      out.push(`<${tag}>`);
    }
    // ponytail: recursive walk — articles are shallow. Switch to an explicit stack if a real page overflows it.
    for (const child of node.children) serializeNode(child, out);
    out.push(`</${tag}>`);
    return;
  }
  // Non-readable container (div/section/span/table/…): unwrap, keep its children.
  for (const child of node.children) serializeNode(child, out);
}

/**
 * Extract a clean reader article from the engine's parsed DOM, or null when the page isn't an
 * article (no <article>/<main> with enough text). Pure — does not mutate state.
 */
function extractArticle(doc: DomDocument, baseUrl?: string): ReaderContent | null {
  const root = articleRoot(doc);
  if (!root) return null;
  const text = textOf(root, 100_000);
  if (text.length < MIN_ARTICLE_CHARS) return null;

  const out: string[] = [];
  for (const child of root.children) serializeNode(child, out);
  const content = out.join('');
  if (!content.trim()) return null;

  return {
    title: extractTitle(doc) || baseUrl || 'Untitled',
    author: extractAuthor(doc),
    content,
    textLength: text.length,
    readingTimeMinutes: Math.max(1, Math.ceil(countWords(text) / WORDS_PER_MINUTE)),
  };
}

/** Cheap per-page check (no serialization): is there an <article>/<main> with enough text? */
function isReaderable(doc: DomDocument): boolean {
  const root = articleRoot(doc);
  return root !== null && textOf(root, 100_000).length >= MIN_ARTICLE_CHARS;
}

const READER_CSS = `
:root{color-scheme:light dark}
html,body{margin:0;padding:0;background:#fbfbf9;color:#1a1a1a}
.reader{max-width:680px;margin:0 auto;padding:48px 24px 96px;
  font:18px/1.65 Georgia,'Times New Roman',serif}
.reader-title{font-size:2rem;line-height:1.25;margin:0 0 12px;font-weight:700}
.reader-byline{font-size:.95rem;color:#555;margin-bottom:4px}
.reader-meta{font-size:.85rem;color:#888;margin-bottom:32px}
.reader-content p{margin:0 0 1.25em}
.reader-content h1,.reader-content h2,.reader-content h3,.reader-content h4{line-height:1.3;margin:1.6em 0 .5em}
.reader-content img{max-width:100%;height:auto;display:block;margin:1.5em auto;border-radius:6px}
.reader-content figure{margin:1.5em 0}
.reader-content figcaption{font-size:.85rem;color:#888;text-align:center;margin-top:.4em}
.reader-content blockquote{margin:1.5em 0;padding-left:1em;border-left:3px solid #ccc;color:#555}
.reader-content pre{overflow:auto;background:rgba(0,0,0,.05);padding:12px;border-radius:6px;font-size:.9em}
.reader-content a{color:#1a5fb4;text-decoration:underline}
@media (prefers-color-scheme:dark){
  html,body{background:#17171a;color:#e6e6e6}
  .reader-byline{color:#aaa}.reader-meta{color:#888}
  .reader-content blockquote{border-left-color:#444;color:#aaa}
  .reader-content pre{background:rgba(255,255,255,.07)}
  .reader-content a{color:#78aeff}
  .reader-content figcaption{color:#888}
}`;

/** Wrap extracted content in a self-contained reader document (own typography + light/dark). */
function renderReaderHtml(content: ReaderContent, baseUrl?: string): string {
  const base = baseUrl ? `<base href="${escapeAttr(baseUrl)}">` : '';
  const byline = content.author ? `<div class="reader-byline">${escapeHtml(content.author)}</div>` : '';
  return `<!doctype html><html><head><meta charset="utf-8">${base}`
    + `<meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<style>${READER_CSS}</style></head><body><main class="reader">`
    + `<h1 class="reader-title">${escapeHtml(content.title)}</h1>${byline}`
    + `<div class="reader-meta">${content.readingTimeMinutes} min read</div>`
    + `<div class="reader-content">${content.content}</div></main></body></html>`;
}

class ReaderMode implements IReaderMode {
  private active = false;
  private content: ReaderContent | null = null;
  private handlers = new Set<ReaderModeEventHandler>();

  enter(doc: DomDocument, baseUrl?: string): ReaderContent | null {
    const content = extractArticle(doc, baseUrl);
    if (!content) return null;
    this.content = content;
    this.active = true;
    this.emit({ kind: 'entered', content });
    return content;
  }

  exit(): void {
    this.active = false;
    this.content = null;
    this.emit({ kind: 'exited' });
  }

  isActive(): boolean {
    return this.active;
  }

  getContent(): ReaderContent | null {
    return this.content;
  }

  onEvent(handler: ReaderModeEventHandler): () => void {
    this.handlers.add(handler);
    return () => { this.handlers.delete(handler); };
  }

  private emit(event: ReaderModeEvent): void {
    for (const h of this.handlers) {
      try { h(event); } catch { /* swallow */ }
    }
  }

  dispose(): void {
    this.active = false;
    this.content = null;
    this.handlers.clear();
  }
}

export { ReaderMode, WORDS_PER_MINUTE, READABLE_TAGS, extractArticle, renderReaderHtml, isReaderable };
export type { IReaderMode, ReaderContent, ReaderModeEvent, ReaderModeEventKind, ReaderModeEventHandler };
