/**
 * @file src/browser/navigation/navigation-controller.ts
 * @session 3
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * RESPONSIBILITY
 * ─────────────────────────────────────────────────────────────────────────────
 * Coordinate every navigation event for a single browser tab.
 *
 *   ┌─────────────────────────────────────────────────────────────┐
 *   │  UI  ──navigate(url)──▶  NavigationController               │
 *   │                               │                             │
 *   │               ┌───────────────▼────────────────┐            │
 *   │               │  1. UrlParser.parse(url)        │            │
 *   │               │  2. Run guard chain             │            │
 *   │               │  3. Detect hash-only change     │            │
 *   │               │  4. Push NavigationEntry        │            │
 *   │               │  5. Emit typed events           │            │
 *   │               └────────────────────────────────┘            │
 *   │                         ▼                                   │
 *   │              BrowserEngine listens for                      │
 *   │              "navigationCommitted" and fetches              │
 *   └─────────────────────────────────────────────────────────────┘
 *
 * Does NOT:
 *   • Fetch documents  (RequestManager's job)
 *   • Render content   (rendering pipeline's job)
 *   • Persist history  (HistoryService's job)
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * OOP PRINCIPLES
 * ─────────────────────────────────────────────────────────────────────────────
 *  Abstraction       INavigationController is the only type callers use.
 *  Encapsulation     NavigationStack and NavigationEventEmitter are private
 *                    collaborators; their internals are invisible to consumers.
 *  Single-Resp.      Each helper class has exactly one reason to change:
 *                     • NavigationStack  — history cursor management
 *                     • NavigationEventEmitter — fan-out to typed listeners
 *                     • NavigationController   — state-machine logic
 *  Open / Closed     New guards are added without touching the controller.
 *                    New event types are added by extending the union, not
 *                    by editing existing emit() calls.
 *  Liskov-Subst.     INavigationController is fully honoured — no hidden
 *                    behaviour in the concrete class.
 *  Dependency-Inv.   Controller receives IUrlParser; never constructs UrlParser.
 */

import type { IUrlParser, ParsedUrl } from './url-parser';
import { isSameOrigin, parseOrigin } from '../security/origin-service';

// ─────────────────────────────────────────────────────────────────────────────
// UNIQUE ID
// ─────────────────────────────────────────────────────────────────────────────

let _seq = 0;
function nextId(): string {
  return `nav-${Date.now()}-${(++_seq).toString(36)}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// ENUMS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The lifecycle state of the controller at any moment.
 *
 * Idle → Loading → Committed → Complete
 *                           ↘ Error
 *                           ↘ Stopped
 */
enum NavigationState {
  /** No navigation in progress. */
  Idle      = 'idle',
  /** URL validated, guards passed, fetch not yet committed. */
  Loading   = 'loading',
  /** History entry written; document fetch is underway. */
  Committed = 'committed',
  /** Document fully loaded. */
  Complete  = 'complete',
  /** An error occurred during navigation. */
  Error     = 'error',
  /** User or code called stop() before completion. */
  Stopped   = 'stopped',
}

/** How a navigation was initiated — used for analytics and guard decisions. */
enum NavigationType {
  /** User typed a URL or clicked a link → new history entry. */
  Push       = 'push',
  /** history.replaceState() or address-bar refinement → no new entry. */
  Replace    = 'replace',
  /** Browser back button or history.back(). */
  Back       = 'back',
  /** Browser forward button or history.forward(). */
  Forward    = 'forward',
  /** Reload button or Ctrl+R. */
  Reload     = 'reload',
  /** Same-page anchor jump — no new network request. */
  HashChange = 'hash-change',
}

// ─────────────────────────────────────────────────────────────────────────────
// VALUE OBJECTS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A single immutable entry in the navigation history stack.
 * Scroll position is stored so it can be restored on back/forward.
 */
/** One tab's back/forward stack (NavigationController.exportHistory / importHistory). */
interface NavigationHistoryState {
  readonly entries: readonly NavigationEntry[];
  readonly cursor: number;
}

interface NavigationEntry {
  /** Opaque unique identifier. */
  readonly id: string;
  /** Canonical URL string (href from ParsedUrl). */
  readonly url: string;
  /** Page title at the time of navigation (updated by the renderer). */
  readonly title: string;
  /** Unix timestamp (ms) when the entry was created. */
  readonly timestamp: number;
  /** How this entry was created. */
  readonly type: NavigationType;
  /** Horizontal scroll offset to restore on back/forward. */
  readonly scrollX: number;
  /** Vertical scroll offset to restore on back/forward. */
  readonly scrollY: number;
  /** Fully parsed URL components for downstream use. */
  readonly parsedUrl: ParsedUrl;
  /**
   * Arbitrary state object stored by history.pushState() / history.replaceState().
   * null when no state has been associated with this entry.
   */
  readonly state: unknown;
  /** Present when this entry was loaded by a form POST. */
  readonly postData?: PostData;
}

/**
 * Describes an incoming navigation request before it is processed.
 * Guards and the event bus receive this before any state changes.
 */
interface NavigationRequest {
  /** Raw URL string exactly as received from the caller. */
  readonly url: string;
  /** How this navigation was triggered. */
  readonly type: NavigationType;
  /** URL of the page that initiated the navigation, if any. */
  readonly referrer?: string;
  /** True when initiated by an explicit user action (click, address bar). */
  readonly userInitiated: boolean;
  /**
   * Arbitrary state object for history.pushState() / history.replaceState().
   * When provided, it is stored on the resulting NavigationEntry.
   */
  readonly state?: unknown;
  /** A form POST: the request body and its content type. Absent for ordinary GET navigations. */
  readonly postData?: PostData;
  /** A script of the page that is open asks: a #fragment of its address is a place in it, even if its load was stopped. */
  readonly fromPage?: boolean;
  /** With Replace: the current entry is shown again (its tab is back on screen) and keeps this id. Absent for another page. */
  readonly entryId?: string;
}

/** The body of a form POST navigation. */
interface PostData {
  readonly body: string;
  readonly contentType: string;
}

/** True when two addresses differ in the #fragment at most. */
function samePage(a: string, b: string): boolean {
  return a.split('#', 1)[0] === b.split('#', 1)[0];
}

/** The outcome of a navigation call. */
interface NavigationResult {
  /** True when the navigation reached at least the Committed state. */
  readonly success: boolean;
  /** The committed history entry on success. */
  readonly entry?: NavigationEntry;
  /** The error that caused the navigation to fail. */
  readonly error?: Error;
  /** Controller state at the time the result was produced. */
  readonly state: NavigationState;
  /** True for a move within the page that is open, to one of its #fragments: nothing was loaded. */
  readonly inPage?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// EVENTS
// ─────────────────────────────────────────────────────────────────────────────

/** All possible navigation event type strings. */
type NavigationEventType =
  | 'navigationStarted'
  | 'navigationCommitted'
  | 'navigationCompleted'
  | 'navigationFailed'
  | 'navigationStopped'
  | 'urlRedirected'
  | 'hashChanged'
  | 'entryPushed'
  | 'canGoBackChanged'
  | 'canGoForwardChanged';

/** Fired when navigation is validated and guards have passed. */
interface NavigationStartedEvent {
  readonly kind: 'navigationStarted';
  readonly request: NavigationRequest;
  readonly parsedUrl: ParsedUrl;
}

/**
 * Fired when the history entry has been written and the document fetch
 * should begin.  BrowserEngine subscribes here.
 */
interface NavigationCommittedEvent {
  readonly kind: 'navigationCommitted';
  readonly entry: NavigationEntry;
}

/** Fired when the document has finished loading. */
interface NavigationCompletedEvent {
  readonly kind: 'navigationCompleted';
  readonly entry: NavigationEntry;
  /** Wall-clock milliseconds from navigationStarted to navigationCompleted. */
  readonly elapsedMs: number;
}

/** Fired when a navigation attempt fails. */
interface NavigationFailedEvent {
  readonly kind: 'navigationFailed';
  readonly request: NavigationRequest;
  readonly error: Error;
}

/** Fired when stop() is called. */
interface NavigationStoppedEvent {
  readonly kind: 'navigationStopped';
  /** The entry that was loading when stop() was called, if any. */
  readonly entry: NavigationEntry | null;
}

/** Fired when the page that is open is to go to one of its #fragments: a jump, or Back / Forward — no network request is made. */
interface HashChangedEvent {
  readonly kind: 'hashChanged';
  readonly fromUrl: string;
  /** The same as `fromUrl` when the page is asked to go there once more. */
  readonly toUrl: string;
  readonly hash: string;
  /** The current history entry from now on. */
  readonly entry: NavigationEntry;
}

/** Fired when a page has added a history entry for itself (history.pushState): it stays as it is, nothing is loaded. */
interface EntryPushedEvent {
  readonly kind: 'entryPushed';
  readonly entry: NavigationEntry;
}

/**
 * Fired when a server-side redirect changed the current entry's URL in place
 * (e.g. https://mail.com/ → https://www.mail.com/), or the page itself did, with
 * history.replaceState(). Unlike navigationCommitted, this does NOT re-trigger
 * a document fetch — the URL is informational only.
 */
interface UrlRedirectedEvent {
  readonly kind: 'urlRedirected';
  /** The URL from now on. */
  readonly url: string;
  /** The updated history entry (same id, new URL). */
  readonly entry: NavigationEntry;
}

/** Fired when the ability to navigate backwards changes. */
interface CanGoBackChangedEvent {
  readonly kind: 'canGoBackChanged';
  readonly value: boolean;
}

/** Fired when the ability to navigate forwards changes. */
interface CanGoForwardChangedEvent {
  readonly kind: 'canGoForwardChanged';
  readonly value: boolean;
}

/** Discriminated union of all navigation events. */
type NavigationEvent =
  | NavigationStartedEvent
  | NavigationCommittedEvent
  | NavigationCompletedEvent
  | NavigationFailedEvent
  | NavigationStoppedEvent
  | UrlRedirectedEvent
  | HashChangedEvent
  | EntryPushedEvent
  | CanGoBackChangedEvent
  | CanGoForwardChangedEvent;

// ─────────────────────────────────────────────────────────────────────────────
// GUARD
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A guard is any object that can intercept and block a pending navigation.
 *
 * Examples: parental-control filter, corporate firewall, safe-browsing check.
 *
 * Guards run in registration order.  The first false response stops the chain.
 */
interface INavigationGuard {
  /** Identifier shown in NavigationBlockedError messages. */
  readonly name: string;
  /** Return false to block the navigation. */
  canNavigate(request: NavigationRequest): Promise<boolean>;
  /** Optional human-readable reason surfaced in the error and UI. */
  blockedReason?(request: NavigationRequest): string;
  /** Optional: the URL to load instead (an http → https upgrade), or null to keep the request's. */
  rewriteUrl?(request: NavigationRequest): string | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC CONTRACT
// ─────────────────────────────────────────────────────────────────────────────

interface INavigationController {
  // ── Navigation actions ────────────────────────────────────────────────────
  /** Navigate to a URL, creating a new history entry. */
  navigate(url: string, referrer?: string, state?: unknown): Promise<NavigationResult>;
  /** Full control — pass a NavigationRequest directly. */
  navigateTo(request: NavigationRequest): Promise<NavigationResult>;
  /** Move one step backwards in history. Synchronous. */
  back(): NavigationResult;
  /** Move one step forwards in history. Synchronous. */
  forward(): NavigationResult;
  /** Reload the current entry. */
  reload(): NavigationResult;
  /** Abort an in-progress navigation. */
  stop(): void;
  /** Navigate without creating a new history entry. */
  replace(url: string, state?: unknown): Promise<NavigationResult>;
  /** Navigate by delta relative to the current history position (history.go). */
  go(delta: number): NavigationResult;

  /** Update the current entry's state without navigating (history.pushState). */
  pushState(state: unknown, title: string, url?: string): void;
  /** Update the current entry's state without creating a new entry (history.replaceState). */
  replaceState(state: unknown, title: string, url?: string): void;
  /**
   * Record a server-side redirect: update the current entry's URL in place and
   * emit `urlRedirected`. Does not start a new document fetch.
   */
  commitRedirectedUrl(url: string): void;

  /**
   * Complete a committed navigation. In deferred mode the controller remains in
   * `Committed` until the document owner calls this after the page finishes
   * loading. No-op-safe when no navigation is pending.
   */
  completeNavigation(entryId?: string, title?: string): NavigationResult;
  /**
   * Toggle deferred completion. When disabled (default), `navigateTo` marks
   * the navigation `Complete` immediately. When enabled, the engine calls
   * {@link completeNavigation} once rendering finishes.
   */
  setDeferredCompletion(enabled: boolean): void;

  // ── History state ──────────────────────────────────────────────────────────
  /**
   * The back/forward stack, to save when its tab is switched away from. Optional so simple test
   * doubles need not implement it.
   */
  exportHistory?(): NavigationHistoryState;
  /** Loads a tab's saved stack (empty for a new tab). Emits nothing and loads no page. */
  importHistory?(state: NavigationHistoryState): void;
  getCurrentEntry(): NavigationEntry | null;
  canGoBack(): boolean;
  canGoForward(): boolean;
  readonly state: NavigationState;
  /** Total entries in the back/forward stack. */
  readonly historyLength: number;

  // ── Guards ─────────────────────────────────────────────────────────────────
  addGuard(guard: INavigationGuard): void;
  removeGuard(guard: INavigationGuard): void;

  // ── Events ─────────────────────────────────────────────────────────────────
  on(type: NavigationEventType, handler: (event: NavigationEvent) => void): void;
  off(type: NavigationEventType, handler: (event: NavigationEvent) => void): void;
}

// ─────────────────────────────────────────────────────────────────────────────
// ERRORS
// ─────────────────────────────────────────────────────────────────────────────

/** Thrown when a guard returns false. */
class NavigationBlockedError extends Error {
  readonly request: NavigationRequest;
  readonly guardName: string;
  readonly reason: string;

  constructor(request: NavigationRequest, guardName: string, reason: string) {
    super(`Navigation to "${request.url}" blocked by guard "${guardName}": ${reason}`);
    this.name = 'NavigationBlockedError';
    this.request = request;
    this.guardName = guardName;
    this.reason = reason;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** Thrown when nothing can be reloaded or stepped through. */
class NoEntryError extends Error {
  constructor(action: string) {
    super(`Cannot perform "${action}": no current navigation entry.`);
    this.name = 'NoEntryError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// NAVIGATION STACK
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Manages the back / forward history list for one tab.
 *
 * Mental model:
 *   entries = [ e0, e1, e2, e3 ]
 *   cursor  =              ^
 *   canBack  → true (e2 exists)
 *   canForward → false (nothing after e3)
 *
 * On push: everything after the cursor is discarded, then the new entry
 *          is appended and the cursor advances.
 */
class NavigationStack {
  private readonly entries: NavigationEntry[] = [];
  private cursor = -1;
  private readonly maxSize: number;

  constructor(maxSize = 100) {
    this.maxSize = maxSize;
  }

  // ── Mutation ───────────────────────────────────────────────────────────────

  /**
   * Append a new entry and advance the cursor.
   * All "future" entries (after the cursor) are discarded.
   */
  push(entry: NavigationEntry): void {
    // Drop everything forward of the current position.
    if (this.cursor < this.entries.length - 1) {
      this.entries.splice(this.cursor + 1);
    }
    this.entries.push(entry);
    this.cursor = this.entries.length - 1;

    // Trim oldest entries when the stack exceeds maxSize.
    if (this.entries.length > this.maxSize) {
      const trimCount = this.entries.length - this.maxSize;
      this.entries.splice(0, trimCount);
      this.cursor = Math.max(0, this.cursor - trimCount);
    }
  }

  /**
   * Overwrite the entry at the current cursor position.
   * Equivalent to history.replaceState().
   */
  replace(entry: NavigationEntry): void {
    if (this.cursor >= 0) {
      this.entries[this.cursor] = entry;
    } else {
      this.push(entry);
    }
  }

  /** Move cursor backwards and return the new current entry, or null. */
  stepBack(): NavigationEntry | null {
    if (!this.canBack()) return null;
    this.cursor--;
    return this.current();
  }

  /** Move cursor forwards and return the new current entry, or null. */
  stepForward(): NavigationEntry | null {
    if (!this.canForward()) return null;
    this.cursor++;
    return this.current();
  }

  /** Move cursor by an arbitrary delta (positive = forward, negative = back). */
  step(n: number): NavigationEntry | null {
    const target = this.cursor + n;
    if (target < 0 || target >= this.entries.length) return null;
    this.cursor = target;
    return this.current();
  }

  // ── Query ──────────────────────────────────────────────────────────────────

  current(): NavigationEntry | null {
    return this.cursor >= 0 ? (this.entries[this.cursor] ?? null) : null;
  }

  canBack(): boolean {
    return this.cursor > 0;
  }

  canForward(): boolean {
    return this.cursor < this.entries.length - 1;
  }

  get length(): number {
    return this.entries.length;
  }

  /** Read-only snapshot — useful for HistoryService serialisation. */
  snapshot(): readonly NavigationEntry[] {
    return Object.freeze([...this.entries]);
  }

  /** Replaces the whole stack (a tab's saved back/forward history). */
  load(entries: readonly NavigationEntry[], cursor: number): void {
    this.entries.splice(0, this.entries.length, ...entries);
    this.cursor = entries.length === 0 ? -1 : Math.max(0, Math.min(cursor, entries.length - 1));
  }

  get position(): number {
    return this.cursor;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// TYPED EVENT EMITTER
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Lightweight event bus scoped to navigation events.
 *
 * Deliberately not extending Node.js EventEmitter so that this class
 * remains portable to browser and non-Node runtimes.
 */
class NavigationEventBus {
  private readonly channels = new Map<
    NavigationEventType,
    Set<(e: NavigationEvent) => void>
  >();

  on(type: NavigationEventType, handler: (e: NavigationEvent) => void): void {
    if (!this.channels.has(type)) {
      this.channels.set(type, new Set());
    }
    this.channels.get(type)!.add(handler);
  }

  off(type: NavigationEventType, handler: (e: NavigationEvent) => void): void {
    this.channels.get(type)?.delete(handler);
  }

  /**
   * Deliver `event` to every registered handler.
   * Handler exceptions are caught and logged so one bad listener cannot
   * prevent subsequent handlers from running.
   */
  emit(event: NavigationEvent): void {
    const handlers = this.channels.get(event.kind as NavigationEventType);
    if (!handlers || handlers.size === 0) return;

    for (const handler of handlers) {
      try {
        handler(event);
      } catch (err) {
        console.error(
          `[NavigationEventBus] Handler threw on "${event.kind}":`,
          err,
        );
      }
    }
  }

  dispose(): void {
    this.channels.clear();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// NAVIGATION CONTROLLER
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Concrete INavigationController for one browser tab.
 *
 * Designed to be created by TabSession (or BrowserEngine in tests)
 * with a pre-wired IUrlParser instance from the DI container.
 */
class NavigationController implements INavigationController {

  private readonly parser:  IUrlParser;
  private readonly stack:   NavigationStack;
  private readonly bus:     NavigationEventBus;
  private readonly guards:  INavigationGuard[] = [];

  private _state:          NavigationState = NavigationState.Idle;
  private _navStartTime    = 0;
  private _abortController: AbortController | null = null;
  private _deferredCompletion = false;
  private _pendingEntryId: string | null = null;
  /**
   * The current entry's page is loading or loaded, so a #fragment of its address is a place in it. Not once its load was
   * stopped or has failed (asking for the address again loads it), nor after importHistory(): that is another tab's page.
   */
  private _pageOpen = false;

  constructor(parser: IUrlParser, maxHistorySize = 100) {
    this.parser = parser;
    this.stack  = new NavigationStack(maxHistorySize);
    this.bus    = new NavigationEventBus();
  }

  // ── Accessors ──────────────────────────────────────────────────────────────

  get state(): NavigationState {
    return this._state;
  }

  get historyLength(): number {
    return this.stack.length;
  }

  // ── navigate / navigateTo ──────────────────────────────────────────────────

  navigate(url: string, referrer?: string, state?: unknown): Promise<NavigationResult> {
    return this.navigateTo({
      url,
      type: NavigationType.Push,
      referrer,
      userInitiated: true,
      state,
    });
  }

  async navigateTo(request: NavigationRequest): Promise<NavigationResult> {

    // ── Step 0: guard rewrites (HTTPS upgrade) ───────────────────────────────
    // An upgrade used to be a block that nobody followed: every http:// URL did nothing.
    for (const guard of this.guards) {
      const to = guard.rewriteUrl?.(request);
      if (to && to !== request.url) request = { ...request, url: to };
    }

    // ── Step 1: URL parsing ──────────────────────────────────────────────────
    let parsedUrl: ParsedUrl;
    try {
      parsedUrl = this.parser.parse(request.url);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      return this.fail(request, error);
    }

    // ── Step 2: Jump to a #fragment (synchronous — same-page, no network) ────
    const current = this.stack.current();
    if (current !== null && (this._pageOpen || request.fromPage) && parsedUrl.href.includes('#') &&
        samePage(current.url, parsedUrl.href) && !request.postData && request.type !== NavigationType.Reload) {
      return this.jumpInPage(current, parsedUrl, request);
    }

    // ── Step 3: Guard chain ──────────────────────────────────────────────────
    const guardOutcome = await this.runGuards(request);
    if (!guardOutcome.allowed) {
      return this.fail(
        request,
        new NavigationBlockedError(
          request,
          guardOutcome.blockedBy!,
          guardOutcome.reason!,
        ),
      );
    }

    // ── Step 4: Abort any in-flight navigation ───────────────────────────────
    if (this._state === NavigationState.Loading ||
        this._state === NavigationState.Committed) {
      this.stop();
    }

    // ── Step 5: Record state-machine transition ──────────────────────────────
    this._state       = NavigationState.Loading;
    this._navStartTime = Date.now();
    this._abortController = new AbortController();

    const prevCanBack    = this.stack.canBack();
    const prevCanForward = this.stack.canForward();

    this.bus.emit({
      kind: 'navigationStarted',
      request,
      parsedUrl,
    });

    // ── Step 6: Write history entry ──────────────────────────────────────────
    const entry: NavigationEntry = {
      id:        request.entryId ?? nextId(),
      url:       parsedUrl.href,
      title:     parsedUrl.hostname || parsedUrl.href,
      timestamp: Date.now(),
      type:      request.type,
      scrollX:   0,
      scrollY:   0,
      parsedUrl,
      state:     request.state ?? null,
      ...(request.postData ? { postData: request.postData } : {}),
    };

    if (request.type === NavigationType.Replace ||
        request.type === NavigationType.Reload) {
      this.stack.replace(entry);
    } else {
      this.stack.push(entry);
    }

    this._state = NavigationState.Committed;
    this._pageOpen = true;
    this.bus.emit({ kind: 'navigationCommitted', entry });

    // Notify about back/forward availability changes.
    if (this.stack.canBack() !== prevCanBack) {
      this.bus.emit({ kind: 'canGoBackChanged', value: this.stack.canBack() });
    }
    if (this.stack.canForward() !== prevCanForward) {
      this.bus.emit({ kind: 'canGoForwardChanged', value: this.stack.canForward() });
    }

    // ── Step 7: Complete ─────────────────────────────────────────────────────
    // In deferred mode, the engine calls completeNavigation() once the document
    // has finished rendering. Otherwise we mark Complete immediately so the
    // controller remains testable in isolation.
    if (this._deferredCompletion) {
      this._pendingEntryId = entry.id;
      return { success: true, entry, state: NavigationState.Committed };
    }

    this._state = NavigationState.Complete;
    const elapsedMs = Date.now() - this._navStartTime;
    this.bus.emit({ kind: 'navigationCompleted', entry, elapsedMs });

    return { success: true, entry, state: NavigationState.Complete };
  }

  // ── back / forward ─────────────────────────────────────────────────────────

  back(): NavigationResult {
    const from = this.stack.current();
    const prevCanForward = this.stack.canForward();
    const entry = this.stack.stepBack();

    if (entry === null) {
      return this.fail(
        { url: '', type: NavigationType.Back, userInitiated: true },
        new Error('Cannot go back: already at the beginning of history.'),
      );
    }

    if (!prevCanForward) {
      this.bus.emit({ kind: 'canGoForwardChanged', value: true });
    }
    if (!this.stack.canBack()) {
      this.bus.emit({ kind: 'canGoBackChanged', value: false });
    }

    return this.arrive(from, entry, this.isInPage(from, entry));
  }

  forward(): NavigationResult {
    const from = this.stack.current();
    const prevCanBack = this.stack.canBack();
    const entry = this.stack.stepForward();

    if (entry === null) {
      return this.fail(
        { url: '', type: NavigationType.Forward, userInitiated: true },
        new Error('Cannot go forward: already at the end of history.'),
      );
    }

    if (!prevCanBack) {
      this.bus.emit({ kind: 'canGoBackChanged', value: true });
    }
    if (!this.stack.canForward()) {
      this.bus.emit({ kind: 'canGoForwardChanged', value: false });
    }

    return this.arrive(from, entry, this.isInPage(from, entry));
  }

  // ── go(delta) ─────────────────────────────────────────────────────────────

  go(delta: number): NavigationResult {
    const n = Math.trunc(delta);
    if (n === 0) {
      // history.go(0) reloads the current page (fires popstate).
      const current = this.stack.current();
      if (current === null) {
        return this.fail(
          { url: '', type: NavigationType.Reload, userInitiated: true },
          new NoEntryError('go'),
        );
      }
      return this.arrive(current, current, false);
    }

    const from = this.stack.current();
    const entry = this.stack.step(n);
    if (entry === null) {
      return this.fail(
        { url: '', type: NavigationType.Forward, userInitiated: true },
        new Error(`Cannot go(${n}): out of history range.`),
      );
    }

    return this.arrive(from, entry, this.isInPage(from, entry));
  }

  // ── reload ─────────────────────────────────────────────────────────────────

  reload(): NavigationResult {
    const current = this.stack.current();
    if (current === null) {
      return this.fail(
        { url: '', type: NavigationType.Reload, userInitiated: true },
        new NoEntryError('reload'),
      );
    }

    void this.navigateTo({
      url:           current.url,
      type:          NavigationType.Reload,
      userInitiated: true,
    });

    return { success: true, entry: current, state: NavigationState.Loading };
  }

  // ── stop ───────────────────────────────────────────────────────────────────

  stop(): void {
    if (this._abortController !== null) {
      this._abortController.abort();
      this._abortController = null;
    }
    this._pendingEntryId = null;
    this._pageOpen = false;
    const current = this.stack.current();
    this._state = NavigationState.Stopped;
    this.bus.emit({ kind: 'navigationStopped', entry: current });
  }

  // ── deferred completion ────────────────────────────────────────────────────

  setDeferredCompletion(enabled: boolean): void {
    this._deferredCompletion = enabled;
  }

  /**
   * Transition a committed navigation to `Complete` and emit
   * `navigationCompleted`. Used by the engine once the document has finished
   * rendering. Returns `failure` when there is nothing to complete or the
   * supplied entry id does not match the current entry.
   */
  completeNavigation(entryId?: string, title?: string): NavigationResult {
    let current = this.stack.current();
    if (current === null) {
      return this.fail(
        { url: '', type: NavigationType.Reload, userInitiated: false },
        new NoEntryError('completeNavigation'),
      );
    }

    // A caller error (stale id, mismatched pending) must not corrupt the
    // navigation state machine — the load itself is still in flight.
    if (entryId !== undefined && entryId !== current.id) {
      const error = new Error('Cannot complete navigation: entry does not match the current entry.');
      return { success: false, error, state: this._state };
    }

    if (this._pendingEntryId !== null && this._pendingEntryId !== current.id) {
      const error = new Error('Cannot complete navigation: a different navigation is pending.');
      return { success: false, error, state: this._state };
    }

    this._pendingEntryId = null;
    if (title && title !== current.title) {
      // The document's real title, known once it has rendered.
      current = { ...current, title };
      this.stack.replace(current);
    }
    this._state = NavigationState.Complete;
    const elapsedMs = this._navStartTime > 0 ? Date.now() - this._navStartTime : 0;
    this.bus.emit({ kind: 'navigationCompleted', entry: current, elapsedMs });

    return { success: true, entry: current, state: NavigationState.Complete };
  }

  // ── replace ────────────────────────────────────────────────────────────────

  replace(url: string, state?: unknown): Promise<NavigationResult> {
    return this.navigateTo({
      url,
      type:          NavigationType.Replace,
      userInitiated: false,
      state,
    });
  }

  // ── pushState / replaceState ──────────────────────────────────────────────

  /**
   * Update the current entry's state without navigating (history.pushState).
   * Per WHATWG spec, pushState creates a new entry — but for simplicity we
   * implement the state-update + optional URL-change behavior.
   */
  pushState(state: unknown, title: string, url?: string): void {
    const current = this.stack.current();
    if (current === null) return;

    const parsedUrl = this.stateUrl(current, url);
    const updated: NavigationEntry = {
      id:        nextId(),
      url:       parsedUrl.href,
      title:     title || current.title,
      timestamp: Date.now(),
      type:      NavigationType.Push,
      scrollX:   current.scrollX,
      scrollY:   current.scrollY,
      parsedUrl,
      state,
    };
    this.stack.push(updated);
    if (this._pendingEntryId !== null) this._pendingEntryId = updated.id; // still the same page's load
    this.bus.emit({ kind: 'entryPushed', entry: updated });
  }

  /**
   * Update the current entry's state without creating a new entry (history.replaceState). It keeps its id: the end of
   * its load and the reader's place on the page are looked up by it.
   */
  replaceState(state: unknown, title: string, url?: string): void {
    const current = this.stack.current();
    if (current === null) return;

    const parsedUrl = this.stateUrl(current, url);
    const updated: NavigationEntry = {
      id:        current.id,
      url:       parsedUrl.href,
      title:     title || current.title,
      timestamp: Date.now(),
      type:      NavigationType.Replace,
      scrollX:   current.scrollX,
      scrollY:   current.scrollY,
      parsedUrl,
      state,
    };
    this.stack.replace(updated);
    if (updated.url !== current.url) this.bus.emit({ kind: 'urlRedirected', url: updated.url, entry: updated });
  }

  /**
   * The address pushState() or replaceState() asks for. The tab and the address bar show it, so another site's is
   * refused, as in every browser: the page could pass for that site.
   */
  private stateUrl(current: NavigationEntry, url: string | undefined): ParsedUrl {
    let parsedUrl = current.parsedUrl;
    if (url !== undefined) {
      try {
        // Resolve relative URLs against the current URL.
        const resolved = new URL(url, current.url);
        parsedUrl = this.parser.parse(resolved.href);
      } catch {
        try {
          parsedUrl = this.parser.parse(url);
        } catch { /* invalid URL — keep current */ }
      }
    }
    if (parsedUrl.origin !== current.parsedUrl.origin) {
      throw new DOMException(`'${parsedUrl.href}' is not on the origin of '${current.url}'`, 'SecurityError');
    }
    return parsedUrl;
  }

  // ── redirect URL update ─────────────────────────────────────────────────────

  /**
   * Replace the current entry's URL to reflect a server-side redirect
   * (same id/title/scroll/state — no new history entry, no re-fetch).
   * Emits `urlRedirected` so UI surfaces (address bar, secure state) can
   * follow the final URL without re-running the document pipeline.
   */
  commitRedirectedUrl(url: string): void {
    const current = this.stack.current();
    if (current === null || current.url === url) return;

    let parsedUrl = current.parsedUrl;
    try {
      parsedUrl = this.parser.parse(new URL(url).href);
    } catch {
      return;
    }

    const updated: NavigationEntry = {
      id:        current.id,
      url,
      title:     current.title,
      timestamp: current.timestamp,
      type:      current.type,
      scrollX:   current.scrollX,
      scrollY:   current.scrollY,
      parsedUrl,
      state:     current.state,
    };
    this.stack.replace(updated);
    this.bus.emit({ kind: 'urlRedirected', url, entry: updated });
  }

  // ── History queries ────────────────────────────────────────────────────────

  exportHistory(): NavigationHistoryState {
    return { entries: this.stack.snapshot(), cursor: this.stack.position };
  }

  importHistory(state: NavigationHistoryState): void {
    this.stack.load(state.entries, state.cursor);
    this._pageOpen = false;
  }

  getCurrentEntry(): NavigationEntry | null {
    return this.stack.current();
  }

  canGoBack(): boolean {
    return this.stack.canBack();
  }

  canGoForward(): boolean {
    return this.stack.canForward();
  }

  // ── Guards ─────────────────────────────────────────────────────────────────

  addGuard(guard: INavigationGuard): void {
    if (!this.guards.includes(guard)) {
      this.guards.push(guard);
    }
  }

  removeGuard(guard: INavigationGuard): void {
    const i = this.guards.indexOf(guard);
    if (i !== -1) this.guards.splice(i, 1);
  }

  // ── Events ─────────────────────────────────────────────────────────────────

  on(type: NavigationEventType, handler: (event: NavigationEvent) => void): void {
    this.bus.on(type, handler);
  }

  off(type: NavigationEventType, handler: (event: NavigationEvent) => void): void {
    this.bus.off(type, handler);
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  /**
   * Run every registered guard in order.
   * Returns on the first rejection; skips remaining guards.
   */
  private async runGuards(request: NavigationRequest): Promise<{
    allowed: boolean;
    blockedBy?: string;
    reason?: string;
  }> {
    for (const guard of this.guards) {
      let allowed: boolean;
      try {
        allowed = await guard.canNavigate(request);
      } catch (err) {
        // A guard that throws is treated as a block.
        console.error(
          `[NavigationController] Guard "${guard.name}" threw an error:`,
          err,
        );
        allowed = false;
      }

      if (!allowed) {
        const reason = guard.blockedReason?.(request) ?? 'Navigation denied.';
        return { allowed: false, blockedBy: guard.name, reason };
      }
    }
    return { allowed: true };
  }

  /** True when going back or forward between two entries only moves within the page that is open. */
  private isInPage(from: NavigationEntry | null, to: NavigationEntry): boolean {
    return from !== null && this._pageOpen && samePage(from.url, to.url) && (from.url + to.url).includes('#') &&
      from.postData === to.postData;
  }

  /**
   * Jump to a #fragment of the page that is open. This adds an entry, so Back returns to the link. A replace, and a jump
   * to where the page is already, take the place of the current entry instead.
   */
  private jumpInPage(current: NavigationEntry, parsedUrl: ParsedUrl, request: NavigationRequest): NavigationResult {
    const prevCanBack    = this.stack.canBack();
    const prevCanForward = this.stack.canForward();

    const entry: NavigationEntry = {
      ...current,
      id:        nextId(),
      url:       parsedUrl.href,
      parsedUrl,
      timestamp: Date.now(),
      type:      NavigationType.HashChange,
      state:     request.state ?? null,
    };
    if (request.type === NavigationType.Replace || entry.url === current.url) {
      this.stack.replace(entry);
    } else {
      this.stack.push(entry);
    }
    const result = this.arrive(current, entry, true);

    if (this.stack.canBack() !== prevCanBack) {
      this.bus.emit({ kind: 'canGoBackChanged', value: this.stack.canBack() });
    }
    if (this.stack.canForward() !== prevCanForward) {
      this.bus.emit({ kind: 'canGoForwardChanged', value: this.stack.canForward() });
    }
    return result;
  }

  /** The stack has moved to `entry`: go to its #fragment in the page that is open, or load its page. */
  private arrive(from: NavigationEntry | null, entry: NavigationEntry, inPage: boolean): NavigationResult {
    this._pendingEntryId = null;
    this._state = NavigationState.Complete;
    if (inPage) {
      this.bus.emit({ kind: 'hashChanged', fromUrl: from!.url, toUrl: entry.url, hash: entry.parsedUrl.hash, entry });
    } else {
      this._pageOpen = true;
      this.bus.emit({ kind: 'navigationCommitted', entry });
    }
    return { success: true, entry, state: NavigationState.Complete, inPage };
  }

  /**
   * Transition to the Error state and emit a failure event.
   * Always returns a NavigationResult with success = false.
   */
  private fail(request: NavigationRequest, error: Error): NavigationResult {
    this._state = NavigationState.Error;
    this.bus.emit({ kind: 'navigationFailed', request, error });
    return { success: false, error, state: NavigationState.Error };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SOP NAVIGATION GUARD
// ─────────────────────────────────────────────────────────────────────────────

/** Event emitted when a cross-origin navigation is detected. */
interface CrossOriginNavigationEvent {
  readonly kind: 'crossOriginNavigation';
  readonly fromOrigin: string;
  readonly toOrigin: string;
  readonly request: NavigationRequest;
  /** Whether the navigation was allowed (always true — cross-origin navs are allowed per SOP). */
  readonly allowed: boolean;
}

type CrossOriginNavigationHandler = (event: CrossOriginNavigationEvent) => void;

/**
 * Same-Origin Policy guard for the navigation pipeline.
 *
 * Checks whether a navigation crosses origin boundaries and:
 *   1. Logs the cross-origin navigation for audit.
 *   2. Emits events so OriginIsolator can manage context switches.
 *   3. Allows the navigation (cross-origin navigations are valid — they just
 *      require a new browsing context).
 *
 * Per the HTML spec, SOP does not BLOCK cross-origin navigations — it only
 * restricts what the new page can access from the old page's DOM/storage.
 */
class SopNavigationGuard implements INavigationGuard {
  readonly name = 'SopNavigationGuard';
  private currentOrigin = '';
  private readonly handlers = new Set<CrossOriginNavigationHandler>();
  private readonly events: CrossOriginNavigationEvent[] = [];

  /** Set the current page origin before guard checks. */
  setCurrentOrigin(origin: string): void {
    this.currentOrigin = origin;
  }

  /** Get the current page origin. */
  getCurrentOrigin(): string {
    return this.currentOrigin;
  }

  async canNavigate(request: NavigationRequest): Promise<boolean> {
    // Always allow navigation — SOP doesn't block cross-origin navigations.
    // It only tracks them for context isolation purposes.
    const targetOrigin = parseOrigin(request.url, this.currentOrigin);

    if (this.currentOrigin && targetOrigin && !isSameOrigin(this.currentOrigin, targetOrigin)) {
      const event: CrossOriginNavigationEvent = {
        kind: 'crossOriginNavigation',
        fromOrigin: this.currentOrigin,
        toOrigin: targetOrigin,
        request,
        allowed: true,
      };
      this.events.push(event);
      this.emit(event);
    }

    return true;
  }

  blockedReason(request: NavigationRequest): string {
    return `Navigation to '${request.url}' crosses origin boundaries.`;
  }

  /** Subscribe to cross-origin navigation events. */
  on(handler: CrossOriginNavigationHandler): void {
    this.handlers.add(handler);
  }

  /** Unsubscribe from cross-origin navigation events. */
  off(handler: CrossOriginNavigationHandler): void {
    this.handlers.delete(handler);
  }

  /** Get all recorded cross-origin navigation events. */
  getEvents(): readonly CrossOriginNavigationEvent[] {
    return [...this.events];
  }

  private emit(event: CrossOriginNavigationEvent): void {
    for (const handler of this.handlers) {
      try { handler(event); } catch { /* handler errors must not break the guard */ }
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// EXPORTS
// ─────────────────────────────────────────────────────────────────────────────

export {
  NavigationController,
  NavigationStack,
  NavigationEventBus,
  NavigationState,
  NavigationType,
  NavigationBlockedError,
  NoEntryError,
  SopNavigationGuard,
  samePage,
};

export type {
  NavigationHistoryState,
  INavigationController,
  INavigationGuard,
  PostData,
  NavigationEntry,
  NavigationRequest,
  NavigationResult,
  NavigationEvent,
  NavigationEventType,
  NavigationStartedEvent,
  NavigationCommittedEvent,
  NavigationCompletedEvent,
  NavigationFailedEvent,
  NavigationStoppedEvent,
  HashChangedEvent,
  CanGoBackChangedEvent,
  CanGoForwardChangedEvent,
  CrossOriginNavigationEvent,
  CrossOriginNavigationHandler,
};