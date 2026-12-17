'use strict'

/**
 * Downloads for the Windows app, as on Android: when the engine's page load gets a `Content-Disposition: attachment`
 * response, its own HTTP client stops at the headers and PageLoader hands the address (with the engine's cookies for
 * it) to `nova:download:start`. Chromium's downloader then streams the file into the Downloads folder (a free name:
 * "report (1).bin") and the engine shows an empty page. Progress goes to the window as `nova:download` events
 * (DownloadManager.mirror).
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

function installDownloads({ app, ipcMain, shell, win }) {
  const session = win.webContents.session
  const saved = new Set() // files this app wrote: the only paths Open / Show in folder accept
  const items = new Map() // id → DownloadItem (for cancel)

  /** The engine's page load got an attachment: Chromium fetches it again and saves it (onWillDownload). */
  function start(event, url, cookie) {
    if (win.isDestroyed() || event.sender !== win.webContents) return false
    let target
    try { target = new URL(String(url)) } catch { return false }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return false
    // The engine keeps its own cookies (CookieAwareHttpClient), so a signed-in download needs them passed along.
    const headers = typeof cookie === 'string' && cookie && !/[\r\n]/.test(cookie) ? { cookie } : undefined
    win.webContents.downloadURL(target.href, headers ? { headers } : undefined)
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

  for (const channel of ['nova:download:start', 'nova:download:cancel', 'nova:download:show', 'nova:download:open']) ipcMain.removeHandler(channel) // a recreated window re-installs
  ipcMain.handle('nova:download:start', start)
  ipcMain.handle('nova:download:cancel', (_e, id) => { items.get(String(id))?.cancel(); return true })
  ipcMain.handle('nova:download:show', (_e, file) => { if (saved.has(String(file))) shell.showItemInFolder(String(file)); return saved.has(String(file)) })
  ipcMain.handle('nova:download:open', async (_e, file) => (saved.has(String(file)) ? (await shell.openPath(String(file))) === '' : false))

  /** Saves another session's downloads the same way (the compatibility view's). */
  const watch = (other) => other.on('will-download', onWillDownload)

  return { watch }
}

module.exports = { installDownloads, uniquePath }
