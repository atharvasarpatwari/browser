'use strict'

/**
 * Downloads for the Windows app, as on Android: when the engine's page fetch gets a `Content-Disposition: attachment`
 * response, the fetch is cancelled before its body is read and the address goes to Chromium's downloader, which
 * streams the file into the Downloads folder (a free name: "report (1).bin"). The engine then shows an empty page
 * (PageLoader asks `handedOffRecently`). Progress goes to the window as `nova:download` events (DownloadManager.mirror).
 */
const fs = require('fs')
const path = require('path')

/** "report.bin" → "report (1).bin" → … the first name not taken in `dir`. */
function uniquePath(dir, filename) {
  const safe = String(filename || 'download').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '') || 'download'
  const ext = path.extname(safe)
  const base = safe.slice(0, safe.length - ext.length)
  for (let n = 0; ; n++) {
    const candidate = path.join(dir, n === 0 ? safe : `${base} (${n})${ext}`)
    if (!fs.existsSync(candidate)) return candidate
  }
}

function headerValue(headers, name) {
  for (const key of Object.keys(headers || {})) if (key.toLowerCase() === name) return [].concat(headers[key]).join(', ')
  return ''
}

const HANDOFF_WINDOW_MS = 10_000

function installDownloads({ app, ipcMain, shell, win }) {
  const session = win.webContents.session
  const documentRequests = new Set() // the engine's page fetches (they ask for HTML)
  const saved = new Set() // files this app wrote: the only paths Open / Show in folder accept
  const items = new Map() // id → DownloadItem (for cancel)
  let lastHandoff = 0

  /** onBeforeSendHeaders: remember which fetches are page loads. */
  function noteRequest(details) {
    const accept = headerValue(details.requestHeaders, 'accept')
    if (details.webContentsId === win.webContents.id && details.resourceType === 'xhr' && accept.startsWith('text/html')) {
      if (documentRequests.size > 1000) documentRequests.clear() // ponytail: ids of fetches that never got headers pile up otherwise
      documentRequests.add(details.id)
    }
  }

  /** onHeadersReceived: true when this response was handed to the downloader (the caller cancels the request). */
  function takeAttachment(details) {
    if (!documentRequests.delete(details.id)) return false
    if (details.statusCode < 200 || details.statusCode >= 300) return false
    if (!/attachment/i.test(headerValue(details.responseHeaders, 'content-disposition'))) return false
    lastHandoff = Date.now()
    setImmediate(() => { if (!win.isDestroyed()) win.webContents.downloadURL(details.url) })
    return true
  }

  function onWillDownload(_event, item) {
    const dir = process.env.NOVA_DOWNLOAD_DIR || app.getPath('downloads') // the env knob keeps tests out of the real folder
    const file = uniquePath(dir, item.getFilename())
    item.setSavePath(file)
    const id = `${item.getStartTime()}:${item.getURL()}`
    items.set(id, item)
    const send = (state) => {
      if (win.isDestroyed()) return
      win.webContents.send('nova:download', {
        id, url: item.getURL(), filename: path.basename(file), path: file, mimeType: item.getMimeType(),
        received: item.getReceivedBytes(), total: item.getTotalBytes(), state,
      })
    }
    send('progressing')
    item.on('updated', (_e, state) => send(state === 'interrupted' ? 'interrupted' : 'progressing'))
    item.once('done', (_e, state) => {
      items.delete(id)
      if (state === 'completed') saved.add(file)
      send(state) // completed | cancelled | interrupted
    })
  }
  session.on('will-download', onWillDownload)

  for (const channel of ['nova:download:handed-off', 'nova:download:cancel', 'nova:download:show', 'nova:download:open']) ipcMain.removeHandler(channel) // a recreated window re-installs
  ipcMain.handle('nova:download:handed-off', () => Date.now() - lastHandoff < HANDOFF_WINDOW_MS)
  ipcMain.handle('nova:download:cancel', (_e, id) => { items.get(String(id))?.cancel(); return true })
  ipcMain.handle('nova:download:show', (_e, file) => { if (saved.has(String(file))) shell.showItemInFolder(String(file)); return saved.has(String(file)) })
  ipcMain.handle('nova:download:open', async (_e, file) => (saved.has(String(file)) ? (await shell.openPath(String(file))) === '' : false))

  /** Saves another session's downloads the same way (the compatibility view's). */
  const watch = (other) => other.on('will-download', onWillDownload)

  return { noteRequest, takeAttachment, watch }
}

module.exports = { installDownloads, uniquePath, headerValue }
