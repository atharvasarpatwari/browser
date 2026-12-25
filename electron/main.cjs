'use strict'

const { app, BrowserWindow, Menu, nativeImage, nativeTheme, session, ipcMain, shell, WebContentsView } = require('electron')
const { installDownloads } = require('./downloads.cjs')
const { installCompat } = require('./compat-view.cjs')
const path = require('path')
const url = require('url')
const fs = require('fs')

const {
  initNovaSocketOwner,
  disposeNovaSocketOwner,
  cleanupNovaSocketsForWebContents,
  __novaNetProbe,
} = require('./socket-owner.cjs')

const {
  initNovaCrawlerService,
  disposeNovaCrawlerService,
} = require('./crawler-service.cjs')
const {
  initNovaSecureStore,
  disposeNovaSecureStore,
} = require('./secure-store.cjs')

const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL
const APP_TITLE = 'Nova Browser'

// DevTools protocol exposure (TODO.md "DevTools protocol exposure" item):
// opt-in remote debugging for the packaged/production app via Chromium's
// --remote-debugging-port switch, reached at http://127.0.0.1:<port>/json.
// Gated on an explicit env var so it stays OFF by default — an open CDP port
// lets any local process inspect/control the renderer. In dev the Vite server
// is used and openDevTools() already handles the debugging path.
const REMOTE_DEBUG_PORT = process.env.NOVA_REMOTE_DEBUGGING_PORT
if (REMOTE_DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', REMOTE_DEBUG_PORT)
}

const HEALTH_LOG_ENABLED = process.env.NOVA_HEALTH_LOG !== '0'

// Health log target. In dev/unpacked the write next to main.cjs (project root)
// is fine, but when packaged __dirname points inside the read-only app.asar,
// so resolve to a writable per-user location instead. app.getPath('userData')
// is only valid after app is ready, hence the lazy getter.
function healthLogPath() {
  if (app.isPackaged) {
    try {
      return path.join(app.getPath('userData'), 'nova-health.log')
    } catch {
      // userData unavailable (very early) — fall back to a relative path
      return path.join(__dirname, '..', 'nova-health.log')
    }
  }
  return path.join(__dirname, '..', 'nova-health.log')
}

// ── Health log helpers ──────────────────────────────────────────────────────

function writeHealthLog(entry) {
  if (!HEALTH_LOG_ENABLED) return
  const line = `[${new Date().toISOString()}] ${entry}\n`
  try {
    fs.appendFileSync(healthLogPath(), line)
  } catch {
    /* log file unavailable — keep running */
  }
}

// ── Process-level resilience ────────────────────────────────────────────────
// Renderer crashes were already handled (render-process-gone / unresponsive
// below), but nothing caught a main-process-level exception — an uncaught
// throw or rejection here would take the whole app down silently. Log and
// keep running, matching the renderer side's "recover, don't die" approach.

process.on('uncaughtException', (err) => {
  console.error('[Nova] Uncaught exception in main process:', err)
  writeHealthLog(`MAIN_UNCAUGHT_EXCEPTION error=${err && err.message ? err.message : String(err)}`)
})

process.on('unhandledRejection', (reason) => {
  const message = reason && reason.message ? reason.message : String(reason)
  console.error('[Nova] Unhandled rejection in main process:', reason)
  writeHealthLog(`MAIN_UNHANDLED_REJECTION reason=${message}`)
})

function resolveIcon() {
  const candidates = [
    path.join(__dirname, '..', 'build', 'icon.png'),
    path.join(__dirname, '..', 'build', 'icon.ico'),
    path.join(__dirname, '..', 'assets', 'icon.png'),
  ]
  for (const candidate of candidates) {
    try {
      const image = nativeImage.createFromPath(candidate)
      if (!image.isEmpty()) return image
    } catch {
      /* keep trying */
    }
  }
  return undefined
}

// ── Security hardening ─────────────────────────────────────────────────────

function installSecurityPolicies(win) {
  // 1. Content-Security-Policy: restrict sources for scripts, styles, etc.
  //    Nova's renderer loads arbitrary URLs, so we allow * for connect/img/media
  //    but restrict script/style/object to 'self' + inline (needed for engine).
  const CSP_DIRECTIVES = [
    "default-src 'self' https: http:",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    // blob: is how the engine rasterizes inline <svg> (the markup as an object URL in an <img>). Without it
    // every inline SVG on Windows was refused, so logos and icons (Bing's four squares) never appeared.
    "img-src 'self' data: blob: https: http:",
    "media-src 'self' https: http:",
    "connect-src 'self' https: http: wss: ws:",
    "font-src 'self' data: https:",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'self' https: http:",
  ].join('; ')

  const downloads = installDownloads({ app, ipcMain, shell, win })
  installCompat({ app, ipcMain, session, WebContentsView, win, downloads })
  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'content-security-policy': [CSP_DIRECTIVES],
        'x-content-type-options': ['nosniff'],
        'x-frame-options': ['DENY'],
        'referrer-policy': ['strict-origin-when-cross-origin'],
      },
    })
  })

  // 2. Block top-level navigation away from the app (phishing prevention).
  win.webContents.on('will-navigate', (event, navigationUrl) => {
    const parsed = new URL(navigationUrl)
    const appUrl = DEV_SERVER_URL || `file://${path.join(__dirname, '..', 'dist', 'index.html')}`
    const appParsed = new URL(appUrl)
    if (parsed.origin !== appParsed.origin) {
      console.warn(`[Nova] Blocked top-level navigation to ${parsed.origin}`)
      writeHealthLog(`NAVIGATION_BLOCKED url=${parsed.origin}`)
      event.preventDefault()
    }
  })

  // 3. Block new window / popup creation (use tabs instead).
  win.webContents.setWindowOpenHandler(({ url: openUrl }) => {
    console.warn(`[Nova] Blocked new window: ${openUrl}`)
    writeHealthLog(`NEW_WINDOW_BLOCKED url=${openUrl}`)
    return { action: 'deny' }
  })

  // 4. Block permissions for sensitive APIs (camera, mic, geolocation, etc.)
  //    unless explicitly allowed by the engine's capability system.
  win.webContents.session.setPermissionRequestHandler((_webContents, permission, callback) => {
    // Allow clipboard and notifications — deny everything else at Electron level.
    // Nova's own permission system handles camera/mic/geolocation for web content.
    const allowed = ['clipboard-read', 'clipboard-sanitized-write', 'notifications']
    if (allowed.includes(permission)) {
      callback(true)
    } else {
      writeHealthLog(`PERMISSION_DENIED perm=${permission}`)
      callback(false)
    }
  })

  // 5. Restrict keyboard shortcuts that could bypass the engine's controls.
  win.webContents.on('before-input-event', (event, input) => {
    // Block Ctrl/Cmd+Shift+I (DevTools toggle) in production.
    if (!DEV_SERVER_URL && input.control && input.shift && input.key.toLowerCase() === 'i') {
      event.preventDefault()
    }
  })

  writeHealthLog('SECURITY_POLICIES_INSTALLED')
}

// ── Watchdog state ──────────────────────────────────────────────────────────

let mainWindow = null
let watchdogTimer = null
let unresponsiveTimer = null
let rendererCrashed = false
let quitting = false

const WATCHDOG_INTERVAL_MS = 5000
const PROBE_TIMEOUT_MS = 2000
const UNRESPONSIVE_ESCALATION_MS = 15000
// Pages are laid out and scripted on the window's own thread, so a heavy one misses answers and then carries on.
// Only this many missed in a row (about 30 s, like the 'unresponsive' path) mean the window is hung.
const HUNG_AFTER_MISSES = 6
let missedProbes = 0
// A page that has not answered its first probe is still booting, not hung. On a
// slow machine the cold boot outlasts WATCHDOG_INTERVAL_MS, so reloading on
// every missed probe restarts the boot each time and it never finishes.
const STARTUP_GRACE_MS = 60000
let pageLoadAt = Date.now()
let aliveSincePageLoad = false

function markPageLoad() {
  pageLoadAt = Date.now()
  aliveSincePageLoad = false
}

/**
 * Windows: the system's own minimize / maximize / close (with snap layouts) drawn over the right end of the tab row,
 * as in Edge and Chrome, instead of a full title bar above an in-page one with macOS-style dots. Colours follow the
 * tab row (`--bg-chrome`, `--tx-primary` in styles.css), which follows the system light/dark setting; height is
 * `--h-tabbar`.
 */
function windowControlsOverlay() {
  return nativeTheme.shouldUseDarkColors
    ? { color: '#0a0d17', symbolColor: '#ebebeb', height: 38 }
    : { color: '#ffffff', symbolColor: '#1f1f1f', height: 38 }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    ...(process.platform === 'win32' ? { titleBarStyle: 'hidden', titleBarOverlay: windowControlsOverlay() } : {}),
    title: APP_TITLE,
    icon: resolveIcon(),
    backgroundColor: '#1e1e1e',
    webPreferences: {
      // contextIsolation-safe host config (Phase 5, see doc/socket-proxy-design.md).
      // The renderer never holds a live net/tls/dgram socket: it drives the
      // socket-owner wire through the preload bridge (window.nova.ipc) and
      // resolveNodeBuiltins through window.nova.require (narrow allowlist —
      // no net/dgram, proxy-only). Buffer is provided to the page world by
      // src/browser/buffer-polyfill.ts, not nodeIntegration.
      webSecurity: false,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      preload: path.join(__dirname, 'preload.cjs'),
      spellcheck: false,
      // The renderer resolves its persistent web-storage directory from argv
      // (see main.ts), avoiding main-only `app` APIs inside the renderer.
      additionalArguments: [`--nova-storage-dir=${path.join(app.getPath('userData'), 'web-storage')}`],
    },
  })

  installSecurityPolicies(win)

  if (process.platform === 'win32') {
    const recolor = () => { if (!win.isDestroyed()) win.setTitleBarOverlay(windowControlsOverlay()) }
    nativeTheme.on('updated', recolor)
    win.on('closed', () => nativeTheme.off('updated', recolor))
  }

  if (DEV_SERVER_URL) {
    win.loadURL(DEV_SERVER_URL)
    win.webContents.openDevTools({ mode: 'detach' })
  } else {
    win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  }

  win.on('page-title-updated', (event) => event.preventDefault())

  // Crash resilience: recover instead of dying silently.
  win.webContents.on('render-process-gone', (_event, details) => {
    const reason = details ? details.reason : 'unknown'
    console.error(`[Nova] Renderer process gone: ${reason}`)
    writeHealthLog(`RENDERER_GONE reason=${reason}`)
    rendererCrashed = true
    // Not inside this event: before Electron 41.8 a load started in here ends the whole app (electron/electron#51900).
    setImmediate(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      try {
        mainWindow.reload()
        writeHealthLog(`RENDERER_RELOADED after=${reason}`)
      } catch (err) {
        writeHealthLog(`RENDERER_RELOAD_FAILED error=${err.message}`)
      }
    })
  })

  win.webContents.on('unresponsive', () => {
    console.warn('[Nova] Renderer unresponsive')
    writeHealthLog('RENDERER_UNRESPONSIVE')
    // Escalate after a grace period: reload to reclaim the UI. A hung thread never gets to a plain reload(), so end
    // its process; 'render-process-gone' above then loads the window again.
    unresponsiveTimer = setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        writeHealthLog('RENDERER_UNRESPONSIVE_ESCALATE reload')
        mainWindow.webContents.forcefullyCrashRenderer()
      }
    }, UNRESPONSIVE_ESCALATION_MS)
  })

  win.webContents.on('responsive', () => {
    if (unresponsiveTimer) {
      clearTimeout(unresponsiveTimer)
      unresponsiveTimer = null
    }
    writeHealthLog('RENDERER_RESPONSIVE')
  })

  win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) markPageLoad()
  })
  win.webContents.on('did-finish-load', markPageLoad)

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
    console.error(`[Nova] Failed to load: ${errorCode} ${errorDescription}`)
    writeHealthLog(`LOAD_FAILED code=${errorCode} desc=${errorDescription}`)
  })

  win.on('closed', () => {
    if (unresponsiveTimer) {
      clearTimeout(unresponsiveTimer)
      unresponsiveTimer = null
    }
    mainWindow = null
    writeHealthLog('WINDOW_CLOSED')
  })

  // Any socket owned on behalf of this window dies with it.
  win.webContents.once('destroyed', () => {
    cleanupNovaSocketsForWebContents(win.webContents)
  })

  return win
}

function probeRenderer(win) {
  return new Promise((resolve) => {
    let settled = false
    const done = (result) => {
      if (!settled) {
        settled = true
        resolve(result)
      }
    }
    const timer = setTimeout(() => done({ alive: false, reason: 'timeout' }), PROBE_TIMEOUT_MS)
    win.webContents
      .executeJavaScript(
        'globalThis.__novaHealthProbe ? globalThis.__novaHealthProbe() : (document.getElementById("browser-app") != null)',
        true
      )
      .then((result) => {
        clearTimeout(timer)
        missedProbes = 0 // a late answer counts too: the thread is slow, not hung
        done({ alive: true, result })
      })
      .catch((err) => {
        clearTimeout(timer)
        done({ alive: false, reason: err && err.message ? err.message : String(err) })
      })
  })
}

async function runWatchdog() {
  if (mainWindow && mainWindow.isDestroyed()) {
    writeHealthLog('WINDOW_DESTROYED recreate')
    mainWindow = createWindow()
    return
  }

  if (!mainWindow) {
    writeHealthLog('NO_WINDOW recreate')
    mainWindow = createWindow()
    return
  }

  if (mainWindow.webContents.isCrashed()) {
    writeHealthLog('RENDERER_CRASHED reload')
    rendererCrashed = true
    mainWindow.reload()
    return
  }

  const probe = await probeRenderer(mainWindow)
  if (probe.alive) {
    aliveSincePageLoad = true
    writeHealthLog(`ALIVE probe=${JSON.stringify(probe.result)}`)
  } else if (!aliveSincePageLoad && Date.now() - pageLoadAt < STARTUP_GRACE_MS) {
    writeHealthLog(`STARTING reason=${probe.reason} sinceLoadMs=${Date.now() - pageLoadAt} (no reload)`)
  } else if (aliveSincePageLoad && ++missedProbes < HUNG_AFTER_MISSES) {
    writeHealthLog(`BUSY reason=${probe.reason} missed=${missedProbes} (no reload)`)
  } else {
    writeHealthLog(`UNRESPONSIVE reason=${probe.reason}`)
    if (!rendererCrashed) {
      rendererCrashed = true
      mainWindow.webContents.forcefullyCrashRenderer() // as for 'unresponsive'
    }
  }
  rendererCrashed = false
}

function startWatchdog() {
  if (watchdogTimer) return
  watchdogTimer = setInterval(() => {
    runWatchdog().catch((err) => {
      writeHealthLog(`WATCHDOG_ERROR error=${err && err.message ? err.message : String(err)}`)
    })
  }, WATCHDOG_INTERVAL_MS)
}

function stopWatchdog() {
  if (watchdogTimer) {
    clearInterval(watchdogTimer)
    watchdogTimer = null
  }
  if (unresponsiveTimer) {
    clearTimeout(unresponsiveTimer)
    unresponsiveTimer = null
  }
}

// ── Auto-update ──────────────────────────────────────────────────────────
// Guarded: electron-updater is a new dependency (see package.json) that may
// not be installed yet in every checkout, and update checks only make sense
// for a packaged build pointed at a real GitHub release, never in dev. Never
// let this block app startup — log and move on if anything here fails.

function setupAutoUpdater() {
  if (!app.isPackaged || DEV_SERVER_URL) {
    writeHealthLog('AUTO_UPDATE_SKIPPED reason=dev-or-unpackaged')
    return
  }

  let autoUpdater
  try {
    ;({ autoUpdater } = require('electron-updater'))
  } catch (err) {
    writeHealthLog(`AUTO_UPDATE_UNAVAILABLE error=${err && err.message ? err.message : String(err)}`)
    return
  }

  autoUpdater.logger = null
  autoUpdater.autoDownload = false

  autoUpdater.on('checking-for-update', () => writeHealthLog('AUTO_UPDATE_CHECKING'))
  autoUpdater.on('update-available', (info) => writeHealthLog(`AUTO_UPDATE_AVAILABLE version=${info.version}`))
  autoUpdater.on('update-not-available', () => writeHealthLog('AUTO_UPDATE_UP_TO_DATE'))
  autoUpdater.on('error', (err) => writeHealthLog(`AUTO_UPDATE_ERROR error=${err && err.message ? err.message : String(err)}`))
  autoUpdater.on('update-downloaded', (info) => writeHealthLog(`AUTO_UPDATE_DOWNLOADED version=${info.version}`))

  autoUpdater.checkForUpdates().catch((err) => {
    writeHealthLog(`AUTO_UPDATE_CHECK_FAILED error=${err && err.message ? err.message : String(err)}`)
  })
}

function installApplicationMenu() {
  const isMac = process.platform === 'darwin'
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ role: 'about' }] },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// ── Launch links and a single running instance ──────────────────────────────
// Windows groups the taskbar button, notifications and jump lists by this id: without it a packaged
// app shows up under Electron's default one.
if (process.platform === 'win32') app.setAppUserModelId('com.nova.browser')

/**
 * The first address in a command line that the app may open: http(s), nova: or about: (anything else, a
 * script or file path, is ignored). Dev runs (`electron . <url>`) have the app path before the arguments.
 */
function launchUrlFromArgv(argv) {
  for (const arg of argv.slice(app.isPackaged ? 1 : 2)) {
    if (!arg || arg.startsWith('-')) continue
    if (/^(https?:\/\/|nova:\/\/|about:newtab$)/i.test(arg)) return arg
  }
  return null
}

let pendingLaunchUrl = launchUrlFromArgv(process.argv)
ipcMain.handle('nova:app:launch-url', () => {
  const address = pendingLaunchUrl
  pendingLaunchUrl = null
  return address
})

// A second launch (a link opened with Nova as the target, the shortcut clicked twice) hands its address to
// the running window and exits. The lock is per profile directory, so test runs with their own
// --user-data-dir do not collide.
const gotInstanceLock = process.env.NOVA_ALLOW_MULTIPLE_INSTANCES === '1' || app.requestSingleInstanceLock()
if (!gotInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
    const address = launchUrlFromArgv(argv)
    if (address) mainWindow.webContents.send('nova:app:open-url', address)
    writeHealthLog(`SECOND_INSTANCE url=${address || 'none'}`)
  })
}

app.setName(APP_TITLE)

app.whenReady().then(() => {
  if (!gotInstanceLock) return
  installApplicationMenu()
  initNovaSocketOwner()
  initNovaCrawlerService()
  initNovaSecureStore()
  writeHealthLog(`SOCKET_OWNER_READY probe=${JSON.stringify(__novaNetProbe())}`)
  if (REMOTE_DEBUG_PORT) writeHealthLog(`REMOTE_DEBUGGING_ENABLED port=${REMOTE_DEBUG_PORT}`)
  mainWindow = createWindow()
  writeHealthLog('APP_READY')
  startWatchdog()
  setupAutoUpdater()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow()
      writeHealthLog('WINDOW_CREATED activate')
    }
  })
})

app.on('window-all-closed', () => {
  // Keep-alive: recreate the window so the browser stays open. The watchdog
  // also recreates it on the next tick if a race slips past this handler.
  if (quitting) return
  writeHealthLog('WINDOW_ALL_CLOSED recreate')
  if (app.isReady()) {
    mainWindow = createWindow()
  } else if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', () => {
  quitting = true
  stopWatchdog()
  disposeNovaSocketOwner()
  disposeNovaCrawlerService()
  disposeNovaSecureStore()
  writeHealthLog('APP_QUIT')
})
