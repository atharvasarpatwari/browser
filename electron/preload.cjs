/**
 * @file electron/preload.cjs
 *
 * Boundary between the isolated Electron renderer and the main process
 * (Phase 5 contextIsolation migration, see doc/socket-proxy-design.md).
 *
 * Exposes four things on `window.nova` (the first is `ipc`; `app` carries launch addresses):
 *
 *   ipc     — the nova:net socket-proxy transport. `request` round-trips an
 *             RPC over ipcRenderer.invoke; `on` relays webContents.push
 *             frames ({ socketId, frame } envelopes) and returns an
 *             unsubscribe. The renderer never touches net/tls/dgram.
 *   require — controlled loader for the read-only Node builtins the renderer
 *             still legitimately needs. Narrow allowlist: fs/path/crypto/
 *             zlib/dns/os/tls. No net, no dgram — sockets are proxy-only.
 *   process — frozen snapshot for diagnostics only. Deliberately exposes no
 *             `on`/`listeners`, so src/browser/engine/process-guard.ts takes
 *             its window.onerror browser branch (a bare `process` global is
 *             never installed, so `typeof process === 'undefined'` holds).
 *   secureStorage — OS-keychain encrypt/decrypt for renderer-stored secrets
 *             (e.g. the Anthropic API key), round-tripped through main's
 *             safeStorage via electron/secure-store.cjs. Falls back to
 *             passing the value through unchanged when unavailable (e.g. no
 *             OS keychain) — src/browser/storage/secure-value.ts handles that.
 *
 * Buffer is intentionally absent: the page world gets its Buffer from
 * src/browser/buffer-polyfill.ts instead of a bridged Node Buffer.
 */

'use strict'

const { contextBridge, ipcRenderer } = require('electron')

const CHANNEL = 'nova:net'

/* -------------------------------------------------------------------------- */
/*  Controlled require — only the builtins the renderer resolves at runtime    */
/* -------------------------------------------------------------------------- */

const ALLOWED_MODULES = new Set([
  'node:fs', 'fs',
  'node:path', 'path',
  'node:crypto', 'crypto',
  'node:zlib', 'zlib',
  'node:dns', 'dns',
  'node:os', 'os',
  'node:tls', 'tls',
])

function safeRequire(name) {
  if (!ALLOWED_MODULES.has(name)) {
    throw new Error(`nova.require: module '${name}' is not allowed by the preload allowlist`)
  }
  return require(name)
}

/* -------------------------------------------------------------------------- */
/*  ipc — nova:net socket-proxy transport                                     */
/* -------------------------------------------------------------------------- */

const ipcBridge = Object.freeze({
  request(payload) {
    return ipcRenderer.invoke(CHANNEL, payload)
  },
  on(handler) {
    const listener = (_event, envelope) => handler(envelope)
    ipcRenderer.on(CHANNEL, listener)
    return () => ipcRenderer.removeListener(CHANNEL, listener)
  },
})

/* -------------------------------------------------------------------------- */
/*  app — links handed to the app from outside (a second launch, a command    */
/*  line argument): the page opens them in a tab                              */
/* -------------------------------------------------------------------------- */

const appBridge = Object.freeze({
  /** The address the app was started with (once), or null. */
  takeLaunchUrl() {
    return ipcRenderer.invoke('nova:app:launch-url')
  },
  /** Addresses sent by later launches of the app. Returns an unsubscribe. */
  onOpenUrl(handler) {
    const listener = (_event, address) => handler(String(address))
    ipcRenderer.on('nova:app:open-url', listener)
    return () => ipcRenderer.removeListener('nova:app:open-url', listener)
  },
})

/** Downloads saved by Chromium's downloader (electron/downloads.cjs). */
const downloadsBridge = Object.freeze({
  /** Saves `url` with Chromium's downloader; `cookie` is the engine's Cookie header for it (or ''). */
  start(url, cookie) {
    return ipcRenderer.invoke('nova:download:start', String(url), String(cookie || ''))
  },
  cancel(id) { return ipcRenderer.invoke('nova:download:cancel', String(id)) },
  show(file) { return ipcRenderer.invoke('nova:download:show', String(file)) },
  open(file) { return ipcRenderer.invoke('nova:download:open', String(file)) },
  /** Progress of every download. Returns an unsubscribe. */
  onEvent(handler) {
    const listener = (_event, data) => handler(data)
    ipcRenderer.on('nova:download', listener)
    return () => ipcRenderer.removeListener('nova:download', listener)
  },
})

/** Compatibility mode: a Chromium view over the page area for sites the engine cannot run (electron/compat-view.cjs). */
const rect = (b) => ({ x: Number(b && b.x), y: Number(b && b.y), width: Number(b && b.width), height: Number(b && b.height) })
const compatBridge = Object.freeze({
  needs(url) { return ipcRenderer.invoke('nova:compat:needs', String(url)) },
  open(url, bounds) { return ipcRenderer.invoke('nova:compat:open', String(url), rect(bounds)) },
  show(bounds) { return ipcRenderer.invoke('nova:compat:show', rect(bounds)) },
  hide() { return ipcRenderer.invoke('nova:compat:hide') },
  setBounds(bounds) { return ipcRenderer.invoke('nova:compat:bounds', rect(bounds)) },
  close() { return ipcRenderer.invoke('nova:compat:close') },
  go(action) { return ipcRenderer.invoke('nova:compat:go', String(action)) },
  toggle(url) { return ipcRenderer.invoke('nova:compat:toggle', String(url)) },
  setBlocking(enabled) { return ipcRenderer.invoke('nova:compat:blocking', !!enabled) },
  /** Page state (url, title, loading, back/forward, blocked counts). Returns an unsubscribe. */
  onState(handler) {
    const listener = (_event, data) => handler(data)
    ipcRenderer.on('nova:compat', listener)
    return () => ipcRenderer.removeListener('nova:compat', listener)
  },
  /** A link in the compatibility page to an ordinary site. Returns an unsubscribe. */
  onLeave(handler) {
    const listener = (_event, data) => handler(String(data && data.url))
    ipcRenderer.on('nova:compat:leave', listener)
    return () => ipcRenderer.removeListener('nova:compat:leave', listener)
  },
})

/* -------------------------------------------------------------------------- */
/*  crawler — nova:crawler control channel (electron/crawler-service.cjs)     */
/* -------------------------------------------------------------------------- */

const crawlerBridge = Object.freeze({
  request(payload) {
    return ipcRenderer.invoke('nova:crawler', payload)
  },
})

/* -------------------------------------------------------------------------- */
/*  secureStorage — nova:secure-storage OS-keychain bridge                    */
/* -------------------------------------------------------------------------- */

const SECURE_STORAGE_CHANNEL = 'nova:secure-storage'

const secureStorageBridge = Object.freeze({
  async encrypt(value) {
    const result = await ipcRenderer.invoke(SECURE_STORAGE_CHANNEL, { action: 'encrypt', value })
    return result.ok ? result.value : null
  },
  async decrypt(value) {
    const result = await ipcRenderer.invoke(SECURE_STORAGE_CHANNEL, { action: 'decrypt', value })
    return result.ok ? result.value : null
  },
})

/* -------------------------------------------------------------------------- */
/*  process — frozen diagnostics snapshot, no event-surface                   */
/* -------------------------------------------------------------------------- */

const processSnapshot = Object.freeze({
  platform: process.platform,
  arch: process.arch,
  pid: process.pid,
  version: process.version,
  versions: Object.freeze({
    node: process.versions.node,
    chrome: process.versions.chrome,
    electron: process.versions.electron,
  }),
  env: Object.freeze(Object.assign({}, process.env)),
})

/* -------------------------------------------------------------------------- */
/*  Expose                                                                     */
/* -------------------------------------------------------------------------- */

contextBridge.exposeInMainWorld('nova', {
  ipc: ipcBridge,
  app: appBridge,
  downloads: downloadsBridge,
  compat: compatBridge,
  crawler: crawlerBridge,
  require: safeRequire,
  process: processSnapshot,
  secureStorage: secureStorageBridge,
})