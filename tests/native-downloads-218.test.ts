/**
 * Windows downloads (phase 2): attachments are saved by Chromium's downloader under a free name, mirrored into the
 * DownloadManager (nova://downloads), and the engine shows an empty page instead of an error.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { DownloadManager } from '../src/browser/downloads/download-manager';
import type { NativeDownloadEvent } from '../src/browser/downloads/native-downloads';
import { PageLoader } from '../src/browser/engine/page-loader';

const { uniquePath } = createRequire(import.meta.url)('../electron/downloads.cjs') as { uniquePath(dir: string, name: string): string };
const setBridge = (bridge: unknown) => { (globalThis as { nova?: unknown }).nova = bridge === undefined ? undefined : { downloads: bridge }; };
afterEach(() => { delete (globalThis as { nova?: unknown }).nova; });

describe('uniquePath (electron/downloads.cjs)', () => {
  it('takes the name, then "name (1).ext", "name (2).ext"…, and never escapes the folder', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-dl-'));
    try {
      expect(uniquePath(dir, 'report.bin')).toBe(path.join(dir, 'report.bin'));
      fs.writeFileSync(path.join(dir, 'report.bin'), 'x');
      expect(uniquePath(dir, 'report.bin')).toBe(path.join(dir, 'report (1).bin'));
      fs.writeFileSync(path.join(dir, 'report (1).bin'), 'x');
      expect(uniquePath(dir, 'report.bin')).toBe(path.join(dir, 'report (2).bin'));
      expect(path.dirname(uniquePath(dir, '..\\..\\evil.exe'))).toBe(dir);
      expect(path.basename(uniquePath(dir, ''))).toBe('download');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('DownloadManager.mirror', () => {
  const ev = (state: NativeDownloadEvent['state'], received = 0, total = 100): NativeDownloadEvent =>
    ({ id: '1:https://x.test/report.bin', url: 'https://x.test/report.bin', filename: 'report.bin', path: 'C:\\D\\report.bin', mimeType: 'application/octet-stream', received, total, state });

  it('lists a native download and follows it to completion', () => {
    const dm = new DownloadManager();
    const kinds: string[] = [];
    for (const k of ['downloadCreated', 'downloadProgress', 'downloadCompleted'] as const) dm.on(k, (e) => kinds.push(e.kind));
    dm.mirror(ev('progressing', 10));
    dm.mirror(ev('progressing', 60));
    dm.mirror(ev('completed', 100));
    expect(dm.items).toHaveLength(1);
    expect(dm.items[0]).toMatchObject({ filename: 'report.bin', path: 'C:\\D\\report.bin', state: 'completed', receivedBytes: 100 });
    expect(kinds).toEqual(['downloadCreated', 'downloadProgress', 'downloadProgress', 'downloadCompleted']);
  });

  it('marks an interrupted download failed', () => {
    const dm = new DownloadManager();
    dm.mirror(ev('progressing'));
    dm.mirror(ev('interrupted'));
    expect(dm.items[0]!.state).toBe('failed');
  });

  it('cancels through the downloader; pause does not apply', async () => {
    const cancel = vi.fn(async () => true);
    setBridge({ cancel });
    const dm = new DownloadManager();
    dm.mirror(ev('progressing'));
    const id = dm.items[0]!.id;
    expect(await dm.pause(id)).toBe(false);
    expect(await dm.cancel(id)).toBe(true);
    expect(cancel).toHaveBeenCalledWith('1:https://x.test/report.bin');
    dm.mirror(ev('cancelled'));
    expect(dm.items[0]!.state).toBe('cancelled');
  });
});

describe('PageLoader after a download handoff', () => {
  const failing = { loadResource: vi.fn(async () => ({ url: 'https://x.test/report.bin', statusCode: 0, error: 'Failed to fetch', body: '', headers: new Map(), contentType: '', loadedAt: 0 })) };

  it('shows an empty page when the fetch was handed to the downloader', async () => {
    setBridge({ handedOffRecently: async () => true });
    const result = await new PageLoader(failing as never).load('https://x.test/report.bin', new AbortController().signal);
    expect(result.statusCode).toBe(200);
    expect(result.body).toContain('<body></body>');
  });

  it('still reports a real network failure', async () => {
    setBridge({ handedOffRecently: async () => false });
    await expect(new PageLoader(failing as never).load('https://x.test/report.bin', new AbortController().signal)).rejects.toThrow();
    setBridge(undefined);
    await expect(new PageLoader(failing as never).load('https://x.test/report.bin', new AbortController().signal)).rejects.toThrow();
  });
});
