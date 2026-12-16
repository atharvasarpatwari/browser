/**
 * @file src/browser/service-worker/push-notifications.ts
 *
 * Push Notifications — manages the lifecycle of push subscriptions,
 * including subscription creation, server key validation, and message
 * handling. Uses VAPID (Voluntary Application Server Identification)
 * for authentication.
 *
 * OOP PRINCIPLES
 * ─────────────────────
 *  Single-Resp.     Only manages push subscription + message handling.
 *  Encapsulation    Subscription details are private; callers use public API.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import type { IDisposable } from '../../app/dependency-container';

/** VAPID public key (base64-encoded, 65536-bit recommended). */
const VAPID_PUBLIC_KEY =
  'BElissuesQGmZJ0KnSjrQq1B5paB7CSBJHaEbiVmG8p6D5-lN4vQxQ_os2k7mURc7uOZ53M2uYmOwG-PffGXmtcKuRc';

/** Push subscription state. */
type PushState = 'subscribed' | 'unsubscribing' | 'error';

/** Push notification manager. */
export class PushNotifications implements IDisposable {
  private readonly serviceWorkerRegistration: ServiceWorkerRegistration;
  private readonly vapidPublicKey: string;
  private subscriber: PushSubscription | null = null;
  private state: PushState = 'error';

  /**
   * Create a PushNotifications manager.
   * @param swRegistration The ServiceWorkerRegistration instance.
   * @param vapidPublicKey The VAPID public key for authentication.
   */
  constructor(swRegistration: ServiceWorkerRegistration, vapidPublicKey: string) {
    this.serviceWorkerRegistration = swRegistration;
    this.vapidPublicKey = vapidPublicKey;
  }

  /** Subscribe the user to push notifications. */
  async subscribe(): Promise<PushSubscription> {
    if (!('showNotification' in window)) {
      throw new Error('This browser does not support push notifications.');
    }

    try {
      const subscription = await this.serviceWorkerRegistration.pushManager.subscribe({
        userVisibleOnly: true,
        serverKey: this.urlBase64ToVAPIDKey(this.vapidPublicKey),
      });

      this.subscriber = subscription;
      this.state = 'subscribed';
      return subscription;
    } catch (err) {
      this.state = 'error';
      console.error('Push subscription failed:', err);
      throw err;
    }
  }

  /** Unsubscribe from push notifications. */
  async unsubscribe(): Promise<boolean> {
    if (!this.subscriber) return false;

    try {
      const result = await this.subscriber.unsubscribe();
      this.subscriber = null;
      this.state = 'error';
      return result;
    } catch (err) {
      console.error('Push unsubscription failed:', err);
      return false;
    }
  }

  /** Check whether the user is currently subscribed. */
  isSubscribed(): boolean {
    return this.state === 'subscribed' && this.subscriber !== null;
  }

  /** Handle a push message event (called from the SW). */
  onPush(event: PushEvent, callback: (payload: any) => void): void {
    event.waitUntil(
      this.subscriber
        ? callback(event.data.json?.payload ?? event.data.text())
        : callback(null)
    );
  }

  /** Convert a base64 VAPID key to the URL-safe format required by the API. */
  private urlBase64ToVAPIDKey(base64Key: string): Uint8Array {
    const padding = '='.repeat((4 - base64Key.length % 4) % 4);
    const base64 = (base64Key + padding).replace(/\-/g, '+').replace(/_/g, '/');

    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);

    for (let i = 0; i < rawData.length; i++) {
      outputArray[i] = rawData.charCodeAt(i);
    }

    return outputArray;
  }

  /** Dispose of the PushNotifications manager. */
  dispose(): void {
    this.subscriber = null;
    this.state = 'error';
  }
}