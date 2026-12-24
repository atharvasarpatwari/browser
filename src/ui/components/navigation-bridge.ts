/**
 * @file src/ui/components/navigation-bridge.ts
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * RESPONSIBILITY
 * ─────────────────────────────────────────────────────────────────────────────
 * Orchestrate the data flow between:
 *   • Toolbar       (back / forward / reload / stop / shield)
 *   • AddressBar    (URL input, suggestions, validation)
 *   • NavigationController (history stack, guards, state machine)
 *   • TabManager    (per-tab navigation state)
 *   • StatusBar     (protocol, security, status text)
 *
 *   ┌──────────┐   events    ┌──────────────────┐   actions    ┌──────────────────┐
 *   │ Toolbar  │────────────▶│                  │─────────────▶│ Navigation       │
 *   └──────────┘             │ NavigationBridge │              │ Controller       │
 *   ┌──────────┐   events    │                  │   state      └──────────────────┘
 *   │AddressBar│────────────▶│   (this file)    │─────────────▶┌──────────────────┐
 *   └──────────┘             │                  │              │ TabManager       │
 *                            └──────────────────┘              └──────────────────┘
 *                                  │    │
 *                                  ▼    ▼
 *                            ┌──────────────────┐
 *                            │    StatusBar      │
 *                            └──────────────────┘
 *
 * Does NOT:
 *   • Render DOM (Views' job)
 *   • Parse URLs (UrlParser's job)
 *   • Manage tab creation/removal (TabManager's job)
 * ─────────────────────────────────────────────────────────────────────────────
 */

import type { IDisposable } from '../../app/dependency-container';
import type { INavigationController, NavigationEvent, PostData } from '../../browser/navigation/navigation-controller';
import { NavigationType } from '../../browser/navigation/navigation-controller';
import type { ITabManager } from '../../browser/tabs/tab-manager';
import type { ITabSession } from '../../browser/tabs/tab-session';
import type { IAddressBar, AddressBarEventUnion } from './address-bar/address-bar';
import type { IToolbar, ToolbarEventUnion } from './toolbar/toolbar';
import type { IStatusBar } from './status-bar/status-bar';
import type { ISearchEngineManager } from '../../browser/omnibox/search-engine';
import { internalPageTitle } from '../../browser/omnibox/omnibox';

// ─────────────────────────────────────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────────────────────────────────────

type BridgeEventType =
  | 'urlNavigated'
  | 'searchSubmitted'
  | 'navigationStarted'
  | 'navigationCompleted'
  | 'navigationFailed'
  | 'historyChanged';

interface BridgeEvent {
  readonly kind: BridgeEventType;
}

interface UrlNavigatedEvent extends BridgeEvent {
  readonly kind: 'urlNavigated';
  readonly url: string;
}

interface SearchSubmittedEvent extends BridgeEvent {
  readonly kind: 'searchSubmitted';
  readonly query: string;
}

interface NavigationStartedEvent extends BridgeEvent {
  readonly kind: 'navigationStarted';
  readonly url: string;
}

interface NavigationCompletedEvent extends BridgeEvent {
  readonly kind: 'navigationCompleted';
  readonly url: string;
  readonly elapsedMs: number;
}

interface NavigationFailedEvent extends BridgeEvent {
  readonly kind: 'navigationFailed';
  readonly url: string;
  readonly error: Error;
}

interface HistoryChangedEvent extends BridgeEvent {
  readonly kind: 'historyChanged';
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly historyLength: number;
}

type BridgeEventUnion =
  | UrlNavigatedEvent
  | SearchSubmittedEvent
  | NavigationStartedEvent
  | NavigationCompletedEvent
  | NavigationFailedEvent
  | HistoryChangedEvent;

interface NavigationBridgeConfig {
  /** Default search engine URL. Must contain %s placeholder. Used only when searchEngineManager is absent. */
  readonly searchEngineUrl: string;
  /** Shared search-engine manager; when present, its default engine's URL wins over searchEngineUrl. */
  readonly searchEngineManager?: ISearchEngineManager | null;
  /** Whether to show loading state in the address bar. */
  readonly showLoadingInAddressBar: boolean;
  /** Whether to update status bar protocol/security on navigation. */
  readonly updateStatusBar: boolean;
}

const DEFAULT_BRIDGE_CONFIG: NavigationBridgeConfig = {
  searchEngineUrl: 'https://duckduckgo.com/?q=%s',
  showLoadingInAddressBar: true,
  updateStatusBar: true,
};

// ─────────────────────────────────────────────────────────────────────────────
// EVENT BUS
// ─────────────────────────────────────────────────────────────────────────────

type BridgeEventHandler = (event: BridgeEventUnion) => void;

class NavigationBridgeEventBus {
  private readonly channels = new Map<BridgeEventType, Set<BridgeEventHandler>>();

  on(type: BridgeEventType, handler: BridgeEventHandler): void {
    if (!this.channels.has(type)) this.channels.set(type, new Set());
    this.channels.get(type)!.add(handler);
  }

  off(type: BridgeEventType, handler: BridgeEventHandler): void {
    this.channels.get(type)?.delete(handler);
  }

  emit(event: BridgeEventUnion): void {
    const handlers = this.channels.get(event.kind);
    if (!handlers) return;
    for (const h of handlers) {
      try { h(event); } catch (err) {
        console.error(`[NavigationBridge] Handler threw on "${event.kind}":`, err);
      }
    }
  }

  dispose(): void { this.channels.clear(); }
}

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC CONTRACT
// ─────────────────────────────────────────────────────────────────────────────

interface INavigationBridge extends IDisposable {
  /** Current URL of the active tab. */
  readonly currentUrl: string;
  /** Whether a navigation is in progress. */
  readonly isLoading: boolean;
  /** Whether the active tab can go back. */
  readonly canGoBack: boolean;
  /** Whether the active tab can go forward. */
  readonly canGoForward: boolean;

  /** Navigate to a URL. Handles search query detection, normalization, and validation. */
  navigate(url: string, postData?: PostData): Promise<void>;
  /** Go back in history. */
  goBack(): void;
  /** Go forward in history. */
  goForward(): void;
  /** Reload the current page. */
  reload(): void;
  /** Stop the current navigation. */
  stop(): void;

  /** Sync all UI state from the current tab. Call after tab switch. */
  syncFromActiveTab(): void;

  on(type: BridgeEventType, handler: (event: BridgeEventUnion) => void): void;
  off(type: BridgeEventType, handler: (event: BridgeEventUnion) => void): void;
}

// ─────────────────────────────────────────────────────────────────────────────
// CONCRETE IMPLEMENTATION
// ─────────────────────────────────────────────────────────────────────────────

class NavigationBridge implements INavigationBridge {
  private readonly nav: INavigationController;
  private readonly tabs: ITabManager;
  private readonly addressBar: IAddressBar;
  private readonly toolbar: IToolbar;
  private readonly statusBar: IStatusBar | null;
  private readonly bus = new NavigationBridgeEventBus();
  private readonly config: NavigationBridgeConfig;

  private _currentUrl = '';
  private _isLoading = false;
  private _navigating = false;
  private _searchMode = false;
  private _searchQuery = '';

  private readonly toolbarHandler: (e: ToolbarEventUnion) => void;
  private readonly addressBarHandler: (e: AddressBarEventUnion) => void;
  private readonly navHandler: (e: NavigationEvent) => void;
  private readonly tabManagerHandler: () => void;

  constructor(
    nav: INavigationController,
    tabs: ITabManager,
    addressBar: IAddressBar,
    toolbar: IToolbar,
    statusBar?: IStatusBar | null,
    config?: Partial<NavigationBridgeConfig>,
  ) {
    this.nav = nav;
    this.tabs = tabs;
    this.addressBar = addressBar;
    this.toolbar = toolbar;
    this.statusBar = statusBar ?? null;
    this.config = { ...DEFAULT_BRIDGE_CONFIG, ...config };

    this.toolbarHandler = (e: ToolbarEventUnion) => {
      switch (e.kind) {
        case 'back': this.goBack(); break;
        case 'forward': this.goForward(); break;
        case 'reload': this.reload(); break;
        case 'stop': this.stop(); break;
      }
    };

    this.addressBarHandler = (e: AddressBarEventUnion) => {
      // Guard: skip if the bridge itself triggered the event via setValue().
      if (this._navigating) return;
      switch (e.kind) {
        case 'navigate':
          void this.navigate((e as { readonly url: string }).url);
          break;
        case 'search':
          void this.navigate((e as { readonly query: string }).query);
          break;
        case 'reload':
          this.reload();
          break;
        case 'stop':
          this.stop();
          break;
      }
    };

    this.navHandler = (e: NavigationEvent) => {
      switch (e.kind) {
        case 'navigationStarted':
          this._setLoading(true);
          this.addressBar.setLoading(true);
          this.toolbar.setLoading(true);
          this.bus.emit({ kind: 'navigationStarted', url: e.request.url });
          break;

        case 'navigationCommitted': {
          this._currentUrl = e.entry.url;
          const wasNavigating = this._navigating;
          this._navigating = true;
          this.addressBar.setValue(e.entry.url);
          this._navigating = wasNavigating;
          this._updateSecureState(e.entry.url);
          break;
        }

        case 'navigationCompleted':
          this._setLoading(false);
          this.addressBar.setLoading(false);
          this.toolbar.setLoading(false);
          // reload() (and other non-navigate() routes) set the tab loading too; only
          // navigate()'s own result path used to clear it, so after a reload the tab
          // (and the Android chrome, which reads it) stayed "loading" forever.
          this.tabs.activeTab?.setLoading(false);
          // The tab keeps the final address (after redirects), the one its history entry holds.
          // It kept the typed one (iana.org for www.iana.org): the Android address bar showed the
          // wrong host, and switching back to the tab pushed it again, so Back reloaded the page.
          if (this.tabs.activeTab && /^https?:/i.test(e.entry.url)) this.tabs.activeTab.setUrl(e.entry.url);
          // The page's <title> arrives with completion; tabs used to keep the host name.
          if (this.tabs.activeTab && /^https?:/i.test(e.entry.url)) this.tabs.activeTab.setTitle(this._titleFor(e.entry));
          this._syncToolbarState();
          this.bus.emit({ kind: 'navigationCompleted', url: e.entry.url, elapsedMs: e.elapsedMs });
          break;

        case 'urlRedirected':
          this._currentUrl = e.url;
          if (this.tabs.activeTab && /^https?:/i.test(e.url)) this.tabs.activeTab.setUrl(e.url);
          const wasNavigating = this._navigating;
          this._navigating = true;
          this.addressBar.setValue(e.url);
          this._navigating = wasNavigating;
          this._updateSecureState(e.url);
          this.bus.emit({ kind: 'urlNavigated', url: e.url });
          break;

        case 'hashChanged': {
          this._currentUrl = e.toUrl;
          if (this.tabs.activeTab && /^https?:/i.test(e.toUrl)) this.tabs.activeTab.setUrl(e.toUrl);
          const wasNavigating = this._navigating;
          this._navigating = true;
          this.addressBar.setValue(e.toUrl);
          this._navigating = wasNavigating;
          // navigate(), goBack() and goForward() say so themselves; this one is the page's own doing.
          if (!wasNavigating) this.bus.emit({ kind: 'urlNavigated', url: e.toUrl });
          break;
        }

        case 'navigationFailed':
          this._setLoading(false);
          this.addressBar.setLoading(false);
          this.toolbar.setLoading(false);
          this.tabs.activeTab?.setLoading(false);
          this.bus.emit({ kind: 'navigationFailed', url: e.request.url, error: e.error });
          break;

        case 'navigationStopped':
          this._setLoading(false);
          this.addressBar.setLoading(false);
          this.toolbar.setLoading(false);
          this.tabs.activeTab?.setLoading(false);
          break;

        case 'canGoBackChanged':
        case 'canGoForwardChanged':
          this._syncToolbarState();
          this.bus.emit({
            kind: 'historyChanged',
            canGoBack: this.nav.canGoBack(),
            canGoForward: this.nav.canGoForward(),
            historyLength: this.nav.historyLength,
          });
          break;
      }
    };

    this.tabManagerHandler = () => { this.syncFromActiveTab(); };

    this.wireToolbarEvents();
    this.wireAddressBarEvents();
    this.wireNavigationEvents();
    this.wireTabManagerEvents();
  }

  // ── Accessors ──────────────────────────────────────────────────────────────

  get currentUrl(): string { return this._currentUrl; }
  get isLoading(): boolean { return this._isLoading; }
  get canGoBack(): boolean { return this.nav.canGoBack(); }
  get canGoForward(): boolean { return this.nav.canGoForward(); }

  // ── Actions ────────────────────────────────────────────────────────────────

  async navigate(url: string, postData?: PostData): Promise<void> {
    const trimmed = url.trim();
    if (trimmed.length === 0) return;
    if (this._navigating) return; // re-entrancy guard
    this._navigating = true;

    // Search query detection: if the input is not a valid URL, treat as search.
    const isSearch = !postData && this._isSearchQuery(trimmed);

    if (isSearch) {
      this._searchMode = true;
      this._searchQuery = trimmed;
      const engineUrl = this.config.searchEngineManager?.getDefaultEngine().url ?? this.config.searchEngineUrl;
      const searchUrl = engineUrl.replace('%s', encodeURIComponent(trimmed));

      // Navigate to the search URL through the controller so the engine pipeline loads it.
      const result = await this.nav.navigate(searchUrl);

      if (result.success && result.entry) {
        this.addressBar.setValue(trimmed);
        this.addressBar.setLoading(true);
        this.toolbar.setLoading(true);
        this._setLoading(true);
        this._currentUrl = result.entry.url;

        if (this.config.updateStatusBar) {
          this.statusBar?.setStatus(`Searching: ${trimmed}`);
          this.statusBar?.setUrl(result.entry.url);
          this._updateSecureState(result.entry.url);
        }

        this.bus.emit({ kind: 'searchSubmitted', query: trimmed });

        const tab = this.tabs.activeTab;
        if (tab) {
          tab.setUrl(result.entry.url);
          tab.setTitle(`${trimmed} - Search`);
          tab.setLoading(true);
        }
      } else {
        const error = result.error ?? new Error('Search navigation failed');
        this.addressBar.setValue(trimmed);

        if (this.config.updateStatusBar) {
          this.statusBar?.setStatus(`Failed: ${error.message}`);
        }

        this.bus.emit({ kind: 'navigationFailed', url: searchUrl, error });
      }

      this.addressBar.setLoading(false);
      this.toolbar.setLoading(false);
      this._setLoading(false);
      this._searchMode = false;
      this._searchQuery = '';
      this._navigating = false;
      return;
    }

    // Blocked protocol check.
    if (this._isBlockedProtocol(trimmed)) {
      this._navigating = false;
      const error = new Error(`Blocked protocol: ${trimmed.split(':')[0]}`);
      this.bus.emit({ kind: 'navigationFailed', url: trimmed, error });
      if (this.config.updateStatusBar) {
        this.statusBar?.setStatus(`Blocked: ${error.message}`);
      }
      return;
    }

    // Normal URL navigation.
    this.addressBar.setValue(trimmed);
    this.addressBar.setLoading(true);
    this.toolbar.setLoading(true);
    this._setLoading(true);

    // A form POST carries its body on the navigation request (submitForm in browser-window.ts).
    const result = postData
      ? await this.nav.navigateTo({ url: trimmed, type: NavigationType.Push, userInitiated: true, postData })
      : await this.nav.navigate(trimmed);

    if (result.success && result.entry) {
      this._currentUrl = result.entry.url;
      this.addressBar.setValue(result.entry.url);
      this._updateSecureState(result.entry.url);

      const tab = this.tabs.activeTab;
      if (tab) {
        const before = { url: tab.url, title: tab.title };
        tab.setUrl(result.entry.url);
        // The host-name fallback never replaces a real title the tab already has for this page: compatibility
        // mode stops Nova's own load (2.16.5), which then completes here with no title and named the tab
        // "127.0.0.1" over the title the compatibility view had just set.
        const title = this._titleFor(result.entry);
        const fallback = title === (result.entry.parsedUrl?.hostname || result.entry.url);
        if (!(fallback && before.url === result.entry.url && before.title)) tab.setTitle(title);
        tab.setLoading(false);
      }

      if (this.config.updateStatusBar) {
        this.statusBar?.setUrl(result.entry.url);
        this.statusBar?.setStatus('Done');
      }

      this.bus.emit({ kind: 'urlNavigated', url: result.entry.url });
    } else {
      const error = result.error ?? new Error('Navigation failed');
      this.addressBar.setValue(trimmed);

      if (this.config.updateStatusBar) {
        this.statusBar?.setStatus(`Failed: ${error.message}`);
      }

      this.bus.emit({ kind: 'navigationFailed', url: trimmed, error });
    }

    this.addressBar.setLoading(false);
    this.toolbar.setLoading(false);
    this._setLoading(false);
    this._navigating = false;
  }

  goBack(): void {
    if (!this.nav.canGoBack()) return;

    this._navigating = true;
    const result = this.nav.back();
    if (result.success && result.entry) {
      this._currentUrl = result.entry.url;
      this.addressBar.setValue(result.entry.url);
      this._updateSecureState(result.entry.url);
      this._syncToolbarState();

      const tab = this.tabs.activeTab;
      if (tab) {
        tab.setUrl(result.entry.url);
        tab.setTitle(this._titleFor(result.entry));
      }

      if (this.config.updateStatusBar) {
        this.statusBar?.setUrl(result.entry.url);
        this.statusBar?.setStatus('Done');
      }

      this.bus.emit({ kind: 'urlNavigated', url: result.entry.url });
    }
    this._navigating = false;
  }

  goForward(): void {
    if (!this.nav.canGoForward()) return;

    this._navigating = true;
    const result = this.nav.forward();
    if (result.success && result.entry) {
      this._currentUrl = result.entry.url;
      this.addressBar.setValue(result.entry.url);
      this._updateSecureState(result.entry.url);
      this._syncToolbarState();

      const tab = this.tabs.activeTab;
      if (tab) {
        tab.setUrl(result.entry.url);
        tab.setTitle(this._titleFor(result.entry));
      }

      if (this.config.updateStatusBar) {
        this.statusBar?.setUrl(result.entry.url);
        this.statusBar?.setStatus('Done');
      }

      this.bus.emit({ kind: 'urlNavigated', url: result.entry.url });
    }
    this._navigating = false;
  }

  reload(): void {
    const current = this.nav.getCurrentEntry();
    if (!current) return;

    this.addressBar.setLoading(true);
    this.toolbar.setLoading(true);
    this._setLoading(true);

    const tab = this.tabs.activeTab;
    if (tab) tab.setLoading(true);

    if (this.config.updateStatusBar) {
      this.statusBar?.setStatus('Reloading...');
    }

    this.nav.reload();
  }

  stop(): void {
    this.nav.stop();
    this.addressBar.setLoading(false);
    this.toolbar.setLoading(false);
    this._setLoading(false);

    const tab = this.tabs.activeTab;
    if (tab) tab.setLoading(false);

    if (this.config.updateStatusBar) {
      this.statusBar?.setStatus('Stopped');
    }
  }

  syncFromActiveTab(): void {
    const tab = this.tabs.activeTab;
    this._navigating = true;
    if (!tab) {
      this._currentUrl = '';
      this.addressBar.clear();
      this.toolbar.setCanGoBack(false);
      this.toolbar.setCanGoForward(false);
      this._navigating = false;
      return;
    }

    // Each tab keeps its own back/forward history. There is one NavigationController for the
    // window, so its stack is saved for the tab being left and the incoming tab's is loaded.
    // Without this, switching tabs pushed the new tab's page onto the one shared stack, and Back
    // then went to the other tab's page (an outside Gmail link's tab showed the previous tab).
    const switched = this.historyTabId !== tab.id;
    // The first tab synced keeps the stack the controller already holds.
    if (switched && this.historyTabId !== null && this.nav.exportHistory && this.nav.importHistory) {
      this.tabStacks.set(this.historyTabId, this.nav.exportHistory());
      const open = new Set(this.tabs.tabs.map((t) => t.id));
      for (const id of [...this.tabStacks.keys()]) if (!open.has(id)) this.tabStacks.delete(id); // closed tabs
      this.nav.importHistory(this.tabStacks.get(tab.id) ?? { entries: [], cursor: -1 });
    }
    this.historyTabId = tab.id;

    this._currentUrl = tab.url;
    this.addressBar.setValue(tab.url);
    const perTab = !!(this.nav.exportHistory && this.nav.importHistory); // the controller now holds this tab's stack
    this.toolbar.setCanGoBack(perTab ? this.nav.canGoBack() : tab.canGoBack());
    this.toolbar.setCanGoForward(perTab ? this.nav.canGoForward() : tab.canGoForward());
    this.toolbar.setLoading(tab.loading);
    this._setLoading(tab.loading);
    this._updateSecureState(tab.url);
    this._navigating = false;

    if (this.config.updateStatusBar) {
      this.statusBar?.setUrl(tab.url);
      this.statusBar?.setStatus(tab.loading ? 'Loading...' : 'Done');
    }

    // Show the tab's page. A tab with saved history reloads its current entry in place (Replace),
    // so its back/forward stack stays as it was; a new tab's first page starts its history.
    const currentEntry = this.nav.getCurrentEntry();
    if (tab.url && currentEntry?.url !== tab.url) {
      // Activating a tab syncs twice (the tabActivated event, then the caller): the second call ran
      // before the first navigation landed and pushed the same page again, so every tab switch
      // added two history entries. One navigation per page in flight.
      if (this.syncNavigating !== tab.url) {
        const url = tab.url;
        this.syncNavigating = url;
        void Promise.resolve(this.nav.navigate(url)).finally(() => { if (this.syncNavigating === url) this.syncNavigating = null; });
      }
    } else if (tab.url && switched && currentEntry) {
      // The same entry, not a new one: NavigationFetcher keeps the reader's place on the page under its id.
      void this.nav.navigateTo({ url: tab.url, type: NavigationType.Replace, userInitiated: false, entryId: currentEntry.id });
    }
  }

  /** A page syncFromActiveTab has started loading and that hasn't landed yet. */
  private syncNavigating: string | null = null;

  /** The tab whose history the NavigationController holds; other tabs' stacks are saved here. */
  private historyTabId: string | null = null;
  private readonly tabStacks = new Map<string, ReturnType<NonNullable<INavigationController['exportHistory']>>>();

  // ── Events ─────────────────────────────────────────────────────────────────

  on(type: BridgeEventType, handler: (event: BridgeEventUnion) => void): void {
    this.bus.on(type, handler);
  }

  off(type: BridgeEventType, handler: (event: BridgeEventUnion) => void): void {
    this.bus.off(type, handler);
  }

  // ── Private: wire toolbar ──────────────────────────────────────────────────

  private wireToolbarEvents(): void {
    this.toolbar.on('back', this.toolbarHandler);
    this.toolbar.on('forward', this.toolbarHandler);
    this.toolbar.on('reload', this.toolbarHandler);
    this.toolbar.on('stop', this.toolbarHandler);
  }

  // ── Private: wire address bar ──────────────────────────────────────────────

  private wireAddressBarEvents(): void {
    this.addressBar.on('navigate', this.addressBarHandler);
    this.addressBar.on('search', this.addressBarHandler);
    this.addressBar.on('reload', this.addressBarHandler);
    this.addressBar.on('stop', this.addressBarHandler);
  }

  // ── Private: wire navigation controller ────────────────────────────────────

  private wireNavigationEvents(): void {
    this.nav.on('navigationStarted', this.navHandler);
    this.nav.on('navigationCommitted', this.navHandler);
    this.nav.on('navigationCompleted', this.navHandler);
    this.nav.on('navigationFailed', this.navHandler);
    this.nav.on('navigationStopped', this.navHandler);
    this.nav.on('urlRedirected', this.navHandler);
    this.nav.on('hashChanged', this.navHandler);
    this.nav.on('canGoBackChanged', this.navHandler);
    this.nav.on('canGoForwardChanged', this.navHandler);
  }

  // ── Private: wire tab manager ──────────────────────────────────────────────

  private wireTabManagerEvents(): void {
    this.tabs.on('tabActivated', this.tabManagerHandler);
    this.tabs.on('tabRemoved', this.tabManagerHandler);
  }

  // ── Private: helpers ────────────────────────────────────────────────────────

  /**
   * Title for a tab showing `entry`: the controller's current entry carries the document's
   * <title> once the page has loaded, the host name before that. Using it everywhere means
   * the order of the navigate() result and the completion event doesn't matter.
   */
  private _titleFor(entry: { url: string; title: string; parsedUrl?: { hostname?: string } }): string {
    // Nova's own pages have no <title>, and the host-name fallback named them "search" and "about:blank".
    const internal = internalPageTitle(entry.url);
    if (internal) return internal;
    const current = this.nav.getCurrentEntry?.();
    const title = current && current.url === entry.url ? current.title : entry.title;
    return title || entry.parsedUrl?.hostname || entry.url;
  }

  private _setLoading(loading: boolean): void {
    this._isLoading = loading;
  }

  private _syncToolbarState(): void {
    this.toolbar.setCanGoBack(this.nav.canGoBack());
    this.toolbar.setCanGoForward(this.nav.canGoForward());
  }

  private _updateSecureState(url: string): void {
    let isSecure = true;
    try {
      const urlObj = new URL(url);
      isSecure = urlObj.protocol === 'https:' ||
                 urlObj.protocol === 'wss:' ||
                 urlObj.protocol === 'file:' ||
                 urlObj.protocol === 'nova:' ||
                 urlObj.protocol === 'about:';
    } catch {
      isSecure = false;
    }
    this.addressBar.setSecure(isSecure);
    if (this.config.updateStatusBar) {
      this.statusBar?.setSecure(isSecure);
      this.statusBar?.setProtocol(this._getProtocolLabel(url));
    }
  }

  private _getProtocolLabel(url: string): string {
    try {
      const urlObj = new URL(url);
      const labels: Record<string, string> = {
        'https:': 'HTTPS', 'http:': 'HTTP', 'ws:': 'WS', 'wss:': 'WSS',
        'ftp:': 'FTP', 'file:': 'FILE', 'data:': 'DATA', 'nova:': 'NOVA',
        'about:': 'ABOUT',
      };
      return labels[urlObj.protocol] ?? urlObj.protocol.replace(':', '').toUpperCase();
    } catch {
      return '';
    }
  }

  private _isSearchQuery(input: string): boolean {
    // If it starts with a scheme (with or without //), it's a URL.
    if (/^[a-zA-Z][a-zA-Z0-9+\-.]*:/.test(input)) return false;
    // If it looks like a hostname (has a dot and a TLD), it's a URL.
    if (/^[a-zA-Z0-9]([a-zA-Z0-9-]*\.)+[a-zA-Z]{2,}/.test(input)) return false;
    // If it's localhost with optional port.
    if (/^localhost(:\d{1,5})?/.test(input)) return false;
    // If it's an IPv4 address.
    if (/^(\d{1,3}\.){3}\d{1,3}/.test(input)) return false;
    // Otherwise, treat as search query.
    return true;
  }

  private _isBlockedProtocol(url: string): boolean {
    try {
      const proto = new URL(url).protocol;
      return proto === 'javascript:' || proto === 'data:';
    } catch {
      return false;
    }
  }

  // ── Dispose ────────────────────────────────────────────────────────────────

  dispose(): void {
    this.toolbar.off('back', this.toolbarHandler);
    this.toolbar.off('forward', this.toolbarHandler);
    this.toolbar.off('reload', this.toolbarHandler);
    this.toolbar.off('stop', this.toolbarHandler);
    this.addressBar.off('navigate', this.addressBarHandler);
    this.addressBar.off('search', this.addressBarHandler);
    this.addressBar.off('reload', this.addressBarHandler);
    this.addressBar.off('stop', this.addressBarHandler);
    this.nav.off('navigationStarted', this.navHandler);
    this.nav.off('navigationCommitted', this.navHandler);
    this.nav.off('navigationCompleted', this.navHandler);
    this.nav.off('navigationFailed', this.navHandler);
    this.nav.off('navigationStopped', this.navHandler);
    this.nav.off('urlRedirected', this.navHandler);
    this.nav.off('hashChanged', this.navHandler);
    this.nav.off('canGoBackChanged', this.navHandler);
    this.nav.off('canGoForwardChanged', this.navHandler);
    this.tabs.off('tabActivated', this.tabManagerHandler);
    this.tabs.off('tabRemoved', this.tabManagerHandler);
    this.bus.dispose();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// EXPORTS
// ─────────────────────────────────────────────────────────────────────────────

export { NavigationBridge, NavigationBridgeEventBus, DEFAULT_BRIDGE_CONFIG };
export type {
  INavigationBridge,
  NavigationBridgeConfig,
  BridgeEventType,
  BridgeEventUnion,
};
