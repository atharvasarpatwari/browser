'use strict'

/**
 * Compatibility mode (Windows): sites Nova's engine cannot run (Gmail, Google sign-in, YouTube, Reddit…) are shown by
 * a Chromium view laid over the page area, as the Android app shows them in the system WebView. One view per window,
 * like Android's one compatibility page; its own persistent session (sign-ins kept, separate from the app's), sandboxed,
 * no Node, every permission denied but fullscreen and clipboard, ads and trackers blocked (the shield), downloads
 * through the app's downloader. Links to ordinary sites go back to Nova's engine (`nova:compat:leave`).
 */
const fs = require('fs')
const path = require('path')
const { needsCompat, staysInCompat, classify, hostOf } = require('./compat-sites.cjs')

function installCompat({ app, ipcMain, session, WebContentsView, win, downloads }) {
  const compatSession = session.fromPartition('persist:nova-compat')
  const prefsFile = path.join(app.getPath('userData'), 'compat-sites.json')
  let sites = { on: [], off: [] }
  try { sites = { on: [], off: [], ...JSON.parse(fs.readFileSync(prefsFile, 'utf8')) } } catch { /* first run */ }
  let view = null
  let blocking = true
  let blocked = { ads: 0, trackers: 0 }

  const send = (channel, data) => { if (!win.isDestroyed()) win.webContents.send(channel, data) }
  const state = () => {
    if (!view) return
    const wc = view.webContents
    send('nova:compat', {
      url: wc.getURL(), title: wc.getTitle(), loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward(), blocked,
    })
  }

  compatSession.setPermissionRequestHandler((_wc, permission, callback) => callback(['fullscreen', 'clipboard-sanitized-write'].includes(permission)))
  compatSession.webRequest.onBeforeRequest((details, callback) => {
    const kind = blocking && details.resourceType !== 'mainFrame' ? classify(details.url) : null
    if (kind) {
      blocked = kind === 'ad' ? { ...blocked, ads: blocked.ads + 1 } : { ...blocked, trackers: blocked.trackers + 1 }
      state()
    }
    callback({ cancel: !!kind })
  })
  downloads.watch(compatSession)

  function create() {
    view = new WebContentsView({ webPreferences: { session: compatSession, sandbox: true, contextIsolation: true, nodeIntegration: false } })
    const wc = view.webContents
    for (const event of ['did-start-loading', 'did-stop-loading', 'did-navigate', 'did-navigate-in-page', 'page-title-updated']) wc.on(event, state)
    wc.on('did-navigate', () => { blocked = { ads: 0, trackers: 0 } })
    wc.on('will-navigate', (details) => {
      if (staysInCompat(details.url, false, sites.on, sites.off)) return
      details.preventDefault()
      send('nova:compat:leave', { url: details.url })
    })
    // Popups (target=_blank, sign-in windows) open in this view, or in Nova's engine when they leave the site.
    wc.setWindowOpenHandler(({ url }) => {
      if (staysInCompat(url, false, sites.on, sites.off)) wc.loadURL(url)
      else if (hostOf(url)) send('nova:compat:leave', { url })
      return { action: 'deny' }
    })
    win.contentView.addChildView(view)
  }

  const valid = (b) => b && [b.x, b.y, b.width, b.height].every((n) => Number.isFinite(n))
  const place = (b) => { if (view && valid(b)) view.setBounds({ x: Math.round(b.x), y: Math.round(b.y), width: Math.max(0, Math.round(b.width)), height: Math.max(0, Math.round(b.height)) }) }

  const handlers = {
    'nova:compat:needs': (_e, url) => needsCompat(String(url), sites.on, sites.off),
    'nova:compat:open': (_e, url, bounds) => {
      if (!hostOf(String(url))) return false
      if (!view) create()
      place(bounds)
      view.setVisible(true)
      if (view.webContents.getURL() !== String(url)) view.webContents.loadURL(String(url))
      return true
    },
    'nova:compat:show': (_e, bounds) => { place(bounds); view?.setVisible(true); return !!view },
    'nova:compat:hide': () => { view?.setVisible(false); return true },
    'nova:compat:bounds': (_e, bounds) => { place(bounds); return true },
    'nova:compat:close': () => {
      if (view) { win.contentView.removeChildView(view); view.webContents.close(); view = null }
      return true
    },
    'nova:compat:go': (_e, action) => {
      const wc = view?.webContents
      if (!wc) return false
      const h = wc.navigationHistory
      if (action === 'back') { if (!h.canGoBack()) return false; h.goBack() } else if (action === 'forward') { if (!h.canGoForward()) return false; h.goForward() } else if (action === 'reload') wc.reload()
      else if (action === 'stop') wc.stop()
      return true
    },
    /** The ☰ menu's "Compatibility mode" for a site: flips it against the default, remembered. Returns the new state. */
    'nova:compat:toggle': (_e, url) => {
      const host = hostOf(String(url))
      if (!host) return false
      const now = needsCompat(String(url), sites.on, sites.off)
      sites = now
        ? { on: sites.on.filter((h) => h !== host), off: [...sites.off.filter((h) => h !== host), host] }
        : { on: [...sites.on.filter((h) => h !== host), host], off: sites.off.filter((h) => h !== host) }
      try { fs.writeFileSync(prefsFile, JSON.stringify(sites)) } catch { /* not remembered: still applies this run */ }
      return !now
    },
    'nova:compat:blocking': (_e, enabled) => { blocking = !!enabled; return true },
  }
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.removeHandler(channel) // a recreated window re-installs
    ipcMain.handle(channel, handler)
  }
  win.on('closed', () => { view = null })
}

module.exports = { installCompat }
