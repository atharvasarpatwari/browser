/**
 * @file src/browser/service-worker/registration.ts
 *
 * Service Worker Registration — manages the lifecycle of the Nova PWA
 * service worker, checks for updates, and handles version migrations.
 *
 * OOP PRINCIPLES
 * ─────────────────────
 *  Single-Resp.     Only manages SW registration + update checking.
 *  Dependency-Inv.  Injects CacheStrategy via constructor; keeps SW logic
 *                   decoupled from caching strategy details.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import type { IDisposable } from '../../app/dependency-container';
import type { CacheStrategy } from './cache-strategies';

/** Registration options for the Service Worker. */
interface RegistrationOptions {
  /** Scope of the Service Worker (relative to the page's origin). */
  readonly scope: string;
  /** Optional version string for cache versioning. */
  readonly version?: string;
}

/** Result of a Service Worker registration check. */
interface RegistrationResult {
  /** Whether a new SW was found. */
  readonly updated: boolean;
  /** Current SW version, if any. */
  readonly version?: string;
  /** Scope of the registered SW. */
  readonly scope: string;
}

/** Service Worker Registration manager.
 *  Handles SW registration, update checking, and version tracking.
 */
export class ServiceWorkerRegistration implements IDisposable {
  private readonly scope: string;
  private readonly version: string | undefined;
  private readonly onUpdateCallback: ((newVersion: string) => void) | undefined;
  private swRegistration: ServiceWorkerRegistration | null = null;
  private disposing = false;

  constructor(options: RegistrationOptions, onUpdateCallback?: (newVersion: string) => void) {
    this.scope = options.scope;
    this.version = options.version;
    this.onUpdateCallback = onUpdateCallback;
  }

  /** Register the Service Worker and return the registration. */
  async register(): Promise<ServiceWorkerRegistration> {
    if (this.swRegistration !== null || this.disposing) {
      return this;
    }

    try {
      const reg = await navigator.serviceWorker.register('/service-worker.js', {
        scope: this.scope,
      });
      this.swRegistration = reg;

      // Listen for update events
      reg.onupdatefound = () => {
        const newSW = reg.installing;
        newSW.onstatechange = () => {
          if (newSW.state === 'installed') {
            // There is a new version of the SW available
            if (navigator.serviceWorker.controller) {
              this.onUpdateCallback?.(newSW.scriptURL?.split('/').pop() ?? 'unknown');
            }
          }
        };
      };

      // Listen for controller change (page reload triggered by SW)
      reg.oncontrollerchange = () => {
        this.onUpdateCallback?.(this.swRegistration?.active?.scriptURL?.split('/').pop() ?? 'unknown');
      };

      return this;
    } catch (err) {
      console.error('Service Worker registration failed:', err);
      throw err;
    }
  }

  /** Check if an update is available. */
  async checkForUpdate(): Promise<RegistrationResult> {
    if (!this.swRegistration) {
      return { updated: false, scope: this.scope };
    }

    // If the SW is currently installing, there's an update
    if (this.swRegistration.installing) {
      return { updated: true, scope: this.scope };
    }

    // Otherwise, check if the controller has changed
    if (navigator.serviceWorker.controller && this.swRegistration.controller !== navigator.serviceWorker.controller) {
      return { updated: true, scope: this.scope };
    }

    return { updated: false, scope: this.scope };
  }

  /** Dispose of the registration observer. */
  dispose(): void {
    this.disposing = true;
    this.onUpdateCallback = undefined;
  }
}