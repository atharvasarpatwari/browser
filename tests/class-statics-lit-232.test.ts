/**
 * Class statics are inherited: `class B extends A` reads A's statics (`A.m = …`, `static m`, static methods and
 * getters), `Object.getPrototypeOf(B) === A`, and `super` in a static member is the parent class. Lit keeps
 * `elementProperties` / `__attributeToPropertyMap` this way, so MDN's Lit components threw "reading 'keys'"
 * (constructor) and "reading 'get'" (attributeChangedCallback). See doc/2026-12-05-nova-todo-sweep-crlf-statics-tla.md.
 */
import { describe, expect, it } from 'vitest';
import { runJS, createGlobalEnv } from '../src/browser/js/index';
import { EventLoop } from '../src/browser/js/event-loop';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';

function page(html = '<html><body><div id="root"></div></body></html>') {
  const domTree = new DomTree();
  const doc = domTree.buildFromHtml((new HtmlParser().parse(html) as unknown as { document: never }).document);
  const loop = new EventLoop();
  const env = createGlobalEnv(doc as never, domTree as never, loop);
  return (src: string) => {
    const r = runJS(src, { document: doc, domTree, globalEnv: env, eventLoop: loop } as never);
    if (r.error) throw new Error(r.error.message);
    return String((r.value as { value?: unknown })?.value ?? r.value);
  };
}

// The parts of Lit 3's ReactiveElement that depend on static inheritance, as published.
const REACTIVE_ELEMENT = `
  const { getPrototypeOf, getOwnPropertyNames, getOwnPropertySymbols } = Object;
  globalThis.litPropertyMetadata ??= new WeakMap();
  Symbol.metadata ??= Symbol("metadata");
  class RE extends HTMLElement {
    static get observedAttributes() { this.finalize(); return [...this.__attributeToPropertyMap.keys()]; }
    static createProperty(name, options = {}) { this.__prepare(); this.elementProperties.set(name, options); }
    static __prepare() {
      if (this.hasOwnProperty("elementProperties")) return;
      const superCtor = getPrototypeOf(this); superCtor.finalize();
      this.elementProperties = new Map(superCtor.elementProperties);
    }
    static finalize() {
      if (this.hasOwnProperty("finalized")) return;
      this.finalized = true; this.__prepare();
      if (this.hasOwnProperty("properties")) {
        const props = this.properties;
        for (const p of [...getOwnPropertyNames(props), ...getOwnPropertySymbols(props)]) this.createProperty(p, props[p]);
      }
      const metadata = this[Symbol.metadata];
      if (metadata != null) { const ps = litPropertyMetadata.get(metadata); if (ps !== undefined) for (const [p, o] of ps) this.elementProperties.set(p, o); }
      this.__attributeToPropertyMap = new Map();
      for (const [p] of this.elementProperties) this.__attributeToPropertyMap.set(p.toLowerCase(), p);
    }
    constructor() { super(); this.__saveInstanceProperties(); }
    __saveInstanceProperties() { for (const p of this.constructor.elementProperties.keys()) if (this.hasOwnProperty(p)) delete this[p]; }
    attributeChangedCallback(name) { window.acc = (window.acc || "") + name + "=" + this.constructor.__attributeToPropertyMap.get(name) + ";"; }
  }
  RE["elementProperties"] = new Map(); RE["finalized"] = new Map();
  class MdnSwitch extends RE { static properties = { open: { type: Boolean } }; }
  customElements.define("mdn-switch", MdnSwitch);
  document.getElementById("root").innerHTML = '<mdn-switch open></mdn-switch>';
  document.createElement("mdn-switch").setAttribute("open", "");
  [[...MdnSwitch.elementProperties.keys()].join("+"), window.acc].join("|")`;

describe('class statics', () => {
  it('are inherited, and the parent class is the subclass prototype', () => {
    const run = page();
    expect(run('class A { static f() { return 1; } static n = 2; } A.m = new Map([[1, 2]]); class B extends A {} [B.m.get(1), B.f(), B.n, Object.getPrototypeOf(B) === A, B.hasOwnProperty("m")].join()'))
      .toBe('2,1,2,true,false');
  });

  it('super in a static method or getter is the parent class; instance super is unchanged', () => {
    const run = page();
    expect(run('class A { static f() { return 1; } static get s() { return ["a"]; } m() { return 1; } } class B extends A { static f() { return super.f() + 1; } static get s() { return [...super.s, "b"]; } m() { return super.m() + 2; } } [B.f(), B.s.join(""), new B().m()].join()'))
      .toBe('2,ab,3');
  });

  it('a Lit-style element finalizes through observedAttributes and maps attributes to properties', () => {
    expect(page()(REACTIVE_ELEMENT)).toBe('open|open=open;open=open;');
  });
});
