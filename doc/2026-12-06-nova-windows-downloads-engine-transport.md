# Windows Downloads Work Again on the Engine's Own HTTP Client

**Date:** 2026-12-06
**Session:** "yes, go with option 1" (the fix for the downloads failure in `2026-12-06-nova-windows-smoke-test.md`)
**Status:** Completed

---

## Summary
Since the 2026-11-29 merge, the Windows app loads pages with the engine's own HTTP client, which Chromium never sees. The old download handoff watched Chromium's requests, so an attachment link was drawn as text. Now:
- the engine's raw-socket client stops a page load at the headers when the response is a file to save;
- PageLoader hands the address, with the engine's cookies for it, to Chromium's downloader through a new `nova:download:start` call.

The Chromium-side handoff, which nothing reached any more, is removed. Signed-in downloads work because the cookie goes along. The Windows E2E suite passes 21 of 21, including a new signed-in download.

## Root Causes
### 1. Downloads depended on Chromium seeing the page load
**Files:** `electron/downloads.cjs`, `electron/main.cjs`, `electron/preload.cjs`, `src/browser/engine/page-loader.ts`, `src/browser/downloads/native-downloads.ts`
**Problem:**
- The handoff marked the engine's page fetches in `session.webRequest.onBeforeSendHeaders` (`xhr` + `Accept: text/html`) and cancelled an attachment in `onHeadersReceived`.
- After the merge, `window.nova.ipc` makes `src/app/main.ts` choose `RawSocketHttpClient` (or the Rust `NativeHttpClient`), so page loads no longer pass through Chromium and the handoff never fired.
- `RawSocketHttpClient` read the whole file and PageLoader drew it as a page.

**Fix:** the engine decides, and asks the main process to download.
```ts
// page-loader.ts, after the document loads
const downloads = nativeDownloads();
if (downloads && isAttachment(result)) {        // 2xx + Content-Disposition: attachment
  await downloads.start(result.url, cookieHeaderFor(result.url));
  return { url, statusCode: 200, contentType: 'text/html', body: EMPTY_PAGE, headers: new Map(), loadedAt: Date.now() };
}
```
```js
// downloads.cjs: ipcMain.handle('nova:download:start', start)
if (win.isDestroyed() || event.sender !== win.webContents) return false   // only the main window
if (target.protocol !== 'http:' && target.protocol !== 'https:') return false
const headers = typeof cookie === 'string' && cookie && !/[\r\n]/.test(cookie) ? { cookie } : undefined
win.webContents.downloadURL(target.href, headers ? { headers } : undefined)
```
**Removed:**
- `noteRequest` / `takeAttachment` and the `onBeforeSendHeaders` handler in `main.cjs`;
- the `nova:download:handed-off` call and its `handedOffRecently` bridge;
- PageLoader's "fetch failed right after a handoff" branch.

`onWillDownload` (free names, progress, Open / Show in folder) is unchanged.

### 2. The engine's client would read the whole file first
**File:** `src/browser/networking/raw-socket-http-client.ts`
**Problem:** the client reads until the server closes the connection, so a 1 GB download was buffered in the window before anything happened.
**Fix:** for a page load (`Accept: text/html`), the client looks at the headers as soon as they arrive. On a 2xx `Content-Disposition: attachment` it closes the socket and returns the headers with an empty body. `ponytail:` notes record the ceilings:
- the Rust client cannot stop early, so it reads the file once before the handoff;
- a script `fetch()` that itself sends `Accept: text/html` to an attachment also gets an empty body. The old Chromium handoff used the same test.

### 3. The header-only response could have been cached
**File:** `src/browser/networking/resource-loader.ts`
**Problem:** the cache is keyed by address only. A cacheable attachment (for example `max-age=3600`) would have stored the empty body, and a later script `fetch()` of that address would get nothing.
**Fix:** attachments are never stored (`storable` also requires no `Content-Disposition: attachment`).

### 4. Signed-in downloads need the engine's cookies
**File:** `src/browser/networking/cookie-service.ts`
**Problem:** the engine now keeps its own cookies (`CookieAwareHttpClient`), and Chromium's downloader has none. A download behind a sign-in would get the sign-in page or a 403.
**Fix:** `cookieHeaderFor(url)` returns the header the engine would send, and `downloadURL` sends it. Checked end to end: with the cookie dropped, the new signed-in E2E step fails.

## Not changed (recorded)
- A form `POST` that answers with a file is fetched again by the downloader as a `GET`, as before (`downloadURL` has no method or body).
- After a download the tab shows an empty page at the file's address, as before and as on Android.

## Files Modified
| File | Change |
|------|--------|
| `electron/downloads.cjs` | `nova:download:start` (main window only, http(s) only, Cookie header without line breaks); Chromium-side handoff removed |
| `electron/main.cjs` | `onBeforeSendHeaders` handler and attachment cancel removed |
| `electron/preload.cjs` | `nova.downloads.start(url, cookie)` replaces `handedOffRecently()` |
| `src/browser/downloads/native-downloads.ts` | `start` in the bridge type |
| `src/browser/engine/page-loader.ts` | attachment → `start` + empty page; old catch branch removed |
| `src/browser/networking/raw-socket-http-client.ts` | page load stops at the headers of an attachment |
| `src/browser/networking/resource-loader.ts` | attachments not cached |
| `src/browser/networking/cookie-service.ts` | `cookieHeaderFor(url)` |
| `tests/native-downloads-218.test.ts` | handoff tests moved to the new file; network failure still reported with the downloader present |
| `tests/e2e/helpers/electron-app.ts` | `/sign-in` (sets `member=nova`) and `/members.txt` (403 without it) |
| `tests/e2e/search-electron.spec.ts` | the download test also saves a signed-in download |

## Files Created
| File | Purpose |
|------|--------|
| `tests/download-handoff-232.test.ts` | early stop on a real local server (and no early stop for other requests); no caching of attachments; PageLoader passes address + cookie; `nova:download:start` checks (7 tests, 5 fail with the source reverted, the other 2 guard unchanged behaviour) |
| `doc/2026-12-06-nova-windows-downloads-engine-transport.md` | This change log |

## Test Results
```
npx vitest run tests/download-handoff-232.test.ts tests/native-downloads-218.test.ts → 12 passed
  with raw-socket-http-client, resource-loader, page-loader, cookie-service, native-downloads, downloads.cjs reverted
  → download-handoff-232: 5 failed, 2 passed (the 2 guards)
npx tsc --noEmit -p . → 0 errors outside src/browser/service-worker (the known idb errors)
node --check electron/downloads.cjs electron/main.cjs electron/preload.cjs → ok

npx vite build; npx playwright test --config=playwright-electron.config.cjs -g "a download link saves"
  → 1 passed (report.bin, report (1).bin, listed in nova://downloads, signed-in members.txt = "members only")
  same with downloads.cjs sending no cookie → 1 failed (members.txt: Expected "members only", Received "")
npx playwright test --config=playwright-electron.config.cjs → 21 passed (2.3 min)
npx vitest run → Test Files 377 passed (377); Tests 11549 passed (11549)
```
