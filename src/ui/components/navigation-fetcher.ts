import type { IDisposable } from '../../app/dependency-container';
import type { IBrowserEngine, EngineEvent, PageLoadSession } from '../../browser/engine/browser-engine';
import type { IContentRenderer } from './content-renderer/content-renderer';
import type { IPaintEngine, PageScroll } from '../../browser/rendering/paint-engine';
import type { DomDocument, DomElement } from '../../browser/rendering/dom-tree';
import { inFixedBox } from '../../browser/rendering/layout-engine';
import { fragmentTarget, offsetTo } from '../../browser/rendering/scroll-target';
import type { ScrollBlock } from '../../browser/rendering/scroll-target';
import { NavigationType } from '../../browser/navigation/navigation-controller';
import type { INavigationController, NavigationEntry, NavigationEvent } from '../../browser/navigation/navigation-controller';
import { isEngineRendered } from '../../browser/navigation/router';
import { setPageScroller } from '../../browser/js/dom-bindings';
import type { PageScroller } from '../../browser/js/dom-bindings';
import { hasUserActivation } from '../../browser/js/history-bindings';

interface INavigationFetcher extends IDisposable {
  start(): void;
  stop(): void;
}

/** Where a link, a script or the reader's history takes the page. */
interface Goal {
  /** Its offset in the page as laid out now. Null: it has no place there. */
  readonly find: (scroll: PageScroll) => number | null;
  /** The page stays at it, or comes to it, while images and scripts change the layout, until something scrolls the page. */
  readonly follow: boolean;
}
const element = (find: (scroll: PageScroll) => DomElement | null, block: ScrollBlock): Goal => ({
  find: (scroll) => {
    const el = find(scroll);
    return el && offsetTo(el, block, scroll);
  },
  follow: true,
});
const fragment = (url: string): Goal => element((scroll) => fragmentTarget(scroll.document, url), 'start');
/** Where the reader had the page. It can be too short for that until its images come, after the load. */
const saved = (y: number): Goal => ({ find: () => y, follow: true });
/** Where a script scrolls it, no further than its end is then. */
const offset = (y: number): Goal => ({ find: ({ max }) => Math.min(y, max), follow: false });

/** An open dialog keeps the page from scrolling: cut to one screen, or with its body fixed to that. (Or it is no longer than that.) */
function isLocked({ document, max }: PageScroll): boolean {
  return max === 0 || (!!document?.bodyElement && inFixedBox(document.bodyElement));
}

class NavigationFetcher implements INavigationFetcher, PageScroller {
  private readonly engine: IBrowserEngine;
  private readonly contentRenderer: IContentRenderer;
  private readonly paintEngine: IPaintEngine;
  private readonly navController: INavigationController;
  private disposed = false;
  /**
   * Where the reader last had each history entry, so Back / Forward and a reload return to the same place. Undefined, or
   * missing, for one that nothing has scrolled: that is at its #fragment, or at the top.
   */
  private readonly scrolls = new Map<string, number | undefined>();
  /** The page on screen: its entry, its document, and the offset it was last put at or scrolled to. */
  private shownEntryId = '';
  private shownDocument: DomDocument | null = null;
  private shownAt = 0;
  /** The entry navigated to last: on screen, or still loading. */
  private committedEntryId = '';
  /** That one was navigated to with a place to return to. */
  private returning = false;
  /** Where the page was taken, or is to go in the next frame. */
  private goal: Goal | null = null;
  private redrawing = false;

  private readonly engineHandler: (e: EngineEvent) => void;
  private readonly navHandler: (e: NavigationEvent) => void;

  constructor(
    engine: IBrowserEngine,
    contentRenderer: IContentRenderer,
    paintEngine: IPaintEngine,
    navController: INavigationController,
    /** Scrolls the page on screen and redraws it (scrollPageTo in browser-window.ts). */
    private readonly scrollPage = (y: number): void => { paintEngine.setScroll(y); engine.notifyPageRepainted(); },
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
    setPageScroller(this);
    this.engine.on('pageLoadReady', this.engineHandler);
    this.engine.on('pageRepainted', this.engineHandler);
    this.engine.on('pageLoadError', this.engineHandler);
    this.engine.on('pageLoadAborted', this.engineHandler);
    this.navController.on('navigationStarted', this.navHandler);
    this.navController.on('navigationCommitted', this.navHandler);
    this.navController.on('hashChanged', this.navHandler);
    this.navController.on('entryPushed', this.navHandler);
    this.navController.on('urlRedirected', this.navHandler);
  }

  stop(): void {
    setPageScroller(null);
    this.engine.off('pageLoadReady', this.engineHandler);
    this.engine.off('pageRepainted', this.engineHandler);
    this.engine.off('pageLoadError', this.engineHandler);
    this.engine.off('pageLoadAborted', this.engineHandler);
    this.navController.off('navigationStarted', this.navHandler);
    this.navController.off('navigationCommitted', this.navHandler);
    this.navController.off('hashChanged', this.navHandler);
    this.navController.off('entryPushed', this.navHandler);
    this.navController.off('urlRedirected', this.navHandler);
  }

  private handleEngineEvent(e: EngineEvent): void {
    switch (e.kind) {
      case 'pageLoadReady':
        // A navigation commits a new page: replace the content canvas.
        if (this.rendersBitmap(e.session)) {
          // Again, if it was shown before: it may have been too short for its offset, or its #fragment has moved.
          const moved = this.placePage(e.session.entry);
          this.renderFromEngine(e.session, true);
          if (moved) this.redraw();
        }
        break;
      case 'pageRepainted': {
        if (!e.session || !this.rendersBitmap(e.session)) break;
        const { document, setTo } = this.paintEngine.getScroll();
        if (document !== this.shownDocument) {
          // The first bitmap of a page. The session does not tell: it is the new one from the start of the load, while
          // the previous page is still on screen, repainting and being scrolled.
          this.placePage(e.session.entry);
          this.redraw(); // the scrollbar listens before this class: it has read the previous offset
          break;
        }
        if (setTo !== this.shownAt) { // the reader scrolled
          this.goal = null;
          this.shownAt = setTo;
          this.scrolls.set(this.shownEntryId, setTo);
        } else if (this.goal && !this.redrawing && this.goTo(this.goal, true) && this.shownAt !== setTo) {
          this.redraw();
          break;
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
        // (Going back to an entry that was a reload once is not a reload: it is in the map.)
        if (e.entry.type === NavigationType.Reload && !this.scrolls.has(e.entry.id)) this.takeOver(e.entry.id);
        this.committedEntryId = e.entry.id;
        this.returning = this.scrolls.get(e.entry.id) !== undefined;
        break;
      case 'entryPushed':
        this.takeOver(e.entry.id);
        // Where it is now, which its new address need not say.
        if (this.shownEntryId === e.entry.id) this.scrolls.set(e.entry.id, this.shownAt);
        break;
      case 'urlRedirected': {
        const session = this.engine.getCurrentSession();
        if (session) this.keepPlace(session.entry);
        break;
      }
      case 'hashChanged': {
        const { id, url } = e.entry;
        const onScreen = this.shownEntryId === this.committedEntryId;
        const at = this.scrolls.get(id);
        this.committedEntryId = id;
        this.returning = at !== undefined;
        if (!onScreen) break; // still loading: its first bitmap is put there
        this.shownEntryId = id;
        if (at !== undefined) this.moveTo(saved(at)); // Back or Forward
        else if (!this.moveTo(fragment(url))) this.scrolls.set(id, this.shownAt); // no such place: the page stays
        break;
      }
    }
  }

  /** An entry in place of the last one, for the same page: it takes over the offset, and the page if that is on screen. */
  private takeOver(entryId: string): void {
    this.scrolls.set(entryId, this.scrolls.get(this.committedEntryId));
    if (this.shownEntryId === this.committedEntryId) this.shownEntryId = entryId;
    this.committedEntryId = entryId;
  }

  // ── For the page's scripts ─────────────────────────────────────────────────

  scrollTo(document: DomDocument, to: (y: number) => number): void {
    const scroll = this.paintEngine.getScroll();
    const y = to(scroll.y);
    // The script that closes a dialog scrolls back to the offset it had read, 0 here: the page returns to its place by itself.
    if (y !== 0 || !isLocked(scroll)) this.scrollForScript(document, offset(y));
  }

  scrollIntoView(document: DomDocument, el: DomElement, block: ScrollBlock): void {
    this.scrollForScript(document, element(() => el, block));
  }

  private scrollForScript(document: DomDocument, goal: Goal): void {
    // Not for an iframe's, nor while the page is being left.
    if (document !== this.shownDocument || this.shownEntryId !== this.committedEntryId) return;
    // Nor while it loads to return to where the reader was, unless they have just tapped it: many pages scroll to their
    // top as they load.
    if (this.returning && this.engine.getCurrentSession()?.completedAt === undefined && !hasUserActivation()) return;
    this.scrolls.set(this.shownEntryId, this.shownAt); // from now on its address does not say where it is
    this.moveTo(goal);
  }

  // ── Moving the page ────────────────────────────────────────────────────────

  /**
   * Puts the page painted last where the reader had it, at its #fragment, or at the top: the paint engine still has the
   * previous page's offset. True if that moved it. An open dialog that has locked the page does not cost it its place.
   */
  private placePage(entry: NavigationEntry): boolean {
    const { id, url } = entry;
    const { document, setTo } = this.paintEngine.getScroll();
    const isNew = document !== this.shownDocument || id !== this.shownEntryId;
    if (isNew) this.goal = null;
    this.shownEntryId = id;
    this.shownDocument = document;
    const at = this.scrolls.get(id);
    const placed = (this.goal !== null && this.goTo(this.goal, true)) || this.goTo(at === undefined ? fragment(url) : saved(at));
    if (isNew && !placed) this.shownAt = this.paintEngine.setScroll(0);
    this.keepPlace(entry);
    return this.shownAt !== setTo;
  }

  /**
   * The address says where a page is that nothing has scrolled: at the #fragment it was opened with, or at the top. Once a
   * script has changed that (history.replaceState), its place is stored.
   */
  private keepPlace(opened: NavigationEntry): void {
    const now = this.navController.getCurrentEntry();
    if (!now || now.id !== this.shownEntryId || now.parsedUrl.hash === opened.parsedUrl.hash) return;
    if (this.scrolls.get(now.id) === undefined) this.scrolls.set(now.id, this.shownAt);
  }

  /** Takes the page on screen to a goal. False if that has no place on it, or none yet. */
  private moveTo(goal: Goal): boolean {
    const { setTo } = this.paintEngine.getScroll();
    const found = this.goTo(goal);
    if (this.shownAt !== setTo) this.redraw();
    return found;
  }

  /** The same without redrawing. ponytail: it also follows an element that the reader's own tap has moved. */
  private goTo(goal: Goal, inNextFrame = false): boolean {
    const scroll = this.paintEngine.getScroll();
    const locked = isLocked(scroll);
    const to = locked ? null : goal.find(scroll);
    // What a script has changed is laid out in the next frame: what it has just shown, added or unlocked has its place then.
    this.goal = locked || !inNextFrame || (goal.follow && to !== null) ? goal : null;
    if (to === null) return false;
    this.shownAt = this.paintEngine.setScroll(to);
    if (this.scrolls.get(this.shownEntryId) !== undefined) this.scrolls.set(this.shownEntryId, to);
    return true;
  }

  /** Draws the page where it is now, with all that lies on it (the scrollbar, find highlights, a video). */
  private redraw(): void {
    this.redrawing = true;
    this.scrollPage(this.shownAt);
    this.redrawing = false;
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
