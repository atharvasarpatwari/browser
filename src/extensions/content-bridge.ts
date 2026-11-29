/**
 * Extension content script bridge — connects extension VM to Nova browser DOM.
 * Provides a safe API for extensions to interact with the page while
 * maintaining context isolation.
 */

import type { IDisposable } from '../app/dependency-container';

/** Message types sent from content script to host. */
type ContentScriptMessage =
  | { type: 'getSelection'; target: 'window' | 'document' }
  | { type: 'eval'; expression: string; target: 'window' | 'document' }
  | { type: 'domQuery'; selector: string; root: string }
  | { type: 'clipboard'; action: 'read' | 'write'; text?: string }
  | { type: 'storage'; area: 'local' | 'session' | 'sync'; key: string; value?: string };

/** Response from the bridge to content script. */
type BridgeResponse =
  | { type: 'selection'; text: string | null; range: { start: number; end: number } }
  | { type: 'eval'; result: unknown; hadError: boolean }
  | { type: 'domQuery'; nodes: Node[]; found: boolean }
  | { type: 'clipboard'; success: boolean }
  | { type: 'storage'; found: boolean; value?: string }
  | { type: 'error'; message: string };

/** Options for creating a content script bridge. */
interface ContentBridgeOptions {
  /** The extension ID that owns this bridge. */
  readonly extensionId: string;
  /** The sandbox origin for the content script. */
  readonly sandboxOrigin: string;
  /** Whether the bridge is in a top-level context. */
  readonly topLevel?: boolean;
}

/** Bridge between content script and extension host. */
export class ContentBridge implements IDisposable {
  private readonly extensionId: string;
  private readonly sandboxOrigin: string;
  private readonly topLevel: boolean;
  private disposed = false;
  private messageQueue: ContentScriptMessage[] = [];

  constructor(options: ContentBridgeOptions) {
    this.extensionId = options.extensionId;
    this.sandboxOrigin = options.sandboxOrigin;
    this.topLevel = options.topLevel === true;
  }

  /** Send a message through the bridge. */
  send(message: ContentScriptMessage): void {
    if (this.disposed) {
      console.warn(`Cannot send message through disposed bridge for extension ${this.extensionId}`);
      return;
    }
    this.messageQueue.push(message);
    // In real implementation, this would postMessage to the extension VM
    // console.log(`[Bridge ${this.extensionId}] sending:`, message);
  }

/** Receive a message response. */
  receive(): BridgeResponse | null {
    if (this.messageQueue.length === 0) return null;
    const raw = this.messageQueue.shift();
    if (raw === undefined) return null;
    // Return as BridgeResponse via unknown cast
    return raw as unknown as BridgeResponse | null;
  }

  /** Get the sandbox origin. */
  getSandboxOrigin(): string {
    return this.sandboxOrigin;
  }

  /** Check if the bridge is in a top-level context. */
  isTopLevel(): boolean {
    return this.topLevel;
  }

  /** Dispose of the content bridge. */
  dispose(): void {
    this.disposed = true;
    this.messageQueue.length = 0;
  }
}