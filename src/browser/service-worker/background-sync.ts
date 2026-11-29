/**
 * @file src/browser/service-worker/background-sync.ts
 *
 * Background Sync — queues failed network requests and retries them when
 * the browser has connectivity and the user is active. Enables offline
 * first-class experience: the JS thread can queue requests that are
 * persisted to IndexedDB and retried when the SW is active.
 *
 * OOP PRINCIPLES
 * ─────────────────────
 *  Single-Resp.     Only manages the queue + retry lifecycle of failed requests.
 *  Persistent       Queue survives SW restarts and browser restarts via IDB.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import type { IDisposable } from '../../app/dependency-container';
import { openDB, deleteDB, extend } from 'idb';

/** Request to be queued for background sync. */
interface QueuedRequest {
  /** Unique identifier for the queued request. */
  readonly id: string;
  /** The original request. */
  readonly request: Request;
  /** The function to execute on retry (typically `fetch`). */
  readonly retry: () => Promise<Response>;
  /** Timestamp when the request was first queued. */
  readonly timestamp: number;
  /** Number of retry attempts so far. */
  readonly attempts: number;
}

/** Background Sync manager. */
export class BackgroundSync implements IDisposable {
  private static dbName = 'nova-pwa-sync';
  private static storeName = 'queued-requests';
  private db: IDBDatabase | null = null;
  private disposing = false;

  /** Initialize the IndexedDB database for the sync queue. */
  async init(): Promise<void> {
    this.db = await openDB(BackgroundSync.dbName, 1, {
      upgrade: (db) => {
        db.createObjectStore(BackgroundSync.storeName);
      },
    });
  }

  /** Queue a request for background sync. */
  async queueRequest(request: Request, retry: () => Promise<Response>): Promise<string> {
    const id = crypto.randomUUID();
    const timestamp = Date.now();
    const attempts = 0;

    const qr: QueuedRequest = { id, request, retry, timestamp, attempts };

    if (!this.db) await this.init();
    await this.db.add(BackgroundSync.storeName, qr);
    return id;
  }

  /** Retry all pending requests. */
  async retryAll(): Promise<{ success: string[]; failed: string[] }> {
    if (!this.db) return { success: [], failed: [] };

    const tx = this.db.transaction(BackgroundSync.storeName, 'readwrite');
    const store = tx.objectStore(BackgroundSync.storeName);
    const all = await store.getAll();

    const success: string[] = [];
    const failed: string[] = [];

    for (const qr of all) {
      try {
        const res = await qr.retry();
        await store.delete(qr.id);
        success.push(qr.id);
      } catch (err) {
        // Increment attempt count and re-queue
        qr.attempts++;
        await store.put(qr);
        failed.push(qr.id);
      }
    }

    await tx.done;
    return { success, failed };
  }

  /** Dispose of the BackgroundSync manager. */
  dispose(): void {
    this.disposing = true;
    this.db = null;
  }
}