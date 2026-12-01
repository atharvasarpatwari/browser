# Nova Android: DuckDuckGo's Script Loop — Class Expressions, `document.write`, `document.currentScript` (Tested on the Emulator)

**Date:** 2026-11-21
**Session:** "keep improving the nova app and update analytics.html and test on device" (follows `2026-11-20-nova-android-body-id-root-viewport-pointer.md`)
**Status:** Completed. The engine fixes are in the Android build and were tested on the emulator; the Pad was not connected.

---

## Summary
Yesterday's emulator run left DuckDuckGo with 278 script errors: its Next.js chunks failed and loaded again and again. The page was saved and run offline through `PageRenderer` with its real scripts. Four engine faults caused it:
- `document.currentScript` did not exist.
- Class expressions (`(g.TextEncoder = class { … })`) did not parse.
- `document.write` rebuilt the whole DOM.
- `CharacterData`, `DocumentType`, `DocumentFragment` and `Comment` were undefined.

Two more were found on the way:
- `script.text = …` did not fill the script (found by this round's test).
- A `<script>`'s `innerHTML` came back HTML-escaped. This one surfaced on Bing once `script.text` worked: Bing's deferred code had never run before.

All six are fixed. They are engine fixes, so they apply on every platform (Android and Windows).

| DuckDuckGo phone page | Script errors | Script loads |
|---|---|---|
| offline, before | 85 | 180 (counted after the `currentScript` fix) |
| offline, after | 0 | 16 (15 page scripts + the Intl polyfill it writes) |
| emulator, before (2026-11-20) | 278 | looping |
| emulator, after | 0 | 12 chunk fetches; ready 14.2 s |

## Root Causes
### 1. No `document.currentScript`
**Files:** `src/browser/js/dom-bindings.ts`, `src/browser/engine/page-renderer.ts`
**Problem:**
- Turbopack finds its own chunk path through `document.currentScript`, which was undefined.
- Every chunk therefore threw "chunk path empty but not in a worker".
- The runtime then inserted the chunks again.

**Fix:** the renderer sets the running `<script>` around each run (parsed and inserted scripts) and clears it in `finally`. `document.currentScript` returns it, or `null` outside a script.
```ts
setCurrentScript(entry.el);
try { result = runJS(...); } finally { setCurrentScript(null); }
```

### 2. Class expressions became `null`
**Files:** `src/browser/js/parser.ts`, `src/browser/js/ast.ts`, `src/browser/js/interpreter.ts`
**Problem:**
- `parsePrefix()` had no case for `class`. Its default branch turned the keyword into a `null` literal and left the class body behind.
- So `var A = class {…}` "parsed" as `null` followed by a block.
- `(g.TextEncoder = class { constructor(){…} })` was a syntax error, "Expected RParen, got LBrace", in DuckDuckGo's inline polyfill script, 11 times.

**Fix:**
- The parser reads a class in expression position as a `ClassExpression` (same shape as a declaration).
- `execClassDecl` now returns the class. A class expression is evaluated in its own scope, so a named class expression sees its own name and the enclosing scope does not.
```ts
case TokenType.Class:
  return { ...this.parseClassDeclaration(), type: 'ClassExpression' };
// interpreter
case 'ClassExpression': return this.execClassDecl(expr, new Environment(env));
```

### 3. `document.write` rebuilt the page, and every script ran again
**Files:** `src/browser/js/index.ts`, `src/browser/js/dom-bindings.ts`
**Problem:**
- `document.write` appended to the parser's finished document and then ran `domTree.buildFromHtml()` on the whole of it.
- That replaced every DOM node, losing every change scripts had made (classes, listeners, inserted nodes).
- Every `<script>` became a new element, which the renderer's inserted-script pass then ran again.
- DuckDuckGo's Intl loader `document.write`s a polyfill `<script>` whenever `Intl.PluralRules`/`Intl.Locale` are missing. So each pass wrote again: 11 passes, 165–180 script loads.

**Fix:**
- While the page runs, `document.write(...)` parses its arguments as a fragment and inserts it right after the running script (or at the end of `<body>`).
- A second write from the same script follows the first.
- A written `<script>` runs once, through the inserted-script pass.
- After an explicit `document.open()`, the old replace-the-document path is kept.
```ts
if (!opened) { insertWrittenHtml(str, domTree, doc); return undefined; }
```

### 4. `script.text = '…'` left the script empty
**File:** `src/browser/js/dom-bindings.ts`
**Problem:** `text` on a `<script>` was a plain property, so a loader that fills a script with `s.text = code` inserted an empty script. Found by this round's test.
**Fix:** `HTMLScriptElement.text` is the element's text content (same getter and setter as `textContent`).

### 5. A `<script>`'s innerHTML came back HTML-escaped (Bing)
**File:** `src/browser/js/dom-bindings.ts`
**Problem:**
- Bing keeps deferred code in `<script type="text/rms">` blocks. It reads them back through `innerHTML` and runs them with `includeScript(code)`, which sets `script.text = code`.
- Until fix 4, that script stayed empty, so none of this code ever ran. With fix 4 it ran, and the emulator showed a new error: "Expected RParen, got Semicolon at line 3:958".
- The cause: the serializer escaped text everywhere, so `a && b` inside a `<script>` came back as `a &amp;&amp; b`. HTML §13.3 writes the text of `script`, `style`, `xmp`, `iframe`, `noembed`, `noframes`, `plaintext` and `noscript` as is.

**Fix:** text inside those elements is serialized unescaped.
```ts
const raw = RAW_TEXT_TAGS.has(el.tagName.toLowerCase());
html += raw ? text : escapeHTML(text);
```

### 6. Polyfills threw on missing DOM interfaces
**File:** `src/browser/js/dom-bindings.ts`
**Problem:** DuckDuckGo's polyfill script patches `[Element, Document, DocumentFragment].prototype` and `[Element, CharacterData, DocumentType].prototype`. `DocumentFragment` and the others were undefined, so the whole polyfill script stopped with "Cannot read properties of undefined (reading 'prototype')".
**Fix:**
- `CharacterData`, `Comment`, `DocumentType` and `DocumentFragment` exist, with `Text` and `Comment` under `CharacterData`.
- `document.createDocumentFragment()` is an `instanceof DocumentFragment` (not `HTMLElement`).

## Tested on the emulator (NovaEmu)
| Page | Result |
|---|---|
| duckduckgo.com (phone page) | 0 script errors (278 before). Ready 14,211 ms on the first run and 7,937 ms on the second (10,144 ms before). The Search/Duck.ai switch and the "Search privately" box draw |
| www.bing.com | First build of this round: 1 new error, "Expected RParen, got Semicolon at line 3:958". That was Bing's deferred code, now running, read back HTML-escaped (root cause 5). Final build: 0 errors, ready 10,152 ms (11,154 ms before). The picture's caption ("Terracotta dreams") draws; the picture stays black |
| en.m.wikipedia.org | ready 19,601 ms (40,299 ms before), the same 1 error (`ext.centralNotice`). The logged script URL reads `…lang=en&amp;modules=…`: recorded below |
| www.yahoo.com | ready 20,856 ms, 9 errors: parse errors in its async Next.js chunks. The saved Yahoo scripts fail in the same 8 places with the parser before and after this round, so they are not from these changes (see Not changed) |

The emulator's own Pixel Launcher and System UI showed "isn't responding" dialogs while pages loaded (software GPU). They were dismissed with "Wait"; they are not Nova's.

## Not changed (recorded)
- **DuckDuckGo's duck logo** above the search switch does not draw (empty space).
- **Yahoo's parse errors** (the same before and after this round), three parser gaps:
  - `for await (… of …)`: "Expected LParen, got Await" (2 chunks).
  - `x?.1:1`: a conditional before a decimal number is read as optional chaining, "Expected RParen, got Colon" (4 chunks). `?.` followed by a digit is not optional chaining.
  - A keyword as a destructuring key (`{schema:{default:{…}={}}}`): "Expected Colon, got LBrace". Also "Expected Colon, got Bang" in a perf-vitals chunk.
- **Bing's picture** stays black (`#img_cont` is still `display: none` offline; the script that reveals it is fetched live). The menu icon still draws as a white block.
- **Wikipedia's `ext.centralNotice` error:** the logged URL of the inserted script contains `&amp;`; check where the escaping comes from.
- **Inserted scripts run late:** a script added with `appendChild` runs after the current script finishes (in the next inserted-script pass), not synchronously as in browsers.
- **`document.write` of a split tag** (`write('<div>'); write('</div>')`) is parsed per call, not joined.
- **innerHTML scripts:** the inserted-script pass also runs `<script>`s added through `innerHTML`, which browsers never run.
- **Windows installer:** not rebuilt. These engine fixes reach it with the next build.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/js/parser.ts` | `class` in expression position → `ClassExpression` |
| `src/browser/js/ast.ts` | `ClassExpression` type in the expression union |
| `src/browser/js/interpreter.ts` | `execClassDecl` returns the class; `ClassExpression` evaluated in its own scope |
| `src/browser/js/dom-bindings.ts` | `document.currentScript`; `insertWrittenHtml` (document.write at the parser position); `script.text`; `CharacterData`/`Comment`/`DocumentType`/`DocumentFragment` interfaces; raw-text elements' innerHTML unescaped |
| `src/browser/js/index.ts` | `document.write` inserts after the running script; joins all arguments; replace path only after `document.open()` |
| `src/browser/engine/page-renderer.ts` | sets `document.currentScript` around parsed and inserted script runs |

## Files Created
| File | Purpose |
|------|--------|
| `tests/ddg-scripts-221.test.ts` | 8 cases: class expressions (parentheses, conditional, array, argument, named, extends + static); `document.currentScript` for parsed and inserted scripts (filled through `script.text`) and `null` after; `document.write` order, kept DOM, written script runs once, no script re-run; the DOM interfaces; `<script>`/`<style>` innerHTML unescaped |
| `doc/2026-11-21-nova-android-class-expressions-document-write.md` | this change log |

## Test Results
```
npx tsc --noEmit -p .                            -> exit 0
npx vitest run tests/ddg-scripts-221.test.ts     -> 8 passed
  the 6 source files at HEAD                     -> the first 7 failed (all 7 that existed then)
  innerHTML case with the serializer fix undone  -> failed
npx vitest run tests/html5-error-recovery.test.ts -> 127 passed (document.write/open cases kept)
npx vitest run (before the innerHTML fix)        -> Test Files 363 passed (363); Tests 11613 passed (11613)
npx vitest run (final)                           -> Test Files 363 passed (363); Tests 11614 passed (11614)
gradlew :app:testDebugUnitTest :app:assembleDebug -> exit 0 (both builds)

Offline probe, Bing's phone page with its saved scripts:
  before the innerHTML fix: 1 error, "Expected RParen, got Semicolon at line 3:958"
    (the inserted script's text read `navigator&amp;&amp;navigator.userAgent…`)
  after: 0 errors

Offline probe, DuckDuckGo phone page with its real scripts (412x820, coarse pointer):
  before: 85 errors
  after currentScript: 60 errors (44 "expression is not a function", 11+1 class-expression parse errors, …), 180 script loads
  after class expressions + script.text: 11 errors, 165 loads (the document.write loop)
  after document.write: 1 error, 16 loads
  after DOM interfaces: 0 errors, 16 loads

Emulator NovaEmu (headless, swiftshader, Vulkan off), [nova-timing] ready and NovaEngine script errors:
  first build of this round:
    duckduckgo.com       14,211 ms, 0 errors        (2026-11-20 build: 10,144 ms, 278 errors)
    www.bing.com          6,721 ms, 1 error (Bing's deferred code, escaped)
    en.m.wikipedia.org   28,195 ms, 1 error (ext.centralNotice)
    www.yahoo.com        18,793 ms, 9 errors (parser gaps, present before)
  final build:
    www.bing.com         10,152 ms, 0 errors        (2026-11-20 build: 11,154 ms, 0 errors)
    duckduckgo.com        7,937 ms, 0 errors
    en.m.wikipedia.org   19,601 ms, 1 error (ext.centralNotice; 2026-11-20 build: 40,299 ms, 1 error)
    www.yahoo.com        20,856 ms, 9 errors (same 9)

Yahoo's saved scripts (35) parsed with the parser at HEAD and with this round's parser: the same 8 fail, at the same places.
```
