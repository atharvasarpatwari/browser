/**
 * 2.21, from installing the Windows app on this PC:
 * - the address bar showed `nova://search?q=quasars%20pulsars` and the new tab `about:blank`; tabs were titled
 *   "search" and "about:blank";
 * - Stop (and compatibility mode, which stops the engine before opening its view) stopped the navigation controller
 *   only, so the page went on loading and rendering: Nova's engine drew all of YouTube under the compatibility view.
 */
import { describe, expect, it, vi } from 'vitest';
import { novaSearchWords, shownAddress, internalPageTitle } from '../src/browser/omnibox/omnibox';
import { NavigationController } from '../src/browser/navigation/navigation-controller';
import { UrlParser } from '../src/browser/navigation/url-parser';
import { Router } from '../src/browser/navigation/router';
import { BrowserEngine } from '../src/browser/engine/browser-engine';
import type { IPageLoader, PageLoadResult } from '../src/browser/engine/browser-engine';
import { DEFAULT_CONFIG } from '../src/app/app-shell';
import { CssParser as Css5Parser } from '../src/browser/rendering/css5/parser';
import { computeComputedStyles, type StyleableElement } from '../src/browser/rendering/css5/cascade';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { CssParser } from '../src/browser/rendering/css-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { PageRenderer } from '../src/browser/engine/page-renderer';
import { parseGradient, evaluateGradient } from '../src/browser/rendering/css-gradients';

describe('what the address bar and the tab show for Nova pages', () => {
  it('a Nova Search page shows its search words; the tab says "<words> - Nova Search"', () => {
    const url = 'nova://search?q=quasars%20pulsars';
    expect(novaSearchWords(url)).toBe('quasars pulsars');
    expect(shownAddress(url)).toBe('quasars pulsars');
    expect(internalPageTitle(url)).toBe('quasars pulsars - Nova Search');
    expect(novaSearchWords('nova://search?tab=saved&q=a%26b+c')).toBe('a&b c');
  });

  it('the new-tab page shows an empty address and "New Tab"', () => {
    for (const url of ['about:blank', 'about:newtab', 'nova://newtab', 'nova://newtab/']) {
      expect(shownAddress(url)).toBe('');
      expect(internalPageTitle(url)).toBe('New Tab');
    }
  });

  it('other pages are left alone (a web page, a malformed search, Nova settings)', () => {
    expect(shownAddress('https://example.com/search?q=x')).toBe('https://example.com/search?q=x');
    expect(internalPageTitle('https://example.com/')).toBeNull();
    expect(shownAddress('nova://search?q=%zz')).toBe('nova://search?q=%zz');
    expect(internalPageTitle('nova://settings')).toBe('Settings');
  });
});

describe('media queries: an unknown feature is false (Bing painted its logo as a black box)', () => {
  const colorOf = (css: string): string | undefined => {
    const el: StyleableElement = { tagName: 'svg', attributes: new Map([['class', 'logo']]), parent: null, children: [] };
    return computeComputedStyles(el, new Css5Parser().parseStylesheetRobust(css), { width: 1266, height: 559 }).get('background-color');
  };
  it("Bing's high-contrast block does not apply", () => {
    const css = '@media screen and (-ms-high-contrast:black-on-white),screen and (forced-colors:active) and (prefers-color-scheme:light){.logo{background-color:#000}}';
    expect(colorOf(css)).not.toBe('#000');
  });
  it('boolean features: (hover) and (color) are true, (forced-colors), (prefers-reduced-motion) and unknown ones false', () => {
    expect(colorOf('@media (hover){.logo{background-color:red}}')).toBe('#ff0000');
    expect(colorOf('@media (color){.logo{background-color:red}}')).toBe('#ff0000');
    for (const f of ['forced-colors', 'prefers-reduced-motion', 'monochrome', '-ms-high-contrast', 'made-up-feature']) {
      expect(colorOf(`@media (${f}){.logo{background-color:red}}`)).not.toBe('#ff0000');
    }
  });
  it("Chromium's -webkit-min-device-pixel-ratio still matches (pages pair it with the standard one)", () => {
    expect(colorOf('@media (-webkit-min-device-pixel-ratio:1.5){.logo{background-color:red}}')).toBe('#ff0000');
  });
});

describe('width: fit-content on positioned and floated boxes', () => {
  async function boxes(body: string, width: number) {
    const domTree = new DomTree(); const layout = new LayoutEngine();
    const r = new PageRenderer({ htmlParser: new HtmlParser(), domTree, cssParser: new CssParser(), layoutEngine: layout, paintEngine: new PaintEngine(), svgDecode: async () => null,
      resourceLoader: { loadResource: vi.fn(), loadBatch: vi.fn(), loadStylesheet: vi.fn().mockResolvedValue(''), loadScript: vi.fn().mockResolvedValue(''), loadImage: vi.fn(), getPriority: vi.fn(), setMaxConcurrent: vi.fn(), on: vi.fn(), off: vi.fn(), dispose: vi.fn() },
      prioritizer: { submit: vi.fn(), submitBatch: vi.fn(), submitPreload: vi.fn(), submitPrefetch: vi.fn(), submitPreconnect: vi.fn(), clear: vi.fn(), dispose: vi.fn() } } as never);
    r.setViewport(width, 600, 1);
    await r.render({ url: 'http://t.local/', statusCode: 200, contentType: 'text/html', headers: new Map(), loadedAt: 0, body: `<html><body style="margin:0">${body}</body></html>` } as never, new AbortController().signal);
    return (id: string) => layout.getLayoutBox(domTree.getElementById(id)!.domId)!;
  }

  it("Bing's centred search box: fixed, left/right 0, margin auto, fit-content", async () => {
    const box = await boxes('<div id="s" style="position:fixed;top:140px;left:0;right:0;margin:0 auto;width:fit-content"><form style="display:block;width:760px;height:52px"></form></div>', 1583);
    expect(Math.round(box('s').width)).toBe(760);
    expect(Math.round(box('s').x)).toBe(Math.round((1583 - 760) / 2));
  });

  it("max-width caps a positioned box's fit-content width, so it centres (Bing's search box measured 1023 px)", async () => {
    const box = await boxes('<div id="s" style="position:fixed;top:0;left:0;right:0;margin:0 auto;width:fit-content;max-width:975px"><div style="width:1023px;height:10px"></div></div>', 1280);
    expect(Math.round(box('s').width)).toBe(975);
    expect(Math.round(box('s').x)).toBe(153);
  });

  it("a positioned box's percentage height is of its containing block's height, not its width (Bing's shades)", async () => {
    const box = await boxes('<div style="position:absolute;top:0;left:0;width:100%;height:691px"><div id="t" style="position:absolute;top:0;left:0;width:100%;height:28%"></div></div>', 1280);
    expect(Math.round(box('t').height)).toBe(193);
  });

  it("a positioned svg keeps its own height; its shapes don't stretch it (Bing's logo sat low)", async () => {
    const box = await boxes('<div style="position:relative;line-height:39px"><svg id="g" viewBox="0 0 24 24" style="position:absolute;width:24px;height:24px"><g><path d="M0 0h11v11H0z"/></g></svg></div>', 800);
    expect(Math.round(box('g').height)).toBe(24);
  });

  it('inline blocks do not wrap where white-space is nowrap (Bing\'s "…" menu item)', async () => {
    const box = await boxes('<div style="width:200px;white-space:nowrap"><span id="a" style="display:inline-block;width:100px;height:10px"></span><span id="b" style="display:inline-block;width:100px;height:10px"></span><span id="c" style="display:inline-block;width:100px;height:10px"></span></div>', 800);
    expect([box('a').y, box('b').y, box('c').y]).toEqual([0, 0, 0]);
    expect(Math.round(box('c').x)).toBe(200);
  });

  it('a float with width: fit-content is as wide as its content', async () => {
    const box = await boxes('<div id="f" style="float:left;width:fit-content"><div style="width:120px;height:10px"></div></div>', 800);
    expect(Math.round(box('f').width)).toBe(120);
  });
});

describe("corner gradients follow the box's shape (Bing's shades drew a line across the picture)", () => {
  it('`to bottom left` on a wide box: transparent along the bottom edge, dark in the top-right corner', () => {
    const g = parseGradient('linear-gradient(to bottom left, rgba(0,0,0,.5) -20%, transparent 30%)')!;
    expect(evaluateGradient(g, 640, 192, 1280, 193).a).toBe(0);
    expect(evaluateGradient(g, 1279, 192, 1280, 193).a).toBe(0);
    expect(evaluateGradient(g, 1279, 1, 1280, 193).a).toBeGreaterThan(0.2);
  });

  it('on a square box a corner direction is still the diagonal (45° steps)', () => {
    const corner = parseGradient('linear-gradient(to top right, #000, #fff)')!;
    const deg45 = parseGradient('linear-gradient(45deg, #000, #fff)')!;
    for (const [x, y] of [[10, 90], [50, 50], [90, 10]]) {
      expect(evaluateGradient(corner, x!, y!, 100, 100)).toEqual(evaluateGradient(deg45, x!, y!, 100, 100));
    }
  });
});

describe('stopping a navigation stops the page load', () => {
  it('the controller stopping (toolbar Stop, compatibility mode) aborts the engine\'s load and its render', async () => {
    let release: () => void = () => {};
    const loader: IPageLoader = {
      async load(url, signal): Promise<PageLoadResult> {
        await new Promise<void>((r) => { release = r; signal?.addEventListener('abort', () => r()); });
        return { url, statusCode: 200, contentType: 'text/html', body: '<html><body>youtube</body></html>', headers: new Map(), loadedAt: Date.now() };
      },
    };
    const nav = new NavigationController(new UrlParser());
    const engine = new BrowserEngine(nav, new Router(), DEFAULT_CONFIG);
    engine.setPageLoader(loader);
    const render = vi.fn(async () => {});
    engine.setPageRenderer({ render, getLayoutEngine: () => null, stopPageScripts: () => {} });
    await engine.initialize();
    void nav.navigate('https://www.youtube.com/');
    await new Promise((r) => setTimeout(r, 0));
    nav.stop(); // what NavigationBridge.stop() does
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(render).not.toHaveBeenCalled();
    await engine.shutdown();
  });
});
