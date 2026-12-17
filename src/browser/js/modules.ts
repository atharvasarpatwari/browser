import { Lexer } from './lexer';
import { Parser } from './parser';
import { Interpreter } from './interpreter';
import type * as AST from './ast';
import { Environment, createObject, createNativeFunction, type JSObject, type JSValue } from './values';
import type { EventLoop } from './event-loop';
import { createPromiseObj, fulfillPromise, rejectPromise } from './promise';

/**
 * ES modules for page scripts (`<script type="module">`, `import`, `export`, `import()`, `import.meta`).
 * They used to run as classic scripts with their `import` lines skipped, so every imported name was undefined and the
 * imported files were never fetched (GitHub: `i.C(o)` on webpack's runtime, MDN `e.C`, Apple "Cannot access 'g'").
 *
 * As in browsers: the whole graph is fetched first; then every module is instantiated (its functions exist, its
 * let/const/class are in their dead zone, its imports are live bindings to the exporting module); then modules run
 * once each, dependencies first. An import cycle therefore works, and reading a binding that is not initialised yet
 * throws "Cannot access … before initialization".
 */

type ExportEntry =
  | { kind: 'local'; local: string }
  | { kind: 'reexport'; url: string; name: string }
  | { kind: 'namespace'; url: string };

interface ModuleRecord {
  readonly url: string;
  /** What its specifiers resolve against: its own address, or the page for an inline module. */
  readonly base: string;
  readonly body: AST.Statement[];
  readonly env: Environment;
  /** Resolved addresses of the modules this one imports or re-exports from, in source order. */
  readonly requests: string[];
  readonly exports: Map<string, ExportEntry>;
  /** `export * from …` sources. */
  readonly stars: string[];
  status: 'loaded' | 'instantiated' | 'evaluating' | 'evaluated' | 'failed';
  error?: unknown;
  namespace?: JSObject;
  /** Settles when a body with top-level await finishes. */
  done?: Promise<void>;
}

/** The most modules one page may load (a runaway graph stops here). */
const MAX_MODULES = 600;

export interface ModuleLoaderOptions {
  /** The page's address: inline modules resolve against it, and it is their import.meta.url. */
  readonly baseUrl: string;
  /** Fetches a module's source (rejects or returns '' when it cannot). */
  readonly fetchSource: (url: string) => Promise<string>;
  /** `<script type="importmap">` imports: bare specifier (or prefix ending in '/') → address. */
  readonly importMap?: Record<string, string>;
}

export class ModuleLoader {
  private readonly records = new Map<string, Promise<ModuleRecord>>();
  private readonly loaded = new Map<string, ModuleRecord>();
  private interpreter: Interpreter | null = null;
  private inlineCount = 0;

  constructor(private readonly globalEnv: Environment, private readonly eventLoop: EventLoop, private readonly options: ModuleLoaderOptions) {
    globalEnv.moduleLoader = this;
  }

  /**
   * Runs one `<script type="module">`: an external address, or inline source. Throws the module's error. A body
   * with top-level await is not waited for (the page goes on, as in browsers); its later error goes to `onLateError`.
   */
  async runScript(url: string | null, inlineSource?: string, onLateError?: (err: unknown) => void): Promise<void> {
    const root = url === null
      ? this.fromSource(`${this.options.baseUrl}#module-${++this.inlineCount}`, inlineSource ?? '', this.options.baseUrl)
      : await this.load(url);
    await this.loadGraph(root);
    this.instantiate(root);
    this.evaluate(root);
    root.done?.catch((err) => onLateError?.(err));
  }

  /** `import(specifier)` from code in module `referrer` (or a classic script: null). */
  importDynamic(specifier: string, referrer: string | null): JSValue {
    const promise = createPromiseObj(this.eventLoop);
    (async () => {
      const url = this.resolve(specifier, referrer ?? this.options.baseUrl);
      const rec = await this.load(url);
      await this.loadGraph(rec);
      this.instantiate(rec);
      this.evaluate(rec);
      await rec.done;
      return this.namespaceOf(rec);
    })().then(
      (ns) => fulfillPromise(promise, ns),
      (err) => rejectPromise(promise, this.errorValue(err)),
    );
    return promise;
  }

  // ── Fetch and parse ───────────────────────────────────────────────────

  private load(url: string): Promise<ModuleRecord> {
    let pending = this.records.get(url);
    if (!pending) {
      if (this.records.size >= MAX_MODULES) return Promise.reject(new Error(`Too many modules (over ${MAX_MODULES}): ${url}`));
      (globalThis as any).__modlog?.('fetch ' + url);
      pending = this.options.fetchSource(url).then((source) => {
        (globalThis as any).__modlog?.('fetched ' + url + ' ' + (source ? source.length : 0));
        if (!source) throw new TypeError(`Failed to fetch module script: ${url}`);
        return this.fromSource(url, source, url);
      });
      this.records.set(url, pending);
    }
    return pending;
  }

  /** Parses a module (its errors propagate) and records its imports and exports. */
  private fromSource(url: string, source: string, base: string): ModuleRecord {
    let body: AST.Statement[];
    // The failing file is named: an error in a dependency was reported against the page's entry script.
    try { body = new Parser([], new Lexer(source)).parse().body; } catch (err) { throw new SyntaxError(`${err instanceof Error ? err.message : String(err)} (in ${url})`); }
    const env = new Environment(this.globalEnv);
    env.markFunctionScope(); // a module's `var` stays in the module
    env.setLocal('this', undefined);
    env.moduleUrl = base;
    const requests: string[] = [];
    const exports = new Map<string, ExportEntry>();
    const stars: string[] = [];
    const request = (spec: string): string => {
      const resolved = this.resolve(spec, base);
      if (!requests.includes(resolved)) requests.push(resolved);
      return resolved;
    };
    for (const st of body) {
      switch (st.type) {
        case 'ImportDeclaration': request(st.source); break;
        case 'ExportAllDeclaration': {
          const from = request(st.source);
          if (st.exported) exports.set(st.exported, { kind: 'namespace', url: from });
          else stars.push(from);
          break;
        }
        case 'ExportNamedDeclaration':
          if (st.declaration) for (const name of declaredNames(st.declaration)) exports.set(name, { kind: 'local', local: name });
          if (st.source) {
            const from = request(st.source);
            for (const sp of st.specifiers) exports.set(sp.exported, { kind: 'reexport', url: from, name: sp.local });
          } else {
            for (const sp of st.specifiers) exports.set(sp.exported, { kind: 'local', local: sp.local });
          }
          break;
        case 'ExportDefaultDeclaration': {
          const d = st.declaration;
          const local = (d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration') && d.id ? d.id.name : 'default';
          exports.set('default', { kind: 'local', local });
          break;
        }
        default: break;
      }
    }
    const rec: ModuleRecord = { url, base, body, env, requests, exports, stars, status: 'loaded' };
    this.loaded.set(url, rec);
    return rec;
  }

  /** Fetches every module the root depends on (each once; a cycle is fine: records exist before their imports load). */
  private async loadGraph(root: ModuleRecord): Promise<void> {
    const seen = new Set<string>([root.url]);
    let frontier: ModuleRecord[] = [root];
    while (frontier.length) {
      const next = frontier.flatMap((r) => r.requests.filter((u) => !seen.has(u) && (seen.add(u), true)));
      frontier = await Promise.all(next.map((u) => this.load(u)));
    }
  }

  private resolve(specifier: string, base: string): string {
    const map = this.options.importMap;
    if (map) {
      if (map[specifier]) return new URL(map[specifier]!, this.options.baseUrl).href;
      const prefix = Object.keys(map).filter((k) => k.endsWith('/') && specifier.startsWith(k)).sort((a, b) => b.length - a.length)[0];
      if (prefix) return new URL(map[prefix]! + specifier.slice(prefix.length), this.options.baseUrl).href;
    }
    const relative = /^(\.{0,2}\/)/.test(specifier);
    if (!relative && !/^[a-z][a-z0-9+.-]*:/i.test(specifier)) {
      throw new TypeError(`Failed to resolve module specifier "${specifier}": relative references must start with "/", "./" or "../"`);
    }
    return new URL(specifier, base).href;
  }

  // ── Link and run ──────────────────────────────────────────────────────

  private record(url: string): ModuleRecord {
    const rec = this.loaded.get(url);
    if (!rec) throw new TypeError(`Module not loaded: ${url}`);
    return rec;
  }

  private interp(): Interpreter {
    return (this.interpreter ??= new Interpreter(this.globalEnv, this.eventLoop));
  }

  /** Imports become live bindings, then declarations are hoisted, for the whole graph before anything runs. */
  private instantiate(rec: ModuleRecord): void {
    if (rec.status !== 'loaded') return;
    rec.status = 'instantiated';
    for (const st of rec.body) {
      if (st.type !== 'ImportDeclaration') continue;
      const dep = this.record(this.resolve(st.source, rec.base));
      for (const sp of st.specifiers) {
        if (sp.kind === 'namespace') rec.env.link(sp.local, () => this.namespaceOf(dep));
        else {
          const name = sp.kind === 'default' ? 'default' : sp.imported ?? sp.local;
          rec.env.link(sp.local, () => this.exportValue(dep, name, new Set()));
        }
      }
    }
    this.interp().instantiateModule(rec.body, rec.env);
    for (const url of rec.requests) this.instantiate(this.record(url));
  }

  /** Runs the module once, after the modules it imports (a cycle's module already running is not re-entered). */
  private evaluate(rec: ModuleRecord): void {
    if (rec.status === 'evaluated' || rec.status === 'evaluating') return;
    if (rec.status === 'failed') throw rec.error;
    rec.status = 'evaluating';
    try {
      for (const url of rec.requests) this.evaluate(this.record(url));
      (globalThis as any).__modlog?.('eval ' + rec.url);
      const pending = this.interp().evaluateModule(rec.body, rec.env);
      // ponytail: modules importing one with top-level await run without waiting for it; only the script's root,
      // and import(), wait.
      if (pending) {
        rec.done = pending.catch((err) => { this.fail(rec, err); throw err; });
        rec.done.catch(() => undefined); // nobody may await a dependency's: not an unhandled rejection
      }
      (globalThis as any).__modlog?.('done ' + rec.url);
      rec.status = 'evaluated';
    } catch (err) {
      this.fail(rec, err);
      throw err;
    }
  }

  private fail(rec: ModuleRecord, err: unknown): void {
    // Where it failed: the last statement run (it may be inside a function another module defined).
    // A page error object carries where it was first thrown; else the last statement run.
    const thrown = err && typeof err === 'object' && 'value' in err ? (err as { value: JSValue }).value : undefined;
    const line = thrown && typeof thrown === 'object' ? (thrown as JSObject).properties?.get('lineNumber')?.value : undefined;
    const column = thrown && typeof thrown === 'object' ? (thrown as JSObject).properties?.get('columnNumber')?.value : undefined;
    const at = typeof line === 'number' ? { line, column: typeof column === 'number' ? column : 0 } : this.interp().lastLoc;
    // Once: the same error is re-thrown by every module that imports the failed one.
    if (err instanceof Error && at && !/ \((in \S+|at line \d+:\d+, running \S+)\)$/.test(err.message)) {
      err.message += ` (at line ${at.line}:${at.column}, running ${rec.url})`;
    }
    rec.status = 'failed';
    rec.error = err;
  }

  private exportValue(rec: ModuleRecord, name: string, seen: Set<ModuleRecord>): JSValue {
    const entry = rec.exports.get(name);
    if (entry?.kind === 'local') return rec.env.get(entry.local);
    if (entry?.kind === 'reexport') return this.exportValue(this.record(entry.url), entry.name, seen);
    if (entry?.kind === 'namespace') return this.namespaceOf(this.record(entry.url));
    if (name !== 'default' && !seen.has(rec)) {
      seen.add(rec);
      for (const url of rec.stars) {
        const star = this.record(url);
        if (this.exportNames(star, new Set()).has(name)) return this.exportValue(star, name, seen);
      }
    }
    return undefined;
  }

  private exportNames(rec: ModuleRecord, seen: Set<ModuleRecord>): Set<string> {
    const names = new Set(rec.exports.keys());
    if (seen.has(rec)) return names;
    seen.add(rec);
    for (const url of rec.stars) for (const n of this.exportNames(this.record(url), seen)) if (n !== 'default') names.add(n);
    return names;
  }

  /** `import * as ns`: an object whose properties read the module's exports live. */
  private namespaceOf(rec: ModuleRecord): JSObject {
    if (rec.namespace) return rec.namespace;
    const ns = createObject(null);
    for (const name of [...this.exportNames(rec, new Set())].sort()) {
      ns.properties.set(name, {
        value: undefined, writable: true, enumerable: true, configurable: false,
        getter: createNativeFunction(name, () => this.exportValue(rec, name, new Set())),
      });
    }
    rec.namespace = ns;
    return ns;
  }

  private errorValue(err: unknown): JSValue {
    if (err && typeof err === 'object' && 'value' in err) return (err as { value: JSValue }).value; // a page `throw`
    const e = createObject(null);
    e.properties.set('name', { value: err instanceof Error ? err.name : 'Error', writable: true, enumerable: false, configurable: true });
    e.properties.set('message', { value: err instanceof Error ? err.message : String(err), writable: true, enumerable: false, configurable: true });
    return e;
  }
}

/** The names a `const/let/var`, function or class declaration binds. */
function declaredNames(d: AST.VariableDeclaration | AST.FunctionDeclaration | AST.ClassDeclaration): string[] {
  if (d.type !== 'VariableDeclaration') return d.id ? [d.id.name] : [];
  const out: string[] = [];
  const walk = (p: unknown): void => {
    const n = p as { type?: string; name?: string; left?: unknown; argument?: unknown; elements?: unknown[]; properties?: Array<{ value?: unknown; argument?: unknown }> } | null;
    if (!n) return;
    if (n.type === 'Identifier' && n.name) out.push(n.name);
    else if (n.type === 'AssignmentPattern') walk(n.left);
    else if (n.type === 'RestElement') walk(n.argument);
    else if (n.type === 'ArrayPattern') n.elements?.forEach(walk);
    else if (n.type === 'ObjectPattern') n.properties?.forEach((q) => walk(q.value ?? q.argument));
  };
  for (const decl of d.declarations) walk(decl.id);
  return out;
}
