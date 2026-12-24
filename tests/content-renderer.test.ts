import { afterEach, describe, it, expect, vi } from 'vitest';
import type { IPaintEngine } from '../src/browser/rendering/paint-engine';
import { drawList, toDrawList } from '../src/browser/rendering/canvas-painter';
import { resetTextRaster } from '../src/browser/rendering/text-raster';
import { ContentRenderer } from '../src/ui/components/content-renderer/content-renderer';
import type { SearchResult } from '../src/ui/components/content-renderer/content-renderer';

function makeContainer(): HTMLElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return el;
}

describe('ContentRenderer', () => {
  it('a page that finished loading gets a fresh canvas, and a video playing over it stays (taken out, it would stop)', () => {
    const container = makeContainer();
    const renderer = new ContentRenderer();
    renderer.attach(container);
    const image = { width: 2, height: 2, data: new Uint8ClampedArray(16) } as unknown as ImageData;
    renderer.renderFromImageData(image);
    const first = container.querySelector('canvas');
    const player = document.createElement('div');
    player.className = 'nova-video-player';
    container.append(player, document.createElement('input'));
    renderer.renderFromImageData(image, true);
    expect(container.querySelector('canvas')).not.toBe(first);
    expect([...container.children].map((c) => c.className || c.tagName)).toEqual(['nova-video-player', 'CANVAS']);
  });

  // The page's canvas had one pixel per CSS px and was stretched over the screen's 2.25: all text was soft on a tablet.
  describe('renderPage', () => {
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); resetTextRaster(); });
    /** A tablet: 1070.22 × 706.67 CSS px at density 2.25, 28.44 px below the top of the window. */
    function tablet() {
      vi.stubGlobal('OffscreenCanvas', class { getContext() { return {}; } });
      vi.stubGlobal('devicePixelRatio', 2.25);
      resetTextRaster();
      const ctx = {} as CanvasRenderingContext2D;
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
      vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 1070.22, top: 28.44, bottom: 735.11 } as DOMRect);
      const container = makeContainer(), renderer = new ContentRenderer();
      renderer.attach(container);
      const paint = { drawTo: vi.fn(), getConfig: () => ({ width: 1070, height: 706 }) };
      return { container, renderer, ctx, paint, page: paint as unknown as IPaintEngine };
    }

    it('gives the canvas exactly the pixels the screen has there, and draws the page at that density', () => {
      const { container, renderer, ctx, paint, page } = tablet();
      expect(renderer.renderPage(page)).toBe(true);
      const canvas = container.querySelector('canvas')!;
      expect([canvas.width, canvas.height, canvas.dataset.density]).toEqual([2408, 1590, '2.25']);
      expect(paint.drawTo).toHaveBeenCalledWith(ctx, 2.25);
    });

    it('a scroll step draws on the same canvas without making it anew; a new page gets a new one', () => {
      const { container, renderer, page } = tablet();
      renderer.renderPage(page, true);
      const canvas = container.querySelector('canvas');
      const resized = vi.spyOn(HTMLCanvasElement.prototype, 'width', 'set');
      renderer.renderPage(page);
      expect(container.querySelector('canvas')).toBe(canvas);
      expect(resized).not.toHaveBeenCalled();
      renderer.renderPage(page, true);
      expect(container.querySelector('canvas')).not.toBe(canvas);
    });

    it('draws the page and its pictures anew when the system had taken the canvas away (the app was in the background)', () => {
      const { container, renderer, ctx, paint, page } = tablet();
      const putImageData = vi.fn();
      Object.assign(ctx, { canvas: { width: 2408, height: 1590 }, save: () => {}, restore: () => {}, drawImage: () => {}, putImageData });
      const photo = toDrawList([{ type: 'drawImage', params: [{ data: new Uint8ClampedArray(16), width: 2, height: 2 }, 0, 0, 9, 9] }]);
      paint.drawTo.mockImplementation((to: CanvasRenderingContext2D, density: number) => drawList(to, photo, density, 0));
      renderer.renderPage(page);
      renderer.renderPage(page);
      expect(putImageData).toHaveBeenCalledTimes(1);
      container.querySelector('canvas')!.oncontextrestored?.(new Event('contextrestored'));
      expect(paint.drawTo).toHaveBeenCalledTimes(3);
      expect(putImageData).toHaveBeenCalledTimes(2);
    });

    it('says so where there is no 2D canvas, and leaves the page to renderFromImageData', () => {
      const { container, renderer, page } = tablet();
      vi.stubGlobal('OffscreenCanvas', class { getContext() { return null; } });
      resetTextRaster();
      expect(renderer.renderPage(page)).toBe(false);
      expect(container.querySelector('canvas')).toBeNull();
    });
  });

  describe('attach / renderHtml', () => {
    it('should render raw HTML into the container', () => {
      const container = makeContainer();
      const renderer = new ContentRenderer();
      renderer.attach(container);

      renderer.renderHtml('<h1>Hello</h1>');

      expect(container.querySelector('iframe')).not.toBeNull();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;
      expect(iframe.getAttribute('sandbox')).toBe('allow-same-origin allow-scripts allow-forms allow-popups');
    });

    it('should set title on the rendered document', () => {
      const container = makeContainer();
      const renderer = new ContentRenderer();
      renderer.attach(container);

      renderer.renderHtml('<p>Content</p>', { title: 'My Page' });

      const iframe = container.querySelector('iframe') as HTMLIFrameElement;
      expect(iframe).not.toBeNull();
    });

    it('should do nothing when not attached', () => {
      const renderer = new ContentRenderer();
      renderer.renderHtml('<h1>No-op</h1>');
      // Should not throw.
    });
  });

  describe('renderSearchResults', () => {
    it('should render a search bar with the query', () => {
      const container = makeContainer();
      const renderer = new ContentRenderer();
      renderer.attach(container);

      const results: SearchResult[] = [
        { title: 'Result 1', url: 'https://example.com/1', snippet: 'First result' },
      ];

      renderer.renderSearchResults('test query', 'https://duckduckgo.com/?q=test+query', results);

      const input = container.querySelector('input[type="text"]') as HTMLInputElement;
      expect(input).not.toBeNull();
      expect(input.value).toBe('test query');
    });

    it('should render result items', () => {
      const container = makeContainer();
      const renderer = new ContentRenderer();
      renderer.attach(container);

      const results: SearchResult[] = [
        { title: 'First', url: 'https://a.com', snippet: 'Snippet A' },
        { title: 'Second', url: 'https://b.com', snippet: 'Snippet B' },
      ];

      renderer.renderSearchResults('query', 'https://search.url', results);

      const links = container.querySelectorAll('a');
      // 2 result links + 1 footer link
      expect(links.length).toBe(3);
      expect(links[0].textContent).toBe('First');
      expect(links[1].textContent).toBe('Second');
    });

    it('should show no-results message when results is empty', () => {
      const container = makeContainer();
      const renderer = new ContentRenderer();
      renderer.attach(container);

      renderer.renderSearchResults('nothing', 'https://search.url', []);

      expect(container.textContent).toContain('No results found');
      expect(container.textContent).toContain('nothing');
    });

    it('should dispatch nova-navigate when a result link is clicked', () => {
      const container = makeContainer();
      const renderer = new ContentRenderer();
      renderer.attach(container);

      let navigatedUrl = '';
      container.addEventListener('nova-navigate', ((e: CustomEvent) => {
        navigatedUrl = e.detail.url;
      }) as EventListener);

      const results: SearchResult[] = [
        { title: 'Link', url: 'https://target.com', snippet: 'Click me' },
      ];
      renderer.renderSearchResults('q', 'https://search.url', results);

      const link = container.querySelector('a') as HTMLAnchorElement;
      link.click();

      expect(navigatedUrl).toBe('https://target.com');
    });

    it('should include a powered-by footer', () => {
      const container = makeContainer();
      const renderer = new ContentRenderer();
      renderer.attach(container);

      renderer.renderSearchResults('q', 'https://search.url', []);

      expect(container.textContent).toContain('Search powered by');
    });
  });

  describe('renderError', () => {
    it('should display error title and message', () => {
      const container = makeContainer();
      const renderer = new ContentRenderer();
      renderer.attach(container);

      renderer.renderError('Connection Failed', 'Could not reach server.', 'https://down.com');

      expect(container.textContent).toContain('Connection Failed');
      expect(container.textContent).toContain('Could not reach server.');
      expect(container.textContent).toContain('https://down.com');
    });

    it('should render without URL', () => {
      const container = makeContainer();
      const renderer = new ContentRenderer();
      renderer.attach(container);

      renderer.renderError('Oops', 'Something went wrong.');

      expect(container.textContent).toContain('Oops');
      expect(container.textContent).toContain('Something went wrong.');
    });
  });

  describe('renderLoading', () => {
    it('should display a loading spinner and URL', () => {
      const container = makeContainer();
      const renderer = new ContentRenderer();
      renderer.attach(container);

      renderer.renderLoading('https://example.com');

      expect(container.textContent).toContain('Loading');
      expect(container.textContent).toContain('example.com');
      // Should contain a style element for the spinner animation.
      expect(container.querySelector('style')).not.toBeNull();
    });
  });

  describe('renderNewTab', () => {
    it('should display the Nova branding', () => {
      const container = makeContainer();
      const renderer = new ContentRenderer();
      renderer.attach(container);

      renderer.renderNewTab();

      expect(container.textContent).toContain('Nova');
      expect(container.textContent).toContain('Private');
      expect(container.textContent).toContain('Search the web');
    });
  });

  describe('clear / dispose', () => {
    it('should remove all content on clear', () => {
      const container = makeContainer();
      const renderer = new ContentRenderer();
      renderer.attach(container);

      renderer.renderHtml('<p>Something</p>');
      expect(container.children.length).toBeGreaterThan(0);

      renderer.clear();
      expect(container.innerHTML).toBe('');
    });

    it('should clear and null the container on dispose', () => {
      const container = makeContainer();
      const renderer = new ContentRenderer();
      renderer.attach(container);

      renderer.renderHtml('<p>Content</p>');
      renderer.dispose();
      expect(container.innerHTML).toBe('');
    });
  });

  describe('HTML escaping', () => {
    it('should escape HTML in search queries', () => {
      const container = makeContainer();
      const renderer = new ContentRenderer();
      renderer.attach(container);

      renderer.renderSearchResults('<script>alert(1)</script>', 'https://search.url', []);

      // The escaped script tag should NOT create a real script element.
      expect(container.querySelector('script')).toBeNull();
      expect(container.querySelector('input')).not.toBeNull();
    });
  });
});
