/**
 * Custom elements are built from their class: createElement, upgrade on define, elements inserted later, and the
 * connected / disconnected / attributeChanged callbacks. Turbo's `createElement("turbo-frame").delegate` was
 * undefined, which stopped GitHub's core bundle. See doc/2026-11-25-nova-custom-elements.md.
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
  const run = (src: string) => {
    const r = runJS(src, { document: doc, domTree, globalEnv: env, eventLoop: loop } as never);
    if (r.error) throw new Error(r.error.message);
    return String((r.value as { value?: unknown })?.value ?? r.value);
  };
  return { run, env };
}

describe('custom elements', () => {
  it('createElement builds the class: constructor state, methods, DOM behaviour and instanceof', () => {
    const { run } = page();
    run(`class FrameController { constructor(el) { this.el = el; } requestErrored() { return "handled"; } }
         class FrameElement extends HTMLElement { constructor() { super(); this.delegate = new FrameController(this); } get src() { return this.getAttribute("src"); } }
         customElements.define("turbo-frame", FrameElement);`);
    expect(run(`var f = document.createElement("turbo-frame"); f.setAttribute("src", "/x");
      [typeof f.delegate, f.delegate.el === f, Object.getPrototypeOf(f.delegate).requestErrored ? "proto" : "none", f.src, f instanceof FrameElement, f instanceof HTMLElement, f.tagName].join()`))
      .toBe('object,true,proto,/x,true,true,TURBO-FRAME');
    expect(run('document.getElementById("root").appendChild(f); document.querySelector("turbo-frame") === f')).toBe('true');
  });

  it('define() upgrades elements already in the document and connects them', () => {
    const { run } = page('<html><body><x-greet id="g" name="Ada"></x-greet></body></html>');
    run(`window.log = []; class XGreet extends HTMLElement { static get observedAttributes() { return ["name"]; }
           connectedCallback() { log.push("connected"); this.textContent = "Hi " + this.getAttribute("name"); }
           attributeChangedCallback(n, o, v) { log.push(n + ":" + o + ">" + v); } }
         customElements.define("x-greet", XGreet);`);
    expect(run('[document.getElementById("g") instanceof XGreet, document.getElementById("g").textContent, log.join("|")].join()'))
      .toBe('true,Hi Ada,name:null>Ada|connected');
    run('document.getElementById("g").setAttribute("name", "Grace"); document.getElementById("g").setAttribute("other", "1");');
    expect(run('log.join("|")')).toBe('name:null>Ada|connected|name:Ada>Grace');
  });

  it('elements inserted later are upgraded; removal disconnects', () => {
    const { run } = page();
    run(`window.log = []; customElements.define("x-item", class extends HTMLElement { connectedCallback() { log.push("in:" + this.id); } disconnectedCallback() { log.push("out:" + this.id); } });
         document.getElementById("root").innerHTML = '<p><x-item id="a"></x-item></p>';
         var b = document.createElement("x-item"); b.id = "b"; document.body.appendChild(b); b.remove();`);
    expect(run('log.join()')).toBe('in:a,in:b,out:b');
  });
});

describe('shims GitHub loads around custom elements', () => {
  it('the native shim (HTMLElement replaced by a Reflect.construct wrapper) and a wrapped prototype attachShadow work', () => {
    const { run } = page();
    run(`(function(){ var e = HTMLElement; window.HTMLElement = ({ HTMLElement: function(){ return Reflect.construct(e, [], this.constructor); } }).HTMLElement; HTMLElement.prototype = e.prototype; HTMLElement.prototype.constructor = HTMLElement; Object.setPrototypeOf(HTMLElement, e); })();
         (function(){ var i = HTMLElement.prototype.attachShadow; HTMLElement.prototype.attachShadow = function (o) { var n = i.call(this, o); n.wrapped = true; return n; }; })();
         class XCard extends HTMLElement { constructor() { super(); this.root = this.attachShadow({ mode: "open" }); this.root.innerHTML = "<b>in</b>"; } }
         customElements.define("x-card", XCard);`);
    expect(run('var c = document.createElement("x-card"); [c instanceof XCard, c.root === c.shadowRoot, c.root.wrapped, c.root.host === c, c.shadowRoot.querySelector("b").textContent, c.tagName].join()'))
      .toBe('true,true,true,true,in,X-CARD');
  });

  it('Reflect.construct builds with the given prototype', () => {
    const { run } = page();
    expect(run('function A(x) { this.x = x; } function B() {} B.prototype = Object.create(A.prototype); B.prototype.who = function () { return "B"; }; var o = Reflect.construct(A, [5], B); [o.x, o.who(), o instanceof B, o instanceof A].join()')).toBe('5,B,true,true');
  });
});

describe('a loop head does not shadow an outer name early', () => {
  it('function(e){ e.a; for (const e of …) } reads the parameter (no dead zone)', () => {
    const { run } = page();
    expect(run('function k(e) { var x = e.a; for (const e of [1, 2]) { x += e; } for (let e in { z: 1 }) { x += e; } return x; } k({ a: 7 })')).toBe('10z');
  });
});

describe('Babel subclassing through Reflect.construct', () => {
  it('_isNativeReflectConstruct + _createSuper builds a working subclass instance', () => {
    const { run } = page();
    expect(run(`function _isNative() { if (typeof Reflect === "undefined" || !Reflect.construct) return false; try { Boolean.prototype.valueOf.call(Reflect.construct(Boolean, [], function () {})); return true; } catch (e) { return false; } }
      function Animal(name) { this.name = name; } Animal.prototype.speak = function () { return this.name + " speaks"; };
      function Dog() { var NewTarget = this.constructor; var r = _isNative() ? Reflect.construct(Animal, arguments, NewTarget) : Animal.apply(this, arguments) || this; r.dog = true; return r; }
      Dog.prototype = Object.create(Animal.prototype, { constructor: { value: Dog, writable: true, configurable: true } });
      Dog.prototype.bark = function () { return "woof"; };
      var d = new Dog("Rex"); [_isNative(), d.name, d.speak(), d.bark(), d.dog, d instanceof Dog, d instanceof Animal].join()`))
      .toBe('true,Rex,Rex speaks,woof,true,true,true');
  });
});
