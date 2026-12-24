import type { DomElement, DomDocument, IDomTree } from './dom-tree';
import { IntersectionObserver, type IntersectionObserverEntry } from './intersection-observer';
import { FrameScheduler } from './frame-scheduler';
import type { IResourceLoader } from '../networking/resource-loader';
import { ImageDecoder } from '../image/decoder';

/** The picture an element shows: an image's src, a video's poster (drawn until it is played). */
const imageSrc = (el: DomElement): string =>
  (el.tagName.toLowerCase() === 'video' ? el.attributes.get('poster') : el.attributes.get('src') ?? el.attributes.get('data-src')) ?? '';

// ─────────────────────────────────────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────────────────────────────────────

export type LoadEventType = 'load' | 'error' | 'abort';

export interface LoadEvent {
  readonly type: LoadEventType;
  readonly target: DomElement;
}

export type LoadEventHandler = (event: LoadEvent) => void;

export interface LazyLoadConfig {
  /** Root margin for the IntersectionObserver (default: "200px"). */
  readonly rootMargin?: string;
  /** Threshold for the IntersectionObserver (default: 0). */
  readonly threshold?: number;
  /** Whether to use a placeholder for unloaded images (default: true). */
  readonly showPlaceholder?: boolean;
  /** Placeholder background color (default: "#f0f0f0"). */
  readonly placeholderColor?: string;
  /** Default viewport dimensions. */
  viewportWidth?: number;
  viewportHeight?: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// LAZY LOADER
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Manages lazy loading of images and iframes via IntersectionObserver.
 *
 * Scans the DOM for elements with `loading="lazy"` and observes them.
 * When an element enters the viewport (plus rootMargin), triggers resource
 * loading and updates the element's imageData/loadingState.
 *
 * For images, generates a placeholder ImageData (solid color) to represent
 * the loaded state. In a real browser this would decode JPEG/PNG/WEBP.
 */
export class LazyLoader {
  private observer: IntersectionObserver | null = null;
  private scheduler: FrameScheduler | null = null;
  private config: Required<LazyLoadConfig>;
  private domTree: IDomTree | null = null;
  private document: DomDocument | null = null;
  private resourceLoader: IResourceLoader | null = null;
  private decoder: ImageDecoder | null = null;
  private baseUrl = '';
  private eventHandlers = new Map<DomElement, Set<LoadEventHandler>>();
  private globalEventHandlers = new Set<LoadEventHandler>();
  private pendingElements = new Set<DomElement>();
  private disposed = false;

  constructor(config?: LazyLoadConfig) {
    this.config = {
      rootMargin: config?.rootMargin ?? '200px',
      threshold: config?.threshold ?? 0,
      showPlaceholder: config?.showPlaceholder ?? true,
      placeholderColor: config?.placeholderColor ?? '#f0f0f0',
      viewportWidth: config?.viewportWidth ?? 1920,
      viewportHeight: config?.viewportHeight ?? 1080,
    };
  }

  // ── Lifecycle ───────────────────────────────────────────────────────

  /**
   * Initialize the lazy loader with a DOM document.
   * Sets up the observer but does NOT auto-observe elements.
   * Use scanForLazyElements() to auto-observe, or observe() for individual elements.
   */
  init(document: DomDocument, domTree: IDomTree, resourceLoader?: IResourceLoader, baseUrl?: string): void {
    this.document = document;
    this.domTree = domTree;
    this.resourceLoader = resourceLoader ?? null;
    this.baseUrl = baseUrl ?? '';
    if (this.resourceLoader) {
      this.decoder = new ImageDecoder();
    }

    this.observer = new IntersectionObserver(
      (entries) => this.handleIntersections(entries),
      {
        root: null,
        rootMargin: this.config.rootMargin,
        threshold: [0, 0.1, 0.5, 1],
      },
    );

    this.observer.setViewport(this.config.viewportWidth, this.config.viewportHeight);
  }

  /**
   * Scan the DOM tree for elements with `loading="lazy"` and start observing.
   */
  scanForLazyElements(node: DomDocument | DomElement): void {
    if (this.disposed || !this.observer) return;

    if (node.nodeType === 'element') {
      const el = node as DomElement;
      if (el.loadingState === 'lazy') {
        this.pendingElements.add(el);
        this.observer.observe(el);
      } else if (el.loadingState === 'none' && (el.tagName.toLowerCase() === 'img' || (el.tagName.toLowerCase() === 'video' && el.attributes.has('poster')))) {
        // Eager images load immediately (placeholder first, async decode
        // kicks off in the background and updates imageData on completion).
        this.loadElement(el);
      }
    }

    for (const child of node.children) {
      if (child.nodeType === 'element') {
        this.scanForLazyElements(child as DomElement);
      }
    }
  }

  /**
   * Observe a specific element for lazy loading (even if not `loading="lazy"`).
   */
  observe(el: DomElement): void {
    if (this.disposed || !this.observer) return;
    if (el.loadingState === 'none') {
      el.loadingState = 'lazy';
    }
    this.pendingElements.add(el);
    this.observer.observe(el);
  }

  /**
   * A script pointed a connected image somewhere new: what was loaded (or failed for want of a src) no longer
   * applies. NPR sets each photo's src after load; those images had failed with no src and stayed blank.
   */
  reload(el: DomElement): void {
    if (this.disposed || el.tagName.toLowerCase() !== 'img') return;
    el.loadingState = 'none';
    if (this.observer && el.attributes.get('loading')?.toLowerCase() === 'lazy') this.observe(el);
    else this.loadElement(el);
  }

  /** Stop observing an element. */
  unobserve(el: DomElement): void {
    this.observer?.unobserve(el);
    this.pendingElements.delete(el);
  }

  /** Update viewport dimensions. */
  setViewport(width: number, height: number): void {
    this.config.viewportWidth = width;
    this.config.viewportHeight = height;
    this.observer?.setViewport(width, height);
  }

  /** Update scroll position. */
  setScroll(x: number, y: number): void {
    this.observer?.setScroll(x, y);
  }

  dispose(): void {
    this.disposed = true;
    this.observer?.disconnect();
    this.observer = null;
    this.pendingElements.clear();
    this.eventHandlers.clear();
    this.globalEventHandlers.clear();
    this.scheduler?.cancel();
    this.scheduler = null;
    this.domTree = null;
    this.document = null;
    this.resourceLoader = null;
    this.decoder = null;
  }

  // ── Event handling ──────────────────────────────────────────────────

  /** Register a load/error handler on a lazy element. */
  onLoad(el: DomElement, handler: LoadEventHandler): void {
    if (!this.eventHandlers.has(el)) this.eventHandlers.set(el, new Set());
    this.eventHandlers.get(el)!.add(handler);
  }

  /** Remove a handler from a lazy element. */
  offLoad(el: DomElement, handler: LoadEventHandler): void {
    this.eventHandlers.get(el)?.delete(handler);
  }

  /** Register a handler invoked for every element load event. */
  onAnyLoad(handler: LoadEventHandler): void {
    this.globalEventHandlers.add(handler);
  }

  /** Remove a global load-event handler. */
  offAnyLoad(handler: LoadEventHandler): void {
    this.globalEventHandlers.delete(handler);
  }

  // ── Intersection handling ───────────────────────────────────────────

  private handleIntersections(entries: readonly IntersectionObserverEntry[]): void {
    for (const entry of entries) {
      if (entry.isIntersecting && this.pendingElements.has(entry.target)) {
        this.loadElement(entry.target);
      }
    }
  }

  // ── Element loading ─────────────────────────────────────────────────

  private loadElement(el: DomElement): void {
    if (el.loadingState === 'loaded' || el.loadingState === 'loading') return;

    el.loadingState = 'loading';
    this.pendingElements.delete(el);
    this.observer?.unobserve(el);

    const tagName = el.tagName.toLowerCase();
    if (tagName === 'img' || tagName === 'video') {
      this.loadImage(el);
    } else if (tagName === 'iframe') {
      this.loadIframe(el);
    } else {
      el.loadingState = 'error';
      this.emit({ type: 'error', target: el });
    }
  }

  private loadImage(el: DomElement): void {
    const src = imageSrc(el);
    if (!src) {
      el.loadingState = 'error';
      this.emit({ type: 'error', target: el });
      return;
    }

    // Resolve explicit width/height from attributes
    const wAttr = el.attributes.get('width');
    const hAttr = el.attributes.get('height');
    const w = wAttr ? parseInt(wAttr, 10) : 0;
    const h = hAttr ? parseInt(hAttr, 10) : 0;

    const box = el.layoutBox;
    const imgW = w > 0 ? w : Math.round(box?.width ?? 0) || 100;
    const imgH = h > 0 ? h : Math.round(box?.height ?? 0) || 100;

    el.naturalWidth = imgW;
    el.naturalHeight = imgH;

    // Without a loader (tests, headless use) a synthetic placeholder stands in. With one, nothing
    // is drawn until the image decodes: the placeholder (a full-size checkerboard filled pixel by
    // pixel) cost ~1.4 s of a CNN render and stayed on screen for every image that failed, as the
    // coloured checkered bars seen on LinkedIn.
    if (!this.resourceLoader || !this.decoder) {
      el.imageData = this.generateImageData(src, imgW, imgH);
      el.loadingState = 'loaded';
      el._dirtyPaint = true;
      this.emit({ type: 'load', target: el });
      return;
    }

    // Attempt real image decoding
    el.loadingState = 'loading';
    this.loadImageAsync(el, src, imgW, imgH);
  }

  private async loadImageAsync(el: DomElement, src: string, fallbackW: number, fallbackH: number): Promise<void> {
    // A later src replaced this request: its result must not overwrite the newer image.
    const stale = (): boolean => imageSrc(el) !== src;
    try {
      const resolvedUrl = this.resolveUrl(src);
      const result = await this.resourceLoader!.loadImage(resolvedUrl);
      if (stale()) return;

      if (result.error || !result.bodyBinary) {
        this.fail(el);
        return;
      }

      // Decode the binary data. No MIME pre-filter: the decoder returns null for what it can't
      // read, and with platform codecs it reads GIF, SVG and AVIF too (the filter dropped them).
      {
        // An SVG is rasterized at its display size in device pixels (raster formats ignore this).
        const dpr = (globalThis as { devicePixelRatio?: number }).devicePixelRatio || 1;
        const box = el.layoutBox, room = (el.parent as DomElement | null)?.layoutBox?.width || this.config.viewportWidth;
        const size = { width: Math.round((box?.width ?? 0) * dpr), height: Math.round((box?.height ?? 0) * dpr), room: Math.round(room * dpr) };
        const decoded = await this.decoder!.decode(result.bodyBinary, result.contentType, size);
        if (stale()) return;
        if (decoded) {
          el.imageData = { data: decoded.data as unknown as ImageDataArray, width: decoded.width, height: decoded.height, colorSpace: 'srgb' };
          el.naturalWidth = decoded.naturalWidth ?? decoded.width;
          el.naturalHeight = decoded.naturalHeight ?? decoded.height;
          el.ratioOnly = decoded.ratioOnly;
          el.loadingState = 'loaded';
          el._dirtyPaint = true;
          this.emit({ type: 'load', target: el });
          return;
        }
      }

      this.fail(el); // unsupported format or decode failure
    } catch {
      if (!stale()) this.fail(el); // network or decode error
    }
  }

  /** A failed image draws nothing and reports `error` (it reported `load` over a placeholder). */
  private fail(el: DomElement): void {
    el.imageData = null;
    el.loadingState = 'error';
    el._dirtyPaint = true;
    this.emit({ type: 'error', target: el });
  }

  private resolveUrl(src: string): string {
    // Already absolute
    if (src.startsWith('http://') || src.startsWith('https://') || src.startsWith('data:')) {
      return src;
    }

    // Try to resolve relative to a base URL stored during init
    if (this.baseUrl) {
      try {
        return new URL(src, this.baseUrl).toString();
      } catch {
        // fall through
      }
    }

    return src;
  }

  private loadIframe(_el: DomElement): void {
    // Iframes would load a nested document — for now just mark as loaded
    _el.loadingState = 'loaded';
    _el._dirtyPaint = true;
    this.emit({ type: 'load', target: _el });
  }

  /**
   * Generate a synthetic ImageData for a source URL.
   * In a real browser this would decode JPEG/PNG/etc.
   * For our purposes, creates a colored rectangle based on the URL hash.
   */
  private generateImageData(src: string, width: number, height: number): ImageData {
    const pixels = new Uint8ClampedArray(width * height * 4);
    const color = this.urlToColor(src);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;

        // Checkerboard pattern with subtle border
        const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
        const isChecker = (Math.floor(x / 20) + Math.floor(y / 20)) % 2 === 0;

        if (isBorder) {
          // 2px dark border
          pixels[idx] = Math.round(color.r * 0.5);
          pixels[idx + 1] = Math.round(color.g * 0.5);
          pixels[idx + 2] = Math.round(color.b * 0.5);
          pixels[idx + 3] = 255;
        } else if (isChecker) {
          pixels[idx] = color.r;
          pixels[idx + 1] = color.g;
          pixels[idx + 2] = color.b;
          pixels[idx + 3] = 255;
        } else {
          // Lighter variant
          pixels[idx] = Math.min(255, Math.round(color.r * 1.2));
          pixels[idx + 1] = Math.min(255, Math.round(color.g * 1.2));
          pixels[idx + 2] = Math.min(255, Math.round(color.b * 1.2));
          pixels[idx + 3] = 255;
        }
      }
    }

    return { data: pixels as unknown as ImageDataArray, width, height, colorSpace: 'srgb' };
  }

  private urlToColor(url: string): { r: number; g: number; b: number } {
    let hash = 0;
    for (let i = 0; i < url.length; i++) {
      hash = url.charCodeAt(i) + ((hash << 5) - hash);
    }
    return {
      r: (hash >> 16) & 0xff,
      g: (hash >> 8) & 0xff,
      b: hash & 0xff,
    };
  }

  private emit(event: LoadEvent): void {
    const handlers = this.eventHandlers.get(event.target);
    if (handlers) {
      for (const h of handlers) {
        try { h(event); } catch (err) {
          console.error('[LazyLoader] Handler error:', err);
        }
      }
    }
    for (const h of this.globalEventHandlers) {
      try { h(event); } catch (err) {
        console.error('[LazyLoader] Global handler error:', err);
      }
    }
  }
}

export type { IntersectionObserverEntry, IntersectionObserver };
