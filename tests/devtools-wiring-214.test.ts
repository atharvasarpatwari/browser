/**
 * DevTools step 1 (2.14): the engine owns a DevTools instance. The Console panel receives page
 * console calls; the Elements panel reads the renderer's current document.
 */
import { describe, expect, it, vi } from 'vitest';
import { runJS, setPageConsoleSink } from '../src/browser/js/index';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { BrowserEngine } from '../src/browser/engine/browser-engine';

function documentFor(html: string) {
  const tree = new DomTree();
  const doc = tree.buildFromHtml(new HtmlParser().parse(html).document);
  return { tree, doc };
}

describe('DevTools wiring (step 1)', () => {
  it('page console.log/info/warn/error reach the registered sink with their level and arguments', () => {
    const calls: Array<[string, unknown[]]> = [];
    setPageConsoleSink((level, args) => calls.push([level, args]));
    try {
      const { tree, doc } = documentFor('<html><body></body></html>');
      runJS('console.log("hi", 2); console.info("i"); console.warn("w"); console.error("e");', { document: doc, domTree: tree, pageOrigin: 'https://t.test' });
      expect(calls).toEqual([
        ['log', ['hi', 2]],
        ['info', ['i']],
        ['warn', ['w']],
        ['error', ['e']],
      ]);
    } finally {
      setPageConsoleSink(null);
    }
  });

  it('the engine feeds page console output into devtools.console', () => {
    const engine = new BrowserEngine({ setDeferredCompletion: vi.fn() } as never, {} as never, {} as never);
    const { tree, doc } = documentFor('<html><body></body></html>');
    runJS('console.error("boom from page");', { document: doc, domTree: tree, pageOrigin: 'https://t.test' });
    const entries = engine.devtools.console.getEntries();
    expect(entries.some((e) => e.level === 'error' && JSON.stringify(e).includes('boom from page'))).toBe(true);
  });

  it('the Elements panel reads the document of the plugged-in renderer', () => {
    const engine = new BrowserEngine({ setDeferredCompletion: vi.fn() } as never, {} as never, {} as never);
    const { doc } = documentFor('<html><body><p id="x">hi</p></body></html>');
    expect(engine.devtools.inspector.getTree()).toBeNull();
    engine.setPageRenderer({ render: vi.fn(), getLayoutEngine: () => null, getDocument: () => doc } as never);
    expect(engine.devtools.inspector.getTree()).toBe(doc);
  });
});
