/**
 * BBC's dotcom-bootstrap (webpack style-loader, insert: "head") threw "Couldn't find a style target":
 * document.querySelector searched from <body>, so head, title, meta and html itself were never found
 * (querySelectorAll already searched from <html>).
 */
import { expect, it } from 'vitest';
import { runJS, createGlobalEnv } from '../src/browser/js/index';
import { EventLoop } from '../src/browser/js/event-loop';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';

it('document.querySelector finds elements in <head> and <html> itself', () => {
  const domTree = new DomTree();
  const doc = domTree.buildFromHtml((new HtmlParser().parse('<html><head><title>t</title><meta name="d" content="x"></head><body><p>hi</p></body></html>') as unknown as { document: never }).document);
  const loop = new EventLoop();
  const env = createGlobalEnv(doc as never, domTree as never, loop);
  const run = (src: string) => { const r = runJS(src, { document: doc, domTree, globalEnv: env, eventLoop: loop } as never); if (r.error) throw new Error(r.error.message); return String((r.value as { value?: unknown })?.value ?? r.value); };
  expect(run('[document.querySelector("head") === document.head, document.querySelector("title").textContent, document.querySelector("meta[name=d]").getAttribute("content"), document.querySelector("html") === document.documentElement, document.querySelector("p").textContent].join()')).toBe('true,t,x,true,hi');
  // style-loader's insert("head", style)
  expect(run('var s = document.createElement("style"); var t = document.querySelector("head"); if (!t) throw new Error("Couldn\'t find a style target"); t.appendChild(s); String(document.head.lastChild === s)')).toBe('true');
});
