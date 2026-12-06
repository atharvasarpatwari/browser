# Windows App Smoke Test: E2E 20 of 21, Packaged App Healthy; Downloads Broken Since the 11-29 Merge

**Date:** 2026-12-06
**Session:** "do smoke test on the windows app"
**Status:** Completed (testing only, no source changes). The downloads failure is diagnosed here and fixed the same day with option 1: `2026-12-06-nova-windows-downloads-engine-transport.md` (E2E 21/21).

---

## Summary
The Windows app (branch `claude/ecstatic-fermi-f08bd5` at `306ebc2`, version 2.16.7) was smoke-tested two ways:
- **Playwright Electron E2E (21 tests):** 20 pass. **Downloads fail:** a `Content-Disposition: attachment` link is drawn as a text page instead of being saved.
- **Packaged app** (`electron-builder --win --dir`, outside the repo, throwaway profile): starts, its health log is green, and a second launch hands its address to the first window.

## Downloads failure (diagnosis)
**Symptom:** opening `http://127.0.0.1:<port>/report.bin` (`application/octet-stream`, `attachment`) shows the file's bytes as text; nothing reaches the download folder.

**Evidence:** a temporary diagnostic test recorded every request for `report.bin`:
- neither Playwright's renderer request events nor `session.webRequest` (`onCompleted`, `onErrorOccurred`) saw one;
- so the page load never went through Chromium's network stack, where `electron/downloads.cjs` does the attachment handoff (`onBeforeSendHeaders` marks `xhr` + `accept: text/html`; `onHeadersReceived` cancels and calls `webContents.downloadURL`).

**Cause:** the 2026-11-29 merge of `origin/main` (`f726a43`) changed the transport choice in `src/app/main.ts` (`IResourceLoader` registration):
```ts
const hasNovaIpcBridge = typeof globalThis.nova?.ipc !== 'undefined';
const isNode = hasNovaIpcBridge || (typeof process !== 'undefined' && …versions.node);
…
} else if (isNode) {
  client = isNativeAvailable() ? new NativeHttpClient() : new RawSocketHttpClient({ tlsHandler });
}
```
- **Before the merge:** the Electron window has `nodeIntegration: false` and `contextIsolation: true`, so there is no `process` global and `isNode` was false. The `ResourceLoader` had no client and used the renderer's `fetch`, which goes through Chromium, where the downloads handoff (2026-11-18, phase 2 part 1) sees it.
- **After the merge:** `window.nova.ipc` (the socket-proxy bridge from `electron/preload.cjs`) makes `isNode` true. Page loads now use the engine's own HTTP client (raw sockets through the main process, or the Rust client when it is built), which Chromium's `webRequest` never sees. The `RawSocketHttpClient` reads the whole response and the page loader draws it.

This matches the downloads failure already seen in CI after that merge. The change on `main` is deliberate (its comment calls the bridge "the reliable signal that the socket proxy is usable here"), so the fix is a design choice, not a revert. Options are listed under Next.

## Test Results
```
npx vite build → built in 8.27 s
npx playwright test --config=playwright-electron.config.cjs   (21 tests, serial; Electron 41.7.1, this PC)
  18 passed, 1 failed, 2 did not run (2.9 min)
  failed: search-electron.spec.ts:531 "a download link saves the file in the Downloads folder …"
    expect.poll(size of report.bin) → -1 after 30 s (expected 512); screenshot: the bytes drawn as text
npx playwright test … -g "the toolbar works|compatibility mode: the"   (the 2 that did not run)
  2 passed (10.6 s)
Total: 20 passed, 1 failed

Diagnostic (temporary spec, removed): request events for report.bin
  renderer page.on('request'/'response'/'requestfailed') → none
  main session.webRequest onCompleted/onErrorOccurred     → []
  download folder                                         → []

npx electron-builder --win --dir -c.directories.output=%TEMP%\nova-win-smoke
  → win-unpacked\Nova Browser.exe 223,101,952 B (unsigned)
Packaged app, profile %TEMP%\nova-smoke-profile-1206, nova-health.log:
  SOCKET_OWNER_READY, SECURITY_POLICIES_INSTALLED, APP_READY
  AUTO_UPDATE_UNAVAILABLE (electron-updater not bundled: unchanged)
  ALIVE probe={"ok":true,"running":true,"mounted":true,"title":"Nova Browser","readyState":"complete"} every 5 s
  second launch with https://example.com/second → exited (code 0); first logged SECOND_INSTANCE url=https://example.com/second, stayed alive
  afterwards: process tree stopped (0 left), profile and build folder removed
```

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-06-nova-windows-smoke-test.md` | This record |

## Next
Make downloads work with the engine's own transport. Options:
1. **Hand off at header time (recommended):** the raw-socket client stops reading a document response whose headers say `attachment`, and the page loader passes the URL to the downloader (Electron: IPC → `webContents.downloadURL`). The Rust client cannot stop early, so it would read the body once before the handoff.
2. **Pages through Chromium again:** use `fetch` for top-level page loads in Electron and keep the socket client for everything else.
3. **Revert the detection** to `process`-only. This undoes `main`'s change, and the pull request would then revert it on `main`.
