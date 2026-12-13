# Reader Mode (Android)

**Date:** 2026-12-03
**Session:** Add a user-facing Reader Mode to the Nova Android app
**Status:** Completed

---

## Summary
Nova Android can now show a clean Reader Mode for article pages: a 📖 "Reader mode" entry appears in the overflow menu on article pages, and toggling it replaces the cluttered page with a distraction-free article view (title, byline, reading time, body text + inline images) with reader typography and automatic light/dark; toggling off restores the normal page. The feature is built engine-side (shared TS engine in `src/`) and surfaced through a thin native Compose toggle, matching Nova's "engine renders, Compose mirrors state" architecture.

## Architecture decision
- **Extraction runs on the engine's already-parsed DOM**, not raw HTML. The old `ReaderMode` class extracted with regex over a raw HTML string that the engine never plumbs to the page; it was wired to nothing. It was rewritten to walk the live `DomDocument` (available via `setPageDocumentProvider`), reusing the robust, iterative, boilerplate-skipping helpers (`SKIP_TAGS`, `isHidden`, `textOf`, …) from the search indexer's `content-extractor.ts` instead of a second DOM walker or a Readability dependency.
- **The reader view renders through the existing `ContentRenderer.renderHtml()` sink** — the same path used for every internal/generated page (new tab, search, errors). A self-contained reader document carries its own `<style>` (light/dark via `prefers-color-scheme`) and a `<base href>` so relative image/anchor URLs resolve. Zero new rendering code.
- **Restore on exit** re-rasterizes the retained page frame via `browserEngine.notifyPageRepainted()` — the same signal a scroll uses to repaint — so no refetch is needed.
- **Availability** is recomputed per page-load in `onPageDocumentReady` via a cheap `isReaderable(doc)` (semantic `<article>`/`<main>` with ≥250 chars; no serialization), and reset on `navigationStarted`. The native menu entry only shows when available. `ponytail:` only semantic `<article>`/`<main>` is detected — no block-scoring fallback (upgrade path noted in code).
- **Native side mirrors the incognito pattern exactly**: two `mutableStateOf` flags parsed from the `ChromeStateSnapshot` push, a one-line `toggleReader()` that calls `window.novaNative.toggleReader()`, and a conditional `MenuEntry`. No change to `NovaStateBridge.kt` (generic JSON forwarder).

## Files Modified
| File | Change |
|------|--------|
| `src/browser/search/content-extractor.ts` | Export the shared DOM-walk helpers (`SKIP_TAGS`, `isElement`, `isText`, `collapse`, `isHidden`, `textOf`, `MIN_USEFUL_CHARS`) for reuse. No behaviour change. |
| `src/browser/navigation-controls/reader-mode.ts` | `enter(rawHtml)` → `enter(doc: DomDocument)`; new DOM-based `extractArticle()` (keeps only readable tags, unwraps containers, drops boilerplate, keeps `<img>`), `isReaderable()` availability check, and `renderReaderHtml()` (reader doc + CSS, light/dark, `<base href>`). |
| `src/ui/pages/browser-window.ts` | `ChromeStateSnapshot.readerModeAvailable`/`readerModeActive`; `IBrowserWindowPage.toggleReaderExternal()` + impl; availability recompute in `onPageDocumentReady`; reset on `navigationStarted`; populate `getChromeState()`. |
| `src/app/android-native-bridge.ts` | Add `toggleReader(): boolean` to the `window.novaNative` contract and wire it to `page.toggleReaderExternal()`. |
| `android/app/src/main/java/com/nova/browser/BrowserViewModel.kt` | `readerAvailable`/`readerActive` state, parsed in `applySnapshot`; `toggleReader()` handler. |
| `android/app/src/main/java/com/nova/browser/ui/BrowserScreen.kt` | Conditional "Reader mode"/"Exit reader mode" overflow `MenuEntry` (shown only when available), `Icons.AutoMirrored.Filled.ChromeReaderMode`. |
| `tests/navigation-controls.test.ts` | ReaderMode block rewritten to build real `DomDocument` fixtures (`HtmlParser`+`DomTree`): asserts article body/title/author/images extracted, boilerplate (nav inside+around, aside, footer) dropped, non-article and too-short pages → `null`, and state/event lifecycle. |

## Files Created
| File | Purpose |
|------|---------|
| `doc/2026-12-03-nova-android-reader-mode.md` | This change log |

## Notes / deliberate scope
- **No Kotlin unit test added.** `BrowserViewModel` is an `AndroidViewModel(Application)` and the project's unit tests are pure-JVM (no Robolectric). The native change is a trivial two-line mirror of the incognito path; the substantive logic (DOM extraction) is unit-tested on the engine side, and the native toggle/menu is covered by the on-device verification step. Adding a Robolectric harness for two lines would be over-engineering.
- **Pre-existing `tsc` baseline:** the engine branch has 19 `tsc --noEmit` errors, all in `src/browser/service-worker/*` (imports the uninstalled `idb` — the dead dir PR #14 removes on `main`). This change adds **0** new type errors.

## Test Results
```
# tsc --noEmit (engine branch base: claude/ecstatic-fermi-f08bd5 @ 6ca8fe8)
TSC_total_errors=19   (all in src/browser/service-worker/* — pre-existing; 0 new)

# vitest run tests/navigation-controls.test.ts
Test Files  1 passed (1)
     Tests  88 passed (88)

# Android: ./gradlew testDebugUnitTest
BUILD SUCCESSFUL — compileDebugKotlin + testDebugUnitTest pass
(after switching to the non-deprecated Icons.AutoMirrored.Filled.ChromeReaderMode)

# vitest run (full suite)
Test Files  1 failed | 375 passed (376)
     Tests  1 failed | 11541 passed (11542)
```
The single failure is `tests/mdn-icons-percent-heights-183.test.ts` (an MDN percent-height layout assertion). It fails in isolation on this base too, and its entire import graph (`dom-tree`, `html-parser`, `css-parser`, `layout-engine`, `paint-engine`, `page-renderer`, `rasterizer`) excludes every file this change touched — so it is a **pre-existing failure on the engine branch, unrelated to reader mode**. Not fixed here (out of scope).

## Verification still to do (on device)
Build + run on the OnePlus Pad: open a real article → confirm the overflow menu shows "Reader mode"; toggle → clean article view with images and correct dark-mode colours; toggle off → original page restored without a refetch; open a non-article page → entry absent. (This also confirms the `notifyPageRepainted()` restore path, the one seam that can't be proven off-device.)
