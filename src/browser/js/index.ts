import type { DomDocument } from '../rendering/dom-tree';
import type { IDomTree, DomElement, DomNode } from '../rendering/dom-tree';
import type { INavigationController } from '../navigation/navigation-controller';
import { Lexer } from './lexer';
import { Parser } from './parser';
import { Interpreter, stringMethods, functionMethod, jsToPlain, plainToJS } from './interpreter';
import { createDocumentBinding, wrapElement, wrapNode, createEventObject, interfacePrototype, DOM_INTERFACE_NAMES, createFormData, setRootViewport, scrollPage, PAGE_OFFSET_READ, insertWrittenHtml, clearElementAnimations, takePendingCustomElement, installCustomElementReactions } from './dom-bindings';
import { getPreferredColorScheme, getPrimaryPointer } from '../rendering/color-scheme';
import { evaluateSupportsCondition } from '../rendering/css5/cascade';
import { escapeIdent } from '../rendering/css-parser';
import { parseColor, isParsableColor } from '../rendering/rasterizer';
import type { IHtmlParser, HtmlDocument } from '../rendering/html-parser';
import { createHistoryBinding, createLocationBinding, wireHistoryEvents, bindWindowEvents } from './history-bindings';
import { EventLoop, bindTimers, bindQueueMicrotask } from './event-loop';
import { createPromiseConstructor, createPromiseObj, fulfillPromise } from './promise';
import { createObject, snapshotSharedPrototypes, constructJS, constructorPrototype, classParent, createArray, createNativeFunction, Environment, toNumber, toString, toBoolean, toPrimitive, callJSFunction, type JSFunction, type NativeFunction, isJSObjectWithMeta, functionPrototypeObject, JSError, getType, OBJECT_PROTOTYPE, ARRAY_PROTOTYPE, ITERATOR_KEY, createIteratorArray, iterateJS, toPropertyKey, isSymbolKey, SYMBOL_BY_KEY } from './values';
import type { JSValue, JSObject, JSObjectWithMeta } from './values';
import { IntersectionObserver } from '../rendering/intersection-observer';
import { createProxy, proxySlots, proxyTrap, propertyKeyValue, reflectGet, reflectSet, hasProperty, deleteProperty, ownPropertyKeys, getOwnProperty, enumerableOwnKeys } from './values';
import {
  createHeadersClass, createResponseClass, createRequestClass,
  createAbortControllerClass, createAbortSignalClass, createFetchFn,
} from './fetch-api';
import { createXMLHttpRequestClass } from './xhr';
import { createWebSocketClass } from './websocket-api';
import { createRTCPeerConnectionClass, createRTCSessionDescriptionClass, createRTCIceCandidateClass } from './rtc-api';
import { createWorkerConstructor } from './worker';
import { createTypedArrayConstructors } from './typed-arrays';
import { bindStorageAPIs } from './web-storage-bindings';
import {
  bindWebAPIs, createPerformanceObject, createFullscreenAPIMethods,
  createTreeWalkerObject, createNodeIteratorObject, createSelectionObject,
  createRangeObject,
} from './web-apis';
import type { CspResourceEnforcer } from '../security/csp-resource-enforcer';
import type { CspScriptEnforcer } from '../security/csp-script-enforcer';
import type { ICorsEngine } from '../security/cors';
import { isSecureContextUrl } from '../security/secure-context';

export { Lexer } from './lexer';
export { Parser } from './parser';
export { Interpreter } from './interpreter';
export { EventLoop, bindTimers } from './event-loop';
export { createDocumentBinding, createEventObject } from './dom-bindings';
export { createHistoryBinding, createLocationBinding, wireHistoryEvents, bindWindowEvents } from './history-bindings';
export {
  type JSValue, type JSObject, type JSFunction,
  createObject, createArray, createNativeFunction,
  Environment,
} from './values';
export { BytecodeCompiler } from './bytecode-compiler';
export { BytecodeVM } from './vm';
export { type BytecodeFunction, type BytecodeProgram, OP } from './bytecode';
export { WasmCompiler, createHostImports } from './wasm-codegen';
export { JITManager, TieredExecutor } from './jit';
export { GarbageCollector, getGC, setGC } from './gc';
export { Heap, getHeap, setHeap } from './heap';
export { RootScanner, WeakRefStore } from './roots';
export { createWebSocketClass, setPlatformWebSocketFactory } from './websocket-api';
export { createRTCPeerConnectionClass, createRTCSessionDescriptionClass, createRTCIceCandidateClass } from './rtc-api';

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC API
// ─────────────────────────────────────────────────────────────────────────────

export interface RunJSOptions {
  /** The DOM document to bind to. */
  document: DomDocument;
  /** The IDomTree instance for DOM queries. */
  domTree: IDomTree;
  /** Optional event loop instance (created if not provided). */
  eventLoop?: EventLoop;
  /** Optional pre-created global environment (created if not provided). */
  globalEnv?: Environment;
  /** Optional NavigationController for history/location bindings. */
  controller?: INavigationController;
  /** Optional platform fetch override. */
  platformFetch?: (url: string | Request, init?: Record<string, unknown>) => Promise<globalThis.Response>;
  /** Optional CSP resource enforcer for fetch() connect-src checks. */
  resourceEnforcer?: CspResourceEnforcer;
  /** Optional CSP script enforcer for eval()/timer-string checks. */
  scriptEnforcer?: CspScriptEnforcer;
  /** Optional page origin for CSP enforcement (scheme://host[:port]). */
  pageOrigin?: string;
  /** Optional CORS engine — enforces Access-Control-Allow-Origin on fetch()/XHR. */
  corsEngine?: ICorsEngine;
  /** Optional HtmlParser for document.write()/document.open() support. */
  htmlParser?: IHtmlParser;
  /** Optional base directory for persistent web storage (localStorage/IndexedDB). */
  storageDir?: string;
}

export interface RunJSResult {
  /** The value returned by the last expression/statement. */
  value: unknown;
  /** Any error thrown during execution, or undefined. */
  error?: { message: string; line?: number; column?: number };
  /** The event loop instance (for further scheduling). */
  eventLoop: EventLoop;
}

/**
 * Run JavaScript source code against a DOM tree.
 *
 * This is the main entry point for the JS engine.
 * It lexes, parses, and executes the source with full DOM bindings.
 */
export function runJS(source: string, options: RunJSOptions): RunJSResult {
  const { document: doc, domTree, eventLoop = new EventLoop(), globalEnv, controller, platformFetch, resourceEnforcer, scriptEnforcer, pageOrigin, corsEngine, htmlParser, storageDir } = options;

  let interpreter: Interpreter | undefined;
  try {
    // 1. Lex (lazy — parser pulls tokens on demand for template interpolation support)
    const lexer = new Lexer(source);

    // 2. Parse
    const parser = new Parser([], lexer);
    const program = parser.parse();

    // 3. Execute
    const env = globalEnv ?? createGlobalEnv(doc, domTree, eventLoop, controller, platformFetch, resourceEnforcer, scriptEnforcer, pageOrigin, htmlParser, storageDir, corsEngine);
    interpreter = new Interpreter(env, eventLoop);
    const value = interpreter.run(program);

    return { value, eventLoop };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // A parse error carries its position in the message; a runtime one gets the statement that was running.
    const at = interpreter?.lastLoc;
    return { value: undefined, error: at ? { message, line: at.line, column: at.column } : { message }, eventLoop };
  }
}

/**
 * Create a global environment pre-configured with DOM bindings and timers.
 */
/** `Intl` over the host's Intl: NumberFormat, DateTimeFormat, Collator, PluralRules, RelativeTimeFormat, ListFormat. */
function createIntl(): JSObject {
  const intl = createObject(null);
  const method = (o: JSObject, name: string, fn: (args: JSValue[]) => JSValue): void => {
    o.properties.set(name, { value: createNativeFunction(name, (_t, a) => fn(a)), writable: true, enumerable: false, configurable: true });
  };
  const hostDate = (v: JSValue): Date | number => {
    const d = (v as { nativeDate?: Date } | null)?.nativeDate;
    return d instanceof Date ? d : (v === undefined ? new Date() : toNumber(v));
  };
  const ctor = <T>(name: string, make: (locales: unknown, options: unknown) => T, wire: (o: JSObject, h: T) => void): void => {
    const fn = createNativeFunction(name, (_t, a) => {
      const host = make(jsToPlain(a[0]), jsToPlain(a[1]));
      const o = createObject(null);
      wire(o, host);
      method(o, 'resolvedOptions', () => plainToJS((host as unknown as { resolvedOptions(): Record<string, unknown> }).resolvedOptions()));
      return o;
    });
    (fn as unknown as JSObject).properties?.set('supportedLocalesOf', {
      value: createNativeFunction('supportedLocalesOf', (_t, a) => createArray((jsToPlain(a[0]) ? [jsToPlain(a[0])].flat() : []) as JSValue[])),
      writable: true, enumerable: false, configurable: true,
    });
    intl.properties.set(name, { value: fn, writable: true, enumerable: false, configurable: true });
  };
  type L = string | string[] | undefined;
  ctor('NumberFormat', (l, o) => new Intl.NumberFormat(l as L, o as Intl.NumberFormatOptions), (o, h) => {
    method(o, 'format', (a) => h.format(toNumber(a[0])));
    method(o, 'formatToParts', (a) => createArray(h.formatToParts(toNumber(a[0])).map((p) => plainToJS({ ...p }) as unknown as JSValue)));
  });
  ctor('DateTimeFormat', (l, o) => new Intl.DateTimeFormat(l as L, o as Intl.DateTimeFormatOptions), (o, h) => {
    method(o, 'format', (a) => h.format(hostDate(a[0])));
    method(o, 'formatToParts', (a) => createArray(h.formatToParts(hostDate(a[0])).map((p) => plainToJS({ ...p }) as unknown as JSValue)));
  });
  ctor('Collator', (l, o) => new Intl.Collator(l as L, o as Intl.CollatorOptions), (o, h) => {
    method(o, 'compare', (a) => h.compare(toString(a[0]), toString(a[1])));
  });
  ctor('PluralRules', (l, o) => new Intl.PluralRules(l as L, o as Intl.PluralRulesOptions), (o, h) => {
    method(o, 'select', (a) => h.select(toNumber(a[0])));
  });
  ctor('RelativeTimeFormat', (l, o) => new Intl.RelativeTimeFormat(l as L, o as Intl.RelativeTimeFormatOptions), (o, h) => {
    method(o, 'format', (a) => h.format(toNumber(a[0]), toString(a[1]) as Intl.RelativeTimeFormatUnit));
  });
  ctor('ListFormat', (l, o) => new (Intl as unknown as { ListFormat: new (l: unknown, o: unknown) => { format(x: string[]): string; resolvedOptions(): Record<string, unknown> } }).ListFormat(l, o), (o, h) => {
    method(o, 'format', (a) => h.format((jsToPlain(a[0]) as unknown[] ?? []).map(String)));
  });
  // Segmenter (CNN calls it while loading). segment() gives the segments as an array, which iterates like the spec's
  // Segments object. ponytail: containing() is the only Segments method; add more if a page needs them.
  type Seg = { segment: string; index: number; input: string; isWordLike?: boolean };
  ctor('Segmenter', (l, o) => new (Intl as unknown as { Segmenter: new (l: unknown, o: unknown) => { segment(s: string): Iterable<Seg>; resolvedOptions(): Record<string, unknown> } }).Segmenter(l, o), (o, h) => {
    method(o, 'segment', (a) => {
      const segs = [...h.segment(toString(a[0]))];
      const arr = createArray(segs.map((x) => plainToJS({ ...x }) as unknown as JSValue));
      method(arr, 'containing', (b) => { const i = b[0] === undefined ? 0 : toNumber(b[0]); const x = segs.find((g) => i >= g.index && i < g.index + g.segment.length); return x ? plainToJS({ ...x }) as unknown as JSValue : undefined; });
      return arr;
    });
  });
  method(intl, 'getCanonicalLocales', (a) => createArray(Intl.getCanonicalLocales(jsToPlain(a[0]) as L) as JSValue[]));
  return intl;
}

/**
 * Receives every page `console.log/info/warn/error` call (the engine's DevTools Console panel).
 * One engine per app, so one module-level sink; null when nothing is listening.
 */
export type PageConsoleLevel = 'log' | 'info' | 'warn' | 'error';
let pageConsoleSink: ((level: PageConsoleLevel, args: unknown[]) => void) | null = null;
export function setPageConsoleSink(sink: ((level: PageConsoleLevel, args: unknown[]) => void) | null): void {
  pageConsoleSink = sink;
}
/**
 * The sink outlives the page, so it gets text, never the page's objects: DevTools kept the live arguments of its last
 * 2,000 entries, and with them every page that had logged an object (its whole DOM and scripts).
 */
function consoleText(args: unknown[]): unknown[] {
  return args.map((a) => {
    if (a === null || typeof a !== 'object') return a;
    try { return toString(a as JSValue); } catch { return '[object]'; }
  });
}

export function createGlobalEnv(
  doc: DomDocument,
  domTree: IDomTree,
  eventLoop: EventLoop,
  controller?: INavigationController,
  platformFetch?: (url: string | Request, init?: Record<string, unknown>) => Promise<globalThis.Response>,
  resourceEnforcer?: CspResourceEnforcer,
  scriptEnforcer?: CspScriptEnforcer,
  pageOrigin?: string,
  htmlParser?: IHtmlParser,
  storageDir?: string,
  corsEngine?: ICorsEngine,
  /** The page's viewport, for innerWidth/innerHeight/devicePixelRatio/matchMedia. */
  viewport: () => { width: number; height: number; dpr: number } = () => ({ width: 1024, height: 768, dpr: 1 }),
): Environment {
  const env = new Environment(null);

  // Console
  const consoleObj = createObject(null);
  consoleObj.properties.set('log', {
    value: createNativeFunction('log', (_this, args) => {
      pageConsoleSink?.('log', consoleText(args));
      return undefined;
    }),
    writable: true, enumerable: true, configurable: true,
  });
  consoleObj.properties.set('error', {
    value: createNativeFunction('error', (_this, args) => {
      pageConsoleSink?.('error', consoleText(args));
      return undefined;
    }),
    writable: true, enumerable: true, configurable: true,
  });
  consoleObj.properties.set('warn', {
    value: createNativeFunction('warn', (_this, args) => {
      pageConsoleSink?.('warn', consoleText(args));
      return undefined;
    }),
    writable: true, enumerable: true, configurable: true,
  });
  consoleObj.properties.set('info', {
    value: createNativeFunction('info', (_this, args) => {
      pageConsoleSink?.('info', consoleText(args));
      return undefined;
    }),
    writable: true, enumerable: true, configurable: true,
  });
  consoleObj.properties.set('clear', {
    value: createNativeFunction('clear', () => undefined),
    writable: true, enumerable: true, configurable: true,
  });
  consoleObj.properties.set('assert', {
    value: createNativeFunction('assert', (_this, args) => {
      const condition = args[0];
      if (!condition) {
        pageConsoleSink?.('error', ['Assertion failed:', ...consoleText(args.slice(1))]);
      }
      return undefined;
    }),
    writable: true, enumerable: true, configurable: true,
  });
  // The rest of the console API; calling a missing one now throws, as in browsers, so they are no-ops
  // (time/count keep their state so timeEnd/countReset don't misbehave).
  for (const name of ['debug', 'trace', 'dir', 'dirxml', 'table', 'group', 'groupCollapsed', 'groupEnd', 'time', 'timeEnd', 'timeLog', 'timeStamp', 'count', 'countReset', 'profile', 'profileEnd']) {
    consoleObj.properties.set(name, {
      value: createNativeFunction(name, (_this, args) => { if (name === 'debug' || name === 'trace' || name === 'dir' || name === 'table') pageConsoleSink?.('log', consoleText(args)); return undefined; }),
      writable: true, enumerable: true, configurable: true,
    });
  }
  env.setLocal('console', consoleObj);
  // Constructable stylesheets (`new CSSStyleSheet()`, `replaceSync`, `document.adoptedStyleSheets`): web components
  // build their styles this way, and GitHub's bundle stopped at "CSSStyleSheet is not a constructor".
  // ponytail: the rules are kept but not applied to rendering; apply adoptedStyleSheets in the cascade if pages need it.
  env.setLocal('CSSStyleSheet', createNativeFunction('CSSStyleSheet', () => {
    const sheet = createObject(null);
    let rules: string[] = [];
    const set = (k: string, v: JSValue) => sheet.properties.set(k, { value: v, writable: true, enumerable: false, configurable: true });
    const ruleList = () => createArray(rules.map((cssText) => { const r = createObject(null); r.properties.set('cssText', { value: cssText, writable: false, enumerable: true, configurable: true }); return r; }));
    const split = (text: string) => (text.match(/[^{}]+\{[^{}]*\}/g) ?? []).map((r) => r.trim());
    sheet.properties.set('cssRules', { value: undefined, writable: false, enumerable: true, configurable: true, getter: createNativeFunction('get cssRules', ruleList) });
    set('replaceSync', createNativeFunction('replaceSync', (_s, a) => { rules = split(toString(a[0] ?? '')); return undefined; }));
    set('replace', createNativeFunction('replace', (_s, a) => { rules = split(toString(a[0] ?? '')); const p = createPromiseObj(eventLoop); fulfillPromise(p, sheet); return p; }));
    set('insertRule', createNativeFunction('insertRule', (_s, a) => { const i = Math.min(Math.max(0, toNumber(a[1] ?? 0) || 0), rules.length); rules.splice(i, 0, toString(a[0] ?? '')); return i; }));
    set('deleteRule', createNativeFunction('deleteRule', (_s, a) => { rules.splice(toNumber(a[0] ?? 0) || 0, 1); return undefined; }));
    return sheet;
  }));
  // reportError(e): report an error without throwing (GitHub's bundle calls it from its catch blocks). It was missing,
  // so reporting one error threw "reportError is not a function" and stopped the bundle.
  env.setLocal('reportError', createNativeFunction('reportError', (_t, args) => {
    const err = args[0];
    const message = err && typeof err === 'object' ? toString((err as JSObject).properties.get('message')?.value ?? err) : toString(err);
    pageConsoleSink?.('error', ['Uncaught', message]);
    console.error(`[ScriptEngine] reportError: ${message}`);
    return undefined;
  }));

  // Math
  const mathObj = createObject(null);
  const mathProps: Record<string, number> = {
    PI: Math.PI, E: Math.E, LN2: Math.LN2, LN10: Math.LN10,
    LOG2E: Math.LOG2E, LOG10E: Math.LOG10E, SQRT1_2: Math.SQRT1_2,
    SQRT2: Math.SQRT2, MAX_SAFE_INTEGER: Number.MAX_SAFE_INTEGER,
    MIN_SAFE_INTEGER: Number.MIN_SAFE_INTEGER, NaN: NaN, Infinity: Infinity,
  };
  for (const [k, v] of Object.entries(mathProps)) {
    mathObj.properties.set(k, { value: v, writable: false, enumerable: true, configurable: false });
  }
  const mathFns: Record<string, (...args: number[]) => number> = {
    abs: Math.abs, ceil: Math.ceil, floor: Math.floor, round: Math.round,
    trunc: Math.trunc, sign: Math.sign, sqrt: Math.sqrt, cbrt: Math.cbrt,
    pow: Math.pow, exp: Math.exp, log: Math.log, log2: Math.log2,
    log10: Math.log10, min: Math.min, max: Math.max, random: Math.random,
    sin: Math.sin, cos: Math.cos, tan: Math.tan,
    asin: Math.asin, acos: Math.acos, atan: Math.atan, atan2: Math.atan2,
    sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
    hypot: Math.hypot, fround: Math.fround,
    imul: Math.imul, clz32: Math.clz32, expm1: Math.expm1, log1p: Math.log1p,
    asinh: Math.asinh, acosh: Math.acosh, atanh: Math.atanh,
  };
  for (const [name, fn] of Object.entries(mathFns)) {
    mathObj.properties.set(name, {
      value: createNativeFunction(name, (_this, args) => fn(...args.map(toNumber))),
      writable: true, enumerable: true, configurable: true,
    });
  }
  env.setLocal('Math', mathObj);

  // Global functions
  env.setLocal('parseInt', createNativeFunction('parseInt', (_this, args) => {
    const radix = args.length > 1 ? Math.max(2, Math.min(36, toNumber(args[1]))) : 10;
    return parseInt(toString(args[0]), radix);
  }));
  env.setLocal('parseFloat', createNativeFunction('parseFloat', (_this, args) => parseFloat(toString(args[0]))));
  env.setLocal('isNaN', createNativeFunction('isNaN', (_this, args) => isNaN(toNumber(args[0]))));
  env.setLocal('isFinite', createNativeFunction('isFinite', (_this, args) => isFinite(toNumber(args[0]))));
  env.setLocal('encodeURI', createNativeFunction('encodeURI', (_this, args) => encodeURI(toString(args[0]))));
  env.setLocal('decodeURI', createNativeFunction('decodeURI', (_this, args) => decodeURI(toString(args[0]))));
  env.setLocal('encodeURIComponent', createNativeFunction('encodeURIComponent', (_this, args) => encodeURIComponent(toString(args[0]))));
  env.setLocal('decodeURIComponent', createNativeFunction('decodeURIComponent', (_this, args) => decodeURIComponent(toString(args[0]))));

  // JSON
  const toJSValue = (val: unknown): JSValue => {
    if (val === null || val === undefined) return val as JSValue;
    if (typeof val === 'boolean' || typeof val === 'number' || typeof val === 'string') return val as JSValue;
    if (Array.isArray(val)) {
      const arr = createArray(val.map(toJSValue));
      return arr;
    }
    if (typeof val === 'object') {
      const obj = createObject(null);
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        obj.properties.set(k, { value: toJSValue(v), writable: true, enumerable: true, configurable: true });
      }
      return obj;
    }
    return undefined;
  };
  // JSON.stringify(value, replacer, space): JS values are turned into plain ones (toJSON, the replacer
  // function or key list, enumerable own keys, functions and symbols dropped) and handed to the host's
  // JSON.stringify for escaping and indentation. Functions used to crash it ("obj.properties is not
  // iterable"), `space` was ignored and Dates came out as {}.
  const isCallable = (v: JSValue): v is JSFunction => !!v && typeof v === 'object' && 'closure' in v;
  const lookup = (o: JSObject, k: string): JSValue => {
    for (let p: JSObject | null = o, d = 0; p && d < 64; p = p.prototype, d++) {
      const desc = p.properties?.get(k);
      if (desc) return desc.getter ? callJSFunction(desc.getter, o, []) : desc.value;
    }
    return undefined;
  };
  const toPlainJSON = (value: JSValue, replacer: JSValue, allow: Set<string> | null): unknown => {
    const stack = new Set<JSObject>();
    const conv = (holder: JSObject, key: string, val: JSValue): unknown => {
      if (val && typeof val === 'object' && !isCallable(val)) {
        const toJSON = lookup(val as JSObject, 'toJSON');
        if (isCallable(toJSON)) val = callJSFunction(toJSON, val, [key]);
      }
      if (isCallable(replacer)) val = callJSFunction(replacer, holder, [key, val]);
      if (val === null || typeof val !== 'object') return val;
      if (isCallable(val) || (val as JSObjectWithMeta).__type_override === 'symbol') return undefined;
      const obj = val as JSObject;
      if (stack.has(obj)) throw new TypeError('Converting circular structure to JSON');
      stack.add(obj);
      try {
        if (obj.type === 'array') {
          const len = Number(obj.properties.get('length')?.value ?? 0);
          return Array.from({ length: len }, (_, i) => conv(obj, String(i), obj.properties.get(String(i))?.value));
        }
        const out: Record<string, unknown> = {};
        for (const [k, desc] of obj.properties ?? []) {
          if (desc.enumerable === false || isSymbolKey(k) || (allow && !allow.has(k))) continue;
          out[k] = conv(obj, k, desc.getter ? callJSFunction(desc.getter, obj, []) : desc.value);
        }
        return out;
      } finally {
        stack.delete(obj);
      }
    };
    const root = createObject(null);
    root.properties.set('', { value, writable: true, enumerable: true, configurable: true });
    return conv(root, '', value);
  };
  const jsonStrify = (val: JSValue, replacer?: JSValue, space?: JSValue): string | undefined => {
    const allow = replacer && typeof replacer === 'object' && (replacer as JSObject).type === 'array'
      ? new Set(getArrayElementsOf(replacer as JSObject).map((k) => toString(k))) : null;
    const gap = typeof space === 'number' ? Math.min(10, Math.max(0, Math.trunc(space))) : typeof space === 'string' ? space.slice(0, 10) : undefined;
    return JSON.stringify(toPlainJSON(val, replacer, allow), null, gap);
  };
  const getArrayElementsOf = (a: JSObject): JSValue[] =>
    Array.from({ length: Number(a.properties.get('length')?.value ?? 0) }, (_, i) => a.properties.get(String(i))?.value);
  const jsonObj = createObject(null);
  jsonObj.properties.set('parse', {
    value: createNativeFunction('parse', (_this, args) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(toString(args[0]));
      } catch (e) {
        // A catchable SyntaxError: bad JSON returned undefined, so pages carried on with nothing.
        const ctor = env.has('SyntaxError') ? env.get('SyntaxError') : undefined;
        const message = e instanceof Error ? e.message : String(e);
        throw new JSError(ctor && typeof ctor === 'object' ? callJSFunction(ctor as JSFunction, undefined, [message]) : `SyntaxError: ${message}`);
      }
      const value = toJSValue(parsed);
      const reviver = args[1];
      if (getType(reviver) !== 'function') return value;
      // The reviver sees every key bottom-up, with its holder as `this`; undefined deletes the key.
      // It was ignored (JSON.parse(text, reviveDates) kept date strings).
      const walk = (holder: JSObject, key: string): JSValue => {
        const v = holder.properties.get(key)?.value;
        if (v && typeof v === 'object') {
          const o = v as JSObject;
          for (const [k, d] of [...o.properties]) {
            if (!d.enumerable) continue;
            const nv = walk(o, k);
            if (nv === undefined) o.properties.delete(k);
            else o.properties.set(k, { value: nv, writable: true, enumerable: true, configurable: true });
          }
        }
        return callJSFunction(reviver as JSFunction, holder, [key, v]);
      };
      const root = createObject(null);
      root.properties.set('', { value, writable: true, enumerable: true, configurable: true });
      return walk(root, '');
    }),
    writable: true, enumerable: true, configurable: true,
  });
  jsonObj.properties.set('stringify', {
    value: createNativeFunction('stringify', (_this, args) => {
      return jsonStrify(args[0], args[1], args[2]);
    }),
    writable: true, enumerable: true, configurable: true,
  });
  env.setLocal('JSON', jsonObj);

  // Constructors
  env.setLocal('String', createNativeFunction('String', (_this, args) => args.length > 0 ? toString(args[0]) : ''));
  env.setLocal('Number', createNativeFunction('Number', (_this, args) => args.length > 0 ? toNumber(args[0]) : 0));
  env.setLocal('Boolean', createNativeFunction('Boolean', (_this, args) => args.length > 0 ? toBoolean(args[0]) : false));
  env.setLocal('Array', createNativeFunction('Array', (_this, args) => createArray(args)));

  // String and Number statics (String.fromCharCode, Number.isInteger…) were missing.
  const statics = (ctor: JSValue, entries: Record<string, JSValue>) => {
    const o = ctor as unknown as JSObject;
    if (!o.properties) o.properties = new Map();
    for (const [k, v] of Object.entries(entries)) o.properties.set(k, { value: v, writable: typeof v === 'object', enumerable: false, configurable: typeof v === 'object' });
  };
  const nativeFn = (name: string, fn: NativeFunction) => createNativeFunction(name, fn);
  statics(env.get('String'), {
    fromCharCode: nativeFn('fromCharCode', (_t, a) => String.fromCharCode(...a.map(toNumber))),
    fromCodePoint: nativeFn('fromCodePoint', (_t, a) => String.fromCodePoint(...a.map(toNumber))),
    raw: nativeFn('raw', (_t, a) => {
      const raw = (a[0] as JSObject | undefined)?.properties?.get('raw')?.value as JSObject | undefined;
      const parts = raw ? [...iterateJS(raw)].map(toString) : [];
      return parts.map((p, i) => p + (i < parts.length - 1 && i + 1 < a.length ? toString(a[i + 1]) : '')).join('');
    }),
  });
  statics(env.get('Number'), {
    isInteger: nativeFn('isInteger', (_t, a) => Number.isInteger(a[0])),
    isSafeInteger: nativeFn('isSafeInteger', (_t, a) => Number.isSafeInteger(a[0])),
    isFinite: nativeFn('isFinite', (_t, a) => Number.isFinite(a[0])),
    isNaN: nativeFn('isNaN', (_t, a) => Number.isNaN(a[0])),
    parseFloat: nativeFn('parseFloat', (_t, a) => parseFloat(toString(a[0]))),
    parseInt: nativeFn('parseInt', (_t, a) => parseInt(toString(a[0]), a[1] === undefined ? undefined : toNumber(a[1]))),
    MAX_SAFE_INTEGER: Number.MAX_SAFE_INTEGER, MIN_SAFE_INTEGER: Number.MIN_SAFE_INTEGER,
    MAX_VALUE: Number.MAX_VALUE, MIN_VALUE: Number.MIN_VALUE, EPSILON: Number.EPSILON,
    POSITIVE_INFINITY: Infinity, NEGATIVE_INFINITY: -Infinity, NaN: NaN,
  });
  // BigInt(value): primitives through the host conversion (RangeError for 1.5, SyntaxError for "x", TypeError for
  // Symbol). It was missing, so Google's xjs failed with "BigInt is not a function".
  env.setLocal('BigInt', createNativeFunction('BigInt', (_t, a) => BigInt(toPrimitive(a[0], 'number') as string | number | bigint | boolean)));
  statics(env.get('BigInt'), {
    asIntN: nativeFn('asIntN', (_t, a) => BigInt.asIntN(toNumber(a[0]), a[1] as bigint)),
    asUintN: nativeFn('asUintN', (_t, a) => BigInt.asUintN(toNumber(a[0]), a[1] as bigint)),
  });
  env.setLocal('escape', nativeFn('escape', (_t, a) => escape(toString(a[0]))));
  env.setLocal('unescape', nativeFn('unescape', (_t, a) => unescape(toString(a[0]))));

  // Object constructor + static methods
  const objectCtor = createNativeFunction('Object', (_this, args) => {
    if (args.length === 0) return createObject(null);
    if (typeof args[0] === 'object' && args[0] !== null) return args[0] as JSObject;
    if (args[0] === null || args[0] === undefined) return createObject(null);
    return createObject(null);
  });
  const objectCtorObj = createObject(null);
  objectCtorObj.type = 'function';
  objectCtorObj.callable = true;
  objectCtorObj.nativeFn = objectCtor.nativeFn;
  objectCtorObj.properties.set('keys', {
    value: createNativeFunction('keys', (_this, args) => {
      const obj = args[0];
      if (typeof obj !== 'object' || obj === null) return createArray([]);
      const jsObj = obj as JSObject;
      if (proxySlots(jsObj)) return createArray(enumerableOwnKeys(jsObj));
      const keys: JSValue[] = [];
      for (const [k, desc] of jsObj.properties) {
        if (desc.enumerable && !isSymbolKey(k)) keys.push(k);
      }
      return createArray(keys);
    }),
    writable: true, enumerable: false, configurable: true,
  });
  objectCtorObj.properties.set('values', {
    value: createNativeFunction('values', (_this, args) => {
      const obj = args[0];
      if (typeof obj !== 'object' || obj === null) return createArray([]);
      const jsObj = obj as JSObject;
      const vals: JSValue[] = [];
      for (const [k, desc] of jsObj.properties) {
        if (desc.enumerable && !isSymbolKey(k)) vals.push(desc.value);
      }
      return createArray(vals);
    }),
    writable: true, enumerable: false, configurable: true,
  });
  objectCtorObj.properties.set('entries', {
    value: createNativeFunction('entries', (_this, args) => {
      const obj = args[0];
      if (typeof obj !== 'object' || obj === null) return createArray([]);
      const jsObj = obj as JSObject;
      const entries: JSValue[] = [];
      for (const [k, desc] of jsObj.properties) {
        if (desc.enumerable && !isSymbolKey(k)) entries.push(createArray([k, desc.value]));
      }
      return createArray(entries);
    }),
    writable: true, enumerable: false, configurable: true,
  });
  objectCtorObj.properties.set('assign', {
    value: createNativeFunction('assign', (_this, args) => {
      const target = args[0];
      if (typeof target !== 'object' || target === null) return target;
      const t = target as JSObject;
      for (let i = 1; i < args.length; i++) {
        const source = args[i];
        if (typeof source === 'object' && source !== null) {
          const s = source as JSObject;
          for (const [k, desc] of s.properties) {
            if (desc.enumerable) t.properties.set(k, { value: desc.value, writable: true, enumerable: true, configurable: true });
          }
        }
      }
      return t;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  objectCtorObj.properties.set('freeze', {
    value: createNativeFunction('freeze', (_this, args) => {
      const obj = args[0];
      if (typeof obj !== 'object' || obj === null) return obj;
      const jsObj = obj as JSObject;
      for (const [, desc] of jsObj.properties) {
        desc.writable = false;
        desc.configurable = false;
      }
      return jsObj;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  objectCtorObj.properties.set('seal', {
    value: createNativeFunction('seal', (_this, args) => {
      const obj = args[0];
      if (typeof obj !== 'object' || obj === null) return obj;
      const jsObj = obj as JSObject;
      for (const [, desc] of jsObj.properties) {
        desc.configurable = false;
      }
      return jsObj;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  objectCtorObj.properties.set('create', {
    value: createNativeFunction('create', (_this, args) => {
      const proto = args[0];
      const obj = createObject(typeof proto === 'object' ? (proto as JSObject) : null);
      const propsArg = args[1];
      if (typeof propsArg === 'object' && propsArg !== null) {
        const propsObj = propsArg as JSObject;
        for (const [k, desc] of propsObj.properties) {
          const propDesc = desc.value as JSObject;
          if (typeof propDesc === 'object' && propDesc !== null) {
            const val = propDesc.properties.get('value');
            obj.properties.set(k, {
              value: val ? val.value : undefined,
              writable: !!(propDesc.properties.get('writable')?.value),
              enumerable: !!(propDesc.properties.get('enumerable')?.value),
              configurable: !!(propDesc.properties.get('configurable')?.value),
            });
          }
        }
      }
      return obj;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  objectCtorObj.properties.set('defineProperty', {
    value: createNativeFunction('defineProperty', (_this, args) => {
      const obj = args[0];
      const prop = toPropertyKey(args[1]);
      const desc = args[2];
      if (typeof obj !== 'object' || obj === null) return obj;
      // A Proxy's defineProperty trap decides (a falsish answer throws); without one its target gets the property.
      const px = proxySlots(obj) && proxyTrap(obj as JSObject, 'defineProperty');
      if (px) {
        if (!px.trap) callJSFunction(objectCtorObj.properties.get('defineProperty')!.value as JSFunction, undefined, [px.target, args[1], desc]);
        else if (!toBoolean(callJSFunction(px.trap, px.handler!, [px.target, propertyKeyValue(prop), desc]))) throw new TypeError(`'defineProperty' on proxy: trap returned falsish for property '${prop}'`);
        return obj;
      }
      const jsObj = obj as JSObject;
      // Functions carry no property map until they need one (as in assignment). Webpack's
      // `require.n` defines a getter on a function, which threw and killed the whole bundle.
      if (!jsObj.properties) (jsObj as { properties: Map<string, unknown> }).properties = new Map();
      if (typeof desc === 'object' && desc !== null) {
        const d = desc as JSObject;
        const field = (k: string) => d.properties.get(k);
        // Accessor descriptors: `get`/`set` were dropped, so a defined getter read undefined.
        const isFn = (v: unknown): v is JSFunction => typeof v === 'object' && v !== null && (v as { type?: string }).type === 'closure';
        const getter = field('get')?.value;
        const setter = field('set')?.value;
        const isAccessor = field('get') !== undefined || field('set') !== undefined;
        const isData = field('value') !== undefined || field('writable') !== undefined;
        // An existing property keeps every attribute the descriptor leaves out (ECMA-262 §10.1.6.3). It was
        // rebuilt from the descriptor alone, so `defineProperty(F, 'prototype', { writable: false })` (Babel's
        // _createClass, core-js) set F.prototype to undefined: class methods vanished, and core-js's Map
        // wrapper lost Map.prototype (Yahoo's and BBC's "Incorrect invocation").
        const old = jsObj.properties.get(prop);
        const keepData = old && !isAccessor && !(old.getter || old.setter);
        const keepAccessor = old && !isData && (old.getter || old.setter);
        jsObj.properties.set(prop, {
          value: field('value') ? field('value')!.value : keepData ? old.value : undefined,
          writable: field('writable') ? !!field('writable')!.value : keepData ? old.writable : false,
          enumerable: field('enumerable') ? !!field('enumerable')!.value : old ? old.enumerable : false,
          configurable: field('configurable') ? !!field('configurable')!.value : old ? old.configurable : false,
          ...(isFn(getter) ? { getter } : keepAccessor && old.getter ? { getter: old.getter } : {}),
          ...(isFn(setter) ? { setter } : keepAccessor && old.setter ? { setter: old.setter } : {}),
        });
      }
      return jsObj;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  objectCtorObj.properties.set('getOwnPropertyDescriptor', {
    value: createNativeFunction('getOwnPropertyDescriptor', (_this, args) => {
      const obj = args[0];
      const prop = toPropertyKey(args[1]);
      if (typeof obj !== 'object' || obj === null) return undefined;
      const jsObj = obj as JSObject;
      const desc = getOwnProperty(jsObj, prop); // a Proxy answers through its getOwnPropertyDescriptor trap
      if (!desc) return undefined;
      const result = createObject(null);
      if (desc.getter || desc.setter) {
        result.properties.set('get', { value: desc.getter, writable: true, enumerable: true, configurable: true });
        result.properties.set('set', { value: desc.setter, writable: true, enumerable: true, configurable: true });
        result.properties.set('enumerable', { value: desc.enumerable, writable: true, enumerable: true, configurable: true });
        result.properties.set('configurable', { value: desc.configurable, writable: true, enumerable: true, configurable: true });
        return result;
      }
      result.properties.set('value', { value: desc.value, writable: true, enumerable: true, configurable: true });
      result.properties.set('writable', { value: desc.writable, writable: true, enumerable: true, configurable: true });
      result.properties.set('enumerable', { value: desc.enumerable, writable: true, enumerable: true, configurable: true });
      result.properties.set('configurable', { value: desc.configurable, writable: true, enumerable: true, configurable: true });
      return result;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  // Object statics libraries feature-test for; they were missing, so `Object.getPrototypeOf(x)` was
  // `undefined(x)`, i.e. silently undefined.
  {
    const method = (name: string, fn: NativeFunction) =>
      objectCtorObj.properties.set(name, { value: createNativeFunction(name, fn), writable: true, enumerable: false, configurable: true });
    const asObj = (v: JSValue): JSObject | null => (v && typeof v === 'object' ? v as JSObject : null);
    method('getPrototypeOf', (_t, a) => {
      // A Proxy's getPrototypeOf trap answers; without one, its target's prototype.
      const px = proxySlots(a[0]) && proxyTrap(a[0] as JSObject, 'getPrototypeOf');
      if (px) return px.trap ? callJSFunction(px.trap, px.handler!, [px.target]) : callJSFunction(objectCtorObj.properties.get('getPrototypeOf')!.value as JSFunction, undefined, [px.target]);
      const o = asObj(a[0]);
      if (!o || o === OBJECT_PROTOTYPE) return null;
      return classParent(o) ?? o.prototype ?? OBJECT_PROTOTYPE;
    });
    method('setPrototypeOf', (_t, a) => {
      const o = asObj(a[0]);
      if (o) o.prototype = asObj(a[1]) === OBJECT_PROTOTYPE ? null : asObj(a[1]);
      return a[0];
    });
    method('getOwnPropertyNames', (_t, a) => {
      const o = asObj(a[0]);
      return createArray(o ? ownPropertyKeys(o).filter((k) => !isSymbolKey(k)) : []);
    });
    // Symbol-keyed own properties, as their symbols (it was always []).
    method('getOwnPropertySymbols', (_t, a) => createArray([...(asObj(a[0])?.properties?.keys() ?? [])].filter(isSymbolKey).map((k) => SYMBOL_BY_KEY.get(k)).filter((v): v is JSObject => !!v)));
    method('hasOwn', (_t, a) => !!asObj(a[0])?.properties?.has(toPropertyKey(a[1])));
    method('is', (_t, a) => Object.is(a[0], a[1]));
    method('isExtensible', (_t, a) => !!asObj(a[0]) && !(a[0] as JSObject & { __frozen?: boolean }).__frozen);
    method('isFrozen', (_t, a) => !asObj(a[0]) || !!(a[0] as JSObject & { __frozen?: boolean }).__frozen);
    method('isSealed', (_t, a) => !asObj(a[0]) || !!(a[0] as JSObject & { __frozen?: boolean }).__frozen);
    method('preventExtensions', (_t, a) => a[0]);
    method('fromEntries', (_t, a) => {
      const out = createObject(null);
      const list = asObj(a[0]);
      const len = Number(list?.properties?.get('length')?.value ?? 0);
      for (let i = 0; i < len; i++) {
        const pair = asObj(list!.properties.get(String(i))?.value);
        if (!pair) continue;
        out.properties.set(toString(pair.properties.get('0')?.value), { value: pair.properties.get('1')?.value, writable: true, enumerable: true, configurable: true });
      }
      return out;
    });
    method('getOwnPropertyDescriptors', (_t, a) => {
      const out = createObject(null);
      const gopd = objectCtorObj.properties.get('getOwnPropertyDescriptor')?.value as JSFunction | undefined;
      const o = asObj(a[0]);
      if (gopd && o?.properties) for (const k of o.properties.keys()) out.properties.set(k, { value: callJSFunction(gopd, undefined, [o, k]), writable: true, enumerable: true, configurable: true });
      return out;
    });
    const defineProperty = objectCtorObj.properties.get('defineProperty')?.value as JSFunction | undefined;
    method('defineProperties', (_t, a) => {
      const props = asObj(a[1]);
      if (defineProperty && props) {
        for (const [k, d] of props.properties) if (d.enumerable) callJSFunction(defineProperty, undefined, [a[0], k, d.value]);
      }
      return a[0];
    });
  }
  objectCtorObj.properties.set('prototype', { value: OBJECT_PROTOTYPE, writable: false, enumerable: false, configurable: false });
  OBJECT_PROTOTYPE.properties.set('constructor', { value: objectCtorObj, writable: true, enumerable: false, configurable: true });
  env.setLocal('Object', objectCtorObj);

  // Reflect, built on the Object statics. Reflect.construct builds through the interpreter: custom-element shims replace
  // HTMLElement with `function(){ return Reflect.construct(HTMLElement, [], this.constructor) }` (GitHub), and Babel
  // subclasses use it. It was left out, so those failed with "Reflect.construct is not a function".
  {
    const objFn = (name: string) => objectCtorObj.properties.get(name)?.value as JSFunction;
    const reflect = createObject(null);
    const rmethod = (name: string, fn: NativeFunction) =>
      reflect.properties.set(name, { value: createNativeFunction(name, fn), writable: true, enumerable: false, configurable: true });
    const target = (v: JSValue): JSObject => {
      if (!v || typeof v !== 'object') throw new TypeError('Reflect method called on non-object');
      return v as JSObject;
    };
    // ownKeys/has/get/set/deleteProperty are what Proxy traps forward to, so a target that is itself a Proxy answers
    // through its traps. ownKeys gives symbol keys as their symbols.
    rmethod('ownKeys', (_t, a) => createArray(ownPropertyKeys(target(a[0])).map(propertyKeyValue)));
    rmethod('apply', (_t, a) => callJSFunction(a[0] as JSFunction, a[1], a[2] ? [...iterateJS(a[2])] : []));
    rmethod('construct', (_t, a) => {
      const made = constructJS(a[0], a[1] ? [...iterateJS(a[1])] : []);
      const newTarget = a.length > 2 ? a[2] : a[0];
      if (newTarget !== a[0] && made && typeof made === 'object') {
        const proto = constructorPrototype(newTarget);
        if (proto) (made as JSObject).prototype = proto;
      }
      return made;
    });
    rmethod('has', (_t, a) => hasProperty(target(a[0]), toPropertyKey(a[1])));
    rmethod('get', (_t, a) => reflectGet(target(a[0]), toPropertyKey(a[1]), a.length > 2 ? a[2] : a[0]));
    rmethod('set', (_t, a) => reflectSet(target(a[0]), toPropertyKey(a[1]), a[2], a.length > 3 ? a[3] : a[0]));
    rmethod('deleteProperty', (_t, a) => deleteProperty(target(a[0]), toPropertyKey(a[1])));
    rmethod('defineProperty', (_t, a) => { try { callJSFunction(objFn('defineProperty'), undefined, a); return true; } catch { return false; } });
    for (const name of ['getPrototypeOf', 'setPrototypeOf', 'getOwnPropertyDescriptor', 'isExtensible', 'preventExtensions']) {
      const fn = objFn(name);
      if (fn) rmethod(name, (_t, a) => { target(a[0]); const r = callJSFunction(fn, undefined, a); return name === 'setPrototypeOf' || name === 'preventExtensions' ? true : r; });
    }
    env.setLocal('Reflect', reflect);
  }

  // Proxy (ECMA-262 §28.2). `typeof Proxy` was "undefined": Piano's SDK (BBC) refused to run, and Vue 3, MobX and Immer
  // need it. ponytail: `Proxy(t, h)` without `new` is accepted; the trap invariants (§10.5) are not checked.
  {
    const proxyCtor = createNativeFunction('Proxy', (_t, a) => createProxy(a[0], a[1]));
    statics(proxyCtor, {
      revocable: nativeFn('revocable', (_t, a) => {
        const proxy = createProxy(a[0], a[1]);
        const out = createObject(null);
        out.properties.set('proxy', { value: proxy, writable: true, enumerable: true, configurable: true });
        out.properties.set('revoke', { value: nativeFn('revoke', () => { const s = proxySlots(proxy)!; s.target = s.handler = null; }), writable: true, enumerable: true, configurable: true });
        return out;
      }),
    });
    env.setLocal('Proxy', proxyCtor);
  }

  // Error constructors. Errors are now linked to Error.prototype (TypeError.prototype → Error.prototype),
  // so `e instanceof Error` holds and String(e) / e.toString() give "Name: message"; they used to be
  // bare objects.
  const hidden = (value: JSValue) => ({ value, writable: true, enumerable: false, configurable: true });
  let errorProto: JSObject | null = null;
  for (const name of ['Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'EvalError', 'URIError']) {
    const ctor: JSFunction = createNativeFunction(name, (_this, args) => {
      const msg = args.length > 0 && args[0] !== undefined ? toString(args[0]) : '';
      const err = createObject(functionPrototypeObject(ctor));
      err.properties.set('message', hidden(msg));
      err.properties.set('stack', hidden(`${name}: ${msg}`));
      const opts = args[1];
      if (opts && typeof opts === 'object') {
        const cause = (opts as JSObject).properties?.get('cause');
        if (cause) err.properties.set('cause', hidden(cause.value));
      }
      return err;
    });
    const proto = functionPrototypeObject(ctor);
    proto.properties.set('name', hidden(name));
    proto.properties.set('message', hidden(''));
    if (name === 'Error') {
      errorProto = proto;
      proto.properties.set('toString', hidden(createNativeFunction('toString', (t) => {
        const o = t as JSObject;
        const read = (k: string): JSValue => { for (let p: JSObject | null = o, d = 0; p && d < 32; p = p.prototype, d++) { const v = p.properties?.get(k); if (v) return v.value; } return undefined; };
        const n = read('name'); const m = read('message');
        const ns = n === undefined ? 'Error' : toString(n); const ms = m === undefined ? '' : toString(m);
        return ns && ms ? `${ns}: ${ms}` : ns || ms;
      })));
    } else if (errorProto) {
      proto.prototype = errorProto;
    }
    env.setLocal(name, ctor);
  }

  // Promise
  env.setLocal('Promise', createPromiseConstructor(eventLoop));

  // queueMicrotask
  bindQueueMicrotask(env, eventLoop);

  // eval()
  env.setLocal('eval', createNativeFunction('eval', (_this, args) => {
    const code = toString(args[0]);

    // CSP enforcement: check eval() against script-src policy
    if (scriptEnforcer && pageOrigin) {
      const check = scriptEnforcer.checkEval(pageOrigin, pageOrigin, code);
      if (!check.allowed) {
        throw new Error(`EvalError: ${check.reason}`);
      }
    }

    const evalLexer = new Lexer(code);
    const evalParser = new Parser([], evalLexer);
    const program = evalParser.parse();
    const interp = new Interpreter(env, eventLoop);
    return interp.run(program);
  }));

  // Symbol (basic — well-known symbols)
  const symbolId = { value: 0 };
  const symbolRegistry = new Map<number, { description: string }>();
  const symbolObjectCache = new Map<string, JSObject>();
  const symbolProto = createObject(null);
  symbolProto.properties.set('toString', {
    value: createNativeFunction('toString', (_this) => {
      return 'Symbol()';
    }),
    writable: true, enumerable: false, configurable: true,
  });
  // `sym.description` (ES2019) was undefined.
  symbolProto.properties.set('description', {
    value: undefined,
    getter: createNativeFunction('description', (t) => (t as JSObjectWithMeta | null)?.symbolDescription),
    writable: false, enumerable: false, configurable: true,
  });
  symbolProto.properties.set('valueOf', {
    value: createNativeFunction('valueOf', (_this) => _this),
    writable: true, enumerable: false, configurable: true,
  });
  const symbolCtor = createNativeFunction('Symbol', (_this, args) => {
    const desc = args.length > 0 ? toString(args[0]) : '';
    const id = symbolId.value++;
    symbolRegistry.set(id, { description: desc });
    const sym = createObject(symbolProto) as JSObjectWithMeta;
    sym.__type_override = 'symbol';
    sym.symbolId = id;
    sym.symbolDescription = desc;
    (sym as { symbolKey?: string }).symbolKey = `Symbol(${desc})#${id}`;
    SYMBOL_BY_KEY.set(`Symbol(${desc})#${id}`, sym);
    return sym;
  });
  const symbolCtorObj = createObject(null);
  symbolCtorObj.type = 'function';
  symbolCtorObj.callable = true;
  symbolCtorObj.nativeFn = symbolCtor.nativeFn;
  symbolCtorObj.properties.set('for', {
    value: createNativeFunction('for', (_this, args) => {
      const key = toString(args[0]);
      const cached = symbolObjectCache.get(key);
      if (cached) return cached;
      const id = symbolId.value++;
      symbolRegistry.set(id, { description: key });
      const sym = createObject(symbolProto) as JSObjectWithMeta;
      sym.__type_override = 'symbol';
      sym.symbolId = id;
      sym.symbolDescription = key;
      SYMBOL_BY_KEY.set(`Symbol(${key})`, sym);
      symbolObjectCache.set(key, sym);
      return sym;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  symbolCtorObj.properties.set('keyFor', {
    value: createNativeFunction('keyFor', (_this, args) => {
      const sym = args[0];
      if (typeof sym === 'object' && sym !== null && isJSObjectWithMeta(sym) && sym.__type_override === 'symbol' && sym.symbolId !== undefined) {
        const id = sym.symbolId;
        const entry = symbolRegistry.get(id);
        if (entry) return entry.description;
      }
      return undefined;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  // `Symbol.prototype` was undefined, so core-js's check `Object(Symbol()) instanceof Symbol` failed: it judged
  // Symbol broken and replaced it, and with it Map, Set, Promise… (Yahoo's and BBC's "Incorrect invocation").
  // ponytail: symbols are objects here, so `Symbol() instanceof Symbol` is true too (false for a real primitive).
  symbolCtorObj.properties.set('prototype', { value: symbolProto, writable: false, enumerable: false, configurable: false });
  symbolProto.properties.set('constructor', { value: symbolCtorObj, writable: true, enumerable: false, configurable: true });
  env.setLocal('Symbol', symbolCtorObj);

  // Symbol well-known symbols
  const wellKnownSymbols = ['iterator', 'toPrimitive', 'toStringTag', 'hasInstance', 'isConcatSpreadable', 'species', 'asyncIterator'];
  for (const name of wellKnownSymbols) {
    const id = symbolId.value++;
    symbolRegistry.set(id, { description: name });
    const sym = createObject(symbolProto) as JSObjectWithMeta;
    sym.__type_override = 'symbol';
    sym.symbolId = id;
    sym.symbolDescription = name;
    SYMBOL_BY_KEY.set(`Symbol(${name})`, sym);
    symbolCtorObj.properties.set(name, { value: sym, writable: false, enumerable: false, configurable: false });
  }

  // Date constructor
  const dateProto = createObject(null);
  const dateCtor = createNativeFunction('Date', (_this, args) => {
    const dateObj = createObject(dateProto) as JSObjectWithMeta;
    dateObj.__type_override = 'date';
    let nativeDate: Date;
    if (args.length === 0) {
      nativeDate = new Date();
    } else if (args.length === 1) {
      const arg = args[0];
      if (typeof arg === 'string') {
        nativeDate = new Date(arg);
      } else if (typeof arg === 'number') {
        nativeDate = new Date(arg);
      } else {
        nativeDate = new Date();
      }
    } else {
      nativeDate = new Date(
        toNumber(args[0]),
        toNumber(args[1]),
        args.length > 2 ? toNumber(args[2]) : 1,
        args.length > 3 ? toNumber(args[3]) : 0,
        args.length > 4 ? toNumber(args[4]) : 0,
        args.length > 5 ? toNumber(args[5]) : 0,
        args.length > 6 ? toNumber(args[6]) : 0,
      );
    }
    dateObj.nativeDate = nativeDate;
    return dateObj;
  });
  const dateCtorObj = createObject(null);
  dateCtorObj.type = 'function';
  dateCtorObj.callable = true;
  dateCtorObj.nativeFn = dateCtor.nativeFn;
  const dateMethods = ['toString', 'toISOString', 'toUTCString', 'toGMTString', 'toDateString', 'toTimeString', 'toLocaleString', 'toLocaleDateString', 'toLocaleTimeString', 'valueOf', 'getTime', 'getFullYear', 'getMonth', 'getDate', 'getDay', 'getHours', 'getMinutes', 'getSeconds', 'getMilliseconds', 'getUTCFullYear', 'getUTCMonth', 'getUTCDate', 'getUTCDay', 'getUTCHours', 'getUTCMinutes', 'getUTCSeconds', 'getUTCMilliseconds', 'getTimezoneOffset', 'setTime', 'setFullYear', 'setMonth', 'setDate', 'setHours', 'setMinutes', 'setSeconds', 'setMilliseconds', 'setUTCFullYear', 'setUTCMonth', 'setUTCDate', 'setUTCHours', 'setUTCMinutes', 'setUTCSeconds', 'setUTCMilliseconds', 'toJSON'];
  for (const method of dateMethods) {
    dateProto.properties.set(method, {
      value: createNativeFunction(method, (_this, args) => {
        if (typeof _this !== 'object' || _this === null || !isJSObjectWithMeta(_this) || !_this.nativeDate) return NaN;
        const d = _this.nativeDate;
        switch (method) {
          case 'toString': return d.toString();
          case 'toISOString': return d.toISOString();
          // toGMTString is toUTCString (ECMA-262 Annex B); Bing's cookie code calls it, and both were missing.
          case 'toUTCString': case 'toGMTString': return d.toUTCString();
          case 'toDateString': return d.toDateString();
          case 'toTimeString': return d.toTimeString();
          case 'toLocaleString': return d.toLocaleString();
          case 'toLocaleDateString': return d.toLocaleDateString();
          case 'toLocaleTimeString': return d.toLocaleTimeString();
          case 'valueOf': return d.getTime();
          case 'getTime': return d.getTime();
          case 'getFullYear': return d.getFullYear();
          case 'getMonth': return d.getMonth();
          case 'getDate': return d.getDate();
          case 'getDay': return d.getDay();
          case 'getHours': return d.getHours();
          case 'getMinutes': return d.getMinutes();
          case 'getSeconds': return d.getSeconds();
          case 'getMilliseconds': return d.getMilliseconds();
          case 'getUTCFullYear': return d.getUTCFullYear();
          case 'getUTCMonth': return d.getUTCMonth();
          case 'getUTCDate': return d.getUTCDate();
          case 'getUTCDay': return d.getUTCDay();
          case 'getUTCHours': return d.getUTCHours();
          case 'getUTCMinutes': return d.getUTCMinutes();
          case 'getUTCSeconds': return d.getUTCSeconds();
          case 'getUTCMilliseconds': return d.getUTCMilliseconds();
          case 'getTimezoneOffset': return d.getTimezoneOffset();
          case 'setTime': d.setTime(toNumber(args[0])); return d.getTime();
          case 'setFullYear': d.setFullYear(toNumber(args[0])); return d.getTime();
          case 'setMonth': d.setMonth(toNumber(args[0])); return d.getTime();
          case 'setDate': d.setDate(toNumber(args[0])); return d.getTime();
          case 'setHours': d.setHours(toNumber(args[0])); return d.getTime();
          case 'setMinutes': d.setMinutes(toNumber(args[0])); return d.getTime();
          case 'setSeconds': d.setSeconds(toNumber(args[0])); return d.getTime();
          case 'setMilliseconds': d.setMilliseconds(toNumber(args[0])); return d.getTime();
          case 'setUTCFullYear': d.setUTCFullYear(toNumber(args[0])); return d.getTime();
          case 'setUTCMonth': d.setUTCMonth(toNumber(args[0])); return d.getTime();
          case 'setUTCDate': d.setUTCDate(toNumber(args[0])); return d.getTime();
          case 'setUTCHours': d.setUTCHours(toNumber(args[0])); return d.getTime();
          case 'setUTCMinutes': d.setUTCMinutes(toNumber(args[0])); return d.getTime();
          case 'setUTCSeconds': d.setUTCSeconds(toNumber(args[0])); return d.getTime();
          case 'setUTCMilliseconds': d.setUTCMilliseconds(toNumber(args[0])); return d.getTime();
          case 'toJSON': return d.toISOString();
          default: return undefined;
        }
      }),
      writable: true, enumerable: false, configurable: true,
    });
  }
  dateCtorObj.properties.set('prototype', { value: dateProto, writable: false, enumerable: false, configurable: false });
  dateCtorObj.properties.set('now', {
    value: createNativeFunction('now', () => Date.now()),
    writable: true, enumerable: false, configurable: true,
  });
  dateCtorObj.properties.set('parse', {
    value: createNativeFunction('parse', (_this, args) => new Date(toString(args[0])).getTime()),
    writable: true, enumerable: false, configurable: true,
  });
  dateCtorObj.properties.set('UTC', {
    value: createNativeFunction('UTC', (_this, args) => Date.UTC(toNumber(args[0]), toNumber(args[1]), toNumber(args[2] ?? 1), toNumber(args[3] ?? 0), toNumber(args[4] ?? 0), toNumber(args[5] ?? 0), toNumber(args[6] ?? 0))),
    writable: true, enumerable: false, configurable: true,
  });
  env.setLocal('Date', dateCtorObj);

  // RegExp constructor
  const regExpProto = createObject(null);
  const regExpCtor = createNativeFunction('RegExp', (_this, args) => {
    // undefined flags mean none (or the source regexp's), and a regexp pattern contributes its source (§22.2.4.1).
    const src = (args[0] as JSObjectWithMeta | null)?.nativeRegExp;
    const pattern = src ? src.source : args[0] === undefined ? '(?:)' : toString(args[0]);
    const flags = args[1] !== undefined ? toString(args[1]) : src ? src.flags : '';
    const re = new RegExp(pattern, flags);
    const reObj = createObject(regExpProto) as JSObjectWithMeta;
    reObj.__type_override = 'regexp';
    reObj.nativeRegExp = re;
    return reObj;
  });
  const regExpCtorObj = createObject(null);
  regExpCtorObj.type = 'function';
  regExpCtorObj.callable = true;
  regExpCtorObj.nativeFn = regExpCtor.nativeFn;
  for (const method of ['exec', 'test', 'toString']) {
    regExpProto.properties.set(method, {
      value: createNativeFunction(method, (_this, args) => {
        if (typeof _this !== 'object' || _this === null || !isJSObjectWithMeta(_this) || !_this.nativeRegExp) return null;
        const re = _this.nativeRegExp;
        const str = toString(args[0] ?? '');
        if (method === 'exec') {
          const m = re.exec(str);
          if (!m) return null;
          const result = createArray(m.map(v => v !== undefined ? v : null));
          result.properties.set('index', { value: m.index, writable: true, enumerable: true, configurable: true });
          result.properties.set('input', { value: str, writable: true, enumerable: true, configurable: true });
          result.properties.set('groups', { value: m.groups ? (() => { const g = createObject(null); for (const [k, v] of Object.entries(m.groups)) g.properties.set(k, { value: v, writable: true, enumerable: true, configurable: true }); return g; })() : undefined, writable: true, enumerable: true, configurable: true });
          return result;
        }
        if (method === 'test') return re.test(str);
        return re.toString();
      }),
      writable: true, enumerable: false, configurable: true,
    });
  }
  // source/flags/global/sticky… read the native RegExp. They were fixed values ('' and missing), so
  // code branching on `re.flags.includes('g')` or `re.sticky` took the wrong path.
  for (const prop of ['source', 'flags', 'global', 'ignoreCase', 'multiline', 'sticky', 'unicode', 'dotAll', 'hasIndices'] as const) {
    regExpProto.properties.set(prop, {
      value: undefined,
      getter: createNativeFunction(prop, (t) => {
        const re = isJSObjectWithMeta(t) ? t.nativeRegExp : undefined;
        return re ? (re as unknown as Record<string, JSValue>)[prop] : undefined;
      }),
      writable: false, enumerable: false, configurable: true,
    });
  }
  regExpCtorObj.properties.set('prototype', { value: regExpProto, writable: false, enumerable: false, configurable: false });
  env.setLocal('RegExp', regExpCtorObj);
  env.regExpIntrinsic = regExpCtorObj;

  // Intl (it did not exist: `new Intl.NumberFormat(...)` threw, and pages that format prices,
  // dates or plurals stopped there). Each constructor wraps the platform's own formatter.
  env.setLocal('Intl', createIntl());

  // Map constructor
  const mapProto = createObject(null);

  // Helper: resolve key for Map — objects use identity, primitives use string
  function mapResolveKey(args: JSValue[]): { isObj: boolean; objKey?: JSObject; primKey?: string } {
    const k = args[0];
    if (typeof k === 'object' && k !== null) return { isObj: true, objKey: k as JSObject };
    return { isObj: false, primKey: toString(k) };
  }
  function mapGetStore(m: JSObject) {
    const mm = m as JSObjectWithMeta;
    if (!mm.__mapObj) mm.__mapObj = new Map<JSObject, JSValue>();
    if (!mm.__mapPrim) mm.__mapPrim = new Map<string, JSValue>();
    return { obj: mm.__mapObj!, prim: mm.__mapPrim! };
  }

  mapProto.properties.set('get', {
    value: createNativeFunction('get', (_this, args) => {
      if (typeof _this !== 'object' || _this === null || !isJSObjectWithMeta(_this) || (!_this.__mapObj && !_this.__mapPrim)) return undefined;
      const s = mapGetStore(_this as JSObject);
      const k = mapResolveKey(args);
      return k.isObj ? s.obj.get(k.objKey!) : s.prim.get(k.primKey!);
    }),
    writable: true, enumerable: false, configurable: true,
  });
  mapProto.properties.set('set', {
    value: createNativeFunction('set', (_this, args) => {
      if (typeof _this !== 'object' || _this === null) return _this;
      const s = mapGetStore(_this as JSObject);
      const k = mapResolveKey(args);
      if (k.isObj) s.obj.set(k.objKey!, args[1]); else s.prim.set(k.primKey!, args[1]);
      return _this;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  mapProto.properties.set('has', {
    value: createNativeFunction('has', (_this, args) => {
      if (typeof _this !== 'object' || _this === null || !isJSObjectWithMeta(_this) || (!_this.__mapObj && !_this.__mapPrim)) return false;
      const s = mapGetStore(_this as JSObject);
      const k = mapResolveKey(args);
      return k.isObj ? s.obj.has(k.objKey!) : s.prim.has(k.primKey!);
    }),
    writable: true, enumerable: false, configurable: true,
  });
  mapProto.properties.set('delete', {
    value: createNativeFunction('delete', (_this, args) => {
      if (typeof _this !== 'object' || _this === null || !isJSObjectWithMeta(_this) || (!_this.__mapObj && !_this.__mapPrim)) return false;
      const s = mapGetStore(_this as JSObject);
      const k = mapResolveKey(args);
      return k.isObj ? s.obj.delete(k.objKey!) : s.prim.delete(k.primKey!);
    }),
    writable: true, enumerable: false, configurable: true,
  });
  mapProto.properties.set('clear', {
    value: createNativeFunction('clear', (_this) => {
      if (typeof _this === 'object' && _this !== null) {
        const s = mapGetStore(_this as JSObject);
        s.obj.clear(); s.prim.clear();
      }
      return undefined;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  mapProto.properties.set('size', {
    value: undefined as unknown as JSValue,
    getter: createNativeFunction('get size', (_this) => {
      if (typeof _this !== 'object' || _this === null) return 0;
      const s = mapGetStore(_this as JSObject);
      return s.obj.size + s.prim.size;
    }),
    writable: false, enumerable: false, configurable: true,
  });
  mapProto.properties.set('keys', {
    value: createNativeFunction('keys', (_this) => {
      if (typeof _this !== 'object' || _this === null) return createArray([]);
      const s = mapGetStore(_this as JSObject);
      const keys: JSValue[] = [];
      for (const k of s.obj.keys()) keys.push(k);
      for (const k of s.prim.keys()) keys.push(k);
      return createArray(keys);
    }),
    writable: true, enumerable: false, configurable: true,
  });
  mapProto.properties.set('values', {
    value: createNativeFunction('values', (_this) => {
      if (typeof _this !== 'object' || _this === null) return createArray([]);
      const s = mapGetStore(_this as JSObject);
      const vals: JSValue[] = [];
      for (const v of s.obj.values()) vals.push(v);
      for (const v of s.prim.values()) vals.push(v);
      return createArray(vals);
    }),
    writable: true, enumerable: false, configurable: true,
  });
  mapProto.properties.set('entries', {
    value: createNativeFunction('entries', (_this) => {
      if (typeof _this !== 'object' || _this === null) return createArray([]);
      const s = mapGetStore(_this as JSObject);
      const entries: JSValue[] = [];
      for (const [k, v] of s.obj) entries.push(createArray([k, v]));
      for (const [k, v] of s.prim) entries.push(createArray([k, v]));
      return createArray(entries);
    }),
    writable: true, enumerable: false, configurable: true,
  });
  mapProto.properties.set('forEach', {
    value: createNativeFunction('forEach', (_this, args) => {
      const fn = args[0];
      if (typeof _this !== 'object' || _this === null) return undefined;
      if (typeof fn !== 'object' || fn === null || (fn as JSFunction).type !== 'closure') return undefined;
      const s = mapGetStore(_this as JSObject);
      for (const [k, v] of s.obj) callJSFunction(fn as JSFunction, _this, [v, k, _this]);
      for (const [k, v] of s.prim) callJSFunction(fn as JSFunction, _this, [v, k, _this]);
      return undefined;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  mapProto.properties.set('toString', {
    value: createNativeFunction('toString', (_this) => '[object Map]'),
    writable: true, enumerable: false, configurable: true,
  });
  const mapCtor = createNativeFunction('Map', (_this, args) => {
    const mapObj = createObject(mapProto) as JSObjectWithMeta;
    mapObj.__type_override = 'map';
    mapObj.__mapObj = new Map<JSObject, JSValue>();
    mapObj.__mapPrim = new Map<string, JSValue>();
    const iterable = args[0];
    // Any iterable of [key, value] entries (another Map, entries(), a generator): only arrays counted.
    if (iterable !== undefined && iterable !== null) {
      for (const entry of iterateJS(iterable)) {
        if (typeof entry === 'object' && entry !== null && isJSObjectWithMeta(entry)) {
          const key = entry.properties.get('0')?.value;
          const val = entry.properties.get('1')?.value;
          const k = mapResolveKey([key]);
          const s = mapGetStore(mapObj);
          if (k.isObj) s.obj.set(k.objKey!, val); else s.prim.set(k.primKey!, val);
        }
      }
    }
    return mapObj;
  });
  const mapCtorObj = createObject(null);
  mapCtorObj.type = 'function';
  mapCtorObj.callable = true;
  mapCtorObj.nativeFn = mapCtor.nativeFn;
  mapCtorObj.properties.set('prototype', { value: mapProto, writable: false, enumerable: false, configurable: false });
  env.setLocal('Map', mapCtorObj);

  // Set constructor
  // Map iterators: keys()/values()/entries() return arrays that are also iterators, and
  // map[Symbol.iterator] is entries (for-of, spread and Array.from over a Map gave nothing).
  const iterableMethods = (proto: JSObject, iteratorName: string) => {
    for (const name of ['keys', 'values', 'entries']) {
      const fn = proto.properties.get(name)?.value as JSFunction | undefined;
      if (!fn?.nativeFn) continue;
      const orig = fn.nativeFn;
      fn.nativeFn = (t, a) => {
        const r = orig(t, a);
        return r && typeof r === 'object' && (r as JSObject).type === 'array' ? createIteratorArray([...iterateJS(r)]) : r;
      };
    }
    proto.properties.set(ITERATOR_KEY, { value: proto.properties.get(iteratorName)!.value, writable: true, enumerable: false, configurable: true });
  };
  iterableMethods(mapProto, 'entries');

  const setProto = createObject(null);
  function setGetStore(s: JSObject) {
    const ss = s as JSObjectWithMeta;
    if (!ss.__setObj) ss.__setObj = new Set<JSObject>();
    if (!ss.__setPrim) ss.__setPrim = new Set<string>();
    return { obj: ss.__setObj!, prim: ss.__setPrim! };
  }
  function setResolveKey(args: JSValue[]): { isObj: boolean; objKey?: JSObject; primKey?: string } {
    const k = args[0];
    if (typeof k === 'object' && k !== null) return { isObj: true, objKey: k as JSObject };
    return { isObj: false, primKey: toString(k) };
  }

  setProto.properties.set('add', {
    value: createNativeFunction('add', (_this, args) => {
      if (typeof _this !== 'object' || _this === null) return _this;
      const s = setGetStore(_this as JSObject);
      const k = setResolveKey(args);
      if (k.isObj) s.obj.add(k.objKey!); else s.prim.add(k.primKey!);
      return _this;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  setProto.properties.set('has', {
    value: createNativeFunction('has', (_this, args) => {
      if (typeof _this !== 'object' || _this === null) return false;
      const s = setGetStore(_this as JSObject);
      const k = setResolveKey(args);
      return k.isObj ? s.obj.has(k.objKey!) : s.prim.has(k.primKey!);
    }),
    writable: true, enumerable: false, configurable: true,
  });
  setProto.properties.set('delete', {
    value: createNativeFunction('delete', (_this, args) => {
      if (typeof _this !== 'object' || _this === null) return false;
      const s = setGetStore(_this as JSObject);
      const k = setResolveKey(args);
      return k.isObj ? s.obj.delete(k.objKey!) : s.prim.delete(k.primKey!);
    }),
    writable: true, enumerable: false, configurable: true,
  });
  setProto.properties.set('clear', {
    value: createNativeFunction('clear', (_this) => {
      if (typeof _this === 'object' && _this !== null) {
        const s = setGetStore(_this as JSObject);
        s.obj.clear(); s.prim.clear();
      }
      return undefined;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  setProto.properties.set('size', {
    value: undefined as unknown as JSValue,
    getter: createNativeFunction('get size', (_this) => {
      if (typeof _this !== 'object' || _this === null) return 0;
      const s = setGetStore(_this as JSObject);
      return s.obj.size + s.prim.size;
    }),
    writable: false, enumerable: false, configurable: true,
  });
  setProto.properties.set('values', {
    value: createNativeFunction('values', (_this) => {
      if (typeof _this !== 'object' || _this === null) return createArray([]);
      const s = setGetStore(_this as JSObject);
      const vals: JSValue[] = [];
      for (const v of s.obj) vals.push(v);
      for (const v of s.prim) {
        if (v === 'undefined') vals.push(undefined);
        else if (v === 'null') vals.push(null);
        else if (v === 'NaN') vals.push(NaN);
        else if (v === 'true') vals.push(true);
        else if (v === 'false') vals.push(false);
        else if (/^-?\d+(\.\d+)?$/.test(v)) vals.push(Number(v));
        else vals.push(v);
      }
      return createArray(vals);
    }),
    writable: true, enumerable: false, configurable: true,
  });
  setProto.properties.set('keys', {
    value: createNativeFunction('keys', (_this) => {
      const setValuesFn = setProto.properties.get('values')?.value;
      if (setValuesFn && typeof setValuesFn === 'object' && 'nativeFn' in setValuesFn) {
        return (setValuesFn as JSFunction).nativeFn!(_this, []);
      }
      return createArray([]);
    }),
    writable: true, enumerable: false, configurable: true,
  });
  setProto.properties.set('entries', {
    value: createNativeFunction('entries', (_this) => {
      if (typeof _this !== 'object' || _this === null) return createArray([]);
      const s = setGetStore(_this as JSObject);
      const entries: JSValue[] = [];
      for (const v of s.obj) entries.push(createArray([v, v]));
      for (const v of s.prim) {
        let parsed: JSValue = v;
        if (v === 'undefined') parsed = undefined;
        else if (v === 'null') parsed = null;
        else if (v === 'NaN') parsed = NaN;
        else if (v === 'true') parsed = true;
        else if (v === 'false') parsed = false;
        else if (/^-?\d+(\.\d+)?$/.test(v)) parsed = Number(v);
        entries.push(createArray([parsed, parsed]));
      }
      return createArray(entries);
    }),
    writable: true, enumerable: false, configurable: true,
  });
  setProto.properties.set('forEach', {
    value: createNativeFunction('forEach', (_this, args) => {
      const fn = args[0];
      if (typeof _this !== 'object' || _this === null) return undefined;
      if (typeof fn !== 'object' || fn === null || (fn as JSFunction).type !== 'closure') return undefined;
      const s = setGetStore(_this as JSObject);
      for (const v of s.obj) callJSFunction(fn as JSFunction, _this, [v, v, _this]);
      for (const v of s.prim) {
        let parsed: JSValue = v;
        if (v === 'undefined') parsed = undefined;
        else if (v === 'null') parsed = null;
        else if (v === 'NaN') parsed = NaN;
        else if (v === 'true') parsed = true;
        else if (v === 'false') parsed = false;
        else if (/^-?\d+(\.\d+)?$/.test(v)) parsed = Number(v);
        callJSFunction(fn as JSFunction, _this, [parsed, parsed, _this]);
      }
      return undefined;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  setProto.properties.set('toString', {
    value: createNativeFunction('toString', (_this) => '[object Set]'),
    writable: true, enumerable: false, configurable: true,
  });

  // Modern Set methods (ES2025)
  function setToArray(_this: JSObject): JSValue[] {
    const s = setGetStore(_this);
    const arr: JSValue[] = [];
    for (const v of s.obj) arr.push(v);
    for (const v of s.prim) {
      if (v === 'undefined') arr.push(undefined);
      else if (v === 'null') arr.push(null);
      else if (v === 'NaN') arr.push(NaN);
      else if (v === 'true') arr.push(true);
      else if (v === 'false') arr.push(false);
      else if (/^-?\d+(\.\d+)?$/.test(v)) arr.push(Number(v));
      else arr.push(v);
    }
    return arr;
  }
  function setFromArgs(_this: JSObject, args: JSValue[]): void {
    const iterable = args[0];
    const s = setGetStore(_this);
    // Any iterable: a string, another Set, a Map's keys(), a generator. Only arrays used to count,
    // so `new Set("hello")` and `new Set(otherSet)` were empty.
    if (iterable === undefined || iterable === null) return;
    for (const val of iterateJS(iterable)) {
      const k = setResolveKey([val]);
      if (k.isObj) s.obj.add(k.objKey!); else s.prim.add(k.primKey!);
    }
  }
  function setCreateFromValues(proto: JSObject, vals: JSValue[]): JSObject {
    const obj = createObject(proto) as JSObjectWithMeta;
    obj.__type_override = 'set';
    obj.__setObj = new Set<JSObject>();
    obj.__setPrim = new Set<string>();
    for (const v of vals) {
      const k = setResolveKey([v]);
      const s = setGetStore(obj);
      if (k.isObj) s.obj.add(k.objKey!); else s.prim.add(k.primKey!);
    }
    return obj;
  }

  for (const method of ['intersection', 'union', 'difference', 'symmetricDifference']) {
    setProto.properties.set(method, {
      value: createNativeFunction(method, (_this, args) => {
        if (typeof _this !== 'object' || _this === null) return createObject(setProto);
        const otherRaw = args[0];
        const otherArr: JSValue[] = [];
        if (typeof otherRaw === 'object' && otherRaw !== null && (otherRaw as JSObject).type === 'array') {
          const len = Number((otherRaw as JSObject).properties.get('length')?.value ?? 0);
          for (let i = 0; i < len; i++) otherArr.push((otherRaw as JSObject).properties.get(String(i))?.value);
        } else if (typeof otherRaw === 'object' && otherRaw !== null && (otherRaw as JSObjectWithMeta).__setObj) {
          otherArr.push(...setToArray(otherRaw as JSObject));
        }
        const thisArr = setToArray(_this as JSObject);
        let result: JSValue[];
        if (method === 'intersection') {
          result = thisArr.filter(v => {
            const k = setResolveKey([v]);
            const s = typeof otherRaw === 'object' && otherRaw !== null && (otherRaw as JSObjectWithMeta).__setObj ? setGetStore(otherRaw as JSObject) : null;
            if (s) return k.isObj ? s.obj.has(k.objKey!) : s.prim.has(k.primKey!);
            return otherArr.some(o => toString(o) === toString(v));
          });
        } else if (method === 'difference') {
          result = thisArr.filter(v => {
            const k = setResolveKey([v]);
            const s = typeof otherRaw === 'object' && otherRaw !== null && (otherRaw as JSObjectWithMeta).__setObj ? setGetStore(otherRaw as JSObject) : null;
            if (s) return !(k.isObj ? s.obj.has(k.objKey!) : s.prim.has(k.primKey!));
            return !otherArr.some(o => toString(o) === toString(v));
          });
        } else if (method === 'union') {
          result = [...thisArr, ...otherArr];
        } else {
          const inBoth = thisArr.filter(v => otherArr.some(o => toString(o) === toString(v)));
          result = [...thisArr.filter(v => !inBoth.includes(v)), ...otherArr.filter(v => !inBoth.includes(v))];
        }
        return setCreateFromValues(setProto, result);
      }),
      writable: true, enumerable: false, configurable: true,
    });
  }
  for (const method of ['isSubsetOf', 'isSupersetOf', 'isDisjointFrom']) {
    setProto.properties.set(method, {
      value: createNativeFunction(method, (_this, args) => {
        if (typeof _this !== 'object' || _this === null) return false;
        const otherRaw = args[0];
        const thisArr = setToArray(_this as JSObject);
        if (method === 'isSubsetOf') {
          return thisArr.every(v => {
            if (typeof otherRaw === 'object' && otherRaw !== null && (otherRaw as JSObjectWithMeta).__setObj) {
              const k = setResolveKey([v]);
              const s = setGetStore(otherRaw as JSObject);
              return k.isObj ? s.obj.has(k.objKey!) : s.prim.has(k.primKey!);
            }
            return false;
          });
        } else if (method === 'isSupersetOf') {
          if (typeof otherRaw === 'object' && otherRaw !== null && (otherRaw as JSObjectWithMeta).__setObj) {
            const otherArr = setToArray(otherRaw as JSObject);
            return otherArr.every(v => {
              const k = setResolveKey([v]);
              const s = setGetStore(_this as JSObject);
              return k.isObj ? s.obj.has(k.objKey!) : s.prim.has(k.primKey!);
            });
          }
          return false;
        } else {
          if (typeof otherRaw === 'object' && otherRaw !== null && (otherRaw as JSObjectWithMeta).__setObj) {
            const otherArr = setToArray(otherRaw as JSObject);
            for (const v of otherArr) {
              const k = setResolveKey([v]);
              const s = setGetStore(_this as JSObject);
              if (k.isObj ? s.obj.has(k.objKey!) : s.prim.has(k.primKey!)) return false;
            }
            return true;
          }
          return true;
        }
      }),
      writable: true, enumerable: false, configurable: true,
    });
  }

  const setCtor = createNativeFunction('Set', (_this, args) => {
    const setObj = createObject(setProto) as JSObjectWithMeta;
    setObj.__type_override = 'set';
    setObj.__setObj = new Set<JSObject>();
    setObj.__setPrim = new Set<string>();
    setFromArgs(setObj, args);
    return setObj;
  });
  const setCtorObj = createObject(null);
  setCtorObj.type = 'function';
  setCtorObj.callable = true;
  setCtorObj.nativeFn = setCtor.nativeFn;
  setCtorObj.properties.set('prototype', { value: setProto, writable: false, enumerable: false, configurable: false });
  iterableMethods(setProto, 'values');
  env.setLocal('Set', setCtorObj);

  // WeakMap constructor
  const weakMapProto = createObject(null);
  weakMapProto.properties.set('get', {
    value: createNativeFunction('get', (_this, args) => {
      if (typeof _this !== 'object' || _this === null || !(_this as JSObjectWithMeta).__weakMapEntries) return undefined;
      const entries = (_this as JSObjectWithMeta).__weakMapEntries as Map<JSObject, JSValue>;
      const k = args[0];
      if (typeof k === 'object' && k !== null) return entries.get(k as JSObject);
      return undefined;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  weakMapProto.properties.set('set', {
    value: createNativeFunction('set', (_this, args) => {
      if (typeof _this !== 'object' || _this === null) return _this;
      if (!(_this as JSObjectWithMeta).__weakMapEntries) (_this as JSObjectWithMeta).__weakMapEntries = new Map<JSObject, JSValue>();
      const k = args[0];
      if (typeof k === 'object' && k !== null) (_this as JSObjectWithMeta).__weakMapEntries!.set(k as JSObject, args[1]);
      return _this;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  weakMapProto.properties.set('has', {
    value: createNativeFunction('has', (_this, args) => {
      if (typeof _this !== 'object' || _this === null || !(_this as JSObjectWithMeta).__weakMapEntries) return false;
      const k = args[0];
      if (typeof k === 'object' && k !== null) return (_this as JSObjectWithMeta).__weakMapEntries!.has(k as JSObject);
      return false;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  weakMapProto.properties.set('delete', {
    value: createNativeFunction('delete', (_this, args) => {
      if (typeof _this !== 'object' || _this === null || !(_this as JSObjectWithMeta).__weakMapEntries) return false;
      const k = args[0];
      if (typeof k === 'object' && k !== null) return (_this as JSObjectWithMeta).__weakMapEntries!.delete(k as JSObject);
      return false;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  const weakMapCtor = createNativeFunction('WeakMap', (_this, args) => {
    const wmObj = createObject(weakMapProto) as JSObjectWithMeta;
    wmObj.__type_override = 'weakmap';
    wmObj.__weakMapEntries = new Map<JSObject, JSValue>();
    const iterable = args[0];
    if (typeof iterable === 'object' && iterable !== null && isJSObjectWithMeta(iterable) && iterable.type === 'array') {
      const len = Number(iterable.properties.get('length')?.value ?? 0);
      for (let i = 0; i < len; i++) {
        const entry = iterable.properties.get(String(i))?.value;
        if (typeof entry === 'object' && entry !== null && isJSObjectWithMeta(entry) && entry.type === 'array') {
          const key = entry.properties.get('0')?.value;
          const val = entry.properties.get('1')?.value;
          if (typeof key === 'object' && key !== null) wmObj.__weakMapEntries!.set(key as JSObject, val);
        }
      }
    }
    return wmObj;
  });
  const weakMapCtorObj = createObject(null);
  weakMapCtorObj.type = 'function';
  weakMapCtorObj.callable = true;
  weakMapCtorObj.nativeFn = weakMapCtor.nativeFn;
  weakMapCtorObj.properties.set('prototype', { value: weakMapProto, writable: false, enumerable: false, configurable: false });
  env.setLocal('WeakMap', weakMapCtorObj);

  // WeakSet constructor
  const weakSetProto = createObject(null);
  weakSetProto.properties.set('add', {
    value: createNativeFunction('add', (_this, args) => {
      if (typeof _this !== 'object' || _this === null) return _this;
      if (!(_this as JSObjectWithMeta).__weakSetEntries) (_this as JSObjectWithMeta).__weakSetEntries = new Set<JSObject>();
      const k = args[0];
      if (typeof k === 'object' && k !== null) (_this as JSObjectWithMeta).__weakSetEntries!.add(k as JSObject);
      return _this;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  weakSetProto.properties.set('has', {
    value: createNativeFunction('has', (_this, args) => {
      if (typeof _this !== 'object' || _this === null || !(_this as JSObjectWithMeta).__weakSetEntries) return false;
      const k = args[0];
      if (typeof k === 'object' && k !== null) return (_this as JSObjectWithMeta).__weakSetEntries!.has(k as JSObject);
      return false;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  weakSetProto.properties.set('delete', {
    value: createNativeFunction('delete', (_this, args) => {
      if (typeof _this !== 'object' || _this === null || !(_this as JSObjectWithMeta).__weakSetEntries) return false;
      const k = args[0];
      if (typeof k === 'object' && k !== null) return (_this as JSObjectWithMeta).__weakSetEntries!.delete(k as JSObject);
      return false;
    }),
    writable: true, enumerable: false, configurable: true,
  });
  const weakSetCtor = createNativeFunction('WeakSet', (_this) => {
    const wsObj = createObject(weakSetProto) as JSObjectWithMeta;
    wsObj.__type_override = 'weakset';
    wsObj.__weakSetEntries = new Set<JSObject>();
    return wsObj;
  });
  const weakSetCtorObj = createObject(null);
  weakSetCtorObj.type = 'function';
  weakSetCtorObj.callable = true;
  weakSetCtorObj.nativeFn = weakSetCtor.nativeFn;
  weakSetCtorObj.properties.set('prototype', { value: weakSetProto, writable: false, enumerable: false, configurable: false });
  env.setLocal('WeakSet', weakSetCtorObj);

  // Array static methods + prototype methods
  env.setLocal('Array', (() => {
    const arrCtorObj = createObject(null);
    arrCtorObj.type = 'function';
    arrCtorObj.callable = true;
    // Array(n) with one number is an empty array of length n, not [n]; Google pads generated
    // scripts with `Array(k).join("\n")`, which came out as the number k and broke the script.
    arrCtorObj.nativeFn = (_this: unknown, args: unknown[]) => {
      if (args.length !== 1 || typeof args[0] !== 'number') return createArray(args as JSValue[]);
      const n = args[0];
      if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new RangeError('Invalid array length');
      const arr = createArray([]);
      arr.properties.set('length', { value: n, writable: true, enumerable: false, configurable: false });
      return arr;
    };
    arrCtorObj.properties.set('isArray', {
      value: createNativeFunction('isArray', (_this, args) => {
        return typeof args[0] === 'object' && args[0] !== null && (args[0] as JSObject).type === 'array';
      }),
      writable: true, enumerable: false, configurable: true,
    });
    arrCtorObj.properties.set('of', {
      value: createNativeFunction('of', (_this, args) => createArray(args)),
      writable: true, enumerable: false, configurable: true,
    });
    arrCtorObj.properties.set('from', {
      value: createNativeFunction('from', (_this, args) => {
        const source = args[0];
        const mapFn = args[1] as JSFunction | undefined;
        if (source === null || source === undefined) throw new TypeError('Array.from requires an array-like or iterable');
        // Strings, Sets, Maps, generators and other iterables (it returned [] for all of them).
        if (typeof source !== 'object' || (source as JSObject).type !== 'array') {
          // The map function runs as it iterates, so a throw in it closes the iterator.
          const map = typeof mapFn === 'object' && mapFn !== null && mapFn.type === 'closure' ? mapFn : null;
          const vals: JSValue[] = [];
          if (typeof source === 'object' || typeof source === 'string') {
            for (const v of iterateJS(source)) vals.push(map ? callJSFunction(map, undefined, [v, vals.length]) : v);
          }
          return createArray(vals);
        }
        const srcObj = source as JSObject;
        if (srcObj.type === 'array') {
          const len = Number(srcObj.properties.get('length')?.value ?? 0);
          const result: JSValue[] = [];
          for (let i = 0; i < len; i++) {
            let val = srcObj.properties.get(String(i))?.value;
            if (typeof mapFn === 'object' && mapFn !== null && mapFn.type === 'closure') {
              val = callJSFunction(mapFn, undefined, [val, i]);
            }
            result.push(val);
          }
          return createArray(result);
        }
        return createArray([]);
      }),
      writable: true, enumerable: false, configurable: true,
    });
    return arrCtorObj;
  })());

  /** An array-like's elements as a host array. */
  const elementsOf = (v: JSValue): JSValue[] => {
    if (typeof v !== 'object' || v === null) return [];
    const o = v as JSObject;
    const len = Number(o.properties.get('length')?.value ?? 0);
    return Array.from({ length: len }, (_x, i) => o.properties.get(String(i))?.value as JSValue);
  };

  // Array.prototype methods
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const arrProtoMethods: Record<string, (...args: any[]) => any> = {
    push: (_this, ...args) => {
      if (typeof _this !== 'object' || _this === null) return 0;
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      for (let i = 0; i < args.length; i++) {
        obj.properties.set(String(len + i), { value: args[i] as JSValue, writable: true, enumerable: true, configurable: true });
      }
      obj.properties.set('length', { value: len + args.length, writable: true, enumerable: false, configurable: true });
      return len + args.length;
    },
    pop: (_this) => {
      if (typeof _this !== 'object' || _this === null) return undefined;
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      if (len === 0) { obj.properties.set('length', { value: 0, writable: true, enumerable: false, configurable: true }); return undefined; }
      const idx = len - 1;
      const val = obj.properties.get(String(idx))?.value;
      obj.properties.delete(String(idx));
      obj.properties.set('length', { value: idx, writable: true, enumerable: false, configurable: true });
      return val;
    },
    shift: (_this) => {
      if (typeof _this !== 'object' || _this === null) return undefined;
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      if (len === 0) return undefined;
      const val = obj.properties.get('0')?.value;
      for (let i = 1; i < len; i++) {
        const next = obj.properties.get(String(i))?.value;
        obj.properties.set(String(i - 1), { value: next, writable: true, enumerable: true, configurable: true });
      }
      obj.properties.delete(String(len - 1));
      obj.properties.set('length', { value: len - 1, writable: true, enumerable: false, configurable: true });
      return val;
    },
    unshift: (_this, ...args) => {
      if (typeof _this !== 'object' || _this === null) return 0;
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      for (let i = len - 1; i >= 0; i--) {
        const val = obj.properties.get(String(i))?.value;
        obj.properties.set(String(i + args.length), { value: val, writable: true, enumerable: true, configurable: true });
      }
      for (let i = 0; i < args.length; i++) {
        obj.properties.set(String(i), { value: args[i] as JSValue, writable: true, enumerable: true, configurable: true });
      }
      obj.properties.set('length', { value: len + args.length, writable: true, enumerable: false, configurable: true });
      return len + args.length;
    },
    indexOf: (_this, searchElement, fromIndex) => {
      if (typeof _this !== 'object' || _this === null) return -1;
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      const start = Math.max(0, toNumber(fromIndex ?? 0));
      for (let i = start; i < len; i++) {
        if (obj.properties.get(String(i))?.value === searchElement) return i;
      }
      return -1;
    },
    includes: (_this, searchElement, fromIndex) => {
      if (typeof _this !== 'object' || _this === null) return false;
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      const start = Math.max(0, toNumber(fromIndex ?? 0));
      for (let i = start; i < len; i++) {
        const v = obj.properties.get(String(i))?.value;
        if (v === searchElement || (v !== v && searchElement !== searchElement)) return true; // SameValueZero: NaN
      }
      return false;
    },
    join: (_this, separator) => {
      if (typeof _this !== 'object' || _this === null) return '';
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      const sep = separator !== undefined ? toString(separator) : ',';
      const parts: string[] = [];
      for (let i = 0; i < len; i++) {
        const val = obj.properties.get(String(i))?.value;
        parts.push(val !== undefined && val !== null ? toString(val) : '');
      }
      return parts.join(sep);
    },
    slice: (_this, start, end) => {
      if (typeof _this !== 'object' || _this === null) return createArray([]);
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      let s = toNumber(start ?? 0);
      let e = end !== undefined ? toNumber(end) : len;
      if (s < 0) s = Math.max(0, len + s);
      if (e < 0) e = Math.max(0, len + e);
      e = Math.min(e, len);
      const result: JSValue[] = [];
      for (let i = s; i < e; i++) {
        result.push(obj.properties.get(String(i))?.value);
      }
      return createArray(result);
    },
    splice: (_this, start, deleteCount, ...items) => {
      if (typeof _this !== 'object' || _this === null) return createArray([]);
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      let s = toNumber(start ?? 0);
      if (s < 0) s = Math.max(0, len + s);
      s = Math.min(s, len);
      let dc = deleteCount !== undefined ? toNumber(deleteCount) : len - s;
      dc = Math.max(0, Math.min(dc, len - s));
      const removed: JSValue[] = [];
      for (let i = s; i < s + dc; i++) {
        removed.push(obj.properties.get(String(i))?.value);
      }
      const newLen = len - dc + items.length;
      for (let i = len - 1; i >= s + dc; i--) {
        obj.properties.set(String(i + items.length - dc), { value: obj.properties.get(String(i))?.value, writable: true, enumerable: true, configurable: true });
      }
      for (let i = 0; i < items.length; i++) {
        obj.properties.set(String(s + i), { value: items[i] as JSValue, writable: true, enumerable: true, configurable: true });
      }
      for (let i = s + items.length; i < newLen; i++) {
        if (!obj.properties.has(String(i))) obj.properties.set(String(i), { value: undefined, writable: true, enumerable: true, configurable: true });
      }
      obj.properties.set('length', { value: newLen, writable: true, enumerable: false, configurable: true });
      return createArray(removed);
    },
    concat: (_this, ...args) => {
      if (typeof _this !== 'object' || _this === null) return createArray([]);
      const result: JSValue[] = [];
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      for (let i = 0; i < len; i++) result.push(obj.properties.get(String(i))?.value);
      for (const arg of args) {
        if (typeof arg === 'object' && arg !== null && (arg as JSObject).type === 'array') {
          const argLen = Number((arg as JSObject).properties.get('length')?.value ?? 0);
          for (let i = 0; i < argLen; i++) result.push((arg as JSObject).properties.get(String(i))?.value);
        } else {
          result.push(arg as JSValue);
        }
      }
      return createArray(result);
    },
    reverse: (_this) => {
      if (typeof _this !== 'object' || _this === null) return _this;
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      for (let i = 0; i < Math.floor(len / 2); i++) {
        const a = obj.properties.get(String(i))?.value;
        const b = obj.properties.get(String(len - 1 - i))?.value;
        obj.properties.set(String(i), { value: b, writable: true, enumerable: true, configurable: true });
        obj.properties.set(String(len - 1 - i), { value: a, writable: true, enumerable: true, configurable: true });
      }
      return _this;
    },
    flat: (_this, depth) => {
      if (typeof _this !== 'object' || _this === null) return createArray([]);
      const d = toNumber(depth ?? 1);
      const result: JSValue[] = [];
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      const flatten = (arr: JSObject, currentDepth: number) => {
        const arrLen = Number(arr.properties.get('length')?.value ?? 0);
        for (let i = 0; i < arrLen; i++) {
          const val = arr.properties.get(String(i))?.value;
          if (typeof val === 'object' && val !== null && (val as JSObject).type === 'array' && currentDepth < d) {
            flatten(val as JSObject, currentDepth + 1);
          } else {
            result.push(val);
          }
        }
      };
      flatten(obj, 0);
      return createArray(result);
    },
    map: (_this, callback) => {
      if (typeof _this !== 'object' || _this === null) return createArray([]);
      if (typeof callback !== 'object' || callback === null || (callback as JSFunction).type !== 'closure') return createArray([]);
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      const result: JSValue[] = [];
      for (let i = 0; i < len; i++) {
        const val = obj.properties.get(String(i))?.value;
        result.push(callJSFunction(callback as JSFunction, undefined, [val, i, _this]));
      }
      return createArray(result);
    },
    filter: (_this, callback) => {
      if (typeof _this !== 'object' || _this === null) return createArray([]);
      if (typeof callback !== 'object' || callback === null || (callback as JSFunction).type !== 'closure') return createArray([]);
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      const result: JSValue[] = [];
      for (let i = 0; i < len; i++) {
        const val = obj.properties.get(String(i))?.value;
        if (callJSFunction(callback as JSFunction, undefined, [val, i, _this])) result.push(val);
      }
      return createArray(result);
    },
    reduce: (_this, callback, initialValue) => {
      if (typeof _this !== 'object' || _this === null) return undefined;
      if (typeof callback !== 'object' || callback === null || (callback as JSFunction).type !== 'closure') return undefined;
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      let acc: JSValue = initialValue;
      let startIdx = 0;
      if (initialValue === undefined) {
        if (len === 0) throw new TypeError('Reduce of empty array with no initial value');
        acc = obj.properties.get('0')?.value;
        startIdx = 1;
      }
      for (let i = startIdx; i < len; i++) {
        const val = obj.properties.get(String(i))?.value;
        acc = callJSFunction(callback as JSFunction, undefined, [acc, val, i, _this]);
      }
      return acc;
    },
    find: (_this, callback) => {
      if (typeof _this !== 'object' || _this === null) return undefined;
      if (typeof callback !== 'object' || callback === null || (callback as JSFunction).type !== 'closure') return undefined;
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      for (let i = 0; i < len; i++) {
        const val = obj.properties.get(String(i))?.value;
        if (callJSFunction(callback as JSFunction, undefined, [val, i, _this])) return val;
      }
      return undefined;
    },
    findIndex: (_this, callback) => {
      if (typeof _this !== 'object' || _this === null) return -1;
      if (typeof callback !== 'object' || callback === null || (callback as JSFunction).type !== 'closure') return -1;
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      for (let i = 0; i < len; i++) {
        const val = obj.properties.get(String(i))?.value;
        if (callJSFunction(callback as JSFunction, undefined, [val, i, _this])) return i;
      }
      return -1;
    },
    some: (_this, callback) => {
      if (typeof _this !== 'object' || _this === null) return false;
      if (typeof callback !== 'object' || callback === null || (callback as JSFunction).type !== 'closure') return false;
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      for (let i = 0; i < len; i++) {
        const val = obj.properties.get(String(i))?.value;
        if (callJSFunction(callback as JSFunction, undefined, [val, i, _this])) return true;
      }
      return false;
    },
    every: (_this, callback) => {
      if (typeof _this !== 'object' || _this === null) return true;
      if (typeof callback !== 'object' || callback === null || (callback as JSFunction).type !== 'closure') return true;
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      for (let i = 0; i < len; i++) {
        const val = obj.properties.get(String(i))?.value;
        if (!callJSFunction(callback as JSFunction, undefined, [val, i, _this])) return false;
      }
      return true;
    },
    forEach: (_this, callback) => {
      if (typeof _this !== 'object' || _this === null) return undefined;
      if (typeof callback !== 'object' || callback === null || (callback as JSFunction).type !== 'closure') return undefined;
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      for (let i = 0; i < len; i++) {
        const val = obj.properties.get(String(i))?.value;
        callJSFunction(callback as JSFunction, undefined, [val, i, _this]);
      }
      return undefined;
    },
    fill: (_this, value, start, end) => {
      if (typeof _this !== 'object' || _this === null) return _this;
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      let s = Math.max(0, toNumber(start ?? 0));
      let e = end !== undefined ? toNumber(end) : len;
      if (s < 0) s = Math.max(0, len + s);
      if (e < 0) e = Math.max(0, len + e);
      e = Math.min(e, len);
      for (let i = s; i < e; i++) {
        obj.properties.set(String(i), { value: value as JSValue, writable: true, enumerable: true, configurable: true });
      }
      return _this;
    },
    sort: (_this, compareFn) => {
      if (typeof _this !== 'object' || _this === null) return _this;
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      const items: [number, JSValue][] = [];
      for (let i = 0; i < len; i++) {
        items.push([i, obj.properties.get(String(i))?.value]);
      }
      items.sort((a, b) => {
        if (compareFn !== undefined && typeof compareFn === 'object' && compareFn !== null && (compareFn as JSFunction).type === 'closure') {
          const result = toNumber(callJSFunction(compareFn as JSFunction, undefined, [a[1], b[1]]));
          return result;
        }
        const sa = a[1] !== undefined && a[1] !== null ? toString(a[1]) : '';
        const sb = b[1] !== undefined && b[1] !== null ? toString(b[1]) : '';
        return sa < sb ? -1 : sa > sb ? 1 : 0;
      });
      for (let i = 0; i < items.length; i++) {
        obj.properties.set(String(i), { value: items[i][1], writable: true, enumerable: true, configurable: true });
      }
      return _this;
    },
    // ES2019–2023 methods sites use; each was "not a function".
    at: (_this, index) => {
      const xs = elementsOf(_this);
      const i = Math.trunc(toNumber(index ?? 0));
      return xs[i < 0 ? xs.length + i : i];
    },
    findLast: (_this, callback) => {
      const xs = elementsOf(_this);
      for (let i = xs.length - 1; i >= 0; i--) if (callJSFunction(callback as JSFunction, undefined, [xs[i], i, _this])) return xs[i];
      return undefined;
    },
    findLastIndex: (_this, callback) => {
      const xs = elementsOf(_this);
      for (let i = xs.length - 1; i >= 0; i--) if (callJSFunction(callback as JSFunction, undefined, [xs[i], i, _this])) return i;
      return -1;
    },
    lastIndexOf: (_this, search) => {
      const xs = elementsOf(_this);
      for (let i = xs.length - 1; i >= 0; i--) if (xs[i] === search) return i;
      return -1;
    },
    flatMap: (_this, callback) => {
      const out: JSValue[] = [];
      elementsOf(_this).forEach((v, i) => {
        const r = callJSFunction(callback as JSFunction, undefined, [v, i, _this]);
        if (typeof r === 'object' && r !== null && (r as JSObject).type === 'array') out.push(...elementsOf(r));
        else out.push(r);
      });
      return createArray(out);
    },
    reduceRight: (_this, callback, ...init) => {
      const xs = elementsOf(_this);
      let i = xs.length - 1;
      let acc: JSValue;
      if (init.length > 0) acc = init[0];
      else { if (i < 0) throw new TypeError('Reduce of empty array with no initial value'); acc = xs[i--]; }
      for (; i >= 0; i--) acc = callJSFunction(callback as JSFunction, undefined, [acc, xs[i], i, _this]);
      return acc;
    },
    toReversed: (_this) => createArray(elementsOf(_this).reverse()),
    toSorted: (_this, compareFn) => {
      const copy = createArray(elementsOf(_this));
      return arrProtoMethods.sort!(copy, compareFn);
    },
    with: (_this, index, value) => {
      const xs = elementsOf(_this);
      const i = Math.trunc(toNumber(index));
      const at = i < 0 ? xs.length + i : i;
      if (at < 0 || at >= xs.length) throw new RangeError('Invalid index');
      xs[at] = value;
      return createArray(xs);
    },
    toString: (_this: any) => {
      if (typeof _this !== 'object' || _this === null) return '';
      const obj = _this as JSObject;
      if (obj.type === 'array') {
        const len = Number(obj.properties.get('length')?.value ?? 0);
        const parts: string[] = [];
        for (let i = 0; i < len; i++) {
          const val = obj.properties.get(String(i))?.value;
          parts.push(val !== undefined && val !== null ? toString(val) : '');
        }
        return parts.join(',');
      }
      return '';
    },
  };
  // Array.prototype is the shared ARRAY_PROTOTYPE every array links to; it was a detached object the
  // Array constructor never exposed (`Array.prototype` was undefined). These fill the gaps (shift…).
  const arrayProto = ARRAY_PROTOTYPE;
  for (const [name, fn] of Object.entries(arrProtoMethods)) {
    if (arrayProto.properties.has(name)) continue;
    arrayProto.properties.set(name, {
      value: createNativeFunction(name, (t, a) => fn(t, ...a)),
      writable: true, enumerable: false, configurable: true,
    });
  }
  const arrayCtor = env.get('Array') as JSObject;
  arrayCtor.properties.set('prototype', { value: arrayProto, writable: false, enumerable: false, configurable: false });
  arrayProto.properties.set('constructor', { value: arrayCtor, writable: true, enumerable: false, configurable: true });

  // String.prototype: the string methods as functions of `this`, for `String.prototype.trim.call(x)`.
  const stringProto = functionPrototypeObject(env.get('String') as JSFunction);
  for (const name of Object.keys(stringMethods(''))) {
    stringProto.properties.set(name, {
      value: createNativeFunction(name, (t, a) => stringMethods(toString(t))[name](t, a)),
      writable: true, enumerable: false, configurable: true,
    });
  }
  env.stringPrototype = stringProto;
  arrayProto.properties.set(ITERATOR_KEY, {
    value: createNativeFunction('[Symbol.iterator]', (_this) => {
      if (typeof _this !== 'object' || _this === null) return undefined;
      const obj = _this as JSObject;
      const len = Number(obj.properties.get('length')?.value ?? 0);
      let idx = 0;
      const iteratorProto = createObject(null);
      iteratorProto.properties.set('next', {
        value: createNativeFunction('next', () => {
          if (idx < len) {
            const result = createObject(null);
            result.properties.set('value', { value: obj.properties.get(String(idx))?.value, writable: true, enumerable: true, configurable: true });
            result.properties.set('done', { value: false, writable: true, enumerable: true, configurable: true });
            idx++;
            return result;
          }
          const result = createObject(null);
          result.properties.set('value', { value: undefined, writable: true, enumerable: true, configurable: true });
          result.properties.set('done', { value: true, writable: true, enumerable: true, configurable: true });
          return result;
        }),
        writable: true, enumerable: false, configurable: true,
      });
      return iteratorProto;
    }),
    writable: true, enumerable: false, configurable: true,
  });

  // Make sure all new array instances get the prototype
  // The Array constructor already returns createArray which sets type='array' and uses arrayProto
  // But we need to update createArray to use our new proto — skip for now, the methods are on instances

  // Function constructor (limited — wraps source code into executable)
  const funcCtor = createNativeFunction('Function', (_this, args) => {
    const body = args.length > 0 ? toString(args[args.length - 1]) : '';
    const paramNames: string[] = [];
    for (let i = 0; i < args.length - 1; i++) {
      paramNames.push(toString(args[i]));
    }
    const src = `var __fn = function(${paramNames.join(',')}) { ${body} }; __fn`;
    const funcLexer = new Lexer(src);
    const funcParser = new Parser([], funcLexer);
    const program = funcParser.parse();
    const interp = new Interpreter(env, eventLoop);
    return interp.run(program);
  });
  const funcCtorObj = createObject(null);
  funcCtorObj.type = 'function';
  funcCtorObj.callable = true;
  funcCtorObj.nativeFn = funcCtor.nativeFn;
  funcCtorObj.properties.set('length', { value: 0, writable: false, enumerable: false, configurable: true });
  funcCtorObj.properties.set('name', { value: 'Function', writable: false, enumerable: false, configurable: true });
  const funcProtoObj = createObject(null);
  funcProtoObj.properties.set('constructor', { value: funcCtorObj, writable: true, enumerable: false, configurable: true });
  // Function.prototype.call/apply/bind with `this` as the target, for `Function.prototype.call.bind(fn)`
  // and similar; they were missing.
  for (const name of ['call', 'apply', 'bind', 'toString']) {
    funcProtoObj.properties.set(name, {
      value: createNativeFunction(name, (t, a) => {
        const m = t && typeof t === 'object' && ('closure' in t || (t as JSObject).callable) ? functionMethod(t as JSFunction, name) : null;
        if (!m) throw new TypeError(`Function.prototype.${name} called on a non-function`);
        return m.nativeFn!(undefined, a);
      }),
      writable: true, enumerable: false, configurable: true,
    });
  }
  funcCtorObj.properties.set('prototype', { value: funcProtoObj, writable: false, enumerable: false, configurable: false });
  env.setLocal('Function', funcCtorObj);

  // atob / btoa
  env.setLocal('atob', createNativeFunction('atob', (_this, args) => {
    const str = toString(args[0]);
    return Buffer.from(str, 'base64').toString('binary');
  }));
  env.setLocal('btoa', createNativeFunction('btoa', (_this, args) => {
    const str = toString(args[0]);
    return Buffer.from(str, 'binary').toString('base64');
  }));

  // structuredClone
  env.setLocal('structuredClone', createNativeFunction('structuredClone', (_this, args) => {
    const clone = (val: JSValue): JSValue => {
      if (val === null || val === undefined || typeof val === 'boolean' || typeof val === 'number' || typeof val === 'string') return val;
      if (typeof val === 'object') {
        const obj = val as JSObject;
        if (obj.type === 'array') {
          const len = Number(obj.properties.get('length')?.value ?? 0);
          const arr: JSValue[] = [];
          for (let i = 0; i < len; i++) arr.push(clone(obj.properties.get(String(i))?.value));
          return createArray(arr);
        }
        const result = createObject(null);
        for (const [k, desc] of obj.properties) {
          result.properties.set(k, { value: clone(desc.value), writable: desc.writable, enumerable: desc.enumerable, configurable: desc.configurable });
        }
        return result;
      }
      return val;
    };
    return clone(args[0]);
  }));

  // performance (full API — mark, measure, getEntries)
  env.setLocal('performance', createPerformanceObject());

  // isSecureContext — whether the current page is a trustworthy context.
  // Powerful APIs (geolocation, notifications, clipboard, media) may only be
  // exposed/used when this is true (https / wss / file / localhost / nova:).
  const isSecureContext = isSecureContextUrl(pageOrigin ?? '');
  env.setLocal('isSecureContext', isSecureContext);

  // navigator (minimal)
  const navObj = createObject(null);
  navObj.properties.set('userAgent', { value: 'NovaBrowser/1.0', writable: false, enumerable: true, configurable: false });
  navObj.properties.set('language', { value: 'en-US', writable: false, enumerable: true, configurable: false });
  // navigator.languages: pages pick a translation with navigator.languages.some(…); it was undefined, so that threw.
  navObj.properties.set('languages', { value: createArray(['en-US', 'en']), writable: false, enumerable: true, configurable: false });
  navObj.properties.set('platform', { value: 'Nova', writable: false, enumerable: true, configurable: false });
  // navigator.vibrate()
  navObj.properties.set('vibrate', {
    value: createNativeFunction('vibrate', (_this, args) => {
      // Vibration requires hardware; accept the call but return false (not supported)
      return false;
    }),
    writable: true, enumerable: true, configurable: true,
  });
  // sendBeacon: nothing is queued (no background sender), which the API reports as false.
  navObj.properties.set('sendBeacon', { value: createNativeFunction('sendBeacon', () => false), writable: true, enumerable: true, configurable: true });
  env.setLocal('navigator', navObj);

  // DOM binding
  const docBinding = createDocumentBinding(doc, domTree, () => controller?.getCurrentEntry()?.parsedUrl?.href ?? pageOrigin ?? '');
  env.setLocal('document', docBinding);
  // document.fonts: Nova lays out with its own fonts, so this FontFaceSet is always loaded. It was missing, and Google's
  // start-up script stopped at document.fonts.load(…) ("reading 'load'").
  {
    const fonts = createObject(null);
    const settled = (v: JSValue): JSObject => { const p = createPromiseObj(eventLoop); fulfillPromise(p, v); return p; };
    const prop = (k: string, v: JSValue) => fonts.properties.set(k, { value: v, writable: true, enumerable: true, configurable: true });
    prop('status', 'loaded');
    prop('size', 0);
    prop('ready', settled(fonts));
    const methods: Record<string, NativeFunction> = {
      load: () => settled(createArray([])), check: () => true, has: () => false, add: () => fonts, delete: () => false,
      clear: () => undefined, forEach: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined,
    };
    for (const [name, fn] of Object.entries(methods)) prop(name, createNativeFunction(name, fn));
    docBinding.properties.set('fonts', { value: fonts, writable: false, enumerable: true, configurable: true });
  }

  // document.write() / document.open() — requires an HtmlParser
  if (htmlParser) {
    let opened = false; // document.open() was called: write() builds a new document
    docBinding.properties.set('write', {
      value: createNativeFunction('write', (_this, args) => {
        const str = args.map((a) => toString(a)).join('');
        if (!opened) { insertWrittenHtml(str, domTree, doc); return undefined; }
        htmlParser.write(str);
        const updatedDoc = htmlParser.getCurrentDocument() as HtmlDocument;
        const newDoc = domTree.buildFromHtml(updatedDoc);
        docBinding.properties.set('body', {
          value: newDoc.bodyElement ? wrapElement(newDoc.bodyElement, domTree) : null,
          writable: true, enumerable: true, configurable: true,
        });
        docBinding.properties.set('documentElement', {
          value: newDoc.htmlElement ? wrapElement(newDoc.htmlElement, domTree) : null,
          writable: true, enumerable: true, configurable: true,
        });
        return undefined;
      }),
      writable: true, enumerable: true, configurable: true,
    });
    docBinding.properties.set('open', {
      value: createNativeFunction('open', () => {
        opened = true;
        htmlParser.open();
        const newDoc = domTree.buildFromHtml(htmlParser.getCurrentDocument() as HtmlDocument);
        docBinding.properties.set('body', { value: null, writable: true, enumerable: true, configurable: true });
        docBinding.properties.set('documentElement', { value: null, writable: true, enumerable: true, configurable: true });
        return undefined;
      }),
      writable: true, enumerable: true, configurable: true,
    });
  }

  // window — the global scope object (like browser window)
  const windowObj = createObject(null);
  env.setLocal('window', windowObj);
  // window is the global object: its properties are globals and vice versa, and top-level `this`,
  // globalThis and self all name it (they were an empty object / undefined).
  env.linkGlobalObject(windowObj);
  for (const alias of ['this', 'globalThis', 'self', 'top', 'parent', 'frames']) env.setLocal(alias, windowObj);
  // document.defaultView: the window (libraries reach the window through \`node.ownerDocument.defaultView\`).
  docBinding.properties.set('defaultView', { value: windowObj, writable: false, enumerable: true, configurable: true });
  docBinding.properties.set('adoptedStyleSheets', { value: createArray([]), writable: true, enumerable: true, configurable: true });

  // Viewport and the window methods pages call on load. They were missing: innerWidth was undefined
  // (responsive code got NaN) and calls like scrollTo()/matchMedia() now throw when absent.
  {
    const getter = (name: string, fn: () => JSValue) =>
      windowObj.properties.set(name, { value: undefined, writable: true, enumerable: true, configurable: true, getter: createNativeFunction(`get ${name}`, fn) });
    const wmethod = (name: string, fn: NativeFunction) =>
      windowObj.properties.set(name, { value: createNativeFunction(name, fn), writable: true, enumerable: true, configurable: true });
    setRootViewport(viewport); // documentElement.clientWidth / clientHeight
    getter('innerWidth', () => viewport().width);
    getter('innerHeight', () => viewport().height);
    getter('outerWidth', () => viewport().width);
    getter('outerHeight', () => viewport().height);
    getter('devicePixelRatio', () => viewport().dpr);
    for (const name of ['scrollX', 'pageXOffset', 'screenX', 'screenY', 'screenLeft', 'screenTop']) getter(name, () => 0);
    for (const name of ['scrollY', 'pageYOffset']) getter(name, () => PAGE_OFFSET_READ);
    const screenObj = createObject(null);
    for (const [k, fn] of [['width', () => viewport().width], ['height', () => viewport().height], ['availWidth', () => viewport().width], ['availHeight', () => viewport().height], ['colorDepth', () => 24], ['pixelDepth', () => 24]] as const) {
      screenObj.properties.set(k, { value: undefined, writable: false, enumerable: true, configurable: true, getter: createNativeFunction(`get ${k}`, fn) });
    }
    if (!windowObj.properties.has('screen')) windowObj.properties.set('screen', { value: screenObj, writable: true, enumerable: true, configurable: true });

    for (const name of ['focus', 'blur', 'print', 'stop', 'moveTo', 'resizeTo']) wmethod(name, () => undefined);
    for (const name of ['scrollTo', 'scrollBy', 'scroll']) wmethod(name, (_t, a) => scrollPage(doc, name, a));
    // No dialogs in an embedded engine: alert is a no-op, confirm says no, prompt cancels.
    wmethod('alert', () => undefined);
    wmethod('confirm', () => false);
    wmethod('prompt', () => null);
    wmethod('open', () => null);

    wmethod('getComputedStyle', (_t, a) => {
      const node = (a[0] as { __domNode?: { computedStyle?: Map<string, string> } } | undefined)?.__domNode;
      const raw = node?.computedStyle ?? new Map<string, string>();
      // Colours serialise the way browsers report them, `rgb(0, 128, 0)` / `rgba(0, 0, 0, 0)`: the
      // authored text came back as-is (`green`, `#008000`, `rgb(0,128,0)`), so scripts comparing
      // against the standard form never matched.
      const computed = new Map<string, string>();
      for (const [k, v] of raw) {
        if (/color$/.test(k) && isParsableColor(v)) {
          const c = parseColor(v);
          const r = Math.round(c.r), g = Math.round(c.g), b = Math.round(c.b);
          computed.set(k, c.a >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${+c.a.toFixed(3)})`);
        } else computed.set(k, v);
      }
      const out = createObject(null);
      for (const [k, v] of computed) {
        const d = { value: v, writable: false, enumerable: true, configurable: true };
        out.properties.set(k, d);
        out.properties.set(k.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase()), d);
      }
      out.properties.set('getPropertyValue', { value: createNativeFunction('getPropertyValue', (_tt, aa) => computed.get(toString(aa[0])) ?? ''), writable: true, enumerable: false, configurable: true });
      return out;
    });

    // Event handler properties, null until set: pages feature-detect with `in` (`'onhashchange' in window`, jQuery 1.9's
    // `'onsubmit' in window`), and all of them were missing. Touch handlers stay out: `'ontouchstart' in window` is the
    // touch-device test, which is not answered here. focusin/focusout are not on Chrome's window, but Nova fires them
    // natively and strips on* attributes (security), so jQuery 1.9-1.12's fallback, `div.attributes.onfocusin.expando`, would
    // read undefined.
    for (const t of ('abort afterprint animationend animationiteration animationstart beforeprint beforeunload blur cancel canplay canplaythrough change click close contextmenu dblclick drag dragend dragenter dragleave dragover dragstart drop durationchange emptied ended error focus focusin focusout hashchange input invalid keydown keypress keyup languagechange load loadeddata loadedmetadata loadstart message messageerror mousedown mouseenter mouseleave mousemove mouseout mouseover mouseup offline online pagehide pageshow pause play playing pointercancel pointerdown pointerenter pointerleave pointermove pointerout pointerover pointerup popstate progress ratechange rejectionhandled reset resize scroll seeked seeking select stalled storage submit suspend timeupdate toggle transitionend unhandledrejection unload volumechange waiting wheel').split(' ')) {
      if (!windowObj.properties.has('on' + t)) windowObj.properties.set('on' + t, { value: null, writable: true, enumerable: true, configurable: true });
    }

    // CSS.supports (the stylesheet's @supports rules) and CSS.escape. There was no CSS global, so Google's xjs died
    // feature-testing scroll timelines ("reading 'supports'" of undefined).
    const cssNs = createObject(null);
    cssNs.properties.set('supports', { value: createNativeFunction('supports', (_t, a) => evaluateSupportsCondition(a.length > 1 ? `(${toString(a[0])}: ${toString(a[1])})` : toString(a[0]))), writable: true, enumerable: true, configurable: true });
    cssNs.properties.set('escape', { value: createNativeFunction('escape', (_t, a) => escapeIdent(toString(a[0]))), writable: true, enumerable: true, configurable: true });
    windowObj.properties.set('CSS', { value: cssNs, writable: true, enumerable: false, configurable: true });

    // matchMedia: width/height/orientation/resolution features against the viewport; user
    // preferences (dark scheme, reduced motion, hover) are answered for a plain touch phone.
    const evalMedia = (q: string): boolean => {
      const { width, height, dpr } = viewport();
      return q.split(',').some((alt) => {
        let s = alt.trim().toLowerCase();
        let negate = false;
        if (s.startsWith('not ')) { negate = true; s = s.slice(4); }
        s = s.replace(/^only\s+/, '');
        const ok = s.split(/\s+and\s+/).every((part) => {
          if (part === 'all' || part === 'screen') return true;
          if (part === 'print' || part === 'speech') return false;
          const m = /^\(\s*([a-z-]+)\s*(?::\s*([^)]+?))?\s*\)$/.exec(part);
          if (!m) return false;
          const [, feature, raw = ''] = m;
          const px = (v: string) => (v.endsWith('em') || v.endsWith('rem') ? parseFloat(v) * 16 : parseFloat(v));
          switch (feature) {
            case 'min-width': return width >= px(raw);
            case 'max-width': return width <= px(raw);
            case 'min-height': return height >= px(raw);
            case 'max-height': return height <= px(raw);
            case 'orientation': return raw === (height >= width ? 'portrait' : 'landscape');
            case 'min-resolution': return dpr * 96 >= (raw.endsWith('dppx') ? parseFloat(raw) * 96 : parseFloat(raw));
            case '-webkit-min-device-pixel-ratio': case 'min-device-pixel-ratio': return dpr >= parseFloat(raw);
            case 'prefers-color-scheme': return raw === getPreferredColorScheme();
            case 'prefers-reduced-motion': case 'prefers-contrast': case 'forced-colors': return raw === 'no-preference' || raw === 'none';
            // The platform's pointer, as CSS sees it (it was always touch here and always a mouse in CSS).
            case 'hover': case 'any-hover': return raw === (getPrimaryPointer() === 'fine' ? 'hover' : 'none');
            case 'pointer': case 'any-pointer': return raw === getPrimaryPointer();
            default: return false;
          }
        });
        return negate ? !ok : ok;
      });
    };
    wmethod('matchMedia', (_t, a) => {
      const media = toString(a[0]);
      const mql = createObject(null);
      mql.properties.set('media', { value: media, writable: false, enumerable: true, configurable: true });
      mql.properties.set('matches', { value: undefined, writable: false, enumerable: true, configurable: true, getter: createNativeFunction('get matches', () => evalMedia(media)) });
      mql.properties.set('onchange', { value: null, writable: true, enumerable: true, configurable: true });
      // ponytail: listeners never fire (the viewport does not change while a page is shown).
      for (const name of ['addListener', 'removeListener', 'addEventListener', 'removeEventListener']) {
        mql.properties.set(name, { value: createNativeFunction(name, () => undefined), writable: true, enumerable: false, configurable: true });
      }
      mql.properties.set('dispatchEvent', { value: createNativeFunction('dispatchEvent', () => true), writable: true, enumerable: false, configurable: true });
      return mql;
    });

    // postMessage to this window: a 'message' event after the current task (the setImmediate idiom).
    wmethod('postMessage', (_t, a) => {
      const data = a[0];
      const setTimeoutFn = env.get('setTimeout') as JSFunction | undefined;
      const deliver = createNativeFunction('deliver', () => {
        const evt = createEventObject('message', windowObj);
        evt.properties.set('data', { value: data, writable: false, enumerable: true, configurable: true });
        evt.properties.set('origin', { value: pageOrigin ?? '', writable: false, enumerable: true, configurable: true });
        evt.properties.set('source', { value: windowObj, writable: false, enumerable: true, configurable: true });
        const dispatch = windowObj.properties.get('dispatchEvent')?.value as JSFunction | undefined;
        if (dispatch) callJSFunction(dispatch, windowObj, [evt]);
        const onmessage = windowObj.properties.get('onmessage')?.value;
        if (onmessage && typeof onmessage === 'object' && 'closure' in onmessage) callJSFunction(onmessage as JSFunction, windowObj, [evt]);
        return undefined;
      });
      if (setTimeoutFn) callJSFunction(setTimeoutFn, undefined, [deliver, 0]);
      return undefined;
    });

    // requestIdleCallback on a timer, with an idle deadline.
    wmethod('requestIdleCallback', (_t, a) => {
      const cb = a[0] as JSFunction;
      const setTimeoutFn = env.get('setTimeout') as JSFunction | undefined;
      const deadline = createObject(null);
      deadline.properties.set('didTimeout', { value: false, writable: false, enumerable: true, configurable: true });
      deadline.properties.set('timeRemaining', { value: createNativeFunction('timeRemaining', () => 50), writable: false, enumerable: true, configurable: true });
      const run = createNativeFunction('idle', () => callJSFunction(cb, undefined, [deadline]));
      return setTimeoutFn ? callJSFunction(setTimeoutFn, undefined, [run, 1]) : 0;
    });
    // DOM interfaces: constructors for instanceof and prototype polyfills (not constructible).
    for (const name of DOM_INTERFACE_NAMES) {
      const proto = interfacePrototype(name);
      // Not constructible, except as the base of a custom element being built: super() then gets the element.
      const ctor = createNativeFunction(name, () => {
        const pending = takePendingCustomElement();
        if (pending) return pending;
        throw new TypeError('Illegal constructor');
      });
      (ctor as unknown as JSObject).properties = new Map([['prototype', { value: proto, writable: false, enumerable: false, configurable: false }]]);
      proto.properties.set('constructor', { value: ctor, writable: true, enumerable: false, configurable: true });
      env.setLocal(name, ctor);
    }
    {
      const nodeTypes: Record<string, number> = { ELEMENT_NODE: 1, ATTRIBUTE_NODE: 2, TEXT_NODE: 3, COMMENT_NODE: 8, DOCUMENT_NODE: 9, DOCUMENT_FRAGMENT_NODE: 11 };
      const nodeCtor = env.get('Node') as unknown as JSObject;
      for (const [k, v] of Object.entries(nodeTypes)) {
        nodeCtor.properties.set(k, { value: v, writable: false, enumerable: true, configurable: false });
        interfacePrototype('Node').properties.set(k, { value: v, writable: false, enumerable: true, configurable: false });
      }
    }

    // Event / CustomEvent constructors (new Event("x") was `undefined is not a constructor`).
    const eventInit = (init: JSValue) => {
      const o = init && typeof init === 'object' ? init as JSObject : null;
      const flag = (k: string) => toBoolean(o?.properties?.get(k)?.value);
      return { bubbles: flag('bubbles'), cancelable: flag('cancelable'), composed: flag('composed'), detail: o?.properties?.get('detail')?.value ?? null };
    };
    env.setLocal('Event', createNativeFunction('Event', (_t, a) => createEventObject(toString(a[0]), null, eventInit(a[1]))));
    env.setLocal('FormData', createNativeFunction('FormData', (_t, a) => createFormData(a[0])));
    env.setLocal('CustomEvent', createNativeFunction('CustomEvent', (_t, a) => {
      const init = eventInit(a[1]);
      const evt = createEventObject(toString(a[0]), null, init);
      evt.properties.set('detail', { value: init.detail, writable: false, enumerable: true, configurable: true });
      return evt;
    }));

    // URL / URLSearchParams over the host implementations.
    const accessor = (o: JSObject, name: string, get: () => JSValue, set?: (v: JSValue) => void) =>
      o.properties.set(name, {
        value: undefined, writable: !!set, enumerable: true, configurable: true,
        getter: createNativeFunction(`get ${name}`, get),
        setter: set ? createNativeFunction(`set ${name}`, (_tt, aa) => { set(aa[0]); return undefined; }) : undefined,
      });
    const hidden = (o: JSObject, name: string, fn: NativeFunction) =>
      o.properties.set(name, { value: createNativeFunction(name, fn), writable: true, enumerable: false, configurable: true });
    const wrapSearchParams = (sp: URLSearchParams): JSObject => {
      const o = createObject(null);
      hidden(o, 'get', (_t, a) => sp.get(toString(a[0])));
      hidden(o, 'getAll', (_t, a) => createArray(sp.getAll(toString(a[0]))));
      hidden(o, 'has', (_t, a) => sp.has(toString(a[0])));
      hidden(o, 'set', (_t, a) => { sp.set(toString(a[0]), toString(a[1])); return undefined; });
      hidden(o, 'append', (_t, a) => { sp.append(toString(a[0]), toString(a[1])); return undefined; });
      hidden(o, 'delete', (_t, a) => { sp.delete(toString(a[0])); return undefined; });
      hidden(o, 'sort', () => { sp.sort(); return undefined; });
      hidden(o, 'toString', () => sp.toString());
      // Live, by index (§6.2 'for each'): a delete inside the callback skips the next entry. core-js tests this and
      // swapped in its own URL when it failed. ponytail: re-spreads per step, O(n²) on huge query strings.
      hidden(o, 'forEach', (_t, a) => { for (let i = 0, e; (e = [...sp][i]); i++) callJSFunction(a[0] as JSFunction, a[1], [e[1], e[0], o]); return undefined; });
      hidden(o, 'keys', () => createIteratorArray([...sp.keys()]));
      hidden(o, 'values', () => createIteratorArray([...sp.values()]));
      hidden(o, 'entries', () => createIteratorArray([...sp].map(([k, v]) => createArray([k, v]))));
      hidden(o, ITERATOR_KEY, () => createIteratorArray([...sp].map(([k, v]) => createArray([k, v]))));
      accessor(o, 'size', () => [...sp].length);
      (o as unknown as { __searchParams: URLSearchParams }).__searchParams = sp;
      return o;
    };
    env.setLocal('URLSearchParams', createNativeFunction('URLSearchParams', (_t, a) => {
      const init = a[0];
      let sp: URLSearchParams;
      if (init === undefined || init === null) sp = new URLSearchParams();
      else if (typeof init === 'string') sp = new URLSearchParams(init);
      else if (typeof init === 'object' && (init as unknown as { __searchParams?: URLSearchParams }).__searchParams) sp = new URLSearchParams((init as unknown as { __searchParams: URLSearchParams }).__searchParams);
      else if (typeof init === 'object' && (init as JSObject).type === 'array') sp = new URLSearchParams([...iterateJS(init)].map((pair) => [...iterateJS(pair)].map(toString) as [string, string]));
      else if (typeof init === 'object') sp = new URLSearchParams([...(init as JSObject).properties].filter(([, d]) => d.enumerable !== false).map(([k, d]) => [k, toString(d.value)] as [string, string]));
      else sp = new URLSearchParams(toString(init));
      return wrapSearchParams(sp);
    }));
    const urlCtor = createNativeFunction('URL', (_t, a) => {
      let u: URL;
      try { u = a[1] === undefined ? new URL(toString(a[0])) : new URL(toString(a[0]), toString(a[1])); }
      catch { throw new TypeError(`Failed to construct 'URL': Invalid URL`); }
      const o = createObject(null);
      for (const f of ['href', 'protocol', 'username', 'password', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'] as const) {
        accessor(o, f, () => u[f], (v) => { u[f] = toString(v); });
      }
      accessor(o, 'origin', () => u.origin);
      const sp = wrapSearchParams(u.searchParams);
      accessor(o, 'searchParams', () => sp);
      hidden(o, 'toString', () => u.href);
      hidden(o, 'toJSON', () => u.href);
      return o;
    });
    (urlCtor as unknown as JSObject).properties = new Map();
    (urlCtor as unknown as JSObject).properties.set('canParse', { value: createNativeFunction('canParse', (_t, a) => { try { void new URL(toString(a[0]), a[1] === undefined ? undefined : toString(a[1])); return true; } catch { return false; } }), writable: true, enumerable: false, configurable: true });
    env.setLocal('URL', urlCtor);

    // new Image(w, h) is an <img>.
    env.setLocal('Image', createNativeFunction('Image', (_t, a) => {
      const docB = env.get('document') as JSObject;
      const img = callJSFunction(docB.properties.get('createElement')!.value as JSFunction, docB, ['img']) as JSObject;
      const setAttr = img.properties.get('setAttribute')!.value as JSFunction;
      if (a[0] !== undefined) callJSFunction(setAttr, img, ['width', toString(a[0])]);
      if (a[1] !== undefined) callJSFunction(setAttr, img, ['height', toString(a[1])]);
      return img;
    }));

    // MutationObserver: records from the DOM tree's change hook, delivered once per microtask.
    // It was a stub that never reported, so frameworks and lazy-loaders waiting for DOM changes stalled.
    type ObsTarget = { node: DomNode; childList: boolean; attributes: boolean; characterData: boolean; subtree: boolean; filter: string[] | null; oldAttr: boolean; oldData: boolean };
    type Obs = { self: JSObject; cb: JSFunction; targets: ObsTarget[]; queue: JSObject[] };
    const observers = new Set<Obs>();
    let deliveryQueued = false;
    const isInclusiveAncestor = (a: DomNode, n: DomNode | null): boolean => {
      for (let p: DomNode | null = n, d = 0; p && d < 512; p = p.parent as DomNode | null, d++) if (p === a) return true;
      return false;
    };
    const deliver = () => {
      deliveryQueued = false;
      for (const o of [...observers]) {
        if (!o.queue.length) continue;
        const records = createArray(o.queue.splice(0));
        try { callJSFunction(o.cb, o.self, [records, o.self]); } catch (err) { console.error('[MutationObserver] callback failed:', err instanceof Error ? err.message : err); }
      }
    };
    const offMutations = domTree.onMutation?.((change) => {
      for (const o of observers) {
        const t = o.targets.find((tt) => (tt.subtree ? isInclusiveAncestor(tt.node, change.target) : tt.node === change.target)
          && (change.type === 'childList' ? tt.childList
            : change.type === 'attributes' ? tt.attributes && (!tt.filter || tt.filter.includes(change.attributeName ?? ''))
            : tt.characterData));
        if (!t) continue;
        const rec = createObject(null);
        const set = (k: string, v: JSValue) => rec.properties.set(k, { value: v, writable: false, enumerable: true, configurable: true });
        set('type', change.type);
        set('target', wrapNode(change.target, domTree));
        set('addedNodes', createArray(change.added ? [wrapNode(change.added, domTree)] : []));
        set('removedNodes', createArray(change.removed ? [wrapNode(change.removed, domTree)] : []));
        set('previousSibling', null);
        set('nextSibling', null);
        set('attributeName', change.attributeName ?? null);
        set('attributeNamespace', null);
        set('oldValue', (change.type === 'attributes' ? t.oldAttr : change.type === 'characterData' ? t.oldData : false) ? change.oldValue ?? null : null);
        o.queue.push(rec);
        if (!deliveryQueued) { deliveryQueued = true; eventLoop.enqueueMicrotask(deliver); }
      }
    });
    env.onDispose(() => { offMutations?.(); observers.clear(); });
    env.setLocal('MutationObserver', createNativeFunction('MutationObserver', (_t, a) => {
      const o = createObject(null);
      const state: Obs = { self: o, cb: a[0] as JSFunction, targets: [], queue: [] };
      if (!state.cb || typeof state.cb !== 'object' || !('closure' in state.cb)) throw new TypeError("Failed to construct 'MutationObserver': parameter 1 is not of type 'MutationCallback'.");
      hidden(o, 'observe', (_tt, args) => {
        const target = args[0] as (JSObject & { __domNode?: DomNode }) | undefined;
        const node = target?.__domNode ?? (target === env.get('document') ? doc as unknown as DomNode : undefined);
        if (!node) throw new TypeError("Failed to execute 'observe' on 'MutationObserver': parameter 1 is not of type 'Node'.");
        const opt = (k: string) => (args[1] as JSObject | undefined)?.properties?.get(k)?.value;
        const filter = opt('attributeFilter') ? [...iterateJS(opt('attributeFilter'))].map(toString) : null;
        const entry: ObsTarget = {
          node,
          childList: toBoolean(opt('childList')),
          attributes: toBoolean(opt('attributes')) || !!filter || toBoolean(opt('attributeOldValue')),
          characterData: toBoolean(opt('characterData')) || toBoolean(opt('characterDataOldValue')),
          subtree: toBoolean(opt('subtree')),
          filter,
          oldAttr: toBoolean(opt('attributeOldValue')),
          oldData: toBoolean(opt('characterDataOldValue')),
        };
        if (!entry.childList && !entry.attributes && !entry.characterData) {
          throw new TypeError("Failed to execute 'observe' on 'MutationObserver': The options object must set at least one of 'attributes', 'characterData', or 'childList' to true.");
        }
        state.targets = state.targets.filter((tt) => tt.node !== node).concat(entry);
        observers.add(state);
        return undefined;
      });
      hidden(o, 'disconnect', () => { observers.delete(state); state.targets = []; state.queue = []; return undefined; });
      hidden(o, 'takeRecords', () => createArray(state.queue.splice(0)));
      return o;
    }));

    wmethod('cancelIdleCallback', (_t, a) => {
      const clearTimeoutFn = env.get('clearTimeout') as JSFunction | undefined;
      return clearTimeoutFn ? callJSFunction(clearTimeoutFn, undefined, [a[0]]) : undefined;
    });
  }
  windowObj.properties.set('isSecureContext', {
    value: isSecureContext, writable: false, enumerable: true, configurable: false,
  });

  // Wire window-level event listeners (addEventListener/removeEventListener/dispatchEvent)
  bindWindowEvents(windowObj);

  // Wire History API and Location if a controller is provided.
  if (controller) {
    const historyObj = createHistoryBinding(controller, windowObj, env);
    windowObj.properties.set('history', {
      value: historyObj, writable: false, enumerable: true, configurable: false,
    });

    const locationObj = createLocationBinding(controller, env);
    windowObj.properties.set('location', {
      value: locationObj, writable: true, enumerable: true, configurable: false,
    });

    // Also expose as globals (matches browser behavior).
    env.setLocal('history', historyObj);
    env.setLocal('location', locationObj);
    // document.location is window.location (it was missing: GitHub's marketing script read document.location.search).
    docBinding.properties.set('location', { value: locationObj, writable: true, enumerable: true, configurable: true });

    // Wire popstate / hashchange events from NavigationController → window.
    env.onDispose(wireHistoryEvents(controller, windowObj, eventLoop));
  }

  // Bind timers
  bindTimers(env, eventLoop, scriptEnforcer, pageOrigin);

  // Fetch API
  env.setLocal('Headers', createHeadersClass(eventLoop));
  env.setLocal('Response', createResponseClass(eventLoop));
  env.setLocal('Request', createRequestClass(eventLoop));
  const abortControllerClass = createAbortControllerClass(eventLoop);
  env.setLocal('AbortController', abortControllerClass);
  env.setLocal('AbortSignal', createAbortSignalClass(eventLoop, abortControllerClass));
  env.setLocal('fetch', createFetchFn(eventLoop, platformFetch, resourceEnforcer, pageOrigin, corsEngine));

  // XMLHttpRequest
  env.setLocal('XMLHttpRequest', createXMLHttpRequestClass(eventLoop, corsEngine, pageOrigin));

  // WebSocket
  env.setLocal('WebSocket', createWebSocketClass(eventLoop, resourceEnforcer, pageOrigin));

  // WebRTC (Phase 1 — real ICE/STUN + a Nova-specific reliable data channel;
  // NOT interoperable with real browsers yet, see doc/webrtc-implementation-plan.md)
  env.setLocal('RTCPeerConnection', createRTCPeerConnectionClass(eventLoop));
  env.setLocal('RTCSessionDescription', createRTCSessionDescriptionClass());
  env.setLocal('RTCIceCandidate', createRTCIceCandidateClass());

  // Worker constructor
  env.setLocal('Worker', createWorkerConstructor(
    eventLoop,
    platformFetch,
    (_url: string) => { throw new Error('importScripts not yet supported'); },
  ));

  // IntersectionObserver constructor
  env.setLocal('IntersectionObserver', createNativeFunction('IntersectionObserver', (_this, args) => {
    const callback = args[0];
    const options = args[1] as JSObject | undefined;

    let rootMargin = '0px';
    let threshold: number | number[] = [0];
    if (options && typeof options === 'object') {
      const rm = options.properties.get('rootMargin');
      if (rm) rootMargin = toString(rm.value);
      const th = options.properties.get('threshold');
      if (th && typeof th.value === 'number') threshold = th.value;
    }

    const ioObj = createObject(null);
    const observed = new Set<string>();
    // The page's own element objects by id: entries had no `target`, so the usual
    // `entry.target.classList.add(…)` (lazy loading, scroll-in animations) threw.
    const targets = new Map<string, JSObject>();

    const nativeIO = new IntersectionObserver(
      (entries) => {
        if (callback && typeof callback === 'object' && callback !== null && 'type' in callback) {
          const entryArr = createArray(entries.map(entry => {
            const eObj = createObject(null);
            eObj.properties.set('isIntersecting', { value: entry.isIntersecting, writable: false, enumerable: true, configurable: false });
            eObj.properties.set('intersectionRatio', { value: entry.intersectionRatio, writable: false, enumerable: true, configurable: false });
            eObj.properties.set('time', { value: entry.time, writable: false, enumerable: true, configurable: false });
            eObj.properties.set('target', { value: targets.get(entry.target.domId) ?? null, writable: false, enumerable: true, configurable: false });
            return eObj;
          }));
          callJSFunction(callback as JSFunction, ioObj, [entryArr, ioObj]);
        }
      },
      { rootMargin, threshold },
    );

    ioObj.properties.set('observe', {
      value: createNativeFunction('observe', (_t, a) => {
        const wrapped = a[0] as JSObject;
        if (wrapped && typeof wrapped === 'object' && '__domNode' in wrapped) {
          const el = (wrapped as unknown as { __domNode: DomElement }).__domNode as DomElement;
          targets.set(el.domId, wrapped);
          nativeIO.observe(el);
          observed.add(el.domId);
        }
      }),
      writable: true, enumerable: true, configurable: true,
    });
    ioObj.properties.set('unobserve', {
      value: createNativeFunction('unobserve', (_t, a) => {
        const wrapped = a[0] as JSObject;
        if (wrapped && typeof wrapped === 'object' && '__domNode' in wrapped) {
          const el = (wrapped as unknown as { __domNode: DomElement }).__domNode as DomElement;
          nativeIO.unobserve(el);
          observed.delete(el.domId);
          targets.delete(el.domId);
        }
      }),
      writable: true, enumerable: true, configurable: true,
    });
    ioObj.properties.set('disconnect', {
      value: createNativeFunction('disconnect', () => { nativeIO.disconnect(); observed.clear(); targets.clear(); }),
      writable: true, enumerable: true, configurable: true,
    });
    ioObj.properties.set('takeRecords', {
      value: createNativeFunction('takeRecords', () => createArray([])),
      writable: true, enumerable: true, configurable: true,
    });

    return ioObj;
  }));

  // ArrayBuffer, TypedArray, DataView, SharedArrayBuffer, Atomics, WeakRef, FinalizationRegistry
  const typedArrayCtors = createTypedArrayConstructors();
  for (const [name, ctorObj] of Object.entries(typedArrayCtors)) {
    env.setLocal(name, ctorObj);
  }

  // TextEncoder / TextDecoder (UTF-8): missing, so `new TextEncoder()` threw "not a constructor" in
  // hashing, streaming and byte-length code.
  const u8Ctor = typedArrayCtors['Uint8Array'] as JSObject & { nativeFn?: NativeFunction };
  const toBytes = (v: JSValue): Uint8Array => {
    const view = (v as JSObjectWithMeta | null)?.__nativeView as ArrayLike<number> | undefined;
    if (view) return Uint8Array.from(view);
    if (v && typeof v === 'object' && (v as JSObject).type === 'array') return Uint8Array.from([...iterateJS(v)].map(toNumber));
    return new Uint8Array(0);
  };
  const classCtor = (name: string, build: (self: JSObject) => void): JSObject => {
    const ctor = createNativeFunction(name, () => { const self = createObject(null); build(self); return self; }) as unknown as JSObject;
    return ctor;
  };
  env.setLocal('TextEncoder', classCtor('TextEncoder', (self) => {
    self.properties.set('encoding', { value: 'utf-8', writable: false, enumerable: true, configurable: true });
    self.properties.set('encode', { value: createNativeFunction('encode', (_t, a) => {
      const bytes = new TextEncoder().encode(a[0] === undefined ? '' : toString(a[0]));
      return u8Ctor.nativeFn ? u8Ctor.nativeFn(undefined, [createArray(Array.from(bytes))]) : createArray(Array.from(bytes));
    }), writable: true, enumerable: false, configurable: true });
  }));
  env.setLocal('TextDecoder', classCtor('TextDecoder', (self) => {
    self.properties.set('encoding', { value: 'utf-8', writable: false, enumerable: true, configurable: true });
    self.properties.set('decode', { value: createNativeFunction('decode', (_t, a) => new TextDecoder().decode(toBytes(a[0]))), writable: true, enumerable: false, configurable: true });
  }));

  // Storage APIs (localStorage, sessionStorage, indexedDB)
  bindStorageAPIs(env, { origin: pageOrigin ?? 'https://localhost', diskPath: storageDir });

  // Fullscreen API (methods on Element via global)
  const fullscreen = createFullscreenAPIMethods();
  env.setLocal('fullscreenElement', fullscreen.fullscreenElement);

  // Selection API — window.getSelection()
  const selectionObj = createSelectionObject();
  windowObj.properties.set('getSelection', {
    value: createNativeFunction('getSelection', () => selectionObj),
    writable: true, enumerable: true, configurable: true,
  });
  env.setLocal('getSelection', createNativeFunction('getSelection', () => selectionObj));

  // document.createRange()
  docBinding.properties.set('createRange', {
    value: createNativeFunction('createRange', () => createRangeObject()),
    writable: true, enumerable: true, configurable: true,
  });

  // document.createTreeWalker()
  docBinding.properties.set('createTreeWalker', { value: createTreeWalkerObject(), writable: true, enumerable: true, configurable: true });

  // document.createNodeIterator()
  docBinding.properties.set('createNodeIterator', { value: createNodeIteratorObject(), writable: true, enumerable: true, configurable: true });

  // document.elementFromPoint / elementsFromPoint
  docBinding.properties.set('elementFromPoint', {
    value: createNativeFunction('elementFromPoint', (_this, args) => {
      // In a real browser, this hits the layout engine; return null for now
      return null;
    }),
    writable: true, enumerable: true, configurable: true,
  });
  docBinding.properties.set('elementsFromPoint', {
    value: createNativeFunction('elementsFromPoint', () => createArray([])),
    writable: true, enumerable: true, configurable: true,
  });

  // Bind all Web APIs (crypto, BroadcastChannel, streams, WASM, WebGPU, WebXR, etc.)
  bindWebAPIs(env, docBinding, eventLoop);

  // The shared built-in prototypes as set up; what this page's scripts add to them goes when the page does.
  env.onDispose(snapshotSharedPrototypes());
  env.onDispose(clearElementAnimations);
  env.onDispose(installCustomElementReactions(domTree));
  return env;
}
