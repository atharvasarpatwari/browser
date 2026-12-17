/**
 * Windows downloads on the engine's own HTTP client. Since the 2026-11-29 merge, Electron page loads no longer go
 * through Chromium, so the old Chromium-side handoff never saw them and attachments were drawn as text. Now:
 *   - RawSocketHttpClient stops a page load (Accept: text/html) at the headers of a 2xx attachment;
 *   - ResourceLoader does not cache attachments (that header-only response must not answer a later fetch());
 *   - PageLoader hands the address and the engine's cookies to `nova.downloads.start` and shows an empty page;
 *   - electron/downloads.cjs only downloads http(s) addresses asked for by the main window.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { RawSocketHttpClient } from '../src/browser/networking/raw-socket-http-client';
import { ResourceLoader } from '../src/browser/networking/resource-loader';
import { CacheManager } from '../src/browser/networking/cache-manager';
import { CookieService, setActiveCookieService } from '../src/browser/networking/cookie-service';
import { PageLoader } from '../src/browser/engine/page-loader';
import type { HttpRequestSpec, HttpResponseSpec, IHttpClient } from '../src/browser/networking/request-manager';

const PAGE_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const ATTACHMENT = 'attachment; filename="big.bin"';

let server: http.Server;
let origin = '';
let closedEarly = 0; // attachment responses whose connection the client closed before the body was sent

beforeAll(async () => {
  server = http.createServer((req, res) => {
    // 1 MiB announced, 1 KiB sent, the rest never: only a client that stops at the headers finishes.
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': ATTACHMENT, 'content-length': String(1 << 20) });
    res.write(Buffer.alloc(1024, 7));
    res.on('close', () => { if (!res.writableFinished) closedEarly++; });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

afterEach(() => {
  delete (globalThis as { nova?: unknown }).nova;
  setActiveCookieService(null);
});

const spec = (accept: string, timeoutMs = 5_000): HttpRequestSpec =>
  ({ url: `${origin}/big.bin`, method: 'GET', headers: new Map([['accept', accept]]), timeoutMs });

describe('RawSocketHttpClient: a page load answered with an attachment', () => {
  it('stops at the headers and closes the connection', async () => {
    const res = await new RawSocketHttpClient().send(spec(PAGE_ACCEPT), new AbortController().signal);
    expect(res.statusCode).toBe(200);
    expect(res.headers.get('content-disposition')).toBe(ATTACHMENT);
    expect(res.body).toBe('');
    await vi.waitFor(() => expect(closedEarly).toBe(1));
  });

  it('still reads the body of any other request (a script fetch of a file)', async () => {
    // The body never ends, so this request runs into its timeout instead of returning early.
    await expect(new RawSocketHttpClient().send(spec('*/*', 400), new AbortController().signal)).rejects.toThrow(/timed out/);
  });
});

describe('ResourceLoader cache', () => {
  const countingClient = (disposition?: string) => {
    const client = {
      calls: 0,
      async send(request: HttpRequestSpec): Promise<HttpResponseSpec> {
        client.calls++;
        const headers = new Map([['content-type', 'application/octet-stream'], ['cache-control', 'max-age=3600']]);
        if (disposition) headers.set('content-disposition', disposition);
        return { url: request.url, statusCode: 200, statusText: 'OK', headers, body: '', bodyBinary: null, redirected: false, redirectChain: [] };
      },
    };
    return client;
  };
  const loadTwice = async (client: IHttpClient) => {
    const loader = new ResourceLoader(client);
    loader.setCache(new CacheManager());
    for (let i = 0; i < 2; i++) await loader.loadResource('https://x.test/file.bin', 'document', { signal: new AbortController().signal });
  };

  it('keeps an ordinary response (the cache works here) but never an attachment', async () => {
    const ordinary = countingClient();
    await loadTwice(ordinary);
    expect(ordinary.calls).toBe(1);
    const attachment = countingClient(ATTACHMENT);
    await loadTwice(attachment);
    expect(attachment.calls).toBe(2);
  });
});

describe('PageLoader hands an attachment to the downloader', () => {
  const attachmentLoader = {
    loadResource: vi.fn(async () => ({
      url: 'https://x.test/files/r.bin', statusCode: 200, error: null, body: '', contentType: 'application/octet-stream',
      headers: new Map([['content-disposition', 'attachment; filename="r.bin"']]), loadedAt: 0,
    })),
  };

  it('passes the final address and the engine cookies for it, and shows an empty page', async () => {
    const cookies = new CookieService();
    cookies.jar.setFromResponse('https://x.test/', ['sid=abc; Path=/; HttpOnly', 'theme=dark; Path=/other']);
    setActiveCookieService(cookies);
    const start = vi.fn(async () => true);
    (globalThis as { nova?: unknown }).nova = { downloads: { start } };

    const result = await new PageLoader(attachmentLoader as never).load('https://x.test/get?id=1', new AbortController().signal);
    expect(start).toHaveBeenCalledWith('https://x.test/files/r.bin', 'sid=abc');
    expect(result.statusCode).toBe(200);
    expect(result.body).toContain('<body></body>');
  });

  it('without a downloader (Android, web build) returns the response as it came', async () => {
    const result = await new PageLoader(attachmentLoader as never).load('https://x.test/get?id=1', new AbortController().signal);
    expect(result.contentType).toBe('application/octet-stream');
  });
});

describe('electron/downloads.cjs nova:download:start', () => {
  const { installDownloads } = createRequire(import.meta.url)('../electron/downloads.cjs') as {
    installDownloads(deps: unknown): unknown;
  };
  const setup = () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const downloadURL = vi.fn();
    const webContents = { downloadURL, session: { on: vi.fn() }, send: vi.fn() };
    const win = { webContents, isDestroyed: () => false };
    installDownloads({
      app: { getPath: () => 'C:\\Downloads' },
      ipcMain: { handle: (channel: string, fn: never) => handlers.set(channel, fn), removeHandler: vi.fn() },
      shell: {},
      win,
    });
    const start = (sender: unknown, url: unknown, cookie: unknown) => handlers.get('nova:download:start')!({ sender }, url, cookie);
    return { start, downloadURL, webContents };
  };

  it('downloads an http(s) address with the cookie header', () => {
    const { start, downloadURL, webContents } = setup();
    expect(start(webContents, 'https://x.test/r.bin', 'sid=abc')).toBe(true);
    expect(downloadURL).toHaveBeenCalledWith('https://x.test/r.bin', { headers: { cookie: 'sid=abc' } });
    expect(start(webContents, 'http://x.test/r.bin', '')).toBe(true);
    expect(downloadURL).toHaveBeenLastCalledWith('http://x.test/r.bin', undefined);
  });

  it('refuses other schemes, other senders, and a cookie that would add header lines', () => {
    const { start, downloadURL, webContents } = setup();
    expect(start(webContents, 'file:///C:/Windows/win.ini', '')).toBe(false);
    expect(start(webContents, 'not a url', '')).toBe(false);
    expect(start({}, 'https://x.test/r.bin', '')).toBe(false);
    expect(downloadURL).not.toHaveBeenCalled();
    expect(start(webContents, 'https://x.test/r.bin', 'a=1\r\nx-evil: 1')).toBe(true);
    expect(downloadURL).toHaveBeenCalledWith('https://x.test/r.bin', undefined);
  });
});
