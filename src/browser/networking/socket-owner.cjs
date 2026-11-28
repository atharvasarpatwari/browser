// socket-owner.cjs — main-process socket owner
//
// This file runs in the Electron main process and owns every live socket:
//   • TCPSocket / TLSSocket  (net/dgram/tls)
//   • DgramSocket           (UDP/dgram)
//
// The renderer never holds a live node:dgram/socket/tls instance.
// All I/O funnels through this owner via ipcMain.handle('nova:net', ...).
//
// Wire protocol (from the router / navigation-fetcher):
//   { type: 'nova:net', target: 'open'|'send'|'close'|'check-cert', ... }
//
// The owner replies via webContents.send('nova:net:reply', { id, result, error }).
//
// OOP PRINCIPLES
// ─────────────────────
//  Single-Resp.     Only socket lifecycle: open, send, close, cert-check.
//  Encapsulation    Socket objects are never exposed to the renderer.
// ─────────────────────────────────────────────────────────────────────────────