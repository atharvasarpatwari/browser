/**
 * Extension background page — long-lived context for extensions that need
 * persistent state, timers, and global event listening.
 *
 * Background pages run in a dedicated VM context separate from content scripts
 * and the main browser UI. They have limited APIs compared to full Node but
 * can use Web Crypto, indexedDB, and the full Permissions API.
 */

import type { IDisposable } from '../app/dependency-container';
import { ContentBridge } from './content-bridge';

/** Background page state. */
type BackgroundState = 'initializing' | 'running' | 'paused' | 'error' | 'disposed';

/** Message from the background page to content scripts or the host. */
type BackgroundMessage =
  | { type: 'init'; extensionId: string }
  | { type: 'command'; name: string; data?: unknown; target: 'content' | 'popup' }
  | { type: 'response'; requestId: string; data?: unknown }
  | { type: 'event'; name: string; data?: unknown };

/** Options for creating a background page. */
interface BackgroundPageOptions {
  /** Extension ID. */
  readonly extensionId: string;
  /** Path to the background script. */
  readonly scriptPath: string;
  /** Whether the background page is service worker style (no persistent DOM). */
  readonly serviceWorker?: boolean;
}

/** API exposed by the background page to the extension system. */
export interface BackgroundPageAPI {
  /** Send a message to a content script. */
  sendToContent(scriptId: string, message: BackgroundMessage): void;
  /** Broadcast a message to all content scripts. */
  broadcast(message: BackgroundMessage): void;
  /** Register a listener for commands from the host. */
  onMessage(callback: (message: BackgroundMessage) => void): void;
  /** Get the background page's state. */
  get state(): BackgroundState;
  /** Dispose of the background page. */
  dispose(): Promise<void>;
}

/** Background page implementation.
 *  Manages the extension's persistent context, message routing, and lifecycle.
 */
export class BackgroundPage implements BackgroundPageAPI, IDisposable {
  private readonly extensionId: string;
  private readonly scriptPath: string;
  private readonly serviceWorker: boolean;
  private _state: BackgroundState = 'initializing';
  private messageListeners: ((message: BackgroundMessage) => void)[] = [];
  private disposed = false;
  private pageReady = false;

  constructor(options: BackgroundPageOptions) {
    this.extensionId = options.extensionId;
    this.scriptPath = options.scriptPath;
    this.serviceWorker = !!options.serviceWorker;
  }

  /** Get the background page's state. */
  get state(): BackgroundState {
    return this._state;
  }

  /** Initialize the background page context. */
  async initialize(): Promise<void> {
    this._state = 'initializing';
    try {
      // In a real implementation, this would load and evaluate the background script
      // For now, simulate initialization
      this.pageReady = true;
      this._state = 'running';
      console.log(`[Background ${this.extensionId}] initialized`);
    } catch (err) {
      this._state = 'error';
      console.error(`[Background ${this.extensionId}] initialization failed:`, err);
      throw err;
    }
  }

  /** Send a message to a content script. */
  sendToContent(scriptId: string, message: BackgroundMessage): void {
    if (this.disposed) {
      console.warn(`Cannot send to disposed background page ${this.extensionId}`);
      return;
    }
    console.log(`[Background ${this.extensionId} → content ${scriptId}]`, message);
  }

  /** Broadcast a message to all content scripts. */
  broadcast(message: BackgroundMessage): void {
    if (this.disposed) return;
    console.log(`[Background ${this.extensionId}] broadcast`, message);
  }

  /** Register a listener for messages from the host or other modules. */
  onMessage(callback: (message: BackgroundMessage) => void): void {
    this.messageListeners.push(callback);
  }

  /** Process an incoming message. */
  processMessage(message: BackgroundMessage): void {
    for (const listener of this.messageListeners) {
      try {
        listener(message);
      } catch (err) {
        console.error('Error in background message listener:', err);
      }
    }
  }

  /** Dispose of the background page. */
  dispose(): Promise<void> {
    this.disposed = true;
    this.messageListeners.length = 0;
    this.pageReady = false;
    this._state = 'disposed';
    return Promise.resolve();
  }
}