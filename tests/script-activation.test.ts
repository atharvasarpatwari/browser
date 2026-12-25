/**
 * Navigation started by page scripts: el.click() on a link or submit button, form.submit(),
 * form.requestSubmit(), form.reset(). click() fired the event and did nothing; the form methods
 * did not exist. See doc/2026-10-28-nova-android-1.35-*.md.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runJS } from '../src/browser/js/index';
import { setActivationHandler, setPageScroller, type ActivationHandler } from '../src/browser/js/dom-bindings';
import { DomTree, type DomElement } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { BrowserWindowPage } from '../src/ui/pages/browser-window';

const page = (html: string) => {
  const domTree = new DomTree();
  const doc = domTree.buildFromHtml((new HtmlParser().parse(html) as unknown as { document: never }).document);
  return { domTree, run: (src: string) => runJS(src, { document: doc, domTree } as never) };
};

describe('script-initiated activation', () => {
  afterEach(() => setActivationHandler(null));
  const html = '<html><body><a id="l" href="/next">next</a><form id="f" action="/s"><input id="q" name="q" value="orig"><button id="b">Go</button></form></body></html>';

  it('el.click() runs the default action unless a listener cancels it', () => {
    const handler: ActivationHandler = { activate: vi.fn(), submit: vi.fn() };
    setActivationHandler(handler);
    const { domTree, run } = page(html);
    run('document.getElementById("l").click()');
    expect(handler.activate).toHaveBeenCalledWith(domTree.getElementById('l'));

    (handler.activate as ReturnType<typeof vi.fn>).mockClear();
    run('var l = document.getElementById("l"); l.addEventListener("click", function(e){ e.preventDefault(); }); l.click();');
    expect(handler.activate).not.toHaveBeenCalled();
  });

  it('form.submit() skips the submit event; requestSubmit() fires it; reset() restores markup values', () => {
    const handler: ActivationHandler = { activate: vi.fn(), submit: vi.fn() };
    setActivationHandler(handler);
    const { domTree, run } = page(html);
    const form = domTree.getElementById('f')!;
    run('document.getElementById("f").submit()');
    expect(handler.submit).toHaveBeenLastCalledWith(form, null, false);
    run('var f = document.getElementById("f"); f.requestSubmit(document.getElementById("b"))');
    expect(handler.submit).toHaveBeenLastCalledWith(form, domTree.getElementById('b'), true);

    domTree.getElementById('q')!.formValue = 'typed';
    let reset = false;
    run('document.getElementById("f").addEventListener("reset", function(){ window.didReset = true; }); document.getElementById("f").reset(); window.didReset');
    reset = domTree.getElementById('q')!.formValue === undefined;
    expect(reset).toBe(true);
  });
});

describe('scripts that scroll the page', () => {
  afterEach(() => setPageScroller(null));

  it('scrollTo, scrollBy and scroll of the window and the root element, its scrollTop, and scrollIntoView, in each form pages use', () => {
    const { domTree, run } = page('<html><body><p id="p">x</p></body></html>');
    let asked: unknown;
    setPageScroller({
      scrollTo: (document, to) => { asked = document === domTree.getDocument() && to(100); },
      scrollIntoView: (document, el, block) => { asked = document === domTree.getDocument() && `${el.attributes.get('id')} ${block}`; },
    });
    const p = 'document.getElementById("p")', root = 'document.documentElement';
    for (const [src, want] of [
      ['scrollTo(0, 700)', 700], ['window.scroll(0, "700")', 700], ['scrollTo({ top: 700, behavior: "smooth" })', 700],
      ['scrollTo({ left: 5 })', undefined], ['scrollTo({ top: undefined })', undefined], ['scrollTo()', undefined], ['scrollTo(0, NaN)', 0], ['scrollTo({ top: -Infinity })', 0],
      ['scrollBy(0, 50)', 150], ['scrollBy({ top: -50 })', 50], ['scrollBy(0, undefined)', 100],
      [`${root}.scrollTo(0, 700)`, 700], [`${root}.scrollBy({ top: 5 })`, 105], [`${root}.scrollTop = 700`, 700], ['document.scrollingElement.scrollTop = 0', 0],
      [`${p}.scrollTo(0, 700)`, undefined], [`${p}.scrollTop = 700`, undefined], ['document.body.scrollTop = 700', undefined],
      [`${p}.scrollIntoView()`, 'p start'], [`${p}.scrollIntoView(true)`, 'p start'], [`${p}.scrollIntoView(false)`, 'p end'],
      [`${p}.scrollIntoView({ behavior: "smooth" })`, 'p start'], [`${p}.scrollIntoView({ block: "center" })`, 'p center'], [`${p}.scrollIntoView({ block: "nearest" })`, 'p nearest'],
    ] as const) {
      asked = undefined;
      run(src);
      expect([src, asked]).toEqual([src, want]);
    }
    // Where the page is they do not tell yet: 0. A script that scrolls back to that means to stay there, not to go to the top.
    const read = ['scrollY', 'pageYOffset', `${root}.scrollTop`, 'document.body.scrollTop'];
    expect(run(`[${read}].join() + (scrollY === 0) + (scrollY > 100)`)).toMatchObject({ value: '0,0,0,0truefalse' });
    for (const src of [...read.map((y) => `var y = ${y}; scrollTo(0, y)`), 'scrollTo(50, pageYOffset)', `var o = { top: ${root}.scrollTop }; ${root}.scrollTop = o.top`]) {
      asked = undefined;
      run(src);
      expect([src, asked]).toEqual([src, undefined]);
    }
  });

  it('a page without an <html> tag has its <body> for its root', () => {
    const { run } = page('<!doctype html><title>t</title><p id="p">x</p>');
    const asked: number[] = [];
    setPageScroller({ scrollTo: (_document, to) => { asked.push(to(100)); }, scrollIntoView: () => {} });
    run('document.scrollingElement.scrollTop = 700; document.body.scrollTop = 0; document.body.scrollBy(0, 5); document.getElementById("p").scrollTop = 9');
    expect(asked).toEqual([700, 0, 105]);
  });
});

describe('BrowserWindowPage.activateElement', () => {
  let container: HTMLElement | undefined;
  afterEach(() => container?.remove());

  it('follows a link and submits a GET form like a tap does', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    const win = new BrowserWindowPage({ hideChromeUI: true });
    await win.mount(container);
    const navigate = vi.spyOn(win, 'navigate').mockResolvedValue(undefined);
    const { domTree } = page('<html><body><a id="l" href="https://example.com/next">n</a><form id="f" action="https://example.com/s"><input name="q" value="cats"><button id="b">Go</button></form></body></html>');

    expect(win.activateElement(domTree.getElementById('l') as DomElement)).toBe('link');
    expect(navigate).toHaveBeenLastCalledWith('https://example.com/next');

    expect(win.activateElement(domTree.getElementById('b') as DomElement)).toBe('submit');
    expect(navigate).toHaveBeenLastCalledWith('https://example.com/s?q=cats');
    await win.unmount?.();
  });
});
