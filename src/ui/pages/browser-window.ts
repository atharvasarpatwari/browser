import type { IDisposable } from '../../app/dependency-container';
import type { ITabManager } from '../../browser/tabs/tab-manager';
import type { IDesktopLayout, DesktopLayoutAreas } from '../layout/desktop-layout';
import type { IMobileLayout, MobileLayoutAreas } from '../layout/mobile-layout';
import type { IAddressBar } from '../components/address-bar/address-bar';
import type { ITabStrip } from '../components/tab-strip/tab-strip';
import type { IBookmarkBar } from '../components/bookmark-bar/bookmark-bar';
import type { IStatusBar } from '../components/status-bar/status-bar';
import type { IToolbar } from '../components/toolbar/toolbar';
import type { ITrackerBlocker } from '../../browser/security/tracker-blocker';
import type { IAdBlocker } from '../../browser/security/ad-blocker';
import type { IUrlParser, ParsedUrl } from '../../browser/navigation/url-parser';
import type { IContentRenderer } from '../components/content-renderer/content-renderer';
import type { INavigationBridge } from '../components/navigation-bridge';
import type { IBrowserEngine, EngineEvent, IPageLoader } from '../../browser/engine/browser-engine';
import { computeViewTransform, mapRect, pageFrame, pointToFrame } from '../components/find-bar/find-overlay';
import {
  controlKind, controlValue, setControlValue, isTextEditable, isSubmitButton, isDisabled, toggleControl,
  formOf, formDataEntries, firstMissingRequired, isShown, videoAt, videoSources,
} from '../../browser/rendering/form-controls';
import type { INavigationController, PostData } from '../../browser/navigation/navigation-controller';
import { setActivationHandler } from '../../browser/js/dom-bindings';
import type { IPaintEngine } from '../../browser/rendering/paint-engine';
import type { IDownloadManager } from '../../browser/downloads/download-manager';
import type { IBookmarkService } from '../../browser/bookmarks/bookmark-services';
import type { IHistoryService } from '../../browser/history/history-service';

import { TabManager } from '../../browser/tabs/tab-manager';
import { TabSessionBridge } from '../../browser/tabs/tab-session-bridge';
import { TabPersistenceManager, LocalStorageStore } from '../../browser/tabs/tab-persistence';
import { TabContextManager } from '../../browser/engine/tab-context';
import { AddressBar } from '../components/address-bar/address-bar';
import { AddressBarView } from '../components/address-bar/address-bar.view';
import { TabStrip } from '../components/tab-strip/tab-strip';
import { TabStripView } from '../components/tab-strip/tab-strip.view';
import { BookmarkBar } from '../components/bookmark-bar/bookmark-bar';
import { BookmarkBarView } from '../components/bookmark-bar/bookmark-bar.view';
import { StatusBar } from '../components/status-bar/status-bar';
import { StatusBarView } from '../components/status-bar/status-bar.view';
import { Toolbar } from '../components/toolbar/toolbar';
import { ToolbarView } from '../components/toolbar/toolbar.view';
import { DesktopLayout } from '../layout/desktop-layout';
import { MobileLayout } from '../layout/mobile-layout';
import { TrackerBlocker } from '../../browser/security/tracker-blocker';
import { AdBlocker } from '../../browser/security/ad-blocker';
import { UrlParser } from '../../browser/navigation/url-parser';
import { NavigationController, NavigationType } from '../../browser/navigation/navigation-controller';
import { NavigationBridge } from '../components/navigation-bridge';
import { ContentRenderer } from '../components/content-renderer/content-renderer';
import { NavigationFetcher } from '../components/navigation-fetcher';
import { ContextMenu, type ContextMenuItem } from '../components/context-menu/context-menu';
import { PageContextMenuController } from '../components/context-menu/page-context-menu';
import { PageScrollController } from '../components/page-scroll/page-scroll-controller';
import { dnsPrefetchHint } from '../../browser/search/speculative-loader';
import { IncognitoManager, type IIncognitoManager } from '../../browser/settings/incognito';
import { setCookieIncognito } from '../../browser/networking/cookie-service';
import type { DomDocument, DomElement, DomNode, DomTextNode } from '../../browser/rendering/dom-tree';
import { inFixedBox, type ILayoutEngine } from '../../browser/rendering/layout-engine';
import type { NavigationEvent } from '../../browser/navigation/navigation-controller';
import { parseResearchUrl } from '../../browser/omnibox/ai-research-provider';
import { SettingsPage } from './settings-page';
import { DownloadsPage } from './downloads-page';
import { NewTabPage } from './new-tab-page';
import { ResearchPage } from './research-page';
import { SearchIntegration } from './search-integration';
import { nativeDownloads } from '../../browser/downloads/native-downloads';
import { CompatController, compatBridge, isBotChallenge } from '../components/compat-controller';
import type { CompatState } from '../components/compat-controller';
import { SEARCH_SETTINGS, ARCHIVE_ON_BY_DEFAULT } from '../components/search-subsystem';

/** Set once the home page's "indexing is on" notice was dismissed. */
const INDEX_NOTICE_SEEN = 'archiveNoticeSeen';
import type { ISettingsPage } from './settings-page';
import type { IResearchPage } from './research-page';
import type { ISettingsService } from '../../browser/storage/settings-service';
import type { IBrowserName } from '../../browser/config/browser-name';
import type { IResearchService } from '../../browser/research/research-types';
import { SearchEngineManager } from '../../browser/omnibox/search-engine';
import type { ISearchEngineManager, SearchEngine } from '../../browser/omnibox/search-engine';
import { DEFAULT_SECTIONS } from './settings-page';
import type { SettingsSection } from './settings-page';
import type { ExtensionLoader } from '../../browser/extensions/extension-loader';
import type { Permissions } from '../../browser/extensions/permissions';
import { ExtensionsPage } from './extensions-page';
import type { IExtensionsPage } from './extensions-page';
import { escapeHtml } from '../../browser/devtools/devtools-page';

const PRIVACY_POLICY_HTML = `<html><body style="font-family:system-ui,-apple-system,sans-serif;max-width:680px;margin:40px auto;padding:0 24px;line-height:1.6;color:#2d2d2d;">
  <h1 style="font-size:22px;">Privacy</h1>
  <p>Nova Browser does not have user accounts and does not send your browsing activity to any Nova-operated server.</p>
  <h2 style="font-size:16px;">What stays on this device</h2>
  <ul>
    <li>Browsing history and bookmarks — stored locally, deleted via Settings &rarr; Privacy &amp; Security &rarr; Clear browsing data.</li>
    <li>Settings, including your Anthropic API key if you set one — encrypted on disk where the OS supports it.</li>
  </ul>
  <h2 style="font-size:16px;">What leaves this device</h2>
  <ul>
    <li><strong>AI Research (nova://research):</strong> when you run a research query, that query text is sent to Anthropic's API (using the key you configured) so it can search the web and summarize results. Nothing is sent unless you use this feature.</li>
    <li><strong>Pages you visit:</strong> normal web requests go to the sites you navigate to, the same as any browser.</li>
    <li><strong>Extensions:</strong> an installed extension can only access what its manifest's permissions declare.</li>
  </ul>
  <p>This page is generated locally and is not a substitute for legal advice.</p>
</body></html>`;

interface BrowserWindowPageConfig {
  readonly containerId: string;
  readonly showDevtools: boolean;
  readonly showSidebar: boolean;
  readonly showBookmarkBar: boolean;
  readonly showMenuBar: boolean;
  /**
   * When true, the page's own toolbar/tab-strip/bookmark-bar DOM is mounted
   * (so all the existing internal wiring — navigationBridge, syncAll(), tab
   * events — keeps working exactly as before) but hidden via CSS. Used when
   * an external native shell (e.g. the Android Compose chrome) is driving
   * navigation instead — see onChromeState()/createTab()/etc. below. Content
   * rendering is completely unaffected either way.
   */
  readonly hideChromeUI: boolean;
}

const DEFAULT_PAGE_CONFIG: BrowserWindowPageConfig = {
  containerId: 'browser-app',
  showDevtools: false,
  showSidebar: false,
  showBookmarkBar: true,
  showMenuBar: true,
  hideChromeUI: false,
};

/** Maps a SearchEngine's display name onto the string persisted for `defaultSearchEngine`. */
function engineSlug(name: string): string {
  return name.toLowerCase().replace(/\s+/g, '');
}

/** Serializable snapshot pushed to onChromeState() listeners (e.g. a native host bridge). */
interface ChromeStateSnapshot {
  readonly tabs: ReadonlyArray<{
    readonly id: string;
    readonly url: string;
    readonly title: string;
    readonly active: boolean;
    readonly pinned: boolean;
    readonly loading: boolean;
    /** Load error from the last failed navigation, null when the tab is healthy. */
    readonly error: { readonly code: string; readonly description: string; readonly url: string } | null;
    /** Ads and trackers the blockers stopped in this tab since it was opened. */
    readonly blocked: { readonly ads: number; readonly trackers: number };
    /** The page is a bot check only a full browser engine passes: open it in compatibility mode (Android). */
    readonly needsCompat: boolean;
  }>;
  readonly activeTabId: string | null;
  readonly addressValue: string;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  /** New-tab/home URL resolved from the `homePage` setting. */
  readonly homeUrl: string;
  /** Default search URL template with a `%s` placeholder (see `defaultSearchEngine`). */
  readonly searchTemplate: string;
  /** True while an incognito (private) session is active. */
  readonly incognito: boolean;
}

/**
 * Element info resolved for a context-menu (long-press) position. At least one
 * of link/image fields is non-null whenever the engine can identify a target.
 */
interface ContextTarget {
  readonly linkUrl: string | null;
  readonly linkText: string | null;
  readonly imageUrl: string | null;
  readonly imageAlt: string | null;
}

interface IBrowserWindowPage extends IDisposable {
  readonly config: BrowserWindowPageConfig;
  readonly isMounted: boolean;
  mount(container: HTMLElement): Promise<void>;
  unmount(): Promise<void>;
  navigate(url: string): Promise<void>;
  reload(): void;
  goBack(): void;
  goForward(): void;
  stop(): void;
  setSettingsService(service: ISettingsService): void;
  setBrowserEngine(engine: IBrowserEngine): void;
  setNavigationController(controller: INavigationController): void;
  setPaintEngine(engine: IPaintEngine): void;
  setDownloadManager(manager: IDownloadManager): void;
  setBookmarkService(service: IBookmarkService): void;
  setHistoryService(service: IHistoryService): void;
  setTrackerBlocker(blocker: ITrackerBlocker): void;
  setAdBlocker(blocker: IAdBlocker): void;
  setBrowserName(name: IBrowserName): void;
  setResearchService(service: IResearchService): void;
  /** The engine's document fetch: indexes existing history and bookmarks for Nova Search (desktop). */
  setDocumentLoader(loader: IPageLoader): void;
  /** Where the loaded page's DOM comes from (find-in-page searches its laid-out text). */
  setPageDocumentProvider(provider: () => DomDocument | null): void;
  /** A page finished loading — feeds the personal search archive (when the user opted in). */
  onPageDocumentReady(url: string, doc: DomDocument): void;
  setExtensions(loader: ExtensionLoader, permissions: Permissions): void;

  // ── External chrome bridge (native shells driving this page's tabs/nav) ────
  /** Push-based state: fires on every syncAll() (tab created/removed/activated, url changed, etc). */
  onChromeState(handler: (snapshot: ChromeStateSnapshot) => void): void;
  offChromeState(handler: (snapshot: ChromeStateSnapshot) => void): void;
  /** Pull-based: get the current state without waiting for the next change. */
  getChromeState(): ChromeStateSnapshot;
  /** Counts a request the ad or tracker blocker stopped against the tab on screen. */
  recordBlocked(kind: 'ad' | 'tracker'): void;
  createTab(url?: string): string;
  closeTab(tabId: string): boolean;
  activateTabExternal(tabId: string): boolean;

  // ── Incognito (private browsing) session toggle for external chrome ────────
  setIncognitoExternal(enabled: boolean): void;
  /** Find in page for native chrome; `{total, index}` or null when no page is rendered. */
  findInPageExternal(query: string): { total: number; index: number } | null;
  findStepExternal(forward: boolean): { total: number; index: number } | null;
  clearFindExternal(): void;
  isIncognito(): boolean;

  // ── Context-menu (long-press) element resolution for external chrome ───────
  /** Resolve the link/image under page coordinates, if any. Returns null when no target is found. */
  resolveContextTarget(x: number, y: number): ContextTarget | null;
  /** A viewport (client) point → page coordinates (canvas offset, object-fit scaling, scroll), or null off the page. */
  clientToPage(x: number, y: number): { x: number; y: number } | null;
  /** A tap on the page at a viewport point: fires click for page scripts, then follows a link. */
  activateAt(clientX: number, clientY: number): 'link' | 'scripted' | 'field' | 'submit' | 'none';

  // ── Bookmarks/history for external chrome (shared with desktop's own data) ──
  onLibraryChanged(handler: () => void): void;
  offLibraryChanged(handler: () => void): void;
  listBookmarksExternal(): Promise<ReadonlyArray<{ id: string; title: string; url: string }>>;
  addBookmarkExternal(title: string, url: string): Promise<void>;
  removeBookmarkExternal(id: string): Promise<void>;
  isBookmarkedExternal(url: string): Promise<boolean>;
  listHistoryExternal(maxResults?: number): Promise<ReadonlyArray<{ id: string; title: string; url: string; visitedAt: number }>>;
  removeHistoryEntryExternal(id: string): Promise<void>;
  clearHistoryExternal(): Promise<void>;
  /** Records a visit made outside the engine (Android compatibility mode). */
  addHistoryEntryExternal(url: string, title: string): Promise<void>;

  // ── Saved pages (offline copies kept by the native host) ────────────────────
  /** The web page on screen, to save: its address and DOM, or null on a nova:// page or before one loaded. */
  savablePageExternal(): { url: string; doc: DomDocument } | null;
  /** Where `nova://saved?id=…` gets a saved page's HTML (the Android app's files). */
  setSavedPageSource(source: (id: string) => { url: string; title: string; html: string } | null): void;
}

class BrowserWindowPage implements IBrowserWindowPage {
  readonly config: BrowserWindowPageConfig;
  private tabManager: ITabManager | null = null;
  private layout: IDesktopLayout | IMobileLayout | null = null;
  private layoutType: 'desktop' | 'mobile' = 'desktop';
  private addressBar: IAddressBar | null = null;
  private tabStrip: ITabStrip | null = null;
  private bookmarkBar: IBookmarkBar | null = null;
  private statusBar: IStatusBar | null = null;
  private toolbar: IToolbar | null = null;
  private trackerBlocker: ITrackerBlocker | null = null;
  private adBlocker: IAdBlocker | null = null;
  private addressBarView: AddressBarView | null = null;
  private tabStripView: TabStripView | null = null;
  private bookmarkBarView: BookmarkBarView | null = null;
  private statusBarView: StatusBarView | null = null;
  private toolbarView: ToolbarView | null = null;
  private container: HTMLElement | null = null;
  private _mounted = false;

  private readonly parser: IUrlParser;
  private readonly searchEngineManager: ISearchEngineManager = new SearchEngineManager();
  private contentRenderer: IContentRenderer | null = null;
  private contentArea: HTMLElement | null = null;
  private currentUrl = '';
  private contentNavigateHandler: ((e: Event) => void) | null = null;
  private tabKeyHandler: ((e: KeyboardEvent) => void) | null = null;
  private activeSettingsPage: ISettingsPage | null = null;
  private activeDownloadsPage: DownloadsPage | null = null;
  private activeNewTabPage: NewTabPage | null = null;
  private activeResearchPage: IResearchPage | null = null;
  private activeExtensionsPage: IExtensionsPage | null = null;
  private extensionLoader: ExtensionLoader | null = null;
  private extensionPermissions: Permissions | null = null;
  private activeContentPanel: HTMLElement | null = null;
  private settingsService: ISettingsService | null = null;
  private navigationBridge: INavigationBridge | null = null;
  private navigationFetcher: NavigationFetcher | null = null;
  private pipelineController: INavigationController | null = null;
  private localController: INavigationController | null = null;
  private search: SearchIntegration | null = null;
  private pageDocumentProvider: (() => DomDocument | null) | null = null;
  private savedPageSource: ((id: string) => { url: string; title: string; html: string } | null) | null = null;
  private readonly onBridgeUrlNavigated = () => { this.syncAll(); };

  /**
   * Every committed navigation (typed URL, back/forward, reload, new or switched tab) lands here:
   * built-in pages (nova://, about:) are drawn by this window; anything else is the engine's job,
   * so only the previous built-in page's widgets are released.
   */
  private readonly onNavigationCommitted = (event: NavigationEvent): void => {
    if (event.kind !== 'navigationCommitted') return;
    this.videoPlayer?.close();
    const parsed = event.entry.parsedUrl;
    if (this.drawnOnCommit(parsed)) this.handleContentForUrl(event.entry.url);
    else if (!parsed.isSpecialPage) this.cleanupContentPanel();
  };

  /** Per-tab load errors (keyed by tab id) recorded from navigationFailed bridge events. */
  private readonly tabErrors = new Map<string, { code: string; description: string; url: string }>();
  /** Per-tab counts of blocked ads and trackers (recordBlocked), kept while the tab is open. */
  private readonly tabBlocked = new Map<string, { ads: number; trackers: number }>();
  private blockedPushTimer: ReturnType<typeof setTimeout> | null = null;

  /** Engine-bus handlers (unregistered on re-set so a long-lived page leaks no subscriptions). */
  /** Tabs whose page is a bot check only a full browser engine can pass: the Android shell opens them in compatibility mode. */
  private readonly challengedTabs = new Set<string>();

  private readonly engineFetchedHandler = (event: EngineEvent): void => {
    if (event.kind !== 'pageLoadFetched') return;
    const id = this.tabManager?.activeTabId;
    if (!id) return;
    if (!isBotChallenge(event.raw.headers)) { this.challengedTabs.delete(id); return; }
    this.challengedTabs.add(id);
    if (!this.isIncognito()) void this.compat?.open(event.session.entry.url); // the Windows app's own view
    this.emitChromeState();
  };

  private readonly engineLoadErrorHandler = (event: EngineEvent): void => {
    if (event.kind !== 'pageLoadError') return;
    this.search?.onContentReplaced();
    const activeTabId = this.tabManager?.activeTabId ?? null;
    if (activeTabId) {
      this.tabErrors.set(activeTabId, {
        code: 'PageLoadError',
        description: event.error?.message || 'The page could not be loaded.',
        url: event.session.finalUrl ?? event.session.entry.url,
      });
    }
    this.syncAll();
  };
  private readonly engineLoadStartedHandler = (event: EngineEvent): void => {
    if (event.kind !== 'pageLoadStarted') return;
    const activeTabId = this.tabManager?.activeTabId ?? null;
    if (activeTabId) this.tabErrors.delete(activeTabId);
    this.syncAll();
  };
  /** A new page bitmap replaces the content area; an in-place repaint only moves the text around. */
  private readonly enginePageHandler = (event: EngineEvent): void => {
    if (event.kind === 'pageLoadReady') this.search?.onContentReplaced();
    else if (event.kind === 'pageRepainted') this.search?.onPageRepainted();
    if (event.kind === 'pageLoadReady' || event.kind === 'pageRepainted') { this.pageScroll?.update(); this.videoPlayer?.place(); }
  };

  /** Scrolls the page on screen to `y` (the paint engine clamps it) and repaints; every scroll route ends here. */
  private scrollPageTo(y: number): void {
    if (!this.paintEngine) return;
    this.paintEngine.setScroll(y);
    this.scrolling = true;
    this.browserEngine?.notifyPageRepainted();
    this.scrolling = false;
  }

  /**
   * Tracks navigation failure/success on the bridge so pushed ChromeStateSnapshot
   * objects can carry a per-tab `error` (drives the native error page). The bridge
   * operates on the active tab, so events are attributed to it.
   */
  private readonly onBridgeNavState = (event: { kind: string; url?: string; error?: Error }): void => {
    const activeTabId = this.tabManager?.activeTabId ?? null;
    if (event.kind === 'navigationStarted') {
      this.search?.onPageLeaving();
      if (event.url) void this.compat?.onNavigationStarted(event.url);
    }
    switch (event.kind) {
      case 'navigationStarted':
      case 'navigationCompleted':
      case 'urlNavigated':
        if (activeTabId) this.tabErrors.delete(activeTabId);
        break;
      case 'navigationFailed':
        if (activeTabId) {
          this.tabErrors.set(activeTabId, {
            code: event.error?.name || 'NavigationError',
            description: event.error?.message || 'The page could not be loaded.',
            url: event.url ?? this.currentUrl,
          });
        }
        break;
    }
    this.syncAll();
  };

  // DI-injected services
  private browserEngine: IBrowserEngine | null = null;
  private navController: INavigationController | null = null;
  private paintEngine: IPaintEngine | null = null;
  private downloadManager: IDownloadManager | null = null;
  private bookmarkService: IBookmarkService | null = null;
  private historyService: IHistoryService | null = null;
  private browserName: IBrowserName | null = null;
  private diTrackerBlocker: ITrackerBlocker | null = null;
  private diAdBlocker: IAdBlocker | null = null;
  private researchService: IResearchService | null = null;
  private documentLoader: IPageLoader | null = null;
  /** Compatibility mode (Windows app only): sites the engine cannot run, in a Chromium view over the page area. */
  private compat: CompatController | null = null;
  private lastCompatVisit: string | null = null;
  private downloadsEventHandler: ((event: { kind: string }) => void) | null = null;
  private historyEventHandler: ((event: { kind: string }) => void) | null = null;
  private bookmarkEventHandler: ((event: { kind: string }) => void) | null = null;
  private contextMenu: ContextMenu | null = null;
  private pageContextMenu: PageContextMenuController | null = null;
  private pageScroll: PageScrollController | null = null;
  private incognitoManager: IIncognitoManager | null = null;
  private tabSessionBridge: TabSessionBridge | null = null;
  private tabPersistence: TabPersistenceManager | null = null;
  private contextManager: TabContextManager | null = null;
  private readonly chromeStateHandlers = new Set<(snapshot: ChromeStateSnapshot) => void>();
  private readonly libraryChangedHandlers = new Set<() => void>();

  constructor(config?: Partial<BrowserWindowPageConfig>) {
    this.config = { ...DEFAULT_PAGE_CONFIG, ...config };
    this.parser = new UrlParser();
    this.searchEngineManager.onEvent((e) => {
      if (e.kind === 'defaultChanged') {
        this.settingsService?.setValue('defaultSearchEngine', engineSlug(e.engine.name));
      }
      if (e.kind === 'added' || e.kind === 'removed') {
        this.persistSearchEngines();
      }
      this.refreshSettingsEngineUI();
      this.search?.onEnginesChanged(); // engine keywords are `!bangs` in the address bar
    });
  }

  private syncSearchEngineManagerFromSettings(): void {
    const id = this.settingsService?.getString('defaultSearchEngine', 'nova') || 'nova';
    const match = this.searchEngineManager.getEngines().find(e => engineSlug(e.name) === id.toLowerCase());
    if (match) this.searchEngineManager.setDefaultEngine(match.id);
  }

  /** Persists the full ordered engine list (sans unstable `.id`/`.isDefault`) so add/remove/reorder survive a restart. */
  private persistSearchEngines(): void {
    this.settingsService?.setValue(
      'searchEngines',
      this.searchEngineManager.getEngines().map(({ id, isDefault, ...rest }) => rest),
    );
  }

  /** Loads a previously-persisted engine list, if any, before the built-in defaults would otherwise apply. */
  private loadPersistedSearchEngines(): void {
    const raw = this.settingsService?.getValue<Array<Omit<SearchEngine, 'id' | 'isDefault'>>>('searchEngines');
    if (Array.isArray(raw) && raw.length > 0 && raw.every(e => typeof e?.name === 'string' && typeof e?.url === 'string' && typeof e?.keyword === 'string')) {
      this.searchEngineManager.replaceEngines(raw);
    }
  }

  /** Re-renders the active Settings panel (if open) so the engine list / General dropdown reflect current state. */
  private refreshSettingsEngineUI(): void {
    this.activeSettingsPage?.updateSections(this.buildSettingsSections());
  }

  get isMounted(): boolean { return this._mounted; }

  async mount(container: HTMLElement): Promise<void> {
    this.container = container;
    this.container.className = 'browser-window';
    this.container.style.cssText = 'display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;';

    // Detect mobile viewport: use MobileLayout when width < 768px. Inside the Android app
    // (hideChromeUI) always: a tablet's WebView is wider than 768 px, and the desktop layout then
    // showed its status strip above the native bottom bar and a white sidebar column.
    const isMobile = this.config.hideChromeUI || (typeof window !== 'undefined' && window.innerWidth < 768);
    this.layoutType = isMobile ? 'mobile' : 'desktop';

    if (isMobile) {
      this.layout = new MobileLayout();
    } else {
      this.layout = new DesktopLayout({
        showMenuBar: this.config.showMenuBar,
        showBookmarkBar: this.config.showBookmarkBar,
        showStatusBar: true,
      });
    }
    this.layout.attach(this.container);

    const areas = (isMobile
      ? (this.layout as IMobileLayout).areas
      : (this.layout as IDesktopLayout).areas) as DesktopLayoutAreas & MobileLayoutAreas;

    this.tabManager = new TabManager();
    // Page scripts' el.click() / form.submit() / form.requestSubmit() reach the same default
    // actions as a tap.
    setActivationHandler({
      activate: (el) => { this.activateElement(el); },
      submit: (form, submitter, fireSubmitEvent) => { this.submitForm(form, submitter, fireSubmitEvent); },
    });
    this.contextManager = new TabContextManager();
    this.tabSessionBridge = new TabSessionBridge(this.tabManager, this.contextManager);
    // Open tabs survive a restart (RC-9): saved to localStorage, never while incognito. The store
    // was in-memory, so every launch started with one blank tab.
    const disk = new LocalStorageStore();
    this.tabPersistence = new TabPersistenceManager({
      read: () => disk.read(),
      write: (data) => { if (!this.incognitoManager?.isActive()) disk.write(data); },
      clear: () => disk.clear(),
    });
    const savedTabs = this.tabPersistence.restoreTabs();
    if (savedTabs && savedTabs.tabs.length > 0) {
      const restored = savedTabs.tabs.map((tabState) => {
        const tab = this.tabManager!.createTab(tabState.url, tabState.pinned);
        if (tabState.title) tab.setTitle(tabState.title);
        if (tabState.groupId) tab.setGroupId(tabState.groupId);
        return tab;
      });
      // Restored tabs get new ids, so the saved active id is matched by position.
      const activeIndex = savedTabs.tabs.findIndex((t) => t.id === savedTabs.activeTabId);
      this.tabManager.activateTab((restored[activeIndex] ?? restored[restored.length - 1]!).id);
    }
    this.tabPersistence.startAutoSave(this.tabManager);
    this.trackerBlocker = new TrackerBlocker();
    this.adBlocker = new AdBlocker();
    this.toolbar = new Toolbar();
    this.tabStrip = new TabStrip(this.tabManager);
    this.addressBar = new AddressBar();
    this.bookmarkBar = new BookmarkBar(this.bookmarkService ?? undefined);
    this.statusBar = new StatusBar();

    if (isMobile) {
      // Mobile: attach address bar to mobile header slot, content to content area
      if (areas.addressBar) {
        this.addressBarView = new AddressBarView(this.addressBar);
        this.addressBarView.attach(areas.addressBar);
      }
      if (areas.content) {
        this.contentArea = areas.content;
      }
      if (areas.statusBar) {
        this.statusBarView = new StatusBarView(this.statusBar);
        this.statusBarView.attach(areas.statusBar);
      }
      if (this.config.hideChromeUI) {
        // Same reasoning as the desktop branch below: when an external
        // native shell (Android Compose) is driving navigation, this page's
        // OWN rendered chrome must stay hidden — only `content` should show.
        // This check previously existed only in the `else` (desktop) branch
        // below, so it silently never ran on an actual phone: inside the
        // Android WebView, window.innerWidth is phone-width (< 768), so
        // `isMobile` is true and this whole block was skipped, leaving
        // MobileLayout's own status-bar strip / address bar / bottom nav
        // (see mobile-layout.ts) rendered — on top of, and fighting for
        // space with, the real native Compose chrome above the WebView.
        // Keep all internal wiring intact (AddressBarView/StatusBarView
        // stay attached) — just hide the rendered elements.
        if (areas.statusBar) areas.statusBar.style.display = 'none';
        if (areas.addressBar) areas.addressBar.style.display = 'none';
        if (areas.bottomNav) areas.bottomNav.style.display = 'none';
      }
    } else {
      if (areas.toolbar) {
        this.toolbarView = new ToolbarView(this.toolbar);
        this.toolbarView.attach(areas.toolbar);
        // The view's buttons only report clicks; the model's events are what the navigation bridge and this window
        // listen to. Without this relay Back, Forward, Reload, the shield, the star and ☰ did nothing.
        const toolbar = this.toolbar;
        this.toolbarView.setEventHandler((e) => {
          switch (e.kind) {
            case 'back': this.goBack(); break;
            case 'forward': this.goForward(); break;
            case 'reload': this.reload(); break;
            case 'stop': this.stop(); break;
            case 'shieldToggle': toolbar.toggleShield(); break;
            case 'bookmarkAdd': toolbar.addBookmark(); break;
            case 'menuClick': toolbar.showMenu(); break;
          }
        });
      }
      if (areas.tabBar) {
        this.tabStripView = new TabStripView(this.tabStrip);
        this.tabStripView.attach(areas.tabBar);
        this.tabStripView.setEventHandler((e) => {
          switch (e.kind) {
            case 'tabSelected':
              this.tabManager?.activateTab(e.tabId);
              this.navigationBridge?.syncFromActiveTab();
              break;
            case 'tabClosed':
              this.tabManager?.removeTab(e.tabId);
              this.syncAll();
              break;
            case 'newTabRequested':
              this.openNewTab();
              break;
            case 'contextMenu':
              this.showTabContextMenu(e.tabId, e.x, e.y);
              break;
          }
        });
      }
      if (areas.toolbar) {
        this.addressBarView = new AddressBarView(this.addressBar);
        const addressSlot = areas.toolbar.querySelector('.address-bar-slot');
        if (addressSlot) {
          this.addressBarView.attach(addressSlot as HTMLElement);
        }
      }
      if (areas.bookmarkBar) {
        this.bookmarkBarView = new BookmarkBarView(this.bookmarkBar);
        this.bookmarkBarView.attach(areas.bookmarkBar);
        this.bookmarkBarView.setEventHandler((e) => {
          if (e.kind === 'bookmarkClicked') {
            if (e.bookmark.url) void this.navigate(e.bookmark.url);
          }
        });
      }
      if (this.config.hideChromeUI) {
        // Keep all internal wiring (navigationBridge, syncAll, tab events)
        // fully intact — just hide the rendered chrome, since an external
        // native shell (e.g. Android Compose) is driving navigation instead.
        if (areas.titleBar) areas.titleBar.style.display = 'none';
        if (areas.toolbar) areas.toolbar.style.display = 'none';
        if (areas.tabBar) areas.tabBar.style.display = 'none';
        if (areas.bookmarkBar) areas.bookmarkBar.style.display = 'none';
      }
      if (areas.statusBar) {
        this.statusBarView = new StatusBarView(this.statusBar);
        this.statusBarView.attach(areas.statusBar);
        this.statusBarView.setEventHandler((e) => {
          if (e.kind === 'shieldClicked') {
            this.toolbar?.toggleShield();
          } else if (e.kind === 'zoomChanged') {
            this.statusBar?.setZoom(e.zoom);
          }
        });
      }
    }

    this.tabManager.on('tabCreated', () => this.syncAll());
    const compatTabs = (): void => { void this.compat?.onTabsChanged((this.tabManager?.tabs ?? []).map((t) => t.id)); };
    this.tabManager.on('tabRemoved', () => { compatTabs(); this.syncAll(); });
    this.tabManager.on('tabActivated', () => { this.search?.onPageLeaving(); compatTabs(); this.syncAll(); });

    // Use DI-provided NavigationController when available (wired to the engine,
    // history service and CSP guards); otherwise fall back to a local controller.
    // The pipeline is re-synced when DI setters deliver services after mount().
    this.syncNavigationPipeline();
    // The restored active tab's page loads once the real pipeline exists (loadRestoredTabWhenReady).
    this.restoredTabPending = !!(savedTabs && savedTabs.tabs.length > 0);
    this.loadRestoredTabWhenReady();

    // Wire toolbar events through the bridge (shield + bookmark remain local).
    this.toolbar.on('shieldToggle', (e) => {
      const enabled = (e as { readonly kind: 'shieldToggle'; readonly enabled: boolean }).enabled;
      // Use DI-registered blockers (shared with engine middleware) when available,
      // fall back to local instances.
      const tb = this.diTrackerBlocker ?? this.trackerBlocker;
      const ab = this.diAdBlocker ?? this.adBlocker;
      tb?.setEnabled(enabled);
      ab?.setEnabled(enabled);
      this.compat?.setBlocking(enabled);
      this.statusBar?.setStatus(enabled ? 'Shield enabled' : 'Shield disabled');
    });
    this.toolbar.on('menuClick', () => this.showMainMenu());
    this.toolbar.on('bookmarkAdd', () => {
      if (this.tabManager?.activeTab) {
        const tab = this.tabManager.activeTab;
        this.bookmarkBar?.addBookmark(tab.title || tab.url, tab.url);
        this.syncBookmarkBar();
      }
    });

    // Wire address bar keyboard shortcuts.
    this.addressBarView?.setNavigationCallbacks({
      onBack: () => this.goBack(),
      onForward: () => this.goForward(),
      onReload: () => this.reload(),
      onStop: () => this.stop(),
    });

    this.installSearch();

    // Ctrl+T / Cmd+T: open a new tab from anywhere in the window.
    this.tabKeyHandler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 't') {
        e.preventDefault();
        this.openNewTab();
      }
    };
    document.addEventListener('keydown', this.tabKeyHandler);

    if (this.tabManager.count === 0) this.tabManager.createTab();

    if (areas.content) {
      this.contentArea = areas.content;
      this.contentRenderer = new ContentRenderer();
      this.contentRenderer.attach(areas.content);
      if (this.browserName) {
        this.contentRenderer.setBrandName(this.browserName.name);
        this.browserName.onNameChanged((name) => {
          this.contentRenderer?.setBrandName(name);
        });
      }
      this.contentRenderer.setLinkHoverHandler((url) => {
        this.statusBar?.setHoverUrl(url ?? '');
      });
      // The real home page (logo, search box with suggestions, tiles), not the renderer's static picture of one.
      this.renderNewTabPage();

      // Listen for navigation events from rendered content (e.g. search result links).
      this.contentNavigateHandler = (e: Event) => {
        const detail = (e as CustomEvent).detail;
        if (detail?.url) {
          void this.navigate(detail.url);
        }
      };
      areas.content.addEventListener('nova-navigate', this.contentNavigateHandler);

      // Right-click on a rendered page: links, images, or the page itself (desktop only — Android has its own long-press menu).
      this.pageContextMenu = new PageContextMenuController({
        area: areas.content,
        menu: () => (this.contextMenu ??= new ContextMenu()),
        resolveTarget: (x, y) => this.resolveContextTarget(x, y),
        selectionAt: (x, y) => this.search?.selectionAt(x, y) ?? '',
        scrollY: () => this.paintEngine?.getScroll().y ?? 0,
        context: () => {
          const state = this.getChromeState();
          return { pageUrl: state.addressValue, engineName: this.currentDefaultEngine().name, canGoBack: state.canGoBack, canGoForward: state.canGoForward };
        },
        actions: {
          openInNewTab: (url) => { this.createTab(url); },
          copy: (text) => this.search?.copyText(text),
          searchFor: (text) => this.search?.searchFor(text),
          askAi: (text) => this.search?.askAi(text),
          back: () => this.goBack(),
          forward: () => this.goForward(),
          reload: () => this.reload(),
          find: () => { this.search?.openFindBar(); },
        },
      });
      // Android drives its own native long-press sheet (android-native-bridge.ts); attaching here too would open both.
      if (!this.config.hideChromeUI) this.pageContextMenu.attach();
      this.search?.enableSelection();

      // Compatibility mode: only the Windows app has the Chromium view (never inside the Android shell).
      const bridge = compatBridge();
      if (bridge && !this.config.hideChromeUI) {
        this.compat = new CompatController({
          bridge,
          area: () => this.contentArea,
          activeTabId: () => this.tabManager?.activeTabId ?? null,
          isIncognito: () => this.isIncognito(),
          stopEngine: () => { this.videoPlayer?.close(); this.navigationBridge?.stop(); },
          engineBack: () => this.navigationBridge?.goBack(),
          navigateEngine: (url) => { void this.navigate(url); },
          onState: (tabId, state) => this.onCompatState(tabId, state),
        });
      }

      // Wheel, keys and a scrollbar for pages taller than the viewport (desktop only).
      this.pageScroll = new PageScrollController({
        area: areas.content,
        scroll: () => this.paintEngine?.getScroll() ?? { y: 0, max: 0, viewportHeight: 0, documentHeight: 0 },
        scrollTo: (y) => this.scrollPageTo(y),
        onPullRefresh: () => this.reload(),
      });
      this.pageScroll.attach();
    }

    this._mounted = true;
  }

  /** Omnibox, nova://search, find-in-page and the personal archive, wired to this window's tabs and services. */
  private installSearch(): void {
    this.search = new SearchIntegration({
      addressBar: () => this.addressBar,
      addressBarView: () => this.addressBarView,
      contentArea: () => this.contentArea,
      settings: () => this.settingsService,
      history: () => this.historyService,
      bookmarks: () => this.bookmarkService,
      listTabs: () => (this.tabManager?.tabs ?? []).map((t) => ({
        id: t.id, title: t.title || t.url, url: t.url, active: t.id === this.tabManager?.activeTabId,
      })),
      isIncognito: () => this.isIncognito(),
      defaultEngine: () => this.currentDefaultEngine(),
      engines: () => this.searchEngineManager.getEngines(),
      normalizeUrl: (raw) => this.parser.normalize(raw),
      open: (url, newTab) => {
        if (newTab) this.createTab(url);
        else void this.navigate(url);
      },
      switchTab: (id) => { this.activateTabExternal(id); },
      reload: () => this.reload(),
      closeActiveTab: () => {
        const id = this.tabManager?.activeTabId;
        if (id) this.closeTab(id);
      },
      deleteHistoryEntry: (id) => this.removeHistoryEntryExternal(id),
      addEngine: ({ name, url, keyword }) => {
        const key = keyword.trim().toLowerCase();
        if (this.validateNewEngine(name.trim(), url.trim(), key) !== null) return false;
        this.searchEngineManager.addEngine({ name: name.trim(), url: url.trim(), keyword: key }); // persists, refreshes Settings and the !bangs
        return true;
      },
      warmHost: (host) => dnsPrefetchHint(host),
      // The backfill's fetch. In the Android app it shares the fetch bridge's 8 slots with the page being viewed, but
      // takes at most one: one document at a time, with a pause between them.
      fetchDocument: (url, signal) => {
        if (!this.documentLoader) return Promise.reject(new Error('No document loader'));
        return this.documentLoader.load(url, signal);
      },
      scroll: () => this.paintEngine?.getScroll() ?? { y: 0, documentHeight: 0 },
      scrollTo: (y) => this.scrollPageTo(y),
    });
    this.search.install();
    if (this.pageDocumentProvider) this.search.setPageDocumentProvider(this.pageDocumentProvider);
  }

  async unmount(): Promise<void> {
    this.navigationFetcher?.dispose();
    this.pipelineController?.off('navigationCommitted', this.onNavigationCommitted);
    this.search?.dispose();
    this.compat?.dispose();
    this.compat = null;
    this.search = null;
    this.pageContextMenu?.dispose();
    this.pageContextMenu = null;
    this.pageScroll?.dispose();
    this.pageScroll = null;
    this.cleanupSettingsPage();
    this.cleanupDownloadsPage();
    this.cleanupContentPanel();
    this.navigationBridge?.dispose();
    this.addressBarView?.dispose();
    this.tabStripView?.dispose();
    this.bookmarkBarView?.dispose();
    this.statusBarView?.dispose();
    this.toolbarView?.dispose();
    this.trackerBlocker?.dispose();
    this.adBlocker?.dispose();
    this.tabSessionBridge?.dispose();
    this.tabPersistence?.dispose();
    this.tabManager?.dispose();
    this.contextManager?.dispose();
    this.contentRenderer?.dispose();
    if (this.contentArea && this.contentNavigateHandler) {
      this.contentArea.removeEventListener('nova-navigate', this.contentNavigateHandler);
    }
    if (this.tabKeyHandler) {
      document.removeEventListener('keydown', this.tabKeyHandler);
    }
    this.layout?.dispose();
    if (this.container) {
      this.container.innerHTML = '';
    }
    this.navigationFetcher = null;
    this.navigationBridge = null;
    this.addressBarView = null;
    this.tabStripView = null;
    this.bookmarkBarView = null;
    this.statusBarView = null;
    this.toolbarView = null;
    this.trackerBlocker = null;
    this.adBlocker = null;
    this.tabManager = null;
    this.tabSessionBridge = null;
    this.tabPersistence = null;
    this.contextManager = null;
    this.contentRenderer = null;
    this.contentArea = null;
    this.contentNavigateHandler = null;
    this.tabKeyHandler = null;
    this.layout = null;
    this._mounted = false;
  }

  async navigate(url: string, postData?: PostData): Promise<void> {
    if (this.navigationBridge) {
      await this.navigationBridge.navigate(url, postData);
      // Built-in pages were already drawn when the navigation committed (onNavigationCommitted).
      const currentUrl = this.navigationBridge.currentUrl;
      const inPage = this.pipelineController?.getCurrentEntry()?.type === NavigationType.HashChange; // it is on screen
      if (currentUrl && !inPage && !this.drawnOnCommit(this.parseOrNull(currentUrl))) {
        this.handleContentForUrl(currentUrl);
      }
      this.syncAll();
      return;
    }
  }

  private parseOrNull(url: string): ParsedUrl | null {
    try {
      return this.parser.parse(url);
    } catch {
      return null;
    }
  }

  /**
   * Built-in pages are drawn the moment their navigation commits. `about:blank` is the exception:
   * it is what a tab starts as, and committing it must not wipe the start screen — only an explicit
   * navigate('about:blank') clears the content.
   */
  private drawnOnCommit(parsed: ParsedUrl | null): boolean {
    return !!parsed && parsed.isSpecialPage && parsed.normalized !== 'about:blank';
  }

  /**
   * Route content rendering based on URL scheme.
   * HTTP/HTTPS go through the BrowserEngine pipeline.
   * Internal pages (nova://, about:) are rendered directly.
   */
  private handleContentForUrl(url: string): void {
    try {
      const parsed = this.parser.parse(url);

      // Special pages
      if (parsed.isSpecialPage) {
        this.renderSpecialPage(parsed.normalized, url);
        return;
      }

      // Data URLs
      if (parsed.protocol === 'data:') {
        this.contentRenderer?.renderHtml(
          `<html><body style="margin:0;"><iframe src="${escapeHtml(url)}" style="width:100%;height:100vh;border:none;"></iframe></body></html>`,
          { title: 'Data URL' },
        );
        return;
      }

      // File URLs
      if (parsed.protocol === 'file:') {
        this.contentRenderer?.renderHtml(
          `<html><body style="font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f8f9fa;">
            <div style="text-align:center;color:#5f6368;">
              <div style="font-size:48px;margin-bottom:16px;">📁</div>
              <h2 style="margin:0 0 8px;">Local File</h2>
              <p style="margin:0;word-break:break-all;max-width:500px;">${escapeHtml(parsed.pathname)}</p>
            </div>
          </body></html>`,
          { title: parsed.pathname || 'Local File' },
        );
        return;
      }

      // HTTP/HTTPS: content is rendered by the engine pipeline via NavigationFetcher.
      // If the engine is not available, show a fallback.
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        if (!this.browserEngine) {
          this.contentRenderer?.renderHtml(
            `<html><body style="font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f8f9fa;">
              <div style="text-align:center;color:#5f6368;">
                <h2 style="margin:0 0 8px;">${escapeHtml(parsed.hostname)}</h2>
                <p style="margin:0;word-break:break-all;max-width:500px;">${escapeHtml(url)}</p>
                <p style="margin:0;font-size:12px;color:#9aa0a6;">Engine not connected</p>
              </div>
            </body></html>`,
            { title: parsed.hostname || url },
          );
        }
        return;
      }

      // Other protocols
      this.contentRenderer?.renderHtml(
        `<html><body style="font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f8f9fa;">
          <div style="text-align:center;color:#5f6368;">
            <div style="font-size:48px;margin-bottom:16px;">🔗</div>
            <h2 style="margin:0 0 8px;">${escapeHtml(parsed.protocol.replace(':', '').toUpperCase())} Protocol</h2>
            <p style="margin:0;word-break:break-all;max-width:500px;">${escapeHtml(url)}</p>
          </div>
        </body></html>`,
        { title: parsed.protocol + url },
      );
    } catch {
      this.contentRenderer?.renderError(
        'Unable to Load',
        `The URL "${url}" could not be parsed.`,
        url,
      );
    }
  }

  /**
   * Render internal pages (nova://, about:).
   */
  private renderSpecialPage(page: string, url: string): void {
    this.cleanupContentPanel();
    this.contentRenderer?.clear(); // drop whatever the previous page left in the content area

    // `nova://search?q=x` → `nova://search`: pages that take parameters read them from `url`.
    switch (page.replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase()) {
      case 'about:blank':
      case 'nova://devtools': // drawn by the engine (its DevTools snapshot), like a web page
        break;

      case 'about:newtab':
      case 'nova://newtab':
        this.renderNewTabPage();
        break;

      case 'nova://settings':
      case 'about:settings':
        this.renderSettingsPanel();
        break;

      case 'nova://downloads':
        this.renderDownloadsPanel();
        break;

      case 'nova://research':
        this.renderResearchPanel(parseResearchUrl(url));
        break;

      case 'nova://search':
        this.renderSearchPanel(url);
        break;

      case 'nova://extensions':
        this.renderExtensionsPanel();
        break;

      case 'nova://history':
        this.renderHistoryPanel();
        break;

      case 'nova://bookmarks':
        this.renderBookmarksPanel();
        break;

      case 'nova://privacy':
        this.renderPrivacyPanel();
        break;

      case 'nova://saved':
        this.renderSavedPage(url);
        break;

      default:
        this.contentRenderer?.renderHtml(
          `<html><body style="font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f8f9fa;">
            <div style="text-align:center;color:#5f6368;">
              <h2 style="margin:0 0 8px;">${escapeHtml(this.browserName?.name ?? 'Nova Browser')}</h2>
              <p style="margin:0;">${escapeHtml(page)}</p>
            </div>
          </body></html>`,
          { title: page },
        );
        break;
    }
  }

  private renderSettingsPanel(): void {
    if (!this.contentArea) return;
    this.cleanupContentPanel();
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;';
    this.contentArea.appendChild(container);
    this.activeContentPanel = container;
    this.activeSettingsPage = new SettingsPage(this.buildSettingsSections());
    this.activeSettingsPage.mount(container);
    this.activeSettingsPage.on('actionTriggered', (event) => {
      if (event.key === 'openPrivacyPolicy') void this.navigate('nova://privacy');
    });
    if (this.settingsService) {
      this.settingsService.init(this.activeSettingsPage);
    }
  }

  /** A page saved for offline reading, drawn with scripts off; its links open in this tab. */
  private renderSavedPage(url: string): void {
    let id = '';
    try { id = new URL(url).searchParams.get('id') ?? ''; } catch { /* malformed: not found below */ }
    const saved = id ? this.savedPageSource?.(id) ?? null : null;
    if (!saved) {
      this.contentRenderer?.renderError('Saved page not found', 'It may have been deleted.', url);
      return;
    }
    this.contentRenderer?.renderHtml(saved.html, {
      title: saved.title,
      noScripts: true,
      onLinkClick: (target) => { void this.navigate(target); },
    });
  }

  private renderPrivacyPanel(): void {
    if (!this.contentArea) return;
    this.cleanupContentPanel();
    this.contentRenderer?.renderHtml(PRIVACY_POLICY_HTML, { title: 'Privacy Policy' });
  }

  private renderNewTabPage(): void {
    if (!this.contentArea) return;
    this.cleanupContentPanel();
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;';
    this.contentArea.appendChild(container);
    this.activeContentPanel = container;
    this.activeNewTabPage = new NewTabPage();
    this.activeNewTabPage.setSuggestionSource((text) => this.search?.suggest(text) ?? Promise.resolve([]));
    this.syncSearchEngineManagerFromSettings();
    this.activeNewTabPage.setSearchEngineManager(this.searchEngineManager);

    this.activeNewTabPage.mount(container);
    this.refreshIndexNotice();

    this.activeNewTabPage.on('navigate', (event) => {
      if (event.url) this.navigate(event.url);
    });

    this.activeNewTabPage.on('tileAction', async (event) => {
      if (event.action === 'openInNewTab' && event.url) {
        this.createTab(event.url);
      } else if (event.action === 'remove' && event.url && this.bookmarkService) {
        const bm = await this.bookmarkService.getBookmarkByUrl(event.url);
        if (bm) await this.bookmarkService.removeBookmark(bm.id);
      }
    });

    this.loadNewTabData();
  }

  private async loadNewTabData(): Promise<void> {
    if (!this.activeNewTabPage?.isMounted) return;
    try {
      const bookmarks = await this.bookmarkService?.getChildren() ?? [];
      this.activeNewTabPage.setBookmarks(bookmarks.filter(b => !b.folder && b.url));
      const frequent = await this.historyService?.getFrecents(8) ?? [];
      this.activeNewTabPage.setHistoryEntries(frequent);
    } catch {
      // Silently ignore — data sections will simply be empty
    }
  }

  private renderDownloadsPanel(): void {
    if (!this.contentArea) return;
    this.cleanupContentPanel();
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;';
    this.contentArea.appendChild(container);
    this.activeContentPanel = container;
    this.activeDownloadsPage = new DownloadsPage();

    const items = this.downloadManager?.items ?? [];
    this.activeDownloadsPage.mount(container, items);

    if (this.downloadManager) {
      this.downloadsEventHandler = (event: { kind: string }) => {
        if (this.activeDownloadsPage && this.downloadManager) {
          this.activeDownloadsPage.updateItems(this.downloadManager.items);
        }
      };
      this.downloadManager.on('downloadCreated', this.downloadsEventHandler);
      this.downloadManager.on('downloadProgress', this.downloadsEventHandler);
      this.downloadManager.on('downloadCompleted', this.downloadsEventHandler);
      this.downloadManager.on('downloadFailed', this.downloadsEventHandler);
      this.downloadManager.on('downloadCancelled', this.downloadsEventHandler);
      this.downloadManager.on('downloadPaused', this.downloadsEventHandler);
    }

    this.activeDownloadsPage.on('downloadAction', async (event) => {
      if (!this.downloadManager || !event.downloadId) return;
      switch (event.action) {
        case 'pause': await this.downloadManager.pause(event.downloadId); break;
        case 'resume': await this.downloadManager.resume(event.downloadId); break;
        case 'cancel': await this.downloadManager.cancel(event.downloadId); break;
        case 'remove': await this.downloadManager.remove(event.downloadId); break;
        case 'openFile': case 'showInFolder': {
          const item = this.downloadManager.getItem(event.downloadId);
          if (item) await (event.action === 'openFile' ? nativeDownloads()?.open(item.path) : nativeDownloads()?.show(item.path));
          break;
        }
      }
    });
  }

  private renderSearchPanel(url: string): void {
    if (!this.contentArea || !this.search) return;
    this.cleanupContentPanel();
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;';
    this.contentArea.appendChild(container);
    this.activeContentPanel = container;
    this.search.renderSearchPage(container, url);
  }

  /** `query` (from `nova://research?q=…`) starts the research as soon as the page is up. */
  private renderResearchPanel(query: string | null = null): void {
    if (!this.contentArea) return;
    this.cleanupContentPanel();
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;';
    this.contentArea.appendChild(container);
    this.activeContentPanel = container;
    this.activeResearchPage = new ResearchPage();
    if (this.researchService) {
      this.activeResearchPage.setResearchService(this.researchService);
    }
    if (this.settingsService) {
      const maxSearches = this.settingsService.getNumber('researchMaxSearches', 10);
      const model = this.settingsService.getString('researchModel', undefined);
      const options: { maxSearches?: number; model?: string } = {};
      if (maxSearches !== 10) options.maxSearches = maxSearches;
      if (model) options.model = model;
      if (Object.keys(options).length > 0) {
        this.activeResearchPage.setResearchOptions(options);
      }
    }
    this.activeResearchPage.mount(container);

    this.activeResearchPage.on('externalNavigation', (event) => {
      if (event.url) this.navigate(event.url);
    });

    if (query) this.activeResearchPage.submitQuery(query);
  }

  private renderExtensionsPanel(): void {
    if (!this.contentArea) return;
    this.cleanupContentPanel();
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;';
    this.contentArea.appendChild(container);
    this.activeContentPanel = container;
    this.activeExtensionsPage = new ExtensionsPage();
    this.activeExtensionsPage.mount(container);
    if (this.extensionLoader && this.extensionPermissions) {
      this.activeExtensionsPage.setExtensions(this.extensionLoader, this.extensionPermissions);
    }
  }

  private renderHistoryPanel(): void {
    if (!this.contentArea) return;
    this.cleanupContentPanel();
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;overflow-y:auto;font-family:system-ui,-apple-system,sans-serif;';
    this.contentArea.appendChild(container);
    this.activeContentPanel = container;

    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:20px 24px 12px;position:sticky;top:0;background:#fff;z-index:1;border-bottom:1px solid #e8eaed;';

    const title = document.createElement('h1');
    title.textContent = 'History';
    title.style.cssText = 'margin:0;font-size:20px;color:#202124;';
    header.appendChild(title);

    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.placeholder = 'Search history';
    searchInput.style.cssText = 'padding:8px 12px;border:1px solid #dfe1e5;border-radius:8px;font-size:14px;width:280px;outline:none;';
    header.appendChild(searchInput);

    container.appendChild(header);

    const listContainer = document.createElement('div');
    listContainer.style.cssText = 'padding:0 24px;';
    container.appendChild(listContainer);

    const renderList = async () => {
      if (!this.historyService) return;
      const query = searchInput.value.trim();
      let entries;
      if (query) {
        const result = await this.historyService.query({ query, maxResults: 200 });
        entries = result.entries;
      } else {
        entries = await this.historyService.getRecent(200);
      }
      listContainer.innerHTML = '';
      if (entries.length === 0) {
        const empty = document.createElement('div');
        empty.style.cssText = 'text-align:center;padding:60px 20px;color:#9aa0a6;';
        empty.innerHTML = '<div style="font-size:48px;margin-bottom:16px;">🕐</div><p>No history entries yet</p>';
        listContainer.appendChild(empty);
        return;
      }
      for (const entry of entries) {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;padding:10px 12px;border-bottom:1px solid #f1f3f4;cursor:pointer;gap:12px;';
        row.addEventListener('mouseenter', () => { row.style.background = '#f8f9fa'; });
        row.addEventListener('mouseleave', () => { row.style.background = ''; });

        const favicon = document.createElement('div');
        favicon.style.cssText = 'width:16px;height:16px;border-radius:50%;background:#e8eaed;flex-shrink:0;';
        row.appendChild(favicon);

        const info = document.createElement('div');
        info.style.cssText = 'flex:1;min-width:0;';

        const titleEl = document.createElement('div');
        titleEl.style.cssText = 'font-size:14px;color:#202124;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        titleEl.textContent = entry.title || entry.url;
        info.appendChild(titleEl);

        const urlEl = document.createElement('div');
        urlEl.style.cssText = 'font-size:12px;color:#5f6368;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        urlEl.textContent = entry.url;
        info.appendChild(urlEl);

        row.appendChild(info);

        const time = document.createElement('div');
        time.style.cssText = 'font-size:12px;color:#9aa0a6;flex-shrink:0;white-space:nowrap;';
        time.textContent = new Date(entry.lastVisitTime).toLocaleString();
        row.appendChild(time);

        row.addEventListener('click', () => {
          void this.navigate(entry.url);
        });

        listContainer.appendChild(row);
      }
    };

    void renderList();
    searchInput.addEventListener('input', () => void renderList());
  }

  private renderBookmarksPanel(): void {
    if (!this.contentArea) return;
    this.cleanupContentPanel();
    const container = document.createElement('div');
    container.style.cssText = 'width:100%;height:100%;overflow-y:auto;font-family:system-ui,-apple-system,sans-serif;';
    this.contentArea.appendChild(container);
    this.activeContentPanel = container;

    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:20px 24px 12px;position:sticky;top:0;background:#fff;z-index:1;border-bottom:1px solid #e8eaed;';

    const title = document.createElement('h1');
    title.textContent = 'Bookmarks';
    title.style.cssText = 'margin:0;font-size:20px;color:#202124;';
    header.appendChild(title);

    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.placeholder = 'Search bookmarks';
    searchInput.style.cssText = 'padding:8px 12px;border:1px solid #dfe1e5;border-radius:8px;font-size:14px;width:280px;outline:none;';
    header.appendChild(searchInput);

    container.appendChild(header);

    const listContainer = document.createElement('div');
    listContainer.style.cssText = 'padding:0 24px;';
    container.appendChild(listContainer);

    const renderList = async () => {
      if (!this.bookmarkService) return;
      const query = searchInput.value.trim();
      let entries;
      if (query) {
        entries = await this.bookmarkService.search(query);
      } else {
        entries = await this.bookmarkService.getChildren(null);
      }
      listContainer.innerHTML = '';
      if (entries.length === 0) {
        const empty = document.createElement('div');
        empty.style.cssText = 'text-align:center;padding:60px 20px;color:#9aa0a6;';
        empty.innerHTML = '<div style="font-size:48px;margin-bottom:16px;">⭐</div><p>No bookmarks yet</p><p style="font-size:13px;">Add bookmarks by clicking the star icon in the address bar</p>';
        listContainer.appendChild(empty);
        return;
      }
      for (const entry of entries) {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;padding:10px 12px;border-bottom:1px solid #f1f3f4;cursor:pointer;gap:12px;';
        row.addEventListener('mouseenter', () => { row.style.background = '#f8f9fa'; });
        row.addEventListener('mouseleave', () => { row.style.background = ''; });

        const icon = document.createElement('div');
        icon.style.cssText = 'font-size:16px;width:20px;text-align:center;flex-shrink:0;';
        icon.textContent = entry.url ? '⭐' : '📁';
        row.appendChild(icon);

        const info = document.createElement('div');
        info.style.cssText = 'flex:1;min-width:0;';

        const titleEl = document.createElement('div');
        titleEl.style.cssText = 'font-size:14px;color:#202124;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        titleEl.textContent = entry.title;
        info.appendChild(titleEl);

        if (entry.url) {
          const urlEl = document.createElement('div');
          urlEl.style.cssText = 'font-size:12px;color:#5f6368;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
          urlEl.textContent = entry.url;
          info.appendChild(urlEl);
        }

        row.appendChild(info);

        const removeBtn = document.createElement('button');
        removeBtn.textContent = '×';
        removeBtn.style.cssText = 'border:none;background:none;cursor:pointer;font-size:18px;color:#9aa0a6;padding:4px;opacity:0;transition:opacity 0.15s;';
        removeBtn.addEventListener('mouseenter', () => { removeBtn.style.opacity = '1'; });
        removeBtn.addEventListener('mouseleave', () => { removeBtn.style.opacity = '0'; });
        row.addEventListener('mouseenter', () => { removeBtn.style.opacity = '0.6'; });
        row.addEventListener('mouseleave', () => { removeBtn.style.opacity = '0'; });
        removeBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          if (entry.id) await this.bookmarkService?.removeBookmark(entry.id);
          void renderList();
        });
        row.appendChild(removeBtn);

        if (entry.url) {
          row.addEventListener('click', () => {
            void this.navigate(entry.url!);
          });
        }

        listContainer.appendChild(row);
      }
    };

    void renderList();
    searchInput.addEventListener('input', () => void renderList());
  }

  private showTabContextMenu(tabId: string, x: number, y: number): void {
    if (!this.contextMenu) this.contextMenu = new ContextMenu();

    const tab = this.tabManager?.getTab(tabId);
    if (!tab) return;

    const items: ContextMenuItem[] = [
      { label: 'New Tab', icon: '＋', action: () => { this.openNewTab(); } },
      { separator: true },
      { label: tab.pinned ? 'Unpin Tab' : 'Pin Tab', icon: tab.pinned ? '🔓' : '📌', action: () => {
        this.tabManager?.setTabPinned(tabId, !tab.pinned);
        this.syncAll();
      }},
      { label: 'Reload', icon: '↻', action: () => { this.tabManager?.activateTab(tabId); this.reload(); } },
      { label: 'Duplicate', icon: '⧉', action: () => {
        const newTab = this.tabManager?.createTab();
        if (newTab && tab.url) {
          void this.navigationBridge?.navigate(tab.url);
        }
      }},
      { separator: true },
      { label: 'Close Tab', icon: '✕', action: () => {
        this.tabManager?.removeTab(tabId);
        if (this.tabManager && this.tabManager.count === 0) this.tabManager.createTab();
        this.syncAll();
      }},
      { label: 'Close Other Tabs', icon: '', action: () => {
        const tabs = this.tabManager?.tabs ?? [];
        for (const t of tabs) {
          if (t.id !== tabId) this.tabManager?.removeTab(t.id);
        }
        if (this.tabManager && this.tabManager.count === 0) this.tabManager.createTab();
        this.syncAll();
      }},
    ];

    this.contextMenu.show(x, y, items);
  }

  /**
   * Map a protocol scheme to a human-readable label for the status bar.
   */
  private getProtocolLabel(scheme: string): string {
    const labels: Record<string, string> = {
      'https:': 'HTTPS',
      'http:':  'HTTP',
      'ws:':    'WS',
      'wss:':   'WSS',
      'ftp:':   'FTP',
      'ftps:':  'FTPS',
      'sftp:':  'SFTP',
      'file:':  'FILE',
      'data:':  'DATA',
      'blob:':  'BLOB',
      'about:': 'ABOUT',
      'nova:':  'NOVA',
      'mailto:': 'MAILTO',
      'tel:':   'TEL',
      'sms:':   'SMS',
      'smsto:': 'SMS',
      'ssh:':   'SSH',
      'magnet:': 'MAGNET',
      'news:':  'NEWS',
      'nntp:':  'NNTP',
      'gopher:': 'GOPHER',
      'wais:':  'WAIS',
      // Gateway: Proxy
      'http-proxy:':  'HTTP-PROXY',
      'https-proxy:': 'HTTPS-PROXY',
      'socks4:':  'SOCKS4',
      'socks4a:': 'SOCKS4A',
      'socks5:':  'SOCKS5',
      'pac+http:':  'PAC',
      'pac+https:': 'PAC/TLS',
      'wpad:':    'WPAD',
      // Gateway: DNS
      'dns:':       'DNS',
      'dns+udp:':   'DNS/UDP',
      'dns+tcp:':   'DNS/TCP',
      'https+dns:': 'DoH',
      'tls+dns:':   'DoT',
      'quic+dns:':  'DoQ',
      'dnssec:':    'DNSSEC',
      'mdns:':      'mDNS',
      // Gateway: Tunnel
      'ssh-tunnel:': 'SSH-TUNNEL',
      'wg:':         'WIREGUARD',
      'openvpn:':    'OPENVPN',
      'ipsec:':      'IPSEC',
      'ikev2:':      'IKEV2',
      'l2tp:':       'L2TP',
      'gre:':        'GRE',
      'ipip:':       'IPIP',
      'vxlan:':      'VXLAN',
      'geneve:':     'GENEVE',
      '6to4:':       '6TO4',
      'isatap:':     'ISATAP',
      'teredo:':     'TEREDO',
      // Gateway: NAT
      'upnp:':     'UPnP',
      'nat-pmp:':  'NAT-PMP',
      'pcp:':      'PCP',
      'stun:':     'STUN',
      'stuns:':    'STUN/TLS',
      'turn:':     'TURN',
      'turns:':    'TURN/TLS',
      'ice:':      'ICE',
      // Gateway: Access
      'captive:':    'CAPTIVE',
      'radius:':     'RADIUS',
      'radiustls:':  'RADIUS/TLS',
      'tacacs:':     'TACACS+',
      'dot1x:':      '802.1X',
      'wispr:':      'WISPr',
      // Gateway: Load Balancer
      'health:':  'HEALTH',
      'consul:':  'CONSUL',
      // Gateway: CDN
      'cdn:':       'CDN',
      'cdn+push:':  'CDN-PUSH',
      'cdn+pull:':  'CDN-PULL',
      // Gateway: Discovery
      'ssdp:':    'SSDP',
      'bonjour:': 'BONJOUR',
      'avahi:':   'AVAHI',
      'dnssd:':   'DNS-SD',
    };
    return labels[scheme] ?? scheme.replace(':', '').toUpperCase();
  }

  /**
   * Determine whether a protocol scheme represents an encrypted connection.
   */
  private isSecureProtocol(scheme: string): boolean {
    const secureProtocols = new Set([
      'https:', 'wss:', 'ftps:', 'sftp:', 'ssh:',
      'file:', 'nova:', 'about:', 'data:', 'blob:',
      'mailto:', 'tel:', 'sms:', 'smsto:', 'magnet:',
      // Gateway: encrypted protocols
      'https-proxy:', 'pac+https:', 'tls+dns:', 'quic+dns:', 'https+dns:',
      'ssh-tunnel:', 'wg:', 'openvpn:', 'ipsec:', 'ikev2:', 'vxlan:', 'geneve:',
      'stuns:', 'turns:', 'captive:', 'radiustls:', 'tacacs:', 'wispr:',
      'consul:', 'cdn:', 'cdn+push:', 'cdn+pull:',
    ]);
    return secureProtocols.has(scheme);
  }

  reload(): void {
    if (this.compat?.active) { this.compat.go('reload'); return; }
    this.navigationBridge?.reload();
  }

  goBack(): void {
    if (this.compat?.active) { void this.compat.back(); return; }
    this.navigationBridge?.goBack();
  }

  goForward(): void {
    if (this.compat?.active) { this.compat.go('forward'); return; }
    this.navigationBridge?.goForward();
  }

  stop(): void {
    if (this.compat?.active) { this.compat.go('stop'); return; }
    this.navigationBridge?.stop();
  }

  /** A compatibility page's state: the tab, the address bar, history and the shield count follow it. */
  private onCompatState(tabId: string, s: CompatState): void {
    const tab = this.tabManager?.getTab(tabId);
    if (!tab) return;
    if (s.url) tab.setUrl(s.url);
    if (s.title) tab.setTitle(s.title);
    tab.setLoading(s.loading);
    if (tabId === this.tabManager?.activeTabId && s.url) this.addressBar?.setValue(s.url);
    this.tabBlocked.set(tabId, { ads: s.blocked.ads, trackers: s.blocked.trackers });
    if (!s.loading && s.url && s.url !== this.lastCompatVisit && !this.isIncognito()) {
      this.lastCompatVisit = s.url;
      void this.historyService?.addVisit(s.url, s.title || s.url);
    }
    this.syncAll();
  }

  private syncToolbar(): void {
    if (this.navigationBridge) {
      this.toolbar?.setCanGoBack(this.navigationBridge.canGoBack);
      this.toolbar?.setCanGoForward(this.navigationBridge.canGoForward);
    } else if (this.tabManager) {
      const tab = this.tabManager.activeTab;
      if (tab) {
        this.toolbar?.setCanGoBack(tab.canGoBack());
        this.toolbar?.setCanGoForward(tab.canGoForward());
      }
    }
    if (this.toolbar && this.toolbarView) {
      this.toolbarView.update(this.toolbar.state);
    }
  }

  private syncBookmarkBar(): void {
    this.bookmarkBarView?.update(this.bookmarkBar!.state);
  }

  private syncAll(): void {
    this.tabStrip?.syncWithManager();
    this.tabStripView?.update(this.tabStrip!.state);
    this.addressBarView?.update(this.addressBar!.state);
    this.syncToolbar();
    this.syncBookmarkBar();
    this.emitChromeState();
  }

  private emitChromeState(): void {
    // The status bar's "N blocked" is the active tab's count (it stayed at 0: nothing ever set it).
    const blocked = this.tabBlocked.get(this.tabManager?.activeTabId ?? '');
    if (this.statusBar && this.statusBar.state.blockedCount !== (blocked ? blocked.ads + blocked.trackers : 0)) {
      this.statusBar.setBlockedCount(blocked ? blocked.ads + blocked.trackers : 0);
      this.statusBarView?.update(this.statusBar.state);
    }
    if (this.chromeStateHandlers.size === 0) return;
    const snapshot = this.getChromeState();
    for (const handler of this.chromeStateHandlers) {
      try { handler(snapshot); } catch (err) {
        console.error('[BrowserWindowPage] onChromeState handler threw:', err);
      }
    }
  }

  onChromeState(handler: (snapshot: ChromeStateSnapshot) => void): void {
    this.chromeStateHandlers.add(handler);
  }

  offChromeState(handler: (snapshot: ChromeStateSnapshot) => void): void {
    this.chromeStateHandlers.delete(handler);
  }

  recordBlocked(kind: 'ad' | 'tracker'): void {
    const id = this.tabManager?.activeTabId;
    if (!id) return;
    // A compatibility page counts its own blocks (onCompatState); the engine's stopped load of it must not add to them.
    if (this.compat?.active) return;
    const counts = this.tabBlocked.get(id) ?? { ads: 0, trackers: 0 };
    if (kind === 'ad') counts.ads++; else counts.trackers++;
    this.tabBlocked.set(id, counts);
    // A page can block dozens of requests in a burst: one state push for all of them.
    this.blockedPushTimer ??= setTimeout(() => { this.blockedPushTimer = null; this.emitChromeState(); }, 250);
  }

  getChromeState(): ChromeStateSnapshot {
    const activeTabId = this.tabManager?.activeTabId ?? null;
    const currentTabs = this.tabManager?.tabs ?? [];
    const tabs = currentTabs.map((t) => ({
      id: t.id,
      url: t.url,
      title: t.title || t.url,
      active: t.id === activeTabId,
      pinned: t.pinned,
      loading: t.loading,
      error: this.tabErrors.get(t.id) ?? null,
      blocked: { ...(this.tabBlocked.get(t.id) ?? { ads: 0, trackers: 0 }) },
      needsCompat: this.challengedTabs.has(t.id),
    }));
    for (const id of [...this.challengedTabs]) if (!currentTabs.some((t) => t.id === id)) this.challengedTabs.delete(id); // closed tabs
    if (this.tabBlocked.size > 0) {
      const open = new Set(currentTabs.map((t) => t.id));
      for (const id of [...this.tabBlocked.keys()]) if (!open.has(id)) this.tabBlocked.delete(id); // closed tabs
    }
    // Drop error entries for tabs that no longer exist (keeps the map bounded).
    if (this.tabErrors.size > 0) {
      const ids = new Set(currentTabs.map((t) => t.id));
      for (const id of [...this.tabErrors.keys()]) {
        if (!ids.has(id)) this.tabErrors.delete(id);
      }
    }
    return {
      tabs,
      activeTabId,
      addressValue: this.addressBar?.state.value ?? this.currentUrl,
      canGoBack: this.navigationBridge?.canGoBack ?? false,
      canGoForward: this.navigationBridge?.canGoForward ?? false,
      homeUrl: this.getHomeUrl(),
      searchTemplate: this.getSearchTemplate(),
      incognito: this.incognitoManager?.isActive() ?? false,
    };
  }

  /**
   * Reads the `homePage` setting. Falls back to the same `about:newtab`
   * special page `startup-pages.ts` already uses for a fresh session's
   * initial tab — not `about:blank` — so a user who has never touched the
   * homePage setting (every first install) gets the real New Tab Page
   * (branding, search box, shortcuts — see new-tab-page.ts) instead of a
   * genuinely blank white page for their very first tab.
   */
  private getHomeUrl(): string {
    return this.settingsService?.getString('homePage', 'about:newtab') || 'about:newtab';
  }

  /** Widens the settings page's `defaultSearchEngine` select and appends the dedicated management section. */
  private buildSettingsSections(): SettingsSection[] {
    const options = this.searchEngineManager.getEngines()
      .map(e => ({ label: e.name, value: engineSlug(e.name) }));
    const sections = DEFAULT_SECTIONS.map(section => section.id !== 'general' ? section : {
      ...section,
      settings: section.settings.map(s => s.key !== 'defaultSearchEngine' ? s : { ...s, options }),
    });
    sections.push({
      id: 'search-engines', title: 'Search Engines', icon: '🔎',
      settings: [],
      renderExtra: ({ container }) => this.renderSearchEngineManager(container),
    });
    return sections;
  }

  /** Builds the add/remove/reorder/set-default search-engine management UI for the Settings page. */
  private renderSearchEngineManager(container: HTMLElement): void {
    const engines = this.searchEngineManager.getEngines();

    const list = document.createElement('div');
    list.className = 'search-engine-list';
    list.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-bottom:20px;';

    engines.forEach((engine, index) => {
      const row = document.createElement('div');
      row.className = 'search-engine-row';
      row.dataset.engineId = engine.id;
      row.draggable = true;
      row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--border-subtle,rgba(255,255,255,.06));border-radius:var(--radius-sm,4px);background:var(--bg-surface,#161618);cursor:grab;';

      const icon = document.createElement('span');
      icon.textContent = engine.icon ?? '🔍';
      icon.style.cssText = 'font-size:16px;flex-shrink:0;';
      row.appendChild(icon);

      const info = document.createElement('div');
      info.style.cssText = 'flex:1;min-width:0;';
      const nameRow = document.createElement('div');
      nameRow.style.cssText = 'font-size:13px;font-weight:600;color:var(--text-primary,#e0e0e0);';
      nameRow.textContent = `${engine.name}  !${engine.keyword}`;
      const urlRow = document.createElement('div');
      urlRow.style.cssText = 'font-size:11px;color:var(--text-tertiary,#6a6a68);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      urlRow.textContent = engine.url;
      info.appendChild(nameRow);
      info.appendChild(urlRow);
      row.appendChild(info);

      const defaultBtn = document.createElement('button');
      defaultBtn.type = 'button';
      defaultBtn.className = 'search-engine-default-btn';
      defaultBtn.textContent = engine.isDefault ? '★ Default' : '☆ Set default';
      defaultBtn.style.cssText = `padding:5px 10px;border-radius:var(--radius-sm,4px);font-size:12px;cursor:${engine.isDefault ? 'default' : 'pointer'};border:1px solid var(--border-default,rgba(255,255,255,.1));background:${engine.isDefault ? 'var(--accent-dim,rgba(124,156,245,.12))' : 'var(--bg-elevated,#1c1c1e)'};color:${engine.isDefault ? 'var(--accent,#7c9cf5)' : 'var(--text-secondary,#a0a098)'};flex-shrink:0;`;
      if (!engine.isDefault) {
        defaultBtn.addEventListener('click', () => this.searchEngineManager.setDefaultEngine(engine.id));
      }
      row.appendChild(defaultBtn);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'search-engine-remove-btn';
      removeBtn.textContent = '🗑';
      const canRemove = engines.length > 1;
      removeBtn.disabled = !canRemove;
      removeBtn.style.cssText = `padding:5px 9px;border-radius:var(--radius-sm,4px);font-size:12px;border:1px solid var(--border-default,rgba(255,255,255,.1));background:var(--bg-elevated,#1c1c1e);color:var(--text-secondary,#a0a098);cursor:${canRemove ? 'pointer' : 'not-allowed'};opacity:${canRemove ? '1' : '.4'};flex-shrink:0;`;
      if (canRemove) {
        removeBtn.addEventListener('click', () => this.searchEngineManager.removeEngine(engine.id));
      }
      row.appendChild(removeBtn);

      row.addEventListener('dragstart', (e) => {
        e.dataTransfer?.setData('text/plain', engine.id);
      });
      row.addEventListener('dragover', (e) => e.preventDefault());
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        const draggedId = e.dataTransfer?.getData('text/plain');
        if (!draggedId || draggedId === engine.id) return;
        this.searchEngineManager.reorderEngine(draggedId, index);
        this.persistSearchEngines();
        this.refreshSettingsEngineUI();
      });

      list.appendChild(row);
    });

    container.appendChild(list);

    // Add-engine form
    const form = document.createElement('div');
    form.style.cssText = 'padding:14px;border:1px solid var(--border-subtle,rgba(255,255,255,.06));border-radius:var(--radius-md,6px);background:var(--bg-surface,#161618);display:flex;flex-direction:column;gap:8px;';

    const formTitle = document.createElement('div');
    formTitle.textContent = 'Add a search engine';
    formTitle.style.cssText = 'font-size:13px;font-weight:600;color:var(--text-primary,#e0e0e0);margin-bottom:2px;';
    form.appendChild(formTitle);

    const mkInput = (placeholder: string, className: string): HTMLInputElement => {
      const input = document.createElement('input');
      input.type = 'text';
      input.className = className;
      input.placeholder = placeholder;
      input.style.cssText = 'width:100%;padding:7px 10px;border:1px solid var(--border-default,rgba(255,255,255,.1));border-radius:var(--radius-sm,4px);font-size:13px;background:var(--bg-elevated,#1c1c1e);color:var(--text-primary,#e0e0e0);outline:none;box-sizing:border-box;';
      return input;
    };
    const nameInput = mkInput('Name (e.g. My Search)', 'search-engine-name-input');
    const urlInput = mkInput('URL template with %s (e.g. https://example.com/search?q=%s)', 'search-engine-url-input');
    const keywordInput = mkInput('Keyword (e.g. ex)', 'search-engine-keyword-input');
    const iconInput = mkInput('Icon (optional, e.g. 🔎)', 'search-engine-icon-input');
    form.appendChild(nameInput);
    form.appendChild(urlInput);
    form.appendChild(keywordInput);
    form.appendChild(iconInput);

    const errorDiv = document.createElement('div');
    errorDiv.className = 'search-engine-error';
    errorDiv.style.cssText = 'font-size:12px;color:#e05a5a;display:none;';
    form.appendChild(errorDiv);

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'search-engine-add-btn';
    addBtn.textContent = 'Add engine';
    addBtn.style.cssText = 'align-self:flex-start;padding:7px 16px;border:1px solid var(--border-accent,rgba(124,156,245,.4));border-radius:var(--radius-sm,4px);background:var(--accent,#7c9cf5);color:#fff;font-size:13px;font-weight:600;cursor:pointer;';
    addBtn.addEventListener('click', () => {
      const name = nameInput.value.trim();
      const url = urlInput.value.trim();
      const keyword = keywordInput.value.trim().toLowerCase();
      const icon = iconInput.value.trim() || undefined;

      const problem = this.validateNewEngine(name, url, keyword);
      if (problem) {
        errorDiv.textContent = problem;
        errorDiv.style.display = 'block';
        return;
      }

      this.searchEngineManager.addEngine({ name, url, keyword, icon });
    });
    form.appendChild(addBtn);

    container.appendChild(form);
  }

  /** Why `name`/`url`/`keyword` cannot be added to the engine list, or null when they can (Settings form and engine discovery share it). */
  private validateNewEngine(name: string, url: string, keyword: string): string | null {
    if (!name) return 'Name is required.';
    if (this.searchEngineManager.getEngines().some(e => engineSlug(e.name) === engineSlug(name))) {
      return `An engine named "${name}" already exists.`;
    }
    if (!url || !url.includes('%s')) return 'URL must contain %s as the query placeholder.';
    if (!keyword) return 'Keyword is required.';
    if (this.searchEngineManager.getEngineByKeyword(keyword)) {
      return `Keyword "!${keyword}" is already used by another engine.`;
    }
    return null;
  }

  /** The engine the `defaultSearchEngine` setting names (Nova unless Settings says otherwise); the manager's own default if that engine was removed. */
  private currentDefaultEngine(): SearchEngine {
    const id = this.settingsService?.getString('defaultSearchEngine', 'nova') || 'nova';
    return this.searchEngineManager.getEngines().find(e => engineSlug(e.name) === id.toLowerCase())
      ?? this.searchEngineManager.getDefaultEngine();
  }

  /** The default engine's `%s` search URL template. */
  private getSearchTemplate(): string {
    return this.currentDefaultEngine().url;
  }

  /** The + button, Ctrl+T and the tab menu: a new tab showing the New Tab page. */
  private openNewTab(): void {
    this.createTab('about:newtab');
  }

  /** The ☰ menu: the Android app's main menu, under the button. */
  private showMainMenu(): void {
    const btn = document.querySelector<HTMLElement>('.nova-menu-btn');
    const at = btn?.getBoundingClientRect();
    const url = this.getChromeState().addressValue;
    const onPage = /^https?:/i.test(url);
    const newTab = (incognito: boolean): void => {
      if (this.isIncognito() !== incognito) this.setIncognitoExternal(incognito);
      this.openNewTab();
    };
    const items: ContextMenuItem[] = [
      { label: 'New tab', icon: '＋', action: () => newTab(false) },
      { label: 'New incognito tab', icon: '🕶', action: () => newTab(true) },
      { separator: true },
      { label: 'Bookmarks', icon: '★', action: () => { void this.navigate('nova://bookmarks'); } },
      { label: 'History', icon: '🕘', action: () => { void this.navigate('nova://history'); } },
      { label: 'Downloads', icon: '⬇', action: () => { void this.navigate('nova://downloads'); } },
      ...(onPage ? [
        { separator: true },
        { label: 'Find in page…', icon: '🔎', action: () => { this.search?.openFindBar(); } },
        { label: 'Copy page address', icon: '⧉', action: () => this.search?.copyText(url) },
        // As on Android: moves this site in or out of compatibility mode (a Chromium view), remembered per site.
        ...(this.compat && !this.isIncognito() ? [{
          label: this.compat.active ? 'Compatibility mode: on' : 'Compatibility mode: off',
          icon: this.compat.active ? '☑' : '☐',
          action: () => { void this.compat?.toggle(url); },
        }] : []),
      ] : []),
      { separator: true },
      { label: 'Settings', icon: '⚙', action: () => { void this.navigate('nova://settings'); } },
    ];
    this.contextMenu ??= new ContextMenu();
    this.contextMenu.show(at ? at.right - 200 : window.innerWidth - 220, at ? at.bottom + 4 : 60, items);
  }

  createTab(url?: string): string {
    const tab = this.tabManager?.createTab(url);
    this.syncAll();
    return tab?.id ?? '';
  }

  closeTab(tabId: string): boolean {
    const result = this.tabManager?.removeTab(tabId) ?? false;
    // Closing the last tab opens a fresh home tab (as Chrome does). It used to leave zero tabs:
    // the screen still showed a page that belonged to no tab, and new navigations loaded
    // invisibly until the user found "New tab" in the menu.
    if (result && this.tabManager && this.tabManager.count === 0) {
      const fresh = this.tabManager.createTab();
      this.tabManager.activateTab(fresh.id);
      this.navigationBridge?.syncFromActiveTab();
    }
    this.syncAll();
    return result;
  }

  activateTabExternal(tabId: string): boolean {
    const result = this.tabManager?.activateTab(tabId) ?? false;
    this.navigationBridge?.syncFromActiveTab();
    this.syncAll();
    return result;
  }

  // ── Incognito (private browsing) ───────────────────────────────────────────

  setIncognitoExternal(enabled: boolean): void {
    this.videoPlayer?.close(); // the shell clears the files it cached when private mode ends: nothing may still be adding to them
    if (!this.incognitoManager) this.incognitoManager = new IncognitoManager();
    if (enabled) {
      if (!this.incognitoManager.isActive()) this.incognitoManager.activate();
    } else {
      this.incognitoManager.deactivate();
    }
    setCookieIncognito(enabled);
    this.historyService?.setRecordingPaused?.(enabled); // incognito visits aren't saved
    this.syncAll();
  }

  findInPageExternal(query: string): { total: number; index: number } | null {
    return this.search?.findExternal(query) ?? null;
  }

  findStepExternal(forward: boolean): { total: number; index: number } | null {
    return this.search?.findStepExternal(forward) ?? null;
  }

  clearFindExternal(): void {
    this.search?.clearFindExternal();
  }

  isIncognito(): boolean {
    return this.incognitoManager?.isActive() ?? false;
  }

  // ── Taps on the rendered page ───────────────────────────────────────────────

  clientToPage(x: number, y: number): { x: number; y: number } | null {
    const canvas = this.contentArea?.querySelector('canvas:not(.nova-find-overlay)') as HTMLCanvasElement | null;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const frame = pageFrame(canvas);
    const view = computeViewTransform({ width: rect.width, height: rect.height }, frame, this.paintEngine?.getScroll().y ?? 0);
    return pointToFrame({ x: x - rect.left, y: y - rect.top }, view, frame);
  }

  /** How far the page's scroll has moved an element: a fixed box, or anything in one, stays where it is. */
  private scrollOf(el: DomElement): number {
    return inFixedBox(el) ? 0 : this.paintEngine?.getScroll().y ?? 0;
  }

  /**
   * The page is one painted bitmap, so nothing happened on a tap: links could only be opened
   * from the long-press menu. Now a tap hit-tests the layout, fires `click` through the page's
   * scripts (preventDefault() is honoured, so JS-driven buttons work), then follows the
   * nearest link. ponytail: javascript: links are ignored rather than run.
   */
  activateAt(clientX: number, clientY: number): 'link' | 'scripted' | 'field' | 'submit' | 'none' {
    const layout: ILayoutEngine | null = this.browserEngine?.getPageLayoutEngine?.() ?? null;
    const point = this.clientToPage(clientX, clientY);
    if (!layout || !point) return 'none';
    const scroll = this.paintEngine?.getScroll().y ?? 0;
    const hit = layout.getElementAtPoint(point.x, point.y, scroll);
    if (!hit) return 'none';
    const pageY = point.y - scroll + this.scrollOf(hit); // before the click: its scripts can scroll the page
    const notCanceled = this.browserEngine?.dispatchPageEvent(hit, 'click') ?? true;
    const did = notCanceled ? this.activateElement(hit) : 'scripted';
    // Nothing else to do here: play the video under the tap. That includes a click its scripts cancelled (a custom
    // player's play button), since they can't play it: Nova's media is simulated.
    const video = did === 'none' || did === 'scripted' ? videoAt(hit, point.x, pageY) : null;
    if (!video) return did;
    this.openVideoPlayer(video);
    return 'field';
  }

  /**
   * The default action of a click that was not cancelled: type into a field, tick a box, submit a
   * form, or follow the nearest link. Shared by taps and by page scripts calling `el.click()`
   * (which used to fire the event and then do nothing).
   */
  activateElement(hit: DomElement): 'link' | 'field' | 'submit' | 'none' {
    // Form controls: type into fields, tick boxes, pick options, submit.
    let control: DomElement | null = null;
    for (let n: DomElement | null = hit, guard = 0; n && guard < 16; n = n.parent as DomElement | null, guard++) {
      if (typeof n.tagName === 'string' && controlKind(n)) { control = n; break; }
    }
    if (control && !isDisabled(control)) {
      const kind = controlKind(control);
      if (isTextEditable(control) || kind === 'select') { this.openFieldEditor(control); return 'field'; }
      if (kind === 'checkbox' || kind === 'radio') {
        for (const changed of toggleControl(control)) this.browserEngine?.repaintElement?.(changed);
        this.browserEngine?.dispatchPageEvent(control, 'input');
        this.browserEngine?.dispatchPageEvent(control, 'change');
        return 'field';
      }
      if (isSubmitButton(control)) { this.submitForm(formOf(control), control); return 'submit'; }
    }

    let link: DomElement | null = null;
    for (let node: DomElement | null = hit, guard = 0; node && guard < 64; node = node.parent as DomElement | null, guard++) {
      const tag = typeof node.tagName === 'string' ? node.tagName.toLowerCase() : '';
      if (tag === 'a' && node.attributes.has('href')) { link = node; break; }
    }
    if (!link) return 'none';
    const href = link.attributes.get('href')!.trim();
    if (!href || /^javascript:/i.test(href)) return 'none';
    // A button by its inline `onclick`, which Nova does not run: going to the top would only lose the reader's place.
    if (href === '#' && link.onclickRemoved) return 'none';
    const url = this.resolveContextUrl(href);
    if ((link.attributes.get('target') ?? '').toLowerCase() === '_blank') this.createTab(url);
    else void this.navigate(url);
    return 'link';
  }

  // ── Form fields: a real input over the painted one, form submission ─────────

  private fieldEditor: { el: DomElement; field: HTMLElement; close: () => void } | null = null;
  private videoPlayer: { place: () => void; close: () => void } | null = null;
  private scrolling = false;

  /**
   * The page is a bitmap and its <video> only a painted poster, so a tap lays the platform's own
   * player over the video's box (controls, seeking and fullscreen come with it). It follows the page as
   * it scrolls, and closes on a navigation or tab switch, or when the video is scrolled out of view, hidden or removed.
   * Turning the device lays the page out anew: the page scrolls to the video if that moved it out of view.
   * ponytail: plain media URLs only; MSE/blob: players (YouTube, CNN) need compatibility mode.
   */
  private openVideoPlayer(el: DomElement): void {
    this.videoPlayer?.close();
    const page = this.paintEngine?.getScroll().document;
    const host = document.createElement('div');
    host.className = 'nova-video-player';
    host.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:6;';
    const player = document.createElement('video');
    player.controls = player.autoplay = player.playsInline = true;
    // Formats the platform is sure of go first: WebView says "maybe" to Wikipedia's HLS stream, listed before its WebM, then hangs on it.
    const unsure = (s: DomElement): number => (player.canPlayType(s.attributes.get('type') ?? '') === 'probably' ? 0 : 1);
    for (const s of videoSources(el).sort((p, q) => unsure(p) - unsure(q))) {
      const source = document.createElement('source');
      for (const a of ['type', 'media']) if (s.attributes.get(a)) source.setAttribute(a, s.attributes.get(a)!);
      source.src = this.resolveContextUrl(s.attributes.get('src')!.trim());
      player.appendChild(source);
    }
    const poster = el.attributes.get('poster')?.trim();
    if (poster) player.poster = this.resolveContextUrl(poster);
    host.appendChild(player);

    const close = (): void => {
      if (this.videoPlayer?.close === close) this.videoPlayer = null;
      player.pause();
      player.replaceChildren();
      player.load(); // no sources left: lets go of the download and the decoder now, not at some later clean-up
      host.remove();
    };
    const place = (): void => {
      if (document.fullscreenElement === player) return;
      const canvas = this.contentArea?.querySelector('canvas:not(.nova-find-overlay)') as HTMLCanvasElement | null;
      const box = isShown(el) ? el.layoutBox : null;
      // Another page: the video was started on the old one after the navigation, while the next one was downloading.
      if (!host.isConnected || !canvas || !box || this.paintEngine?.getScroll().document !== page) { close(); return; }
      const rect = canvas.getBoundingClientRect(), area = host.getBoundingClientRect();
      const view = computeViewTransform({ width: rect.width, height: rect.height }, pageFrame(canvas), this.scrollOf(el));
      const r = mapRect({ x: box.x + box.borderLeft, y: box.y + box.borderTop, width: box.width - box.borderLeft - box.borderRight, height: box.height - box.borderTop - box.borderBottom }, view);
      if (r.y + r.height <= 0 || r.y >= rect.height) {
        if (this.scrolling || inFixedBox(el)) close(); else this.scrollPageTo(box.y);
        return;
      }
      // Chrome keeps touches on the controls from the page, so a swipe on the player can't scroll it: leave a strip that can.
      const height = Math.min(r.height, rect.height - 64);
      player.style.cssText = [
        'position:absolute', `left:${rect.left - area.left + r.x}px`, `top:${rect.top - area.top + r.y}px`,
        `width:${r.width}px`, `height:${height}px`, 'pointer-events:auto', 'background:#000', 'object-fit:contain',
      ].join(';');
    };
    this.videoPlayer = { place, close };
    player.addEventListener('fullscreenchange', () => {
      // Android's WebView keeps the screen on through the view a video was started in. One paused and played again in
      // fullscreen let the screen go dark after leaving it, so start it anew in the page (22 ms: nobody notices).
      if (document.fullscreenElement !== player && !player.paused) { player.pause(); player.play().catch(() => {}); }
      place();
    });
    this.contentArea?.appendChild(host);
    place();
  }

  /**
   * Lays a real <input>/<textarea>/<select> exactly over the painted control so the platform
   * keyboard, cursor, selection, autocorrect and paste all work. Each change is written back to
   * the page element (and repainted, with an `input` event for its scripts); Enter submits.
   */
  private openFieldEditor(el: DomElement): void {
    this.fieldEditor?.close();
    const canvas = this.contentArea?.querySelector('canvas:not(.nova-find-overlay)') as HTMLCanvasElement | null;
    const box = el.layoutBox;
    if (!canvas || !box) return;
    const rect = canvas.getBoundingClientRect();
    const view = computeViewTransform({ width: rect.width, height: rect.height }, pageFrame(canvas), this.scrollOf(el));
    const inner = mapRect({ x: box.x + box.borderLeft, y: box.y + box.borderTop, width: box.width - box.borderLeft - box.borderRight, height: box.height - box.borderTop - box.borderBottom }, view);
    const style = el.computedStyle ?? new Map<string, string>();
    const kind = controlKind(el);

    let field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
    if (kind === 'textarea') {
      field = document.createElement('textarea');
    } else if (kind === 'select') {
      const select = document.createElement('select');
      const opts = el.children.filter((c): c is DomElement => c.nodeType === 'element' && (c as DomElement).tagName.toLowerCase() === 'option');
      for (const o of opts) {
        const option = document.createElement('option');
        option.value = o.attributes.get('value') ?? o.children.map((c) => (c as { text?: string }).text ?? '').join('').trim();
        option.textContent = o.children.map((c) => (c as { text?: string }).text ?? '').join('').trim();
        select.appendChild(option);
      }
      field = select;
    } else {
      const input = document.createElement('input');
      const type = (el.attributes.get('type') ?? 'text').toLowerCase();
      input.type = kind === 'password' ? 'password' : ['email', 'url', 'tel', 'number', 'search'].includes(type) ? type : 'text';
      if (kind === 'password') input.autocomplete = 'off';
      const max = el.attributes.get('maxlength');
      if (max) input.maxLength = parseInt(max, 10) || -1;
      field = input;
    }
    field.value = controlValue(el);
    if (!(field instanceof HTMLSelectElement)) field.placeholder = el.attributes.get('placeholder') ?? '';
    const px = (prop: string): number => parseFloat(style.get(prop) ?? '0') || 0;
    field.className = 'nova-field-editor';
    field.style.cssText = [
      'position:fixed', `left:${rect.left + inner.x}px`, `top:${rect.top + inner.y}px`,
      `width:${inner.width}px`, `height:${inner.height}px`, 'box-sizing:border-box', 'margin:0', 'border:none',
      'outline:2px solid #1a73e8', 'border-radius:2px', 'z-index:2147483000', 'resize:none',
      `padding:${px('padding-top') * view.scale}px ${px('padding-right') * view.scale}px ${px('padding-bottom') * view.scale}px ${px('padding-left') * view.scale}px`,
      `font-size:${(px('font-size') || 13.333) * view.scale}px`, `font-family:${style.get('font-family') ?? 'sans-serif'}`,
      `color:${style.get('color') ?? '#000'}`, `background:${style.get('background-color') ?? '#fff'}`,
    ].join(';');

    const initial = controlValue(el);
    const commit = (): void => {
      if (field.value === controlValue(el)) return;
      setControlValue(el, field.value);
      this.browserEngine?.dispatchPageEvent(el, 'input');
    };
    const close = (): void => {
      if (this.fieldEditor?.field !== field) return;
      this.fieldEditor = null;
      commit();
      if (controlValue(el) !== initial) this.browserEngine?.dispatchPageEvent(el, 'change');
      field.remove();
    };
    field.addEventListener('input', commit);
    // A picked <select> option is final: close the overlay (it used to sit on top of the page,
    // outlined, until something else took focus).
    field.addEventListener('change', kind === 'select' ? close : commit);
    field.addEventListener('blur', close);
    field.addEventListener('keydown', (e) => {
      const key = (e as KeyboardEvent).key;
      if (key === 'Enter' && kind !== 'textarea') {
        e.preventDefault();
        commit();
        const form = formOf(el);
        close();
        this.submitForm(form, null);
      } else if (key === 'Escape') {
        field.value = initial;
        close();
      }
    });
    document.body.appendChild(field);
    this.fieldEditor = { el, field, close };
    field.focus();
    if (field instanceof HTMLSelectElement) {
      try { (field as HTMLSelectElement & { showPicker?: () => void }).showPicker?.(); } catch { /* needs a user gesture on some engines */ }
    }
  }

  /**
   * Submits a form (HTML §4.10.21.3): `submit` event for page scripts (preventDefault() honoured),
   * `required` checked, then GET navigates to action?query. ponytail: POST forms are not sent yet
   * (logged); they need a request body on navigation.
   */
  /**
   * Submit a form. `fireSubmitEvent` is false for script `form.submit()`, which by spec skips the
   * submit event (and validation); taps and `requestSubmit()` fire it.
   */
  private submitForm(form: DomElement | null, submitter: DomElement | null, fireSubmitEvent = true): void {
    if (!form) return;
    if (fireSubmitEvent && !(this.browserEngine?.dispatchPageEvent(form, 'submit') ?? true)) return;
    if (!fireSubmitEvent) { this.sendForm(form, submitter); return; }
    const missing = firstMissingRequired(form);
    if (missing) {
      if (isTextEditable(missing)) this.openFieldEditor(missing);
      return;
    }
    this.sendForm(form, submitter);
  }

  /** Build the request for a form (GET query or POST body) and navigate to it. */
  private sendForm(form: DomElement, submitter: DomElement | null): void {
    const method = (submitter?.attributes.get('formmethod') ?? form.attributes.get('method') ?? 'get').toLowerCase();
    if (method === 'dialog') return; // closes a <dialog>; nothing to send
    const action = submitter?.attributes.get('formaction') ?? form.attributes.get('action') ?? '';
    let url: URL;
    try {
      url = new URL(action ? this.resolveContextUrl(action) : (this.navigationBridge?.currentUrl ?? ''));
    } catch {
      return;
    }
    const entries = formDataEntries(form, submitter);
    if (method === 'post') {
      // POST forms (logins, comments, checkouts) used to do nothing (RC-12).
      const enctype = (submitter?.attributes.get('formenctype') ?? form.attributes.get('enctype') ?? '').toLowerCase();
      void this.navigate(url.href, encodeFormBody(entries, enctype));
      return;
    }
    url.search = new URLSearchParams(entries).toString(); // GET (and any unknown method, as browsers do)
    void this.navigate(url.href);
  }

  // ── Context-menu (long-press) element resolution ───────────────────────────

  resolveContextTarget(x: number, y: number): ContextTarget | null {
    const layout: ILayoutEngine | null = this.browserEngine?.getPageLayoutEngine?.() ?? null;
    if (!layout) return null;
    const hit = layout.getElementAtPoint(x, y, this.paintEngine?.getScroll().y ?? 0);
    if (!hit) return null;

    let link: DomElement | null = null;
    let image: DomElement | null = null;
    let node: DomElement | null = hit;
    let guard = 0;
    while (node && guard++ < 64) {
      // The top of the chain is the document node, which has no tag name.
      const tag = typeof node.tagName === 'string' ? node.tagName.toLowerCase() : '';
      if (tag === 'a' && node.attributes.has('href')) link ??= node;
      if (tag === 'img' && node.attributes.has('src')) image ??= node;
      node = node.parent as DomElement | null;
    }
    if (!link && !image) return null;

    return {
      linkUrl: link ? this.resolveContextUrl(link.attributes.get('href')!) : null,
      linkText: link ? this.linkTextOf(link) : null,
      imageUrl: image ? this.resolveContextUrl(image.attributes.get('src')!) : null,
      imageAlt: image ? image.attributes.get('alt') ?? null : null,
    };
  }

  /** Resolves a link/image address against the page it is on (relative `href="/about"` is the usual case). */
  private resolveContextUrl(raw: string): string {
    try {
      // The history entry's, which history.pushState() changes too.
      return new URL(raw, this.pipelineController?.getCurrentEntry()?.url || this.navigationBridge?.currentUrl || undefined).href;
    } catch {
      return raw;
    }
  }

  /** Best-effort visible text of an anchor (deep-first text node scan, depth-capped). */
  private linkTextOf(el: DomElement): string | null {
    const parts: string[] = [];
    const walk = (node: DomNode, depth: number): void => {
      if (depth > 8 || parts.length > 32) return;
      if (node.nodeType === 'text') {
        const text = (node as DomTextNode).text;
        if (text.trim()) parts.push(text.trim());
      } else if (node.children) {
        for (const child of node.children) walk(child, depth + 1);
      }
    };
    walk(el, 0);
    const text = parts.join(' ').trim();
    return text.length > 0 ? text : (el.attributes.get('title') ?? null);
  }

  getActiveSettingsPage(): ISettingsPage | null {
    return this.activeSettingsPage;
  }

  setSettingsService(service: ISettingsService): void {
    this.settingsService = service;
    this.loadPersistedSearchEngines();
    this.syncSearchEngineManagerFromSettings();
    this.search?.onEnginesChanged(); // the saved list replaced the built-in one
    this.refreshIndexNotice(); // the home page mounted before settings arrived
    const applyKeyboardNav = (): void => {
      const enabled = service.getBoolean('enableKeyboardShortcuts', true);
      this.tabStripView?.setKeyboardNavEnabled(enabled);
      this.bookmarkBarView?.setKeyboardNavEnabled(enabled);
    };
    applyKeyboardNav();
    service.onChange((key) => {
      if (key === 'enableKeyboardShortcuts') applyKeyboardNav();
    });
  }

  /**
   * Indexing is on by default on desktop: the home page says so once, with a one-click "Turn off", until dismissed.
   * Not in private windows (nothing is indexed there) or inside the Android shell (its home page is native).
   */
  private refreshIndexNotice(): void {
    const page = this.activeNewTabPage;
    const s = this.settingsService;
    if (!page) return;
    const show = !!s && !this.config.hideChromeUI && !this.isIncognito()
      && s.getBoolean(SEARCH_SETTINGS.archive, ARCHIVE_ON_BY_DEFAULT) && !s.getBoolean(INDEX_NOTICE_SEEN, false);
    if (!show || !s) { page.setNotice(null); return; }
    const dismiss = (): void => { s.setValue(INDEX_NOTICE_SEEN, true); this.refreshIndexNotice(); };
    page.setNotice({
      text: 'Nova Search now indexes the pages you visit, your history and your bookmarks, so you can search them here. '
        + 'The index stays on this device and never includes private windows or login pages.',
      actions: [
        { label: 'Got it', primary: true, onClick: dismiss },
        { label: 'Turn off', onClick: () => { s.setValue(SEARCH_SETTINGS.archive, false); dismiss(); } },
      ],
    });
  }

  setBrowserEngine(engine: IBrowserEngine): void {
    // Unsubscribe previous engine (a long-lived page may be re-wired). Optional
    // chaining keeps the call robust to hit-test-only fakes in tests.
    this.browserEngine?.off?.('pageLoadError', this.engineLoadErrorHandler);
    this.browserEngine?.off?.('pageLoadFetched', this.engineFetchedHandler);
    this.browserEngine?.off?.('pageLoadStarted', this.engineLoadStartedHandler);
    this.browserEngine?.off?.('pageLoadReady', this.enginePageHandler);
    this.browserEngine?.off?.('pageRepainted', this.enginePageHandler);
    this.browserEngine = engine;
    engine.on?.('pageLoadError', this.engineLoadErrorHandler);
    engine.on?.('pageLoadFetched', this.engineFetchedHandler);
    engine.on?.('pageLoadStarted', this.engineLoadStartedHandler);
    engine.on?.('pageLoadReady', this.enginePageHandler);
    engine.on?.('pageRepainted', this.enginePageHandler);
    this.syncNavigationPipeline();
  }

  savablePageExternal(): { url: string; doc: DomDocument } | null {
    // The navigation bridge has the page's address; this.currentUrl is never set.
    const url = this.navigationBridge?.currentUrl ?? '';
    if (!/^https?:/i.test(url)) return null;
    const doc = this.pageDocumentProvider?.() ?? null;
    return doc ? { url, doc } : null;
  }

  setSavedPageSource(source: (id: string) => { url: string; title: string; html: string } | null): void {
    this.savedPageSource = source;
  }

  setPageDocumentProvider(provider: () => DomDocument | null): void {
    this.pageDocumentProvider = provider;
    this.search?.setPageDocumentProvider(provider);
  }

  onPageDocumentReady(url: string, doc: DomDocument): void {
    this.search?.onPageDocumentReady(url, doc);
  }

  setNavigationController(controller: INavigationController): void {
    this.navController = controller;
    this.syncNavigationPipeline();
  }

  setPaintEngine(engine: IPaintEngine): void {
    this.paintEngine = engine;
    this.syncNavigationPipeline();
  }

  /**
   * Build (or rebuild) the navigation pipeline — NavigationBridge +
   * NavigationFetcher — around the DI-provided NavigationController.
   *
   * The DI controller is wired to the BrowserEngine (which fetches on
   * navigationCommitted), the history service and CSP guards. mount() runs
   * before the DI setters, so it creates the pipeline with a local fallback
   * controller; once setNavigationController delivers the real controller we
   * dispose the stale pipeline and rebuild it so navigation events actually
   * reach the engine.
   */
  /** A tab restored at mount still has to load its page. */
  private restoredTabPending = false;

  /**
   * Load the restored active tab's page once the pipeline is complete: the injected navigation
   * controller plus the engine fetcher. At mount the pipeline runs on a local controller wired to
   * nothing, so loading there showed the start page under the restored tab's address (seen on the
   * phone after a restart).
   */
  private loadRestoredTabWhenReady(): void {
    if (!this.restoredTabPending || !this.navController || !this.navigationBridge || !this.navigationFetcher) return;
    this.restoredTabPending = false;
    this.navigationBridge.syncFromActiveTab();
  }

  private syncNavigationPipeline(): void {
    const controller = this.navController ?? (this.localController ??= new NavigationController(this.parser));
    const hasBridge = !!this.navigationBridge;
    const needsFetcher = !!(this.browserEngine && this.paintEngine && this.contentRenderer);

    // Same controller and pipeline is complete — nothing to do.
    if (this.pipelineController === controller && hasBridge) {
      if (needsFetcher && !this.navigationFetcher) {
        this.navigationFetcher = new NavigationFetcher(
          this.browserEngine!,
          this.contentRenderer!,
          this.paintEngine!,
          controller,
          (y) => this.scrollPageTo(y),
        );
        this.navigationFetcher.start();
      }
      this.loadRestoredTabWhenReady();
      return;
    }

    // Controller changed: dispose the stale pipeline before rebuilding.
    this.navigationFetcher?.dispose();
    this.navigationFetcher = null;
    this.navigationBridge?.dispose();
    this.navigationBridge = null;
    this.pipelineController?.off('navigationCommitted', this.onNavigationCommitted);
    this.pipelineController = controller;
    controller.on('navigationCommitted', this.onNavigationCommitted);

    if (this.tabManager && this.addressBar && this.toolbar) {
      this.navigationBridge = new NavigationBridge(
        controller,
        this.tabManager,
        this.addressBar,
        this.toolbar,
        this.statusBar,
        { searchEngineManager: this.searchEngineManager },
      );
      // Re-render tab strip / toolbar / address bar after every successful
      // navigation (bridge-driven navigations bypass tabManager events).
      this.navigationBridge.on('urlNavigated', this.onBridgeUrlNavigated);
      // Also re-sync on loading start/end so pushed chrome-state snapshots
      // (e.g. to a native Android host) reflect the loading spinner promptly
      // instead of only updating on tab create/remove/activate/navigate. The
      // nav-state handler additionally records per-tab load errors for the
      // native error page.
      this.navigationBridge.on('navigationStarted', this.onBridgeNavState);
      this.navigationBridge.on('navigationCompleted', this.onBridgeNavState);
      this.navigationBridge.on('navigationFailed', this.onBridgeNavState);
      this.navigationBridge.on('urlNavigated', this.onBridgeNavState);
    }

    if (needsFetcher) {
      this.navigationFetcher = new NavigationFetcher(
        this.browserEngine!,
        this.contentRenderer!,
        this.paintEngine!,
        controller,
        (y) => this.scrollPageTo(y),
      );
      this.navigationFetcher.start();
    }
    this.loadRestoredTabWhenReady();
  }

  setDownloadManager(manager: IDownloadManager): void {
    this.downloadManager = manager;
  }

  setBookmarkService(service: IBookmarkService): void {
    this.bookmarkService = service;
    // Sync the BookmarkBar model to use the same DI-registered service instance.
    this.bookmarkBar?.setService(service);
    const notify = () => this.emitLibraryChanged();
    service.on('bookmarkCreated', notify);
    service.on('bookmarkRemoved', notify);
    service.on('bookmarkUpdated', notify);
    service.on('bookmarkMoved', notify);
    // Listeners (the Android bridge) may have read the library before this service existed and
    // got an empty list: after every restart the native Bookmarks sheet said "No bookmarks yet"
    // although they were all saved. Tell them to read it again.
    this.emitLibraryChanged();
  }

  setHistoryService(service: IHistoryService): void {
    this.historyService = service;
    const notify = () => this.emitLibraryChanged();
    service.on('entryAdded', notify);
    service.on('entriesDeleted', notify);
    service.on('cleared', notify);
    this.emitLibraryChanged(); // same as setBookmarkService: re-push the saved history
  }

  private emitLibraryChanged(): void {
    for (const handler of this.libraryChangedHandlers) {
      try { handler(); } catch (err) {
        console.error('[BrowserWindowPage] onLibraryChanged handler threw:', err);
      }
    }
  }

  onLibraryChanged(handler: () => void): void {
    this.libraryChangedHandlers.add(handler);
  }

  offLibraryChanged(handler: () => void): void {
    this.libraryChangedHandlers.delete(handler);
  }

  async listBookmarksExternal(): Promise<ReadonlyArray<{ id: string; title: string; url: string }>> {
    if (!this.bookmarkService) return [];
    const tree = await this.bookmarkService.getTree();
    const flat: Array<{ id: string; title: string; url: string }> = [];
    const walk = (nodes: readonly (typeof tree)[number][]): void => {
      for (const node of nodes) {
        if (!node.folder && node.url) flat.push({ id: node.id, title: node.title, url: node.url });
        if (node.children.length) walk(node.children);
      }
    };
    walk(tree);
    return flat;
  }

  async addBookmarkExternal(title: string, url: string): Promise<void> {
    await this.bookmarkService?.addBookmark(title, url);
  }

  async removeBookmarkExternal(id: string): Promise<void> {
    await this.bookmarkService?.removeBookmark(id);
  }

  async isBookmarkedExternal(url: string): Promise<boolean> {
    return (await this.bookmarkService?.isBookmarked(url)) ?? false;
  }

  async listHistoryExternal(maxResults = 200): Promise<ReadonlyArray<{ id: string; title: string; url: string; visitedAt: number }>> {
    if (!this.historyService) return [];
    const entries = await this.historyService.getRecent(maxResults);
    return entries.map((e) => ({ id: e.id, title: e.title, url: e.url, visitedAt: e.lastVisitTime }));
  }

  async removeHistoryEntryExternal(id: string): Promise<void> {
    await this.historyService?.deleteEntry(id);
  }

  async clearHistoryExternal(): Promise<void> {
    await this.historyService?.deleteAll();
  }

  async addHistoryEntryExternal(url: string, title: string): Promise<void> {
    if (!/^https?:\/\//i.test(url) || this.isIncognito()) return; // web pages only; incognito records nothing
    await this.historyService?.addVisit(url, title || url);
  }

  setTrackerBlocker(blocker: ITrackerBlocker): void {
    this.diTrackerBlocker = blocker;
  }

  setAdBlocker(blocker: IAdBlocker): void {
    this.diAdBlocker = blocker;
  }

  setBrowserName(name: IBrowserName): void {
    this.browserName = name;
    // Update document title whenever the name changes
    name.onNameChanged((newName) => {
      document.title = newName;
    });
    document.title = name.name;
  }

  setResearchService(service: IResearchService): void {
    this.researchService = service;
  }

  setDocumentLoader(loader: IPageLoader): void {
    this.documentLoader = loader;
  }

  setExtensions(loader: ExtensionLoader, permissions: Permissions): void {
    this.extensionLoader = loader;
    this.extensionPermissions = permissions;
  }

  private cleanupSettingsPage(): void {
    if (this.activeSettingsPage) {
      this.activeSettingsPage.dispose();
      this.activeSettingsPage = null;
    }
  }

  private cleanupDownloadsPage(): void {
    if (this.downloadsEventHandler && this.downloadManager) {
      this.downloadManager.off('downloadCreated', this.downloadsEventHandler);
      this.downloadManager.off('downloadProgress', this.downloadsEventHandler);
      this.downloadManager.off('downloadCompleted', this.downloadsEventHandler);
      this.downloadManager.off('downloadFailed', this.downloadsEventHandler);
      this.downloadManager.off('downloadCancelled', this.downloadsEventHandler);
      this.downloadManager.off('downloadPaused', this.downloadsEventHandler);
      this.downloadsEventHandler = null;
    }
    if (this.activeDownloadsPage) {
      this.activeDownloadsPage.unmount();
      this.activeDownloadsPage = null;
    }
  }

  private cleanupNewTabPage(): void {
    if (this.activeNewTabPage) {
      this.activeNewTabPage.dispose();
      this.activeNewTabPage = null;
    }
  }

  private cleanupResearchPage(): void {
    if (this.activeResearchPage) {
      this.activeResearchPage.dispose();
      this.activeResearchPage = null;
    }
  }

  private cleanupExtensionsPage(): void {
    if (this.activeExtensionsPage) {
      this.activeExtensionsPage.dispose();
      this.activeExtensionsPage = null;
    }
  }

  private cleanupContentPanel(): void {
    this.cleanupSettingsPage();
    this.cleanupDownloadsPage();
    this.cleanupNewTabPage();
    this.cleanupResearchPage();
    this.search?.disposeSearchPage();
    this.cleanupExtensionsPage();
    if (this.activeContentPanel) {
      this.activeContentPanel.remove();
      this.activeContentPanel = null;
    }
  }

  dispose(): void {
    void this.unmount();
  }
}

export { BrowserWindowPage, DEFAULT_PAGE_CONFIG };
export type { IBrowserWindowPage, BrowserWindowPageConfig };

/**
 * A form's request body for its enctype: application/x-www-form-urlencoded (the default),
 * multipart/form-data or text/plain. ponytail: file inputs are not sent (formDataEntries skips
 * them); add file parts when uploads are wired to the native picker.
 */
export function encodeFormBody(entries: [string, string][], enctype: string): PostData {
  if (enctype === 'multipart/form-data') {
    const boundary = '----NovaFormBoundary' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    const quote = (s: string) => s.replace(/"/g, '%22').replace(/\r?\n|\r/g, ' ');
    const body = entries.map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${quote(k)}"\r\n\r\n${v}\r\n`).join('') + `--${boundary}--\r\n`;
    return { body, contentType: `multipart/form-data; boundary=${boundary}` };
  }
  if (enctype === 'text/plain') {
    return { body: entries.map(([k, v]) => `${k}=${v}\r\n`).join(''), contentType: 'text/plain' };
  }
  return { body: new URLSearchParams(entries).toString(), contentType: 'application/x-www-form-urlencoded' };
}
