import type { INavigationController } from '../navigation/navigation-controller';
import type { NavigationEntry, NavigationEvent } from '../navigation/navigation-controller';
import { NavigationType, samePage } from '../navigation/navigation-controller';
import type { EventLoop } from './event-loop';
import {
  type JSValue, type JSObject, type JSFunction, type Environment,
  createObject, createArray, createNativeFunction, toNumber, toString, toBoolean,
  callJSFunction,
} from './values';

// ─────────────────────────────────────────────────────────────────────────────
// HISTORY API & LOCATION BINDINGS
//
// Bridges NavigationController into JS as window.history and window.location.
// Fires popstate / hashchange events on window when the controller changes the
// active history entry.
// ─────────────────────────────────────────────────────────────────────────────

// ── User activation ─────────────────────────────────────────────────────────

/** When the reader last tapped or typed on the page, until a script has used it up (HTML's transient activation). */
let activatedAt = -Infinity;

/** The reader has done something on the page, or (false) another page opens. */
export function setUserActivation(active: boolean): void {
  activatedAt = active ? Date.now() : -Infinity;
}

/** Whether a script may be answering the reader: for five seconds. */
export function hasUserActivation(): boolean {
  return Date.now() - activatedAt < 5000;
}

/** The same, but true only once for each thing the reader did. */
function useUserActivation(): boolean {
  const active = hasUserActivation();
  activatedAt = -Infinity;
  return active;
}

// ── Shared window listener map ──────────────────────────────────────────────

interface WindowListenerEntry {
  type: string;
  fn: JSFunction;
  once: boolean;
}

const windowListenerMap = new WeakMap<JSObject, WindowListenerEntry[]>();

function getWindowListeners(winObj: JSObject): WindowListenerEntry[] {
  let list = windowListenerMap.get(winObj);
  if (!list) {
    list = [];
    windowListenerMap.set(winObj, list);
  }
  return list;
}

function dispatchWindowEvent(winObj: JSObject, event: JSObject): void {
  const entries = getWindowListeners(winObj);
  const type = (event.properties.get('type')?.value ?? '') as string;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type !== type) continue;
    if ((event as any).__stopImmediate) break;
    try {
      callJSFunction(entry.fn, winObj, [event]);
    } catch { /* swallow */ }
    if (entry.once) entries.splice(i, 1);
    if ((event as any).__stopPropagation) break;
  }
}

// ── Event factories ─────────────────────────────────────────────────────────

function createPopStateEvent(state: JSValue): JSObject {
  const evt = createObject(null);
  evt.properties.set('type',    { value: 'popstate', writable: false, enumerable: true, configurable: false });
  evt.properties.set('bubbles', { value: true, writable: false, enumerable: true, configurable: false });
  evt.properties.set('cancelable', { value: false, writable: false, enumerable: true, configurable: false });
  evt.properties.set('state',   { value: state, writable: false, enumerable: true, configurable: false });
  evt.properties.set('stopPropagation', {
    value: createNativeFunction('stopPropagation', () => { (evt as any).__stopPropagation = true; return undefined; }),
    writable: true, enumerable: true, configurable: true,
  });
  evt.properties.set('stopImmediatePropagation', {
    value: createNativeFunction('stopImmediatePropagation', () => {
      (evt as any).__stopPropagation = true;
      (evt as any).__stopImmediate = true;
      return undefined;
    }),
    writable: true, enumerable: true, configurable: true,
  });
  return evt;
}

function createHashChangeEvent(oldURL: string, newURL: string): JSObject {
  const evt = createObject(null);
  evt.properties.set('type',    { value: 'hashchange', writable: false, enumerable: true, configurable: false });
  evt.properties.set('bubbles', { value: true, writable: false, enumerable: true, configurable: false });
  evt.properties.set('cancelable', { value: false, writable: false, enumerable: true, configurable: false });
  evt.properties.set('oldURL',  { value: oldURL, writable: false, enumerable: true, configurable: false });
  evt.properties.set('newURL',  { value: newURL, writable: false, enumerable: true, configurable: false });
  evt.properties.set('stopPropagation', {
    value: createNativeFunction('stopPropagation', () => { (evt as any).__stopPropagation = true; return undefined; }),
    writable: true, enumerable: true, configurable: true,
  });
  evt.properties.set('stopImmediatePropagation', {
    value: createNativeFunction('stopImmediatePropagation', () => {
      (evt as any).__stopPropagation = true;
      (evt as any).__stopImmediate = true;
      return undefined;
    }),
    writable: true, enumerable: true, configurable: true,
  });
  return evt;
}

// ── State serializer ─────────────────────────────────────────────────────────

/**
 * Recursively convert a JSValue into a plain JS value suitable for structured clone.
 * Converts JSObjects to plain objects by reading their properties Map.
 */
function jsValueToPlain(val: JSValue): unknown {
  if (val === undefined || val === null || typeof val === 'boolean' || typeof val === 'number' || typeof val === 'string') {
    return val;
  }
  if (typeof val === 'object' && 'properties' in val) {
    const obj = val as JSObject;
    if (obj.type === 'array') {
      const len = Number(obj.properties.get('length')?.value ?? 0);
      const arr: unknown[] = [];
      for (let i = 0; i < len; i++) {
        const elem = obj.properties.get(String(i))?.value;
        arr.push(jsValueToPlain(elem));
      }
      return arr;
    }
    const plain: Record<string, unknown> = {};
    for (const [k, desc] of obj.properties) {
      if (k === 'prototype' || k === '__domNode') continue;
      plain[k] = jsValueToPlain(desc.value);
    }
    return plain;
  }
  return val;
}

/**
 * Serialize an arbitrary state value into a JSON-safe JSValue.
 * Per WHATWG spec, history.state uses structured clone — for now we do JSON.
 */
function serializeState(state: unknown): JSValue {
  if (state === undefined || state === null) return null;
  if (typeof state === 'string' || typeof state === 'number' || typeof state === 'boolean') return state;
  const plain = jsValueToPlain(state as JSValue);
  try {
    return JSON.parse(JSON.stringify(plain)) as JSValue;
  } catch {
    return null;
  }
}

/** A stored entry state as the page sees it (history.state, popstate's e.state). */
function stateForPage(state: unknown): JSValue {
  return plainToPage(serializeState(state));
}

/**
 * A JSON value as page objects and arrays. JSON.parse gives host objects, which page scripts can't
 * read (they have no property map), so `history.state` and popstate's `e.state` came back as `{}`
 * and `e.state.step` was undefined.
 */
function plainToPage(v: unknown): JSValue {
  if (v === null || typeof v !== 'object') return v as JSValue;
  if (Array.isArray(v)) return createArray(v.map(plainToPage));
  const o = createObject(null);
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    o.properties.set(k, { value: plainToPage(x), writable: true, enumerable: true, configurable: true });
  }
  return o;
}

// ── HISTORY BINDING ──────────────────────────────────────────────────────────

/**
 * Create window.history — the History API binding.
 *
 * @param controller The NavigationController that owns this tab's history.
 * @param winObj     The window JSObject (used for event dispatch).
 * @param env        The page's global scope, which the engine disposes when the page is left.
 */
export function createHistoryBinding(
  controller: INavigationController,
  winObj: JSObject,
  env: Environment,
): JSObject {
  const historyObj = createObject(null);

  // back(), forward() and go() leave the page at once, while the script that called them runs on. Its next pushState()
  // or replaceState() must not change the entry of the page it went to.
  let left = false;
  env.onDispose(() => { left = true; });

  // ── history.state (getter) ────────────────────────────────────────────────

  historyObj.properties.set('state', {
    value: undefined,
    writable: false, enumerable: true, configurable: false,
    getter: createNativeFunction('get state', () => {
      const entry = controller.getCurrentEntry();
      return entry !== null ? stateForPage(entry.state) : null;
    }),
  });

  // ── history.length (getter) ──────────────────────────────────────────────

  historyObj.properties.set('length', {
    value: undefined,
    writable: false, enumerable: true, configurable: false,
    getter: createNativeFunction('get length', () => {
      return controller.historyLength;
    }),
  });

  // ── history.back() ────────────────────────────────────────────────────────

  historyObj.properties.set('back', {
    value: createNativeFunction('back', () => {
      const result = controller.back();
      if (result.success && result.entry && !result.inPage) { // in the page: see wireHistoryEvents
        dispatchWindowEvent(winObj, createPopStateEvent(stateForPage(result.entry.state)));
      }
      return undefined;
    }),
    writable: true, enumerable: true, configurable: true,
  });

  // ── history.forward() ─────────────────────────────────────────────────────

  historyObj.properties.set('forward', {
    value: createNativeFunction('forward', () => {
      const result = controller.forward();
      if (result.success && result.entry && !result.inPage) { // in the page: see wireHistoryEvents
        dispatchWindowEvent(winObj, createPopStateEvent(stateForPage(result.entry.state)));
      }
      return undefined;
    }),
    writable: true, enumerable: true, configurable: true,
  });

  // ── history.go(delta) ─────────────────────────────────────────────────────

  historyObj.properties.set('go', {
    value: createNativeFunction('go', (_this, args) => {
      const delta = args.length > 0 ? Math.trunc(toNumber(args[0])) : 0;
      const result = controller.go(delta);
      if (result.success && result.entry && !result.inPage) { // in the page: see wireHistoryEvents
        dispatchWindowEvent(winObj, createPopStateEvent(stateForPage(result.entry.state)));
      }
      return undefined;
    }),
    writable: true, enumerable: true, configurable: true,
  });

  // ── history.pushState(state, title, url) ──────────────────────────────────

  historyObj.properties.set('pushState', {
    value: createNativeFunction('pushState', (_this, args) => {
      if (left) return undefined;
      const state = serializeState(args[0]);
      const title = args.length > 1 ? toString(args[1]) : '';
      const url   = args.length > 2 ? toString(args[2]) : undefined;
      controller.pushState(state, title, url);
      return undefined;
    }),
    writable: true, enumerable: true, configurable: true,
  });

  // ── history.replaceState(state, title, url) ───────────────────────────────

  historyObj.properties.set('replaceState', {
    value: createNativeFunction('replaceState', (_this, args) => {
      if (left) return undefined;
      const state = serializeState(args[0]);
      const title = args.length > 1 ? toString(args[1]) : '';
      const url   = args.length > 2 ? toString(args[2]) : undefined;
      controller.replaceState(state, title, url);
      return undefined;
    }),
    writable: true, enumerable: true, configurable: true,
  });

  return historyObj;
}

// ── LOCATION BINDING ─────────────────────────────────────────────────────────

/**
 * Create window.location — the Location API binding.
 *
 * @param controller The NavigationController that owns this tab's history.
 * @param env        The page's global scope, which the engine disposes when the page is left.
 */
export function createLocationBinding(
  controller: INavigationController,
  env: Environment,
): JSObject {
  const locationObj = createObject(null);

  const getParsedUrl = () => {
    const entry = controller.getCurrentEntry();
    return entry?.parsedUrl ?? null;
  };

  // Another page has taken this one's place, while its scripts can still be running.
  let left = false;
  const onLeave = (): void => { left = true; controller.off('navigationCommitted', onLeave); };
  controller.on('navigationCommitted', onLeave);
  env.onDispose(onLeave);

  /** Sends the page to an address, which may be relative to its own. */
  const go = (address: string, replace = false): void => {
    if (left) return;
    const from = controller.getCurrentEntry()?.url;
    let url = address;
    try { url = new URL(address, from).href; } catch { /* the controller reports it */ }
    if (from === undefined || !url.includes('#') || !samePage(from, url)) {
      void (replace ? controller.replace(url) : controller.navigate(url));
      return;
    }
    // A #fragment of this page. It adds a history entry only in answer to the reader: a slideshow that sets
    // location.hash, or a page that corrects its own, would keep them from getting back out of the page.
    const type = !replace && useUserActivation() ? NavigationType.Push : NavigationType.Replace;
    void controller.navigateTo({ url, type, userInitiated: false, fromPage: true });
  };

  // ── href (getter + setter) ────────────────────────────────────────────────

  locationObj.properties.set('href', {
    value: undefined,
    writable: true, enumerable: true, configurable: true,
    getter: createNativeFunction('get href', () => {
      return getParsedUrl()?.href ?? '';
    }),
    setter: createNativeFunction('set href', (_this, args) => {
      go(toString(args[0]));
      return undefined;
    }),
  });

  // ── origin (getter) ──────────────────────────────────────────────────────

  locationObj.properties.set('origin', {
    value: undefined,
    writable: false, enumerable: true, configurable: false,
    getter: createNativeFunction('get origin', () => {
      return getParsedUrl()?.origin ?? '';
    }),
  });

  // ── protocol (getter) ────────────────────────────────────────────────────

  locationObj.properties.set('protocol', {
    value: undefined,
    writable: false, enumerable: true, configurable: false,
    getter: createNativeFunction('get protocol', () => {
      return getParsedUrl()?.protocol ?? '';
    }),
  });

  // ── host (getter) ────────────────────────────────────────────────────────

  locationObj.properties.set('host', {
    value: undefined,
    writable: false, enumerable: true, configurable: false,
    getter: createNativeFunction('get host', () => {
      return getParsedUrl()?.host ?? '';
    }),
  });

  // ── hostname (getter) ────────────────────────────────────────────────────

  locationObj.properties.set('hostname', {
    value: undefined,
    writable: false, enumerable: true, configurable: false,
    getter: createNativeFunction('get hostname', () => {
      return getParsedUrl()?.hostname ?? '';
    }),
  });

  // ── port (getter) ────────────────────────────────────────────────────────

  locationObj.properties.set('port', {
    value: undefined,
    writable: false, enumerable: true, configurable: false,
    getter: createNativeFunction('get port', () => {
      return getParsedUrl()?.port ?? '';
    }),
  });

  // ── pathname (getter) ────────────────────────────────────────────────────

  locationObj.properties.set('pathname', {
    value: undefined,
    writable: false, enumerable: true, configurable: false,
    getter: createNativeFunction('get pathname', () => {
      return getParsedUrl()?.pathname ?? '/';
    }),
  });

  // ── search (getter) ──────────────────────────────────────────────────────

  locationObj.properties.set('search', {
    value: undefined,
    writable: false, enumerable: true, configurable: false,
    getter: createNativeFunction('get search', () => {
      return getParsedUrl()?.search ?? '';
    }),
  });

  // ── hash (getter + setter) ────────────────────────────────────────────────

  locationObj.properties.set('hash', {
    value: undefined,
    writable: true, enumerable: true, configurable: true,
    getter: createNativeFunction('get hash', () => {
      return getParsedUrl()?.hash ?? '';
    }),
    setter: createNativeFunction('set hash', (_this, args) => {
      const url = getParsedUrl();
      if (url === null) return undefined;
      const to = new URL(url.href);
      to.hash = toString(args[0]);
      // The same one does nothing (HTML §7.2.4): pages set it over and over while they scroll.
      if (to.hash !== url.hash) go(to.hash || '#');
      return undefined;
    }),
  });

  // ── assign(url) ──────────────────────────────────────────────────────────

  locationObj.properties.set('assign', {
    value: createNativeFunction('assign', (_this, args) => {
      go(toString(args[0]));
      return undefined;
    }),
    writable: true, enumerable: true, configurable: true,
  });

  // ── replace(url) ─────────────────────────────────────────────────────────

  locationObj.properties.set('replace', {
    value: createNativeFunction('replace', (_this, args) => {
      go(toString(args[0]), true);
      return undefined;
    }),
    writable: true, enumerable: true, configurable: true,
  });

  // ── reload() ─────────────────────────────────────────────────────────────

  locationObj.properties.set('reload', {
    value: createNativeFunction('reload', () => {
      controller.reload();
      return undefined;
    }),
    writable: true, enumerable: true, configurable: true,
  });

  // ── toString() ───────────────────────────────────────────────────────────

  locationObj.properties.set('toString', {
    value: createNativeFunction('toString', () => {
      return getParsedUrl()?.href ?? '';
    }),
    writable: true, enumerable: true, configurable: true,
  });

  return locationObj;
}

// ── WINDOW EVENT WIRING ──────────────────────────────────────────────────────

/**
 * Wire NavigationController events into window-level popstate / hashchange
 * and return a fully-populated window JSObject.
 *
 * @param controller The NavigationController for this tab.
 * @param winObj     The window JSObject (created by the caller).
 * @param eventLoop  The page's, which runs the listeners of a move within the page.
 * @returns Unsubscribes. The controller outlives the page: without it every page's window stayed subscribed (and in
 *          memory, with all its scripts), and old pages still got popstate.
 */
export function wireHistoryEvents(
  controller: INavigationController,
  winObj: JSObject,
  eventLoop: EventLoop,
): () => void {
  // ── popstate: fired on back() / forward() / go() ───────────────────────────
  //
  // pushState / replaceState do NOT fire popstate per WHATWG spec.
  // back/forward/go are synchronous and already call bus.emit('navigationCommitted')
  // before returning. We subscribe to the bus and dispatch when the entry changes.

  let lastEntryId: string | null = null;

  const onCommitted = (event: NavigationEvent): void => {
    if (event.kind !== 'navigationCommitted') return;
    const entry = event.entry as NavigationEntry;
    if (lastEntryId === null) {
      lastEntryId = entry.id;
      return;
    }
    lastEntryId = entry.id;
    dispatchWindowEvent(winObj, createPopStateEvent(stateForPage(entry.state)));
  };
  controller.on('navigationCommitted', onCommitted);

  // ── popstate, then hashchange: a jump to a #fragment, or Back / Forward between two of them ──

  const fire = (type: string, event: JSObject): void => {
    dispatchWindowEvent(winObj, event);
    const handler = winObj.properties.get(`on${type}`)?.value; // window.onpopstate, window.onhashchange
    if (typeof handler === 'object' && handler !== null) callJSFunction(handler as JSFunction, winObj, [event]);
  };

  // A task of its own, as in browsers: the script that jumped finishes first. When the reader did, there is no script
  // running that could call the listeners.
  const onHash = (event: NavigationEvent): void => {
    if (event.kind !== 'hashChanged') return;
    const { fromUrl, toUrl, entry } = event;
    eventLoop.schedule(() => fire('popstate', createPopStateEvent(stateForPage(entry.state))), 0);
    if (fromUrl !== toUrl) eventLoop.schedule(() => fire('hashchange', createHashChangeEvent(fromUrl, toUrl)), 0);
  };
  controller.on('hashChanged', onHash);
  return () => {
    controller.off('navigationCommitted', onCommitted);
    controller.off('hashChanged', onHash);
  };
}

// ── WINDOW EVENT METHODS ─────────────────────────────────────────────────────

/**
 * Add addEventListener / removeEventListener / dispatchEvent on a window JSObject.
 */
export function bindWindowEvents(winObj: JSObject): void {
  winObj.properties.set('addEventListener', {
    value: createNativeFunction('addEventListener', (_this, args) => {
      const type = toString(args[0]);
      const fn = args[1] as JSFunction;
      const once = args.length > 2 ? toBoolean(args[2]) : false;
      const entries = getWindowListeners(winObj);
      const dup = entries.find(e => e.type === type && e.fn === fn && !e.once);
      if (!dup) entries.push({ type, fn, once });
      return undefined;
    }),
    writable: true, enumerable: true, configurable: true,
  });

  winObj.properties.set('removeEventListener', {
    value: createNativeFunction('removeEventListener', (_this, args) => {
      const type = toString(args[0]);
      const fn = args[1] as JSFunction;
      const entries = getWindowListeners(winObj);
      const i = entries.findIndex(e => e.type === type && e.fn === fn);
      if (i !== -1) entries.splice(i, 1);
      return undefined;
    }),
    writable: true, enumerable: true, configurable: true,
  });

  winObj.properties.set('dispatchEvent', {
    value: createNativeFunction('dispatchEvent', (_this, args) => {
      const evt = args[0] as JSObject;
      if (evt && typeof evt === 'object' && 'properties' in evt) {
        dispatchWindowEvent(winObj, evt);
      }
      return true;
    }),
    writable: true, enumerable: true, configurable: true,
  });
}
