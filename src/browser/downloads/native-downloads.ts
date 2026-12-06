/** A download saved by Chromium's downloader in the Windows app (electron/downloads.cjs → preload `nova.downloads`). */
interface NativeDownloadEvent {
  readonly id: string;
  readonly url: string;
  readonly filename: string;
  readonly path: string;
  readonly mimeType: string;
  readonly received: number;
  readonly total: number;
  readonly state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
}

interface NativeDownloads {
  /** Saves `url` with Chromium's downloader, sending `cookie` (the engine's Cookie header for it, or ''). */
  start(url: string, cookie: string): Promise<boolean>;
  cancel(id: string): Promise<boolean>;
  show(path: string): Promise<boolean>;
  open(path: string): Promise<boolean>;
  onEvent(handler: (event: NativeDownloadEvent) => void): () => void;
}

/** The Windows app's downloader, or null (Android, web build, tests). */
function nativeDownloads(): NativeDownloads | null {
  return (globalThis as { nova?: { downloads?: NativeDownloads } }).nova?.downloads ?? null;
}

/** What the engine shows after its page fetch turned into a download (Android's NovaFetchBridge does the same). */
const EMPTY_PAGE = '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body></body></html>';

export { nativeDownloads, EMPTY_PAGE };
export type { NativeDownloadEvent, NativeDownloads };
