import type { IDisposable } from '../../app/dependency-container';

/** WebGPU context state. */
type WebGPUState = 'initializing' | 'ready' | 'error' | 'unsupported';

/** Options for WebGPU context creation. */
interface WebGPUOptions {
  /** Whether to fail gracefully if WebGPU is unavailable. */
  readonly failGracefully: boolean;
  /** Preferred adapter type. */
  readonly adapterType?: 'default' | 'powerful' | 'efficient';
}

/** WebGPU context manager.
 *  Handles WebGPU initialization, adapter selection, and device creation.
 *  Provides a unified interface for the paint engine to use GPU acceleration.
 */
export class WebGPUContext implements IDisposable {
  state: WebGPUState = 'initializing';
  device: GPUDevice | null = null;
  queue: GPUQueue | null = null;
  canvas: HTMLCanvasElement | null = null;
  onReadyCallbacks: ((gpu: GPUDevice, queue: GPUQueue) => void)[] = [];

  /** Whether WebGPU is supported in this browser. */
  get supported(): boolean {
    return 'gpu' in navigator;
  }

  /**
   * Create a WebGPU context for the given canvas.
   * @param canvas The HTML canvas element to associate with WebGPU.
   * @param options Configuration options.
   */
  async init(canvas: HTMLCanvasElement, options: WebGPUOptions = { failGracefully: true }): Promise<void> {
    this.canvas = canvas;

    // Check if WebGPU is available
    if (!('gpu' in navigator)) {
      this.state = 'unsupported';
      if (options.failGracefully) {
        console.warn('WebGPU is not supported in this browser.');
      }
      return;
    }

    try {
      const adapter = await (navigator as any).gpu.requestAdapter({
        powerPreference: options.adapterType === 'powerful' ? 'high-performance' : 'default',
      });

      if (!adapter) {
        this.state = 'error';
        console.error('Could not find WebGPU adapter.');
        if (options.failGracefully) return;
        throw new Error('Could not find WebGPU adapter.');
      }

      const device = await adapter.requestDevice();
      this.queue = device.queue;
      this.state = 'ready';

      // Call all ready callbacks (only if queue is available)
      if (this.queue) {
        for (const callback of this.onReadyCallbacks) {
          try {
            callback(device, this.queue);
          } catch {
            // Ignore callback errors
          }
        }
      }
    } catch (err) {
      this.state = 'error';
      console.error('WebGPU initialization failed:', err);
      if (!options.failGracefully) throw err;
    }
  }

  /** Wait for the WebGPU context to be ready. */
  waitForReady(): Promise<[GPUDevice, GPUQueue]> {
    if (this.state === 'ready') {
      return Promise.resolve([this.device!, this.queue!]);
    }
    if (this.state === 'unsupported' || this.state === 'error') {
      return Promise.reject(new Error(`WebGPU is ${this.state}`));
    }
    // Return a promise that resolves when ready
    return new Promise<[GPUDevice, GPUQueue]>((resolve) => {
      this.onReadyCallbacks.push((device, queue) => resolve([device, queue]));
    });
  }

  /** Register a callback to be called when WebGPU is ready. */
  onReady(callback: (gpu: GPUDevice, queue: GPUQueue) => void): void {
    this.onReadyCallbacks.push(callback);
  }

  /** Dispose of WebGPU resources. */
  dispose(): void {
    this.state = 'initializing';
    this.device = null;
    this.queue = null;
    this.canvas = null;
    this.onReadyCallbacks.length = 0;
  }
}