import type { IDisposable } from '../../app/dependency-container';
import type { IBrowserEngine, EngineEvent, PageLoadSession } from '../../browser/engine/browser-engine';
import type { IContentRenderer } from './content-renderer/content-renderer';
import type { IPaintEngine } from '../../browser/rendering/paint-engine';
import type { DomDocument } from '../../browser/rendering/dom-tree';
import { NavigationType } from '../../browser/navigation/navigation-controller';
import type { INavigationController, NavigationEvent } from '../../browser/navigation/navigation-controller';
import { isEngineRendered } from '../../browser/navigation/router';

interface INavigationFetcher extends IDisposable {
  start(): void;
  stop(): void;
}

class NavigationFetcher implements INavigationFetcher {
  private readonly engine: IBrowserEngine;
  private readonly contentRenderer: IContentRenderer;
  private readonly paintEngine: IPaintEngine;
  private readonly navController: INavigationController;
  private disposed = false;
  /** Where the reader last had each history entry, so Back / Forward and a reload return to the same place. */
  private readonly scrolls = new Map<string, number>();
  /** The page on screen: its entry, its document, and the offset it was last put at or scrolled to. */
  private shownEntryId = '';
  private shownDocument: DomDocument | null = null;
  private shownAt = 0;
  /** The entry navigated to last: on screen, or still loading. */
  private committedEntryId = '';

  private readonly engineHandler: (e: EngineEvent) => void;
  private readonly navHandler: (e: NavigationEvent) => void;

  constructor(
    engine: IBrowserEngine,
    contentRenderer: IContentRenderer,
    paintEngine: IPaintEngine,
    navController: INavigationController,
  ) {
    this.engine = engine;
    this.contentRenderer = contentRenderer;
    this.paintEngine = paintEngine;
    this.navController = navController;

    this.engineHandler = (e: EngineEvent) => this.handleEngineEvent(e);
    this.navHandler = (e: NavigationEvent) => this.handleNavEvent(e);
  }

  start(): void {
    if (this.disposed) return;
    this.engine.on('pageLoadReady', this.engineHandler);
    this.engine.on('pageRepainted', this.engineHandler);
    this.engine.on('pageLoadError', this.engineHandler);
    this.engine.on('pageLoadAborted', this.engineHandler);
    this.navController.on('navigationStarted', this.navHandler);
    this.navController.on('navigationCommitted', this.navHandler);
  }

  stop(): void {
    this.engine.off('pageLoadReady', this.engineHandler);
    this.engine.off('pageRepainted', this.engineHandler);
    this.engine.off('pageLoadError', this.engineHandler);
    this.engine.off('pageLoadAborted', this.engineHandler);
    this.navController.off('navigationStarted', this.navHandler);
    this.navController.off('navigationCommitted', this.navHandler);
  }

  private handleEngineEvent(e: EngineEvent): void {
    switch (e.kind) {
      case 'pageLoadReady':
        // A navigation commits a new page: replace the content canvas.
        if (this.rendersBitmap(e.session)) {
          this.placePage(e.session.entry.id); // again, if it was shown before: it may have been too short for its offset
          this.renderFromEngine(e.session, true);
        }
        break;
      case 'pageRepainted': {
        if (!e.session || !this.rendersBitmap(e.session)) break;
        const { document, setTo } = this.paintEngine.getScroll();
        if (document !== this.shownDocument) {
          // The first bitmap of a page. The session does not tell: it is the new one from the start of the load, while
          // the previous page is still on screen, repainting and being scrolled.
          this.placePage(e.session.entry.id);
          this.engine.notifyPageRepainted(); // the scrollbar listens before this class: it has read the previous offset
          break;
        }
        if (setTo !== this.shownAt) { // the reader scrolled
          this.shownAt = setTo;
          this.scrolls.set(this.shownEntryId, setTo);
        }
        // In-place repaint (animation frames, async image loads): update the
        // existing canvas so the DOM element stays stable while animating.
        this.renderFromEngine(e.session, false);
        break;
      }
      case 'pageLoadError':
        this.contentRenderer.renderError(
          'Page Load Failed',
          e.error.message,
          e.session.entry.url,
        );
        break;
      case 'pageLoadAborted':
        break;
    }
  }

  private handleNavEvent(e: NavigationEvent): void {
    switch (e.kind) {
      case 'navigationStarted':
        // Built-in pages (about:, nova:) are drawn by the window and never fetched, so nothing would replace a spinner:
        // the first tab's about:blank left "Loading ..." over the home page.
        if (!/^(about|nova):/i.test(e.request.url)) this.contentRenderer.renderLoading(e.request.url);
        break;
      case 'navigationCommitted':
        // A reload is a new entry in place of the last one: it takes over that one's offset, and its page if that is
        // the one on screen. (Going back to an entry that was a reload once is not a reload: it has an offset.)
        if (e.entry.type === NavigationType.Reload && !this.scrolls.has(e.entry.id)) {
          this.scrolls.set(e.entry.id, this.scrolls.get(this.committedEntryId) ?? 0);
          if (this.shownEntryId === this.committedEntryId) this.shownEntryId = e.entry.id;
        }
        this.committedEntryId = e.entry.id;
        break;
    }
  }

  /** Puts the page painted last where the reader had it, or at the top: the paint engine still has the previous page's offset. */
  private placePage(entryId: string): void {
    const at = this.scrolls.get(entryId) ?? 0;
    const { document, setTo } = this.paintEngine.getScroll();
    // Not once more where it already is: a page that an open dialog has locked to one screen would lose its place.
    if (document !== this.shownDocument || setTo !== at) this.shownAt = this.paintEngine.setScroll(at);
    this.shownEntryId = entryId;
    this.shownDocument = document;
  }

  /**
   * Built-in pages (nova://, about:) have no engine-rendered document — the window draws them —
   * so the engine's page bitmap (blank, or the previous page) must not replace them.
   */
  private rendersBitmap(session: PageLoadSession): boolean {
    // nova://devtools is the exception: the engine renders it (a snapshot of its DevTools, browser-engine.ts).
    return !session.routeResult || isEngineRendered(session.routeResult.type) || session.routeResult.pageId === 'devtools';
  }

  private renderFromEngine(session: PageLoadSession, freshCanvas: boolean): void {
    const url = session.finalUrl ?? session.entry.url;
    const hostname = this.extractHostname(url);
    try {
      if (this.contentRenderer.renderPage?.(this.paintEngine, freshCanvas)) return;
      const imageData = this.paintEngine.rasterize();
      if (imageData.width > 0 && imageData.height > 0) {
        this.contentRenderer.renderFromImageData(imageData, freshCanvas);
      } else {
        this.contentRenderer.renderHtml(
          `<html><body style="font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f8f9fa;">
            <div style="text-align:center;color:#5f6368;">
              <h2 style="margin:0 0 8px;">${this.escapeHtml(hostname)}</h2>
              <p style="margin:0;word-break:break-all;max-width:500px;">${this.escapeHtml(url)}</p>
            </div>
          </body></html>`,
          { title: hostname, baseUrl: url },
        );
      }
    } catch {
      this.contentRenderer.renderHtml(
        `<html><body style="font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f8f9fa;">
          <div style="text-align:center;color:#5f6368;">
            <h2 style="margin:0 0 8px;">${this.escapeHtml(hostname)}</h2>
            <p style="margin:0;word-break:break-all;max-width:500px;">${this.escapeHtml(url)}</p>
          </div>
        </body></html>`,
        { title: hostname, baseUrl: url },
      );
    }
  }

  private extractHostname(url: string): string {
    try {
      return new URL(url).hostname;
    } catch {
      return url;
    }
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  dispose(): void {
    if (this.disposed) return;
    this.stop();
    this.disposed = true;
  }
}

export { NavigationFetcher };
export type { INavigationFetcher };
