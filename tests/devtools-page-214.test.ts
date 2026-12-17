/**
 * DevTools step 2 (2.14): nova://devtools renders a snapshot of the Elements tree and the Console log.
 */
import { describe, expect, it, vi } from 'vitest';
import { renderDevToolsPage, escapeHtml } from '../src/browser/devtools/devtools-page';
import type { ConsoleEntry, DOMNodeLike } from '../src/browser/networking/devtools';
import { BrowserEngine } from '../src/browser/engine/browser-engine';
import { runJS, setPageConsoleSink } from '../src/browser/js/index';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';

const entry = (level: ConsoleEntry['level'], message: string, repeatCount = 1): ConsoleEntry =>
  ({ id: 1, level, message, args: [message], timestamp: 0, groupPath: [], repeatCount });

describe('renderDevToolsPage', () => {
  it('escapes page text in console messages and element attributes', () => {
    const tree: DOMNodeLike = {
      nodeId: 'n1', tagName: 'DIV', attributes: { id: 'x"><img src=x onerror=alert(1)>', class: 'a b' }, children: [], textContent: '',
    };
    const html = renderDevToolsPage({ tree, console: [entry('error', '<script>alert(1)</script>')] });
    expect(html).not.toContain('<script>alert');
    expect(html).not.toMatch(/<img src=x/);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;div&gt;');
    expect(html).toContain('.a.b');
  });

  it('shows the element tree with indentation and the console level', () => {
    const tree: DOMNodeLike = {
      nodeId: 'root', tagName: 'HTML', attributes: {}, textContent: '',
      children: [{ nodeId: 'b', tagName: 'BODY', attributes: { id: 'main' }, textContent: '', children: [] }],
    };
    const html = renderDevToolsPage({ tree, console: [entry('warn', 'careful', 3)] });
    expect(html).toContain('&lt;html&gt;');
    expect(html).toContain('&lt;body&gt;');
    expect(html).toContain('#main');
    expect(html).toContain('class="log warn"');
    expect(html).toContain('×3');
  });

  it('shows empty states when there is no page and no console output', () => {
    const html = renderDevToolsPage({ tree: null, console: [] });
    expect(html).toContain('No page is loaded.');
    expect(html).toContain('No console messages yet.');
  });
});

describe('nova://devtools page (engine)', () => {
  it('renders the live engine state: page console output and the current document', () => {
    const engine = new BrowserEngine({ setDeferredCompletion: vi.fn() } as never, {} as never, {} as never);
    const tree = new DomTree();
    const doc = tree.buildFromHtml(new HtmlParser().parse('<html><body><p id="intro">hi</p></body></html>').document);
    engine.setPageRenderer({ render: vi.fn(), getLayoutEngine: () => null, getDocument: () => doc } as never);
    runJS('console.warn("from page <b>");', { document: doc, domTree: tree, pageOrigin: 'https://t.test' });
    const result = (engine as unknown as { devtoolsPage(url: string): { body: string; contentType: string; statusCode: number } }).devtoolsPage('nova://devtools');
    expect(result.statusCode).toBe(200);
    expect(result.contentType).toBe('text/html');
    expect(result.body).toContain('#intro');
    expect(result.body).toContain('from page &lt;b&gt;');
    expect(result.body).not.toContain('from page <b>');
    setPageConsoleSink(null);
  });

  it('escapeHtml escapes the five special characters', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
  });
});
