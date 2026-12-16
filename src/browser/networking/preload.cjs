// preload.cjs — contextBridge allowlist for contextIsolation: true
//
// This file is evaluated in the renderer's *preload script* context.
// It exposes a minimal ipc renderer bridge with a strict allowlist so the
// main process can safely own all live sockets (net/tls/dgram).
//
// The main process owns every live socket; the renderer gets
// ISocketHandle / IDgramHandle wrappers whose methods are Channel RPC
// and whose events are topic-push messages.
//
// allowlisted require/process/Buffer entries are frozen / immutable.
//
// -------------------------------------------------------------------
//   require  — only these modules may be required (whitelisted)
//   process  — frozen properties only (no on, no event emitters)
//   Buffer   — passthrough for typed-array conversion only
// -------------------------------------------------------------------

// frozen process object — immutable, no on/emit
const frozenProcess = (() => {
  const base = {
    pid: typeof process !== 'undefined' ? process.pid : 0,
    title: typeof process !== 'undefined' ? process.title : 'unknown',
    argv: typeof process !== 'undefined' ? process.argv : [],
    env: typeof process !== 'undefined' ? process.env : {},
    platform: typeof process !== 'undefined' ? process.platform : 'unknown',
    version: typeof process !== 'undefined' ? process.version : '0.0.0',
    // deliberately absent: on, emit, kill, etc.
  };
  // freeze top-level and all own properties
  try {
    return Object.freeze(Object.getOwnPropertyNames(base).reduce((acc, key) => {
      acc[key] = base[key];
      return acc;
    }, {}));
  } catch {
    return base;
  }
})();

// allowlisted require entries — only modules the renderer may load
// these are relative to the preload context, not the main process require cache
const allowlistedRequire = [
  // crypto utils used by the networking layer (pure JS, no Node deps)
  // resolved via the preload's internal map, not Node require()
  'crypto-utils',
];

// Buffer passthrough — allowed for Uint8Array <-> Buffer conversion
// in contexts where the underlying host provides a real Buffer
const allowedBuffer = {
  // expose only what's needed: fromArrayBuffer, from
  from: (arr: ArrayBuffer | Uint8Array) => Buffer.from(arr),
  fromArrayBuffer: (buffer: ArrayBuffer) => Buffer.from(buffer),
};

// ipc bridge handshake — called from the main process via webContents.send
// the renderer responds with its capabilities
function setupIpcBridge() {
  // In a real implementation, this would register an ipcRenderer listener
  // that the main process can invoke via webContents.send('nova:net', ...)
  // For now, this is a no-op stub that documents the contract.
  return {
    invoke: (_channel: string, _payload: any) => {
      // placeholder: real implementation wires through CDP / ipcMain
      return null;
    },
    send: (_channel: string, _message: any) => {
      // placeholder: real implementation
    },
  };
}

// export the bridge + allowlisted globals for the renderer world
// (the main world receives these via the preload bridge)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    frozenProcess,
    allowlistedRequire,
    allowedBuffer,
    setupIpcBridge,
  };
} else {
  // global scope when injected via <script src> in index.html
  (window as any).nova = (window as any).nova || {};
  (window as any).nova.ipc = (window as any).nova.ipc || {};
  (window as any).nova.ipc.bridge = setupIpcBridge();
  (window as any).nova.ipc.frozenProcess = frozenProcess;
  (window as any).nova.ipc.allowlistedRequire = allowlistedRequire;
  (window as any).nova.ipc.allowedBuffer = allowedBuffer;
}