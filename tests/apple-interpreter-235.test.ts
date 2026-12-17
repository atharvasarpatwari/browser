/**
 * Two interpreter bugs behind Apple's homepage errors on Android.
 * - Assignment evaluation order: the right side was evaluated before the target, so Apple's localeswitcher
 *   (`(e=e||{}).renderer=e.renderer||a`) read `e.renderer` while `e` was still undefined ("reading 'renderer'"),
 *   and `||=` / `&&=` / `??=` always evaluated (and assigned) their right side.
 * - `'prototype' in fn` was true for every function, so Preact's `'prototype' in H && H.prototype.render`
 *   threw "reading 'render'" on an arrow-function component (Apple's global header).
 */
import { describe, expect, it } from 'vitest';
import { runJS, createGlobalEnv } from '../src/browser/js/index';
import { EventLoop } from '../src/browser/js/event-loop';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';

function run(src: string): string {
  const domTree = new DomTree();
  const doc = domTree.buildFromHtml((new HtmlParser().parse('<html><head></head><body></body></html>') as unknown as { document: never }).document);
  const loop = new EventLoop();
  const env = createGlobalEnv(doc as never, domTree as never, loop);
  const r = runJS(src, { document: doc, domTree, globalEnv: env, eventLoop: loop } as never);
  if (r.error) return 'ERR ' + r.error.message;
  return String((r.value as { value?: unknown })?.value ?? r.value);
}

describe('assignment evaluation order', () => {
  it('evaluates the target object before the right side (Apple localeswitcher)', () => {
    expect(run('function f(e){ (e=e||{}).renderer=e.renderer||"default"; return e.renderer } f()')).toBe('default');
    expect(run('var log=[]; function o(){ log.push("obj"); return {} } function k(){ log.push("key"); return "p" } function v(){ log.push("val"); return 1 }'
      + ' o().x = v(); o()[k()] = v(); log.join()')).toBe('obj,val,obj,key,val');
  });

  it('reads the current value before the right side of a compound assignment', () => {
    expect(run('var x = 1; x += (x = 5, 1); x')).toBe('2');
    expect(run('var o = {a: 1}; o.a += (o.a = 10, 1); o.a')).toBe('2');
    expect(run('var s = "a"; s += (s = "z", "b"); s')).toBe('ab');
  });

  it('||=, &&= and ??= skip the right side, and the assignment, when the target already decides', () => {
    expect(run('var n = 0; var o = {t: 1, f: 0, z: 0}; o.t ||= (n++, 5); o.f &&= (n++, 5); o.z ??= (n++, 5);'
      + ' var y = "kept"; y ||= (n++, "no"); [n, o.t, o.f, o.z, y].join()')).toBe('0,1,0,0,kept');
    expect(run('var sets = 0; var o = { get p(){ return 1 }, set p(v){ sets++ } }; o.p ||= 2; o.p ??= 3; sets')).toBe('0');
    expect(run('var o = {}; o.a ??= 7; o.b ||= 8; var c = 1; c &&= 9; [o.a, o.b, c].join()')).toBe('7,8,9');
  });

  it('still evaluates the right side when the target is not an object', () => {
    expect(run('var log = []; var u; u.x = (log.push("rhs"), 1); log.join()')).toBe('rhs');
  });
});

describe('functions without a prototype', () => {
  it('arrow and async functions have none; functions, classes and generators keep theirs', () => {
    expect(run('var a = () => 1, b = async function(){}, c = async () => 1;'
      + ' ["prototype" in a, "prototype" in b, "prototype" in c, typeof a.prototype, typeof b.prototype].join()')).toBe('false,false,false,undefined,undefined');
    expect(run('function f(){} class K {}; var g = function*(){}, h = async function*(){};'
      + ' ["prototype" in f, "prototype" in K, "prototype" in g, "prototype" in h, f.prototype.constructor === f].join()')).toBe('true,true,true,true,true');
    expect(run('var a = () => 1; a.prototype = {x: 1}; ["prototype" in a, a.prototype.x].join()')).toBe('true,1');
  });

  it('renders an arrow-function component the way Preact checks it', () => {
    expect(run('function render(H, p){ return "prototype" in H && H.prototype.render ? new H(p).render() : H(p) }'
      + ' class Klass { constructor(p){ this.p = p } render(){ return "class:" + this.p.x } }'
      + ' var Arrow = ({x}) => "arrow:" + x;'
      + ' [render(Klass, {x: 1}), render(Arrow, {x: 2}), render(function Fn(p){ return "fn:" + p.x }, {x: 3})].join()')).toBe('class:1,arrow:2,fn:3');
  });
});
