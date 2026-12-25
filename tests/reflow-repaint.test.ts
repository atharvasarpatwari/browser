import { describe, it, expect } from 'vitest';
import { DamageTracker } from '../src/browser/rendering/damage-tracker';
import { FrameScheduler } from '../src/browser/rendering/frame-scheduler';
import { DomTree } from '../src/browser/rendering/dom-tree';
import type { DomElement, DomTextNode } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';
import { LayoutEngine } from '../src/browser/rendering/layout-engine';
import { PaintEngine } from '../src/browser/rendering/paint-engine';
import { getTextMeasurer, setTextMeasurer } from '../src/browser/rendering/formatting/text-measure';

function buildDoc(html: string): { doc: ReturnType<DomTree['buildFromHtml']>; tree: DomTree } {
  const tree = new DomTree();
  const parser = new HtmlParser();
  const result = parser.parse(html);
  const doc = tree.buildFromHtml(result.document);
  return { doc, tree };
}

// ─────────────────────────────────────────────────────────────────────────────
// DAMAGE TRACKER TESTS
// ─────────────────────────────────────────────────────────────────────────────

describe('DamageTracker', () => {
  it('should start empty', () => {
    const dt = new DamageTracker();
    expect(dt.isEmpty()).toBe(true);
    expect(dt.getRegions()).toEqual([]);
  });

  it('should add a rect', () => {
    const dt = new DamageTracker();
    dt.addRect(10, 20, 100, 50);
    expect(dt.isEmpty()).toBe(false);
    expect(dt.getRegions()).toEqual([{ x: 10, y: 20, w: 100, h: 50 }]);
  });

  it('should add a box', () => {
    const dt = new DamageTracker();
    dt.addBox({ x: 5, y: 5, width: 200, height: 100, marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0, paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0, borderTop: 0, borderRight: 0, borderBottom: 0, borderLeft: 0 });
    expect(dt.getRegions()).toEqual([{ x: 5, y: 5, w: 200, h: 100 }]);
  });

  it('should track bounds of all damage regions', () => {
    const dt = new DamageTracker();
    dt.addRect(10, 20, 100, 50);
    dt.addRect(50, 10, 200, 80);
    const bounds = dt.getBounds();
    // rect1: x=10,y=20 → max_y=70; rect2: x=50,y=10 → max_y=90
    // bounds: x=10, y=10, w=240, h=80
    expect(bounds).toEqual({ x: 10, y: 10, w: 240, h: 80 });
  });

  it('should compact overlapping rects into one', () => {
    const dt = new DamageTracker();
    dt.addRect(10, 10, 50, 50);
    dt.addRect(30, 30, 60, 60);
    expect(dt.getRegions().length).toBe(2);
    dt.compact();
    const regions = dt.getRegions();
    expect(regions.length).toBe(1);
    expect(regions[0]).toEqual({ x: 10, y: 10, w: 80, h: 80 });
  });

  it('should keep non-overlapping rects separate after compact', () => {
    const dt = new DamageTracker();
    dt.addRect(0, 0, 10, 10);
    dt.addRect(100, 100, 10, 10);
    dt.compact();
    expect(dt.getRegions().length).toBe(2);
  });

  it('should detect intersection', () => {
    const dt = new DamageTracker();
    dt.addRect(10, 10, 50, 50);
    expect(dt.intersects(30, 30, 20, 20)).toBe(true);
    expect(dt.intersects(200, 200, 10, 10)).toBe(false);
  });

  it('should clear all regions', () => {
    const dt = new DamageTracker();
    dt.addRect(10, 10, 50, 50);
    dt.addRect(100, 100, 50, 50);
    dt.clear();
    expect(dt.isEmpty()).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// DOM TREE DIRTY FLAGS TESTS
// ─────────────────────────────────────────────────────────────────────────────

describe('DOM Tree dirty flags', () => {
  it('should initialize all nodes as dirty', () => {
    const { tree } = buildDoc('<html><body><div><span>hello</span></div></body></html>');
    const doc = tree.getDocument()!;
    const body = doc.bodyElement!;
    expect(body._dirtyLayout).toBe(true);
    expect(body._dirtyPaint).toBe(true);
    const div = body.children[0] as DomElement;
    expect(div._dirtyLayout).toBe(true);
    expect(div._dirtyPaint).toBe(true);
  });

  it('markDirty should propagate layout flag up', () => {
    const { tree } = buildDoc('<html><body><div id="a"><div id="b"><div id="c"></div></div></div></body></html>');
    const doc = tree.getDocument()!;
    const c = tree.getElementById('c')!;
    const a = tree.getElementById('a')!;

    tree.clearSubtreeDirty(doc.bodyElement!, 'layout');
    tree.clearSubtreeDirty(doc.bodyElement!, 'paint');

    expect(c._dirtyLayout).toBe(false);
    expect(a._dirtyLayout).toBe(false);

    tree.markDirty(c, 'layout');
    expect(c._dirtyLayout).toBe(true);
    expect(a._dirtyLayout).toBe(true);
  });

  it('clearDirty should clear only the specified kind', () => {
    const { tree } = buildDoc('<div id="x"></div>');
    const x = tree.getElementById('x')!;

    expect(x._dirtyLayout).toBe(true);
    expect(x._dirtyPaint).toBe(true);

    tree.clearDirty(x, 'layout');
    expect(x._dirtyLayout).toBe(false);
    expect(x._dirtyPaint).toBe(true);
  });

  it('clearSubtreeDirty should clear entire subtree', () => {
    const { tree } = buildDoc('<html><body><div id="a"><div id="b"><div id="c"></div></div></div></body></html>');
    const a = tree.getElementById('a')!;
    const b = tree.getElementById('b')!;
    const c = tree.getElementById('c')!;

    tree.clearSubtreeDirty(a, 'layout');
    expect(a._dirtyLayout).toBe(false);
    expect(b._dirtyLayout).toBe(false);
    expect(c._dirtyLayout).toBe(false);
  });

  it('processMutations should mark mutated elements dirty', () => {
    const { tree } = buildDoc('<html><body><div id="a"></div><div id="b"></div></body></html>');
    const doc = tree.getDocument()!;
    const a = tree.getElementById('a')!;
    const b = tree.getElementById('b')!;

    tree.clearSubtreeDirty(doc.bodyElement!, 'layout');
    tree.clearSubtreeDirty(doc.bodyElement!, 'paint');
    tree.clearDirty(a, 'layout');
    tree.clearDirty(a, 'paint');
    tree.clearDirty(b, 'layout');
    tree.clearDirty(b, 'paint');

    (tree as any).mutations.push({
      type: 'attributeChanged',
      targetDomId: a.domId,
      attributeName: 'class',
    });

    tree.processMutations();
    expect(a._dirtyLayout).toBe(true);
    expect(b._dirtyLayout).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// INCREMENTAL LAYOUT TESTS
// ─────────────────────────────────────────────────────────────────────────────

describe('LayoutEngine incremental layout', () => {
  it('layoutIncremental should return a DamageTracker', () => {
    const engine = new LayoutEngine({ viewportWidth: 800, viewportHeight: 600, defaultFontSize: 16 });
    const { tree, doc } = buildDoc('<html><body><div id="a" style="width:200px;height:100px"></div></body></html>');

    engine.layout(doc, tree);

    const a = tree.getElementById('a')!;
    tree.markDirty(a, 'layout');

    const damage = engine.layoutIncremental(doc, tree);
    expect(damage).toBeInstanceOf(DamageTracker);
  });

  it('layoutIncremental should skip clean subtrees', () => {
    const engine = new LayoutEngine({ viewportWidth: 800, viewportHeight: 600, defaultFontSize: 16 });
    const { tree, doc } = buildDoc(`
      <html><body>
        <div id="a" style="width:400px;height:200px;background-color:red">
          <span id="b" style="display:block;width:200px;height:100px;background-color:blue"></span>
        </div>
        <div id="c" style="width:400px;height:200px;background-color:green"></div>
      </body></html>
    `);

    engine.layout(doc, tree);

    const cBoxBefore = engine.getLayoutBox(tree.getElementById('c')!.domId);

    const a = tree.getElementById('a')!;
    tree.markDirty(a, 'layout');
    tree.markDirty(a, 'paint');

    engine.layoutIncremental(doc, tree);

    const cBoxAfter = engine.getLayoutBox(tree.getElementById('c')!.domId);
    expect(cBoxAfter!.x).toBe(cBoxBefore!.x);
    expect(cBoxAfter!.y).toBe(cBoxBefore!.y);
  });

  it('dirty flags should be cleared after incremental layout and paint', () => {
    const engine = new LayoutEngine({ viewportWidth: 800, viewportHeight: 600, defaultFontSize: 16 });
    const { tree, doc } = buildDoc('<html><body><div id="a" style="width:200px;height:100px"></div></body></html>');

    engine.layout(doc, tree);

    const a = tree.getElementById('a')!;
    tree.markDirty(a, 'layout');
    tree.markDirty(a, 'paint');

    engine.layoutIncremental(doc, tree);

    // Layout flags are consumed by incremental layout...
    expect(a._dirtyLayout).toBe(false);
    // ...but the re-laid-out subtree stays paint-dirty until it is repainted
    expect(a._dirtyPaint).toBe(true);

    const paint = new PaintEngine({ width: 800, height: 600, backgroundColor: '#ffffff', devicePixelRatio: 1, showDebugBorders: false });
    paint.paintIncremental(doc, new DamageTracker());
    expect(a._dirtyPaint).toBe(false);
  });
});

describe('sizes measured during layout are kept until something changes', () => {
  /** Grids and columns inside each other: both measure the height of what is in them. */
  const nested = (levels: number, inner: string): string => (levels === 0 ? inner
    : `<div style="display:grid"><div style="display:flex;flex-direction:column">${nested(levels - 1, inner)}</div></div>`);
  const engineFor = (): LayoutEngine => new LayoutEngine({ viewportWidth: 800, viewportHeight: 600, defaultFontSize: 16 });
  const setText = (tree: DomTree, id: string, text: string): void => tree.setTextContent(tree.getElementById(id)!.children[0] as DomTextNode, text);

  it('a text in nested grids is measured a few times, and once when something else changes', () => {
    const real = getTextMeasurer();
    let asked = 0;
    setTextMeasurer({ measure: (text, size, family, weight) => { if (text.includes('deep')) asked++; return real.measure(text, size, family, weight); } });
    try {
      const engine = engineFor();
      const { tree, doc } = buildDoc(`<html><body><p id="other">one</p>${nested(5, '<p>deep</p>')}</body></html>`);
      engine.layout(doc, tree);
      expect(asked).toBeLessThan(60); // was 1,706
      asked = 0;
      setText(tree, 'other', 'two');
      engine.layoutIncremental(doc, tree);
      expect(asked).toBe(1);
    } finally {
      setTextMeasurer(real);
    }
  });

  const setStyle = (tree: DomTree, id: string, css: Record<string, string>): void => {
    const el = tree.getElementById(id)!;
    tree.setComputedStyle(el, new Map([...(el.computedStyle ?? []), ...Object.entries(css)]));
  };
  it.each<[string, (tree: DomTree) => Record<string, number> | void]>([
    ['a text far inside', (tree) => setText(tree, 'text', 'a much longer text than the one that was there before')],
    ['a picture that has loaded', (tree) => { const img = tree.getElementById('img')!; img.naturalWidth = 300; img.naturalHeight = 170; img.loadingState = 'loaded'; tree.markDirty(img, 'layout'); }],
    ['the direction of the container', (tree) => setStyle(tree, 'column', { 'flex-direction': 'row' })],
    ['the height a percentage counts from', (tree) => setStyle(tree, 'box', { height: '300px' })],
    ['how a column aligns its videos', (tree) => setStyle(tree, 'films', { 'align-items': 'flex-start' })],
    ['a removed element', (tree) => { const el = tree.getElementById('text')!; tree.removeChild(el.parent as DomElement, el); }],
    ['the height of the screen', (tree) => { tree.markDirty(tree.getDocument()!.bodyElement!, 'layout'); return { viewportWidth: 800, viewportHeight: 300 }; }],
  ])('changed: %s, and every box is where a fresh layout puts it', (_name, change) => {
    const engine = engineFor();
    const { tree, doc } = buildDoc(`<html><body>
      <div style="display:grid;grid-template-columns:auto 1fr"><div style="display:block"><p id="text" style="display:block">text</p></div><b style="display:block">x</b></div>
      <div style="display:grid;grid-template-columns:auto 1fr"><div style="display:block"><img id="img"></div><b style="display:block">x</b></div>
      <div style="display:grid"><div id="column" style="display:flex;flex-direction:column"><p>one</p><p>two</p></div><p>below</p></div>
      <div id="films" style="display:flex;flex-direction:column"><video></video><p>below</p></div>
      <div id="box" style="height:100px"><div style="height:100%"><div style="display:grid;height:100%;align-content:start"><p style="height:50%">half</p><p>below</p></div></div></div>
      <div style="display:grid"><div style="display:block"><p style="height:10vh">screen</p></div><p>below</p></div>${nested(3, '<p>deep</p>')}</body></html>`);
    engine.layout(doc, tree);
    const config = change(tree) ?? undefined;
    engine.layoutIncremental(doc, tree, config);
    const all = (n: DomElement): DomElement[] => [n, ...n.children.filter((c) => c.nodeType === 'element').flatMap((c) => all(c as DomElement))];
    const boxes = (e: LayoutEngine): Array<string | null> => all(doc.bodyElement!).map((el) => { const b = e.getLayoutBox(el.domId); return b && `${el.tagName} ${b.x} ${b.y} ${b.width} ${b.height}`; });
    const kept = boxes(engine);
    const fresh = new LayoutEngine(engine.getConfig());
    fresh.layout(doc, tree);
    expect(kept).toEqual(boxes(fresh));
  });

  it('the list for finding tapped elements does not grow with every redraw', () => {
    const engine = engineFor();
    const { tree, doc } = buildDoc(`<html><body><p id="p">one</p>${nested(2, '<p>deep</p>')}</body></html>`);
    engine.layout(doc, tree);
    const listed = (): number => (engine as unknown as { elementPositions: unknown[] }).elementPositions.length;
    const before = listed();
    for (const text of ['two', 'three', 'four']) { setText(tree, 'p', text); engine.layoutIncremental(doc, tree); }
    expect(listed()).toBe(before);
    expect(engine.getElementAtPoint(20, 20)?.tagName.toLowerCase()).toBe('p');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// INCREMENTAL PAINT TESTS
// ─────────────────────────────────────────────────────────────────────────────

describe('PaintEngine incremental paint', () => {
  it('paintIncremental should return damage for dirty elements', () => {
    const paint = new PaintEngine({ width: 800, height: 600, backgroundColor: '#ffffff', devicePixelRatio: 1, showDebugBorders: false });
    const layout = new LayoutEngine({ viewportWidth: 800, viewportHeight: 600, defaultFontSize: 16 });
    const { tree, doc } = buildDoc(`
      <div id="a" style="width:200px;height:100px;background-color:red"></div>
      <div id="b" style="width:200px;height:100px;background-color:blue"></div>
    `);

    layout.layout(doc, tree);
    paint.paint(doc);

    const a = tree.getElementById('a')!;
    tree.markDirty(a, 'paint');

    const damage = paint.paintIncremental(doc, new DamageTracker());
    expect(damage.isEmpty()).toBe(false);
  });

  it('paintIncremental should not touch clean elements', () => {
    const paint = new PaintEngine({ width: 800, height: 600, backgroundColor: '#ffffff', devicePixelRatio: 1, showDebugBorders: false });
    const layout = new LayoutEngine({ viewportWidth: 800, viewportHeight: 600, defaultFontSize: 16 });
    const { tree, doc } = buildDoc(`
      <div id="a" style="width:200px;height:100px;background-color:red"></div>
    `);

    layout.layout(doc, tree);
    paint.paint(doc);

    const emptyDamage = paint.paintIncremental(doc, new DamageTracker());
    expect(emptyDamage.isEmpty()).toBe(true);
  });

  // The painting order, the height and the list of elements follow from the layout. They were worked out again for each photo
  // that arrived, half of a redraw on NPR; now only when one of these things has changed.
  interface Page { tree: DomTree; doc: ReturnType<DomTree['buildFromHtml']>; fade: { b: number | null }; redraw(): void }
  const dot = { data: new Uint8ClampedArray([1, 2, 3, 255]), width: 1, height: 1, colorSpace: 'srgb' } as unknown as ImageData;
  const repaint = (p: Page, id: string): void => p.tree.markDirty(p.tree.getElementById(id)!, 'paint');
  it.each<[string, boolean, (p: Page) => void]>([
    ['a picture arrives', true, (p) => { Object.assign(p.tree.getElementById('img')!, { imageData: dot, naturalWidth: 1, naturalHeight: 1, loadingState: 'loaded' }); repaint(p, 'img'); }],
    ['an element grows', false, (p) => p.tree.setComputedStyle(p.tree.getElementById('a')!, new Map([['display', 'block'], ['height', '70px'], ['background-color', 'red']]))],
    ['an element goes', false, (p) => p.tree.removeChild(p.doc.bodyElement!, p.tree.getElementById('a')!)],
    ['a text is emptied', false, (p) => p.tree.setTextContent(p.tree.getElementById('text')!.children[0] as DomTextNode, '')],
    ['the page is hidden', false, (p) => p.tree.setComputedStyle(p.doc.bodyElement!, new Map([['display', 'none']]))],
    ['the root becomes see-through', false, (p) => p.tree.setComputedStyle(p.doc.htmlElement!, new Map([['display', 'block'], ['opacity', '0.5']]))],
    ['an animation begins', false, (p) => { p.fade.b = 0.4; repaint(p, 'b'); }],
    ['an animation ends', false, (p) => { p.fade.b = 0.4; repaint(p, 'b'); p.redraw(); p.fade.b = null; repaint(p, 'b'); }],
  ])('%s: painting order kept %s, and the frame is what a new engine draws', (_name, kept, change) => {
    const { tree, doc } = buildDoc(`<html><body><div id="a" style="display:block;height:20px;background-color:red"></div>
      <img id="img" style="display:block;width:20px;height:10px"><div id="b" style="display:block;height:20px;background-color:blue"></div><p style="display:block"><span id="text" style="display:inline">Loading</span></p></body></html>`);
    const layout = new LayoutEngine({ viewportWidth: 800, viewportHeight: 600, defaultFontSize: 16 });
    const fade: Page['fade'] = { b: null };
    const engine = (): PaintEngine => {
      const p = new PaintEngine({ width: 800, height: 600, backgroundColor: '#ffffff', devicePixelRatio: 1, showDebugBorders: false });
      p.setOpacityResolver((el) => (el.attributes.get('id') === 'b' ? fade.b : null));
      return p;
    };
    const paint = engine();
    layout.layout(doc, tree);
    paint.paint(doc);
    tree.clearMutations();
    const redraw = (): void => { paint.paintIncremental(doc, layout.layoutIncremental(doc, tree)); };
    const order = (): unknown => (paint as unknown as { stackingTree: unknown }).stackingTree;
    const before = order();
    change({ tree, doc, fade, redraw });
    redraw();
    expect(order() === before).toBe(kept);
    const fresh = engine();
    fresh.paint(doc);
    expect(paint.compositeFrame()).toEqual(fresh.compositeFrame());
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// FRAME SCHEDULER TESTS
// ─────────────────────────────────────────────────────────────────────────────

describe('FrameScheduler', () => {
  it('should coalesce multiple schedule calls into one callback', async () => {
    const scheduler = new FrameScheduler();
    let callCount = 0;

    scheduler.schedule(() => { callCount++; });
    scheduler.schedule(() => { callCount++; });
    scheduler.schedule(() => { callCount++; });

    await new Promise(resolve => setTimeout(resolve, 50));
    expect(callCount).toBe(1);
  });

  it('should report isScheduled correctly', async () => {
    const scheduler = new FrameScheduler();

    expect(scheduler.isScheduled()).toBe(false);
    scheduler.schedule(() => {});
    expect(scheduler.isScheduled()).toBe(true);

    await new Promise(resolve => setTimeout(resolve, 50));
    expect(scheduler.isScheduled()).toBe(false);
  });

  it('should cancel a pending frame', async () => {
    const scheduler = new FrameScheduler();
    let called = false;

    scheduler.schedule(() => { called = true; });
    scheduler.cancel();

    await new Promise(resolve => setTimeout(resolve, 50));
    expect(called).toBe(false);
  });

  it('should track frame count', async () => {
    const scheduler = new FrameScheduler();
    expect(scheduler.getFrameCount()).toBe(0);

    scheduler.schedule(() => {});
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(scheduler.getFrameCount()).toBe(1);

    scheduler.schedule(() => {});
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(scheduler.getFrameCount()).toBe(2);
  });
});
