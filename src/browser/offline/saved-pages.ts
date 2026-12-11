/**
 * @file src/browser/offline/saved-pages.ts
 *
 * "Save page" for offline reading: a self-contained HTML copy of the page as it is on screen (the DOM after
 * its scripts ran). Scripts, frames and event handlers are dropped, links made absolute, stylesheets inlined
 * as <style>, and images inlined as data: URLs up to a size cap. The Android app stores the result as a file
 * and the engine draws it with scripts off (`nova://saved?id=…`).
 */

import type { DomDocument, DomElement, DomNode } from '../rendering/dom-tree';

/** What the snapshot needs from the network layer (normally served from the cache the page just filled). */
export interface SnapshotLoader {
  loadStylesheet(url: string): Promise<string>;
  loadImage(url: string): Promise<{ readonly contentType: string; readonly bodyBinary: Uint8Array | null; readonly error: string | null }>;
}

export interface PageSnapshot {
  readonly url: string;
  readonly title: string;
  readonly html: string;
}

/** An image larger than this keeps its address (it shows only when online). */
export const MAX_IMAGE_BYTES = 300 * 1024;
/** Images inlined per page, in total. */
export const MAX_PAGE_IMAGE_BYTES = 8 * 1024 * 1024;

const DROPPED_TAGS = new Set(['script', 'noscript', 'iframe', 'frame', 'frameset', 'object', 'embed', 'base', 'template', 'portal']);
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW_TEXT_TAGS = new Set(['style', 'xmp', 'noembed', 'noframes', 'plaintext']);
const URL_ATTRS = new Set(['href', 'src', 'action', 'poster', 'cite', 'formaction']);

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s: string): string => escapeHtml(s).replace(/"/g, '&quot;');

function absolute(value: string, base: string): string | null {
  try { return new URL(value.trim(), base).href; } catch { return null; }
}

/** `url(...)` inside CSS made absolute against the stylesheet's own address. */
function absoluteCssUrls(css: string, base: string): string {
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (whole, q: string, u: string) => {
    if (/^(data:|#)/i.test(u.trim())) return whole;
    const abs = absolute(u, base);
    return abs ? `url(${q}${abs}${q})` : whole;
  });
}

function base64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function textOf(n: DomNode): string {
  if (n.nodeType === 'text') return (n as DomNode & { text?: string }).text ?? '';
  return n.children.map(textOf).join('');
}

function findFirst(n: DomNode, tag: string): DomElement | null {
  if (n.nodeType === 'element' && (n as DomElement).tagName.toLowerCase() === tag) return n as DomElement;
  for (const c of n.children) { const f = findFirst(c, tag); if (f) return f; }
  return null;
}

/** The first address of a `srcset` (`a.jpg 1x, b.jpg 2x`). */
const firstSrcset = (srcset: string): string => srcset.trim().split(/\s+/)[0]?.replace(/,$/, '') ?? '';

/**
 * Builds the offline copy of `doc` (loaded from `pageUrl`). `savedAt` is shown in a banner at the top.
 */
export async function snapshotPage(doc: DomDocument, pageUrl: string, loader: SnapshotLoader, savedAt = Date.now()): Promise<PageSnapshot> {
  const baseHref = findFirst(doc, 'base')?.attributes.get('href');
  const base = (baseHref && absolute(baseHref, pageUrl)) || pageUrl;
  const titleEl = findFirst(doc, 'title');
  const title = (titleEl ? textOf(titleEl).trim() : '') || pageUrl;

  // Fetch what gets inlined first (in parallel), then write the HTML in one pass.
  const sheets = new Map<string, Promise<string | null>>();
  const images = new Map<string, Promise<string | null>>();
  let imageBytes = 0;
  const collect = (n: DomNode): void => {
    if (n.nodeType !== 'element') { n.children.forEach(collect); return; }
    const el = n as DomElement;
    const tag = el.tagName.toLowerCase();
    if (DROPPED_TAGS.has(tag)) return;
    if (tag === 'link' && /(^|\s)stylesheet(\s|$)/i.test(el.attributes.get('rel') ?? '')) {
      const href = absolute(el.attributes.get('href') ?? '', base);
      if (href && !sheets.has(href)) sheets.set(href, loader.loadStylesheet(href).then((css) => absoluteCssUrls(css, href), () => null));
    }
    if (tag === 'img') {
      const src = imageSrc(el, base);
      if (src && !src.startsWith('data:') && !images.has(src)) {
        images.set(src, loader.loadImage(src).then((r) => {
          const bytes = r.bodyBinary;
          if (r.error || !bytes || bytes.length > MAX_IMAGE_BYTES || imageBytes + bytes.length > MAX_PAGE_IMAGE_BYTES) return null;
          imageBytes += bytes.length;
          return `data:${(r.contentType.split(';')[0] || 'image/png').trim()};base64,${base64(bytes)}`;
        }, () => null));
      }
    }
    el.children.forEach(collect);
  };
  collect(doc);
  const sheetText = new Map<string, string | null>();
  for (const [u, p] of sheets) sheetText.set(u, await p);
  const imageData = new Map<string, string | null>();
  for (const [u, p] of images) imageData.set(u, await p);

  const write = (n: DomNode, raw: boolean): string => {
    if (n.nodeType === 'text') { const t = (n as DomNode & { text?: string }).text ?? ''; return raw ? t : escapeHtml(t); }
    if (n.nodeType !== 'element') return n.children.map((c) => write(c, false)).join('');
    const el = n as DomElement;
    const tag = el.tagName.toLowerCase();
    if (DROPPED_TAGS.has(tag)) return '';
    if (tag === 'meta' && el.attributes.has('http-equiv')) return ''; // no refresh / CSP from the original page
    if (tag === 'link') {
      if (!/(^|\s)stylesheet(\s|$)/i.test(el.attributes.get('rel') ?? '')) return ''; // preload, icon, manifest…
      const href = absolute(el.attributes.get('href') ?? '', base);
      const css = href ? sheetText.get(href) : null;
      if (!css) return '';
      const media = el.attributes.get('media');
      return `<style${media ? ` media="${escapeAttr(media)}"` : ''}>${css.replace(/<\/style/gi, '<\\/style')}</style>`;
    }
    let html = `<${tag}`;
    for (const [k, v] of el.attributes) {
      const name = k.toLowerCase();
      if (name.startsWith('on') || name === 'srcset' || name === 'sizes' || name === 'integrity' || name === 'nonce') continue;
      let value = v;
      if (tag === 'img' && name === 'src') value = imageData.get(imageSrc(el, base) ?? '') ?? imageSrc(el, base) ?? v;
      else if (URL_ATTRS.has(name)) {
        if (/^\s*javascript:/i.test(v)) continue;
        value = v.startsWith('#') || v.startsWith('data:') ? v : absolute(v, base) ?? v;
      } else if (name === 'style') value = absoluteCssUrls(v, base);
      html += ` ${name}="${escapeAttr(value)}"`;
    }
    if (tag === 'img' && !el.attributes.has('src')) {
      const src = imageSrc(el, base);
      if (src) html += ` src="${escapeAttr(imageData.get(src) ?? src)}"`;
    }
    html += '>';
    if (VOID_TAGS.has(tag)) return html;
    const inner = el.children.map((c) => write(c, RAW_TEXT_TAGS.has(tag))).join('');
    if (tag === 'head') return `${html}<meta charset="utf-8">${inner}</${tag}>`;
    if (tag === 'body') return `${html}${banner(pageUrl, savedAt)}${inner}</${tag}>`;
    return `${html}${inner}</${tag}>`;
  };

  const root = doc.htmlElement;
  const body = root ? write(root, false) : `<html><head><meta charset="utf-8"></head><body>${banner(pageUrl, savedAt)}${doc.children.map((c) => write(c, false)).join('')}</body></html>`;
  return { url: pageUrl, title, html: `<!DOCTYPE html>${body}` };
}

function imageSrc(el: DomElement, base: string): string | null {
  const raw = el.attributes.get('src') || firstSrcset(el.attributes.get('srcset') ?? '') || el.attributes.get('data-src') || '';
  if (!raw) return null;
  return raw.startsWith('data:') ? raw : absolute(raw, base);
}

function banner(url: string, savedAt: number): string {
  const when = new Date(savedAt).toLocaleString();
  return `<div style="all:initial;display:block;font:13px/1.4 system-ui,sans-serif;background:#fff8e1;color:#5d4200;padding:8px 12px;border-bottom:1px solid #f0d78c;word-break:break-all">`
    + `Saved page · ${escapeHtml(when)} · <a href="${escapeAttr(url)}" style="color:#5d4200">${escapeHtml(url)}</a></div>`;
}
