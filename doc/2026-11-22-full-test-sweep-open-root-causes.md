# Full Test Sweep: Open Root Causes (no fixes)

**Date:** 2026-11-22
**Session:** Ran every test the project has on the app (unit, type-check, Windows E2E, Android smoke on the OnePlus Pad, live sites on the Pad, emulator feature and UI checks, Nova Search on the Pad) and traced each failure to a root cause. No source code was changed; solutions are for a later session.
**Status:** Completed (testing and diagnosis only)

---

## Summary
Every automated suite passes except three emulator feature checks that were already open. Live sites on the Pad surfaced 18 root causes. The most serious is memory: navigating one tab back and forth between Wikipedia and BBC took Nova from 234 MB to 3.6 GB, so pages slow down until they stop loading. The most common script failure is ES-module `import`, which Nova parses but skips. That one gap breaks GitHub, MDN and Apple.

## Test Results

| Suite | Where | Result |
|---|---|---|
| `npx vitest run` | host | **370 files, 11,647 tests passed** |
| `npx tsc --noEmit -p .` | host | exit 0 |
| `npx playwright test --config=playwright-electron.config.cjs` | Windows Electron | **21/21 passed** (2.4 min) |
| `device-smoke-test.mjs --serial IZ9HSSBUYHG6G6AU` | OnePlus Pad | **10/10 passed**, cold start 2546 ms |
| `emulator-feature-test.mjs` | NovaEmu | **12 passed, 3 failed (#5, #6, #13), 1 skipped (#3, no release APK)** |
| `emulator-feature-test.mjs --ui --only U1,U2,U3,U4` / `--only 7,U4` | NovaEmu | U1–U3 passed; U4 failed alone (no download had run), **passed with #7** |
| Nova Search (`nova-search-test.mjs`, 4 queries) | OnePlus Pad | 4/4 as expected: "bbc news" 3 news sites, "wikipeda" gives "Showing results for wikipedia", "github", nonsense gives 0 |
| Live sites (16) | OnePlus Pad | see below |

### Live sites on the Pad (first sweep, then on a freshly restarted Nova)

| Site | First sweep | After restart | Script errors |
|---|---|---|---|
| Google | 1.6 s | | 3 (XHR `addEventListener`, `document.fonts`) |
| Bing | 2.0 s | 94 s | 2 (`_w.BM`, then `sj_be`) |
| DuckDuckGo | 1.8 s | | 0 |
| Yahoo | 6.6 s | | 0 |
| BBC | 38.5 s | 11.0 s | 0–1; script budget skipped 59 scripts |
| Wikipedia | 19.2 s | | 0 |
| GitHub | 30.7 s | 39.6 s | 3 (`i.C`: ES modules) |
| Hacker News | 12.8 s | | 0 |
| Stack Overflow | not ready in 150 s | 10.5 s | 1 (Cloudflare challenge page) |
| Amazon.in | compatibility mode (by design) | | |
| CNN | 23.4 s | 28.8 s | 5 (one parse error) |
| NYTimes | not ready | 403 to Nova's fetch, falls back to compatibility mode | |
| Apple | 26.6 s | 37.9 s | 5 (ES modules) |
| Microsoft | not ready | 7.6 s / not ready | 13 |
| MDN | not ready | 4.6 s | 1 (`e.C`: ES modules) |
| Guardian | not ready | 30.8 s | 0; budget skipped 6 scripts |

## Root Causes (open, not fixed)

### 1. Memory grows with every page load and is never released (critical)
**Evidence:** after the sweep, Nova's PSS was 1.65 GB with 66 tabs. The address bar showed theguardian.com while the screen still showed Apple, painting at 0.53 fps; CDP `Runtime.evaluate` timed out (the page thread was busy). In a single tab alternating Wikipedia and BBC (`mem-same-tab.mjs`), PSS went 234 → 833 → 1126 → 1400 → 1497 → 3640 MB. In `dumpsys meminfo`, the growth is in **Graphics / GL mtrack** (0.9 GB after 3 loads, 2.6 GB at 3.6 GB total). The DOM holds only one 1070×658 canvas.
**Cause, as far as traced:** GPU memory held by Nova's WebView is not returned when a page is replaced. It is not a live canvas in the DOM. Candidates are image and paint textures kept per page; the exact holder is not determined.
**Effect:** the slow and "never ready" sites above. After a restart the same sites load in 4.6–10.5 s.

### 2. Tabs pile up
Each link opened from another app (`am start -a VIEW`) opens a new tab. `device-smoke-test.mjs` also creates a tab on each run and never closes it. The Pad went 49 → 72 tabs. Restored tabs cost little (274 MB at start), so this is minor next to #1.

### 3. ES modules: `import` is parsed and skipped (high, several sites)
**File:** `src/browser/engine/page-renderer.ts` (comment: "Modules still run as classic scripts"); the parser accepts `import`/`export` but no module loader exists.
**Evidence (offline probe through `runJS`):** `import{w as i}from"./a.js"; typeof i` gives `undefined`, as does `import*as o from"./b.js"; typeof o`. The imported file is never fetched, and `export const z=1` runs as a plain declaration.
**Hits:**
- GitHub, `core-…js:144:4821`: `i.C(o)` after `import{__webpack_require__ as i}`.
- MDN, `index.…js:296:10916`: `e.C(t)`.
- Apple, `main.built.js:1:68` and `homepage.built.js:1:8`: "Cannot access 'g'/'a' before initialization" on `import{g as s}` / `import{a as e}`. Apple's other three errors (`render`, `renderer`, `href`) follow from these.

### 4. `XMLHttpRequest` has no `addEventListener` (Google)
**File:** `src/browser/js/xhr.ts`. The object is `createObject(null)` with only `on*` handler properties: no `addEventListener`, `removeEventListener` or `upload`. Google's xjs calls `b.j.req.addEventListener("readystatechange", …)` (inline 10:271).

### 5. `document.fonts` is missing (Google)
Not defined anywhere in `src/browser/js`. Google calls `document.fonts.load(…)` for Noto Color Emoji (inline 1:137), which fails with "reading 'load'".

### 6. Bing: `_w` undefined at `_w.BM` (open since 2026-11-21)
The first error is "reading 'BM'" (inline 4:6076, `if(_w.BM&&n.register)`). Bing defines `var _w=window` in a page script, so on the device that definition had not run first. Then `VuUi…js` calls `u(sj_be, n)` with `sj_be` never defined, giving "e is not a function" at 1:240. The HTML Bing serves an offline fetch differs from the device's, so this was not reproduced offline.

### 7. CNN: a parse error that cannot be located
"Expected RParen, got Identifier ("subscribe") at line 290:2463". **Diagnostic gap:** parse errors report no script URL, and CNN's device HTML differs from an offline fetch, so the script was not found. The other four CNN errors (`dataset` of null, `isEspanolPage`, `addScript`, TDZ at inline 29:105756) look like follow-on failures.

### 8. Apple: hero buttons overlap
"Learn more" and "Shop iPhone" draw on top of each other on the Apple home page (Pad screenshot). This is a layout gap, separate from the script errors.

### 9. Microsoft: 13 errors after a script fetch failure (not traced)
Two "Failed to fetch external script" errors (…`clientlib-web-components/banner/…`) are followed by `$ is not a function`, "reading 'call'", and a DOMContentLoaded "reading 'utils'". The second run did not reach ready in 150 s. Why the fetch failed was not determined.

### 10. BBC and Guardian: the 3-second script budget skips scripts
BBC skipped 59 scripts and the Guardian 6. BBC also reported "Couldn't find a style target" (`dotcom-bootstrap.js:1:6911`). Load time ranged from 11 to 38 s depending on #1.

### 11. Stack Overflow serves Nova a Cloudflare challenge
Nova received the challenge page, and its script failed. Nova does not solve bot checks (by policy); the cause is the site classing Nova as a bot.

### 12. NYTimes answers Nova's fetch with 403
`NovaBridge result status=403 bytes=774`. Nova then shows the page in the compatibility WebView, which works, but the engine never gets the page.

### 13. Emulator #5 geolocation: timeout (open since 2026-10-15)
The permission was granted and `adb emu geo fix` was set, but the page now gets `3: Timeout expired`. Earlier runs got no answer at all. Where the position is lost, between the emulator provider and the WebView, is still not determined.

### 14. Emulator #6 camera + mic: all or nothing (open since 2026-10-15)
With the mic denied, a combined `getUserMedia({video, audio})` rejects with `NotAllowedError` instead of returning video only. The second ask fails with `NotReadableError` because the emulator runs with `-no-audio`, which is an environment issue.

### 15. Emulator #13 launch colour: the test samples page content
The first frame is `#0f0e19` in both modes, which is the system colour and a known issue. Later samples are `#fefefe`: the white local test page loaded by the earlier checks, not the window background. So the check flags "light colour in dark mode" from page content.

### 16. Test harness gaps
- **U4 depends on #7:** U4 fails when run alone with `--only` because no download exists.
- **Wrong CDP page:** `nova-search-test.mjs`, and every script that takes the first `webview_devtools_remote` page, attached to the compatibility WebView after NYTimes opened one. `window.novaNative` was undefined there.
- **Smoke test leaks a tab:** see #2.

### 17. Windows: the GPU canvas rasterizer always falls back
In E2E: "GPU rasterizer init failed, using software fallback: ReferenceError: GPUBufferUsage is not defined" (`gpu-rasterizer.ts:35`, after `device-manager` returned a device). Whether this also happens outside the test harness is not checked.

### 18. Load times vary widely
Bing took 2 s in the first sweep and 94 s later, and Microsoft 7.6 s once and over 150 s the next time. This matches #1: the same page slows down as memory grows.

## Files Modified
| File | Change |
|---|---|
| `doc/analytics.html` (worktree and `E:\nova_1\doc`) | DOCS entry and an "Open Root Causes — Full Test Sweep" card |
| `doc/README.md` | index row |

## Files Created
| File | Purpose |
|---|---|
| `doc/2026-11-22-full-test-sweep-open-root-causes.md` | this report |

No source files were changed.

## Verification
- The commands and outputs are in the table above.
- Probes were scratchpad scripts, not committed: `inline-at.mjs`, `src-at.mjs`, `bing-w.mjs`, `cdp-probe.mjs`, `mem-same-tab.mjs`, and a temporary `tests/zz-module-probe.test.ts`, deleted afterwards.
- On the Pad only `install -r`, app restarts and page loads were used: no data cleared, no settings changed.
