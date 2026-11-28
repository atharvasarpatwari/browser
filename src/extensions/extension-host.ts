/**
 * Extension host runtime — manages the lifecycle of loaded extensions.
 * Provides a sandboxed environment for background pages and message passing.
 */

import type { IDisposable } from '../app/dependency-container';
import { validateRequired } from './manifest';

/** States of an extension's lifecycle. */
type ExtensionState = 'loading' | 'ready' | 'running' | 'error' | 'unloading' | 'disabled';

/** Message types that can be sent between host and content scripts. */
type ExtensionMessage =
  | { type: 'init'; data?: unknown }
  | { type: 'command'; name: string; data?: unknown }
  | { type: 'response'; requestId: string; data?: unknown }
  | { type: 'error'; requestId: string; message: string };

/** Options for creating an extension host. */
interface ExtensionHostOptions {
  /** ID of the extension to load. */
  readonly extensionId: string;
  /** Path to the extension directory or main script. */
  readonly extensionPath: string;
  /** Whether to run in background mode. */
  readonly background?: boolean;
}

/** API contract for extension host communication. */
export interface ExtensionHostAPI {
  /** Send a message to the extension context. */
  sendMessage(message: ExtensionMessage): void;
  /** Register a one-time message listener. */
  onMessage(callback: (message: ExtensionMessage) => void): void;
  /** Remove a message listener. */
  offMessage(callback: (message: ExtensionMessage) => void): void;
  /** Get the extension's current state. */
  get state(): ExtensionState;
  /** Dispose of the extension host and clean up resources. */
  dispose(): Promise<void>;
}

/** Base extension host implementation.
 *  Handles message routing, state management, and lifecycle.
 */
export class ExtensionHost implements ExtensionHostAPI, IDisposable {
  private readonly extensionId: string;
  private readonly extensionPath: string;
  private _state: ExtensionState = 'loading';
  private messageListeners: ((message: ExtensionMessage) => void)[] = [];
  private isDisposed = false;

  constructor(options: ExtensionHostOptions) {
    this.extensionId = options.extensionId;
    this.extensionPath = options.extensionPath;
  }

  /** Get the extension's current state. */
  get state(): ExtensionState {
    return this.state;
  }

  /** Send a message to the extension context. */
  sendMessage(message: ExtensionMessage): void {
    if (this.isDisposed) {
      console.warn(`Cannot send message to disposed extension ${this.extensionId}`);
      return;
    }
    // In a real implementation, this would route to the extension VM
    console.log(`[Extension ${this.extensionId}] sending message:`, message);
  }

  /** Register a one-time message listener. */
  onMessage(callback: (message: ExtensionMessage) => void): void {
    this.messageListeners.push(callback);
  }

  /** Remove a message listener. */
  offMessage(callback: (message: ExtensionMessage) => void): void {
    this.messageListeners = this.messageListeners.filter(l => l !== callback);
  }

  /** Load the extension script/manifest. */
  async load(): Promise<void> {
    this._state = 'loading';
    try {
      // Parse manifest
      const manifest = await this.parseManifest();
      validateRequired(manifest, 'id');
      validateRequired(manifest, 'name');
      validateRequired(manifest, 'version');

      this._state = 'ready';
      console.log(`[Extension ${this.extensionId}] loaded: ${manifest.name} v${manifest.version}`);
    } catch (err) {
      this._state = 'error';
      console.error(`[Extension ${this.extensionId}] failed to load:`, err);
      throw err;
    }
  }

  /** Parse the extension manifest. */
  private async parseManifest(): Promise<import('../extensions/manifest').ExtensionManifest> {
    // In a real implementation, this would read the manifest.json file
    // For now, return a minimal valid manifest
    return {
      id: this.extensionId,
      name: `Extension ${this.extensionId}`,
      version: '1.0.0',
      background: true,
    };
  }

  /** Start the extension runtime. */
  async start(): Promise<void> {
    if (this._state !== 'ready') {
      throw new Error(`Extension ${this.extensionId} is not ready`);
    }
    this._state = 'running';
    console.log(`[Extension ${this.extensionId}] started`);
  }

  /** Stop the extension runtime. */
  async stop(): Promise<void> {
    this._state = 'unloading';
    console.log(`[Extension ${this.extensionId}] stopping`);
    this._state = 'disabled';
  }

  /** Dispose of the extension host and clean up resources. */
  dispose(): Promise<void> {
    this.isDisposed = true;
    this.messageListeners.length = 0;
    this._state = 'disabled';
    return Promise.resolve();
  }
}