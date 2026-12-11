/**
 * Compatibility mode in the Windows app (the Android app's CompatWebView): sites Nova's engine cannot run are shown by
 * a Chromium view the main process lays over the page area (electron/compat-view.cjs). One compatibility page at a
 * time, belonging to the tab it was opened in; never in incognito. This controller decides when it opens and closes,
 * keeps it over the content area, and hides it while one of the window's menus is open (a native view draws above
 * every web overlay, so a menu over the page area would be hidden under it).
 */

interface CompatState {
  readonly url: string;
  readonly title: string;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly blocked: { readonly ads: number; readonly trackers: number };
}

interface Rect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

interface CompatBridge {
  needs(url: string): Promise<boolean>;
  open(url: string, bounds: Rect): Promise<boolean>;
  show(bounds: Rect): Promise<boolean>;
  hide(): Promise<boolean>;
  setBounds(bounds: Rect): Promise<boolean>;
  close(): Promise<boolean>;
  go(action: 'back' | 'forward' | 'reload' | 'stop'): Promise<boolean>;
  toggle(url: string): Promise<boolean>;
  setBlocking(enabled: boolean): Promise<boolean>;
  onState(handler: (state: CompatState) => void): () => void;
  onLeave(handler: (url: string) => void): () => void;
}

/**
 * A bot-check page (Cloudflare's "Just a moment…", marked `cf-mitigated: challenge`): it needs a full browser engine to
 * run, so the site goes to compatibility mode, where the challenge runs as in any browser. Stack Overflow showed a
 * blank page because of it. DataDome's block/captcha response carries `x-dd-b` (NYTimes: 403, an interstitial from
 * captcha-delivery.com, a blank page in the engine).
 */
function isBotChallenge(headers: ReadonlyMap<string, string>): boolean {
  for (const [name, value] of headers) {
    const n = name.toLowerCase();
    if ((n === 'cf-mitigated' && /challenge/i.test(value)) || n === 'x-dd-b') return true;
  }
  return false;
}

/** The Windows app's compatibility view, or null (Android, the web build, tests). */
function compatBridge(): CompatBridge | null {
  return (globalThis as { nova?: { compat?: CompatBridge } }).nova?.compat ?? null;
}

interface CompatControllerDeps {
  readonly bridge: CompatBridge;
  readonly area: () => HTMLElement | null;
  readonly activeTabId: () => string | null;
  readonly isIncognito: () => boolean;
  /** Stops the engine's load of a page that is shown here instead. */
  readonly stopEngine: () => void;
  /** Back from the first compatibility page: the engine page below it. */
  readonly engineBack: () => void;
  /** A link in the compatibility page to an ordinary site, for Nova's engine. */
  readonly navigateEngine: (url: string) => void;
  /** Page state, for the tab, the address bar, history and the shield count. */
  readonly onState: (tabId: string, state: CompatState) => void;
}

/** Overlays of the window that can reach into the page area. */
const OVERLAYS = '.nova-context-menu, .nova-dropdown, .ns-suggest, .ntp-ctx-menu, .ntp-dropdown';

class CompatController {
  private tabId: string | null = null;
  private shown = false;
  private readonly offs: Array<() => void> = [];
  private resize: ResizeObserver | null = null;
  private overlays: MutationObserver | null = null;

  constructor(private readonly deps: CompatControllerDeps) {
    this.offs.push(deps.bridge.onState((s) => { if (this.tabId) deps.onState(this.tabId, s); }));
    this.offs.push(deps.bridge.onLeave((url) => { void this.close(); deps.navigateEngine(url); }));
  }

  /** True while the active tab shows its compatibility page. */
  get active(): boolean {
    return this.tabId !== null && this.tabId === this.deps.activeTabId();
  }

  /** Every navigation of the active tab starts here: a compatibility site opens in the view, anything else closes it. */
  async onNavigationStarted(url: string): Promise<void> {
    if (this.deps.isIncognito() || !/^https?:/i.test(url)) { if (this.active) await this.close(); return; }
    if (await this.deps.bridge.needs(url)) {
      this.deps.stopEngine();
      await this.open(url);
    } else if (this.active) {
      await this.close();
    }
  }

  async open(url: string): Promise<void> {
    const tabId = this.deps.activeTabId();
    const bounds = this.bounds();
    if (!tabId || !bounds) return;
    this.tabId = tabId;
    await this.deps.bridge.open(url, bounds);
    this.setShown(true);
  }

  async close(): Promise<void> {
    this.tabId = null;
    this.setShown(false);
    await this.deps.bridge.close();
  }

  /** The active tab changed or closed: show the page in its own tab only; drop it with its tab. */
  async onTabsChanged(openTabIds: readonly string[]): Promise<void> {
    if (this.tabId === null) return;
    if (!openTabIds.includes(this.tabId)) { await this.close(); return; }
    const want = this.active;
    if (want === this.shown) return;
    this.setShown(want);
    if (want) { const b = this.bounds(); if (b) await this.deps.bridge.show(b); } else await this.deps.bridge.hide();
  }

  /** Toolbar Back: in the page, else out of it onto the engine page below (as on Android). */
  async back(): Promise<void> {
    if (await this.deps.bridge.go('back')) return;
    await this.close();
    this.deps.engineBack();
  }

  go(action: 'forward' | 'reload' | 'stop'): void { void this.deps.bridge.go(action); }

  /** The ☰ menu's switch for the current site. Returns whether the site is now in compatibility mode. */
  async toggle(url: string): Promise<boolean> {
    const on = await this.deps.bridge.toggle(url);
    if (on) { this.deps.stopEngine(); await this.open(url); } else { await this.close(); this.deps.navigateEngine(url); }
    return on;
  }

  setBlocking(enabled: boolean): void { void this.deps.bridge.setBlocking(enabled); }

  dispose(): void {
    for (const off of this.offs.splice(0)) off();
    this.setShown(false);
    void this.deps.bridge.close();
  }

  private bounds(): Rect | null {
    const r = this.deps.area()?.getBoundingClientRect();
    return r && r.width > 0 && r.height > 0 ? { x: r.left, y: r.top, width: r.width, height: r.height } : null;
  }

  /** While shown: follow the content area's size, and step aside for the window's menus. */
  private setShown(shown: boolean): void {
    if (shown === this.shown) return;
    this.shown = shown;
    this.resize?.disconnect();
    this.overlays?.disconnect();
    this.resize = null;
    this.overlays = null;
    const area = this.deps.area();
    if (!shown || !area) return;
    if (typeof ResizeObserver !== 'undefined') {
      this.resize = new ResizeObserver(() => { const b = this.bounds(); if (b) void this.deps.bridge.setBounds(b); });
      this.resize.observe(area);
    }
    let covered = false;
    this.overlays = new MutationObserver(() => {
      const now = [...document.querySelectorAll<HTMLElement>(OVERLAYS)].some((el) => el.getClientRects().length > 0);
      if (now === covered) return;
      covered = now;
      if (now) void this.deps.bridge.hide();
      else { const b = this.bounds(); if (b) void this.deps.bridge.show(b); }
    });
    this.overlays.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
  }
}

export { CompatController, compatBridge, isBotChallenge };
export type { CompatBridge, CompatState, CompatControllerDeps };
