/**
 * Proxy (ECMA-262 §10.5, §28.2): every trap through the interpreter's own paths, Reflect as the traps' default,
 * a Vue-3-style reactive object, and the patterns Piano's SDK (BBC) runs. See doc/2026-12-06-nova-proxy.md.
 */
import { describe, expect, it } from 'vitest';
import { runJS, createGlobalEnv } from '../src/browser/js/index';
import { EventLoop } from '../src/browser/js/event-loop';
import { toString } from '../src/browser/js/values';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';

const run = (src: string) => {
  const domTree = new DomTree();
  const doc = domTree.buildFromHtml((new HtmlParser().parse('<html><body></body></html>') as unknown as { document: never }).document);
  const env = createGlobalEnv(doc as never, domTree as never, new EventLoop());
  const r = runJS(src, { document: doc, domTree, globalEnv: env } as never);
  if (r.error) throw new Error('script error: ' + r.error.message);
  return toString(r.value as never);
};

describe('Proxy global', () => {
  it('exists, makes objects, and rejects non-object targets and handlers', () => {
    expect(run('[typeof Proxy, typeof Proxy.revocable, typeof new Proxy({}, {}), typeof new Proxy(function () {}, {})].join()')).toBe('function,function,object,function');
    expect(run('var errs = []; [[1, {}], [{}, null], ["s", {}]].forEach(function (a) { try { new Proxy(a[0], a[1]); errs.push("no"); } catch (e) { errs.push(e instanceof TypeError); } }); errs.join()'))
      .toBe('true,true,true');
  });
  it('without traps it forwards everything to the target, built-ins included', () => {
    expect(run(`var t = { a: 1, arr: [1, 2] }; var p = new Proxy(t, {});
      p.b = 2; p.a++; delete p.arr;
      var keys = []; for (var k in p) keys.push(k);
      var ap = new Proxy([1, 2, 3], {});
      [t.a, t.b, 'arr' in t, 'b' in p, keys.join(), Object.keys(p).join(), JSON.stringify(p), Array.isArray(ap), ap.length,
       ap.map(function (x) { return x * 2; }).join(), ap.push(4), ap.length, Object.prototype.toString.call(ap)].join('|')`))
      .toBe('2|2|false|true|a,b|a,b|{"a":2,"b":2}|true|3|2,4,6|4|4|[object Array]');
  });
  it('Proxy.revocable: every operation on a revoked proxy throws a TypeError', () => {
    expect(run(`var r = Proxy.revocable({ a: 1 }, {}); var before = r.proxy.a; r.revoke(); var errs = [];
      [function () { return r.proxy.a; }, function () { r.proxy.a = 2; }, function () { return 'a' in r.proxy; },
       function () { delete r.proxy.a; }, function () { return Object.keys(r.proxy); }, function () { for (var k in r.proxy) {} }]
        .forEach(function (f) { try { f(); errs.push('no'); } catch (e) { errs.push(e instanceof TypeError); } });
      var fr = Proxy.revocable(function () { return 1; }, {}); fr.revoke();
      try { fr.proxy(); errs.push('no'); } catch (e) { errs.push(e instanceof TypeError); }
      before + '|' + errs.join() + '|' + typeof r.proxy`)).toBe('1|true,true,true,true,true,true,true|object');
  });
});

describe('Proxy traps', () => {
  it('get: (target, key, receiver) for every read, symbol keys as symbols, destructuring included', () => {
    expect(run(`var log = []; var target = { a: 1 }; var s = Symbol('s'); target[s] = 'S';
      var p = new Proxy(target, { get: function (t, k, r) { log.push(typeof k === 'symbol' ? 'sym' : k); return k === 'virtual' ? 'v:' + (r === p) + ':' + (t === target) : Reflect.get(t, k, r); } });
      var d = (function () { var { a, virtual } = p; return a + virtual; })();
      [p.a, p['virtual'], p[s], String(p.missing), d, p?.a, log.join()].join('|')`))
      .toBe('1|v:true:true|S|undefined|1v:true:true|1|a,virtual,a,virtual,sym,missing,a');
  });
  it('get: a trap inherited by the handler works; without one, getters run on the proxy', () => {
    expect(run('class H { get(t, k) { return k.toUpperCase(); } } new Proxy({}, new H()).abc')).toBe('ABC');
    expect(run('var t = { n: 1, get who() { return this === p; } }; var p = new Proxy(t, {}); p.who')).toBe('true');
  });
  it('set: plain, compound and update assignments; a false answer is ignored in sloppy code', () => {
    expect(run(`var log = []; var t = { n: 1 };
      var p = new Proxy(t, { set: function (tt, k, v, r) { log.push(k + '=' + v + ':' + (r === p)); tt[k] = v * 10; return true; } });
      p.n = 2; p.n += 1; p.n++; p['x'] = 5; var r = (p.y = 7);
      var q = new Proxy({}, { set: function () { return false; } }); q.a = 1;
      [t.n, t.x, t.y, r, String(q.a), log.join()].join('|')`))
      .toBe('2110|50|70|7|undefined|n=2:true,n=21:true,n=211:true,x=5:true,y=7:true');
  });
  it('has: `in`, Reflect.has and a proxy on the prototype chain', () => {
    expect(run(`var p = new Proxy({ real: 1 }, { has: function (t, k) { return k === 'fake' || k in t; } });
      var child = Object.create(p);
      ['fake' in p, 'real' in p, 'nope' in p, Reflect.has(p, 'fake'), 'fake' in child].join()`)).toBe('true,true,false,true,true');
  });
  it('deleteProperty: `delete` and Reflect.deleteProperty answer with the trap', () => {
    expect(run(`var log = []; var t = { a: 1, b: 2 };
      var p = new Proxy(t, { deleteProperty: function (tt, k) { log.push(k); if (k === 'b') return false; delete tt[k]; return true; } });
      [delete p.a, delete p.b, 'a' in t, 'b' in t, Reflect.deleteProperty(p, 'a'), log.join()].join()`)).toBe('true,false,false,true,true,a,b,a');
  });
  it('ownKeys and getOwnPropertyDescriptor: Object.keys, for-in, getOwnPropertyNames, Reflect.ownKeys', () => {
    expect(run(`var p = new Proxy({}, {
        ownKeys: function () { return ['x', 'y', 'hidden']; },
        getOwnPropertyDescriptor: function (t, k) { return { value: k.toUpperCase(), enumerable: k !== 'hidden', configurable: true }; } });
      var forin = []; for (var k in p) forin.push(k);
      var d = Object.getOwnPropertyDescriptor(p, 'x');
      [Object.keys(p).join(), forin.join(), Object.getOwnPropertyNames(p).join(), Reflect.ownKeys(p).join(), d.value, d.enumerable,
       Object.getOwnPropertyDescriptor(p, 'hidden').enumerable].join('|')`)).toBe('x,y|x,y|x,y,hidden|x,y,hidden|X|true|false');
    expect(run(`var s = Symbol('k'); var p = new Proxy({}, { ownKeys: function () { return ['a', s]; },
        getOwnPropertyDescriptor: function () { return { value: 1, enumerable: true, configurable: true }; } });
      [Object.keys(p).join(), Reflect.ownKeys(p)[1] === s, Object.getOwnPropertyDescriptor(new Proxy({ a: 1 }, {}), 'a').value].join()`)).toBe('a,true,1');
  });
  it('defineProperty: Object.defineProperty, Reflect.defineProperty, and assignment without a set trap', () => {
    expect(run(`var log = [];
      var p = new Proxy({}, { defineProperty: function (t, k, d) { log.push(k + ':' + d.value); if (k === 'no') return false; return Reflect.defineProperty(t, k, d); } });
      Object.defineProperty(p, 'a', { value: 1, enumerable: true });
      var threw; try { Object.defineProperty(p, 'no', { value: 2 }); } catch (e) { threw = e instanceof TypeError; }
      var refl = Reflect.defineProperty(p, 'no', { value: 3 });
      p.b = 4;
      [p.a, threw, refl, p.b, Object.keys(p).join(), log.join()].join('|')`)).toBe('1|true|false|4|a,b|a:1,no:2,no:3,b:4');
  });
  it('getPrototypeOf: Object.getPrototypeOf and Reflect.getPrototypeOf', () => {
    expect(run(`var proto = { hello: function () { return 'hi'; } };
      var p = new Proxy({}, { getPrototypeOf: function () { return proto; } });
      var q = new Proxy(Object.create(proto), {});
      [Object.getPrototypeOf(p) === proto, Reflect.getPrototypeOf(p) === proto, Object.getPrototypeOf(q) === proto, q.hello()].join()`))
      .toBe('true,true,true,hi');
  });
  it('apply: direct, method, call/apply, Reflect.apply and built-in callbacks all reach the trap', () => {
    expect(run(`var calls = []; function add(a, b) { return a + b; }
      var p = new Proxy(add, { apply: function (t, self, args) { calls.push((self && self.tag) + '/' + args.length); return t.apply(self, args) * 10; } });
      var o = { tag: 'o', m: p };
      [typeof p, p(1, 2), o.m(2, 3), p.call({ tag: 'c' }, 1, 1), p.apply({ tag: 'a' }, [2, 2]), Reflect.apply(p, { tag: 'r' }, [3, 3]),
       [5].map(p).join(), p.name, p.length, calls.join()].join('|')`))
      .toBe('function|30|50|20|40|60|50|add|2|undefined/2,o/2,c/2,a/2,r/2,undefined/3');
  });
  it('construct: `new` reaches the trap with new.target; without one the target is constructed', () => {
    expect(run(`class Point { constructor(x) { this.x = x; } }
      var seen; var P = new Proxy(Point, { construct: function (t, args, nt) { seen = (nt === P) + ':' + args.length; var o = new t(args[0] * 2); o.via = 'trap'; return o; } });
      var pt = new P(5); var Q = new Proxy(Point, {}); var q = new Q(7);
      var bad = new Proxy(Point, { construct: function () { return 1; } });
      var err; try { new bad(); } catch (e) { err = e instanceof TypeError; }
      function F(a) { this.a = a; } var FP = new Proxy(F, {});
      [pt.x, pt.via, seen, pt instanceof Point, q.x, q instanceof Point, q instanceof Q, err, typeof P, new FP(3).a, Reflect.construct(FP, [4]).a].join()`))
      .toBe('10,trap,true:1,true,7,true,true,true,function,3,4');
  });
  it('a proxy whose target is a proxy: traps forward through Reflect, trapless levels pass through', () => {
    expect(run(`var log = [];
      var inner = new Proxy({ v: 1 }, { get: function (t, k, r) { log.push('inner:' + k); return Reflect.get(t, k, r); } });
      var outer = new Proxy(inner, { get: function (t, k, r) { log.push('outer:' + k); return Reflect.get(t, k, r); } });
      var bare = new Proxy(inner, {});
      [outer.v, bare.v, log.join()].join('|')`)).toBe('1|1|outer:v,inner:v,inner:v');
  });
});

describe('Reflect as the traps\' default', () => {
  it('Reflect.set honours the receiver, setters, array length and index growth', () => {
    expect(run(`var o = { set v(x) { this.got = x; } }; var r = {}; Reflect.set(o, 'v', 5, r);
      var a = [1, 2, 3]; Reflect.set(a, 'length', 1); var b = [1]; Reflect.set(b, '3', 9);
      var ro = {}; Object.defineProperty(ro, 'k', { value: 1, writable: false });
      [r.got, 'got' in o, a.length + ':' + a.join() + ':' + ('2' in a), b.length, Reflect.set(ro, 'k', 2), ro.k].join('|')`)).toBe('5|false|1:1:false|4|false|1');
  });
  it('Reflect.get reaches Object.prototype; Reflect.ownKeys gives symbols', () => {
    expect(run('var s = Symbol("q"); var o = {}; o[s] = 1; [Reflect.get({}, "toString") === Object.prototype.toString, Reflect.ownKeys(o)[0] === s].join()')).toBe('true,true');
  });
});

describe('Vue-3-style reactivity', () => {
  // track() on get/has/ownKeys, trigger() on set/deleteProperty: the shape of @vue/reactivity's mutableHandlers.
  const REACTIVE = `
    var targetMap = new WeakMap(), activeEffect = null, ITERATE = Symbol('iterate'), proxies = new WeakMap();
    function track(t, k) { if (!activeEffect) return; var deps = targetMap.get(t); if (!deps) targetMap.set(t, deps = new Map());
      var dep = deps.get(k); if (!dep) deps.set(k, dep = new Set()); dep.add(activeEffect); }
    function trigger(t, k) { var deps = targetMap.get(t); var dep = deps && deps.get(k); if (dep) new Set(dep).forEach(function (e) { e(); }); }
    function reactive(obj) {
      var existing = proxies.get(obj); if (existing) return existing;
      var p = new Proxy(obj, {
        get: function (t, k, r) { if (k === '__v_raw') return t; track(t, k); var v = Reflect.get(t, k, r); return v !== null && typeof v === 'object' ? reactive(v) : v; },
        set: function (t, k, v, r) { var had = Array.isArray(t) && /^\\d+$/.test(k) ? Number(k) < t.length : Object.prototype.hasOwnProperty.call(t, k);
          var old = t[k]; var ok = Reflect.set(t, k, v, r);
          if (!had) { trigger(t, k); trigger(t, ITERATE); if (Array.isArray(t)) trigger(t, 'length'); } else if (old !== v) trigger(t, k);
          return ok; },
        has: function (t, k) { track(t, k); return Reflect.has(t, k); },
        deleteProperty: function (t, k) { var had = Object.prototype.hasOwnProperty.call(t, k); var ok = Reflect.deleteProperty(t, k);
          if (had && ok) { trigger(t, k); trigger(t, ITERATE); } return ok; },
        ownKeys: function (t) { track(t, ITERATE); return Reflect.ownKeys(t); }
      });
      proxies.set(obj, p); return p;
    }
    function effect(fn) { var e = function () { var prev = activeEffect; activeEffect = e; try { fn(); } finally { activeEffect = prev; } }; e(); }
  `;
  it('get tracks, set triggers: direct, nested, through a getter (receiver) and by ++ / +=', () => {
    expect(run(REACTIVE + `
      var state = reactive({ count: 0, user: { name: 'a' }, get double() { return this.count * 2; } });
      var seen = [];
      effect(function () { seen.push(state.count + ':' + state.user.name + ':' + state.double); });
      state.count = 1; state.user.name = 'b'; state.count++; state.count += 1; state.count = 4; state.count = 4;
      [seen.join(' '), state.__v_raw.count, state.user === state.user].join('|')`))
      .toBe('0:a:0 1:a:2 1:b:2 2:b:4 3:b:6 4:b:8|4|true');
  });
  it('key iteration, `in` and delete are tracked; arrays grow and shrink through Reflect.set', () => {
    expect(run(REACTIVE + `
      var bag = reactive({ a: 1 }); var keys = [], has = [];
      effect(function () { var ks = []; for (var k in bag) ks.push(k); keys.push(Object.keys(bag).join() + '/' + ks.join()); });
      effect(function () { has.push('z' in bag); });
      bag.b = 2; bag.z = 3; delete bag.a; bag.b = 5;
      var list = reactive([1, 2]); var lens = [];
      effect(function () { lens.push(list.length + ':' + list.join()); });
      list[2] = 3; list.length = 1;
      [keys.join(' '), has.join(), lens.join(' ')].join('|')`))
      .toBe('a/a a,b/a,b a,b,z/a,b,z b,z/b,z|false,true|2:1,2 3:1,2,3 1:1');
  });
});

describe('Piano SDK patterns (cdn.tinypass.com/api/tinypass.min.js)', () => {
  it('passes the SDK\'s feature test', () => {
    expect(run('var why = "ok"; try { if ("undefined" == typeof Proxy) throw new Error("The browser cannot Proxy"); } catch (e) { why = e.message; } why')).toBe('ok');
  });
  it('a tsyringe-style delayed proxy forwards every trap to Reflect on a lazily built object', () => {
    expect(run(`function Delayed(wrap) { this.wrap = wrap; this.reflectMethods = ['get', 'getPrototypeOf', 'setPrototypeOf', 'getOwnPropertyDescriptor', 'defineProperty', 'has', 'set', 'deleteProperty', 'apply', 'construct', 'ownKeys']; }
      Delayed.prototype.createProxy = function (create) { var t = this, init = false, value;
        return new Proxy({}, this.createHandler(function () { if (!init) { value = create(t.wrap()); init = true; } return value; })); };
      Delayed.prototype.createHandler = function (delayed) { var h = {};
        this.reflectMethods.forEach(function (name) { h[name] = function () { var args = Array.prototype.slice.call(arguments); args[0] = delayed(); return Reflect[name].apply(null, args); }; });
        return h; };
      var made = 0; function Service() { made++; this.n = 41; } Service.prototype.inc = function () { return ++this.n; };
      var svc = new Delayed(function () { return Service; }).createProxy(function (C) { return new C(); });
      [made, svc.inc(), svc.n, 'n' in svc, Object.keys(svc).join(), made].join()`)).toBe('0,42,42,true,n,1');
  });
  it('the chainable no-op proxy and the apply-trapped resolve', () => {
    expect(run(`var z = function () { return J; };
      var J = new Proxy({}, { get: function (e, n, t) { return 'isv' === n || z; }, apply: function () { return J; } });
      var q = { reg: {}, isRegistered: function (k) { return k in this.reg; }, register: function (k, v) { this.reg[k] = v; },
        resolve: function (k) { return 'resolved:' + k + ':' + this.reg[k]; } };
      q.resolve = new Proxy(q.resolve, { apply: function (fn, self, args) { if (q.isRegistered(args[0])) return Reflect.apply(fn, self, args);
        q.register(args[0], 'stub'); return q.resolve(args[0]); } });
      [J.isv, typeof J.anything, J.foo().bar().isv, J.a.b === undefined, q.resolve('x')].join()`)).toBe('true,function,true,true,resolved:x:stub');
  });
});
