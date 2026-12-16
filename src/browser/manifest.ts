/**
 * @file src/browser/manifest.ts
 *
 * Web App Manifest — Manifest v3 for Nova Browser PWA.
 * Defines the application metadata used when the user adds Nova to
 * the home screen (Add to Home Screen CTA in the Dashboard).
 *
 * OOP PRINCIPLES
 * ─────────────────────
 *  Single-Resp.     Only provides the manifest object consumed by the
 *                   `<link rel="manifest">` tag in `index.html`.
 *  Immutable        Manifest is created once at build time; runtime
 *                   read-only.
 * ─────────────────────────────────────────────────────────────────────────────
 */

/** The public, read-only Web App Manifest. */
export interface Manifest {
  /** Short version of the name to be displayed on the home screen. */
  readonly short_name: string;
  /** Full name of the application. */
  readonly name: string;
  /** URL to launch the app when its icon is clicked. */
  readonly start_url: string;
  /** Display mode for the app. */
  readonly display: 'standalone' | 'fullscreen' | 'minimal-ui' | 'browser';
  /** Orientation lock for the app. */
  readonly orientation: 'any' | 'natural' | 'portrait' | 'portrait-primary' | 'portrait-secondary' | 'landscape' | 'landscape-primary' | 'landscape-secondary';
  /** Theme color for the toolbar/status bar. */
  readonly theme_color: string;
  /** Background color to be displayed behind the app, on installation. */
  readonly background_color: string;
  /** Array of icon objects. */
  readonly icons: readonly Icon[];
  /** Shortcut icon used by the browser chrome. */
  readonly shortcut_icon: string;
  /** Array of related applications (e.g., other installed PWAs). */
  readonly related_applications?: readonly RelatedApplication[];
}

/** Icon metadata for the manifest. */
export interface Icon {
  /** The source of the icon. Must be a PNG. */
  readonly src: string;
  /** The size of the icon in pixels. */
  readonly sizes: string;
  /** The type of the icon file. */
  readonly type?: string;
  /** Platform-specific title for the icon. */
  readonly purpose?: string;
}

/** Related application metadata. */
export interface RelatedApplication {
  /** The identifier for the related application. */
  readonly platform: string;
  /** The URL prefix for the application. */
  readonly url: string;
  /** The name of the application. */
  readonly name: string;
  /** The icons associated with the application. */
  readonly icons?: readonly string[];
}

/** Default Manifest instance for Nova Browser. */
export const defaultManifest: Manifest = {
  short_name: 'Nova',
  name: 'Nova Browser',
  start_url: '/',
  display: 'standalone',
  orientation: 'any',
  theme_color: '#ffffff',
  background_color: '#ffffff',
  icons: [
    {
      src: '/assets/icons/icon-72x72.png',
      sizes: '72x72',
      type: 'image/png',
    },
    {
      src: '/assets/icons/icon-96x96.png',
      sizes: '96x96',
      type: 'image/png',
    },
    {
      src: '/assets/icons/icon-128x128.png',
      sizes: '128x128',
      type: 'image/png',
    },
    {
      src: '/assets/icons/icon-144x144.png',
      sizes: '144x144',
      type: 'image/png',
    },
    {
      src: '/assets/icons/icon-152x152.png',
      sizes: '152x152',
      type: 'image/png',
    },
    {
      src: '/assets/icons/icon-192x192.png',
      sizes: '192x192',
      type: 'image/png',
    },
    {
      src: '/assets/icons/icon-384x384.png',
      sizes: '384x384',
      type: 'image/png',
    },
    {
      src: '/assets/icons/icon-512x512.png',
      sizes: '512x512',
      type: 'image/png',
    },
  ],
  shortcut_icon: '/assets/icons/icon-32x32.png',
};