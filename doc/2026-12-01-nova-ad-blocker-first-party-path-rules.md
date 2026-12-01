# Microsoft: Own Scripts Blocked by the Generic `/banner/` Rule (Sweep #9)

**Date:** 2026-12-01
**Session:** "Microsoft: trace the failed clientlib script fetch behind its 13 errors (doc 2026-11-22-full-test-sweep #9)"
**Status:** Completed (traced and fixed offline). Not checked on the live page in Nova; see Verification.

---

## Summary
The two "Failed to fetch external script" errors on microsoft.com were Nova's own ad blocker. Two of the page's own module scripts have `/banner/` in their path:
- `/echo/etc.clientlibs/store/clientlibs/clientlib-web-components/banner/banner-heading/v1.….min.js`
- `/echo/etc.clientlibs/store/clientlibs/clientlib-web-components/banner/banner-featured/v1.….min.js`

Both matched the generic rule `{ pattern: '/banner/' }`, so the network wrapper rejected them. The page's later scripts then failed, giving `$ is not a function`, "reading 'call'" and "reading 'utils'". The server was never at fault: both URLs, and the modules they import, return 200.

Generic path rules (patterns starting with `/`: `/banner/`, `/ad/`, `/ads/`, `/sponsor/`, `/ref/` and the rest) now skip requests to the page's own site. Host rules and the `ads.js`/`pagead.js` file-name rule are unchanged.

## Root Causes
### 1. Generic path rules applied to a site's own files
**File:** `src/browser/security/ad-blocker.ts`
**Problem:** `matchesAdPattern` matches a pattern that starts with `/` anywhere in the path, on any host. The only first-party exemption, `isFirstPartyToPage`, is a stub that lets through `google.` hosts only. The network wrapper (`installNetworkAdBlocking`) never knew which page a request was for. So microsoft.com's components, and any site's own `/ads/`, `/ad/` or `/ref/` path, were blocked as ads. Compatibility mode (`AdHosts.kt`) has no generic path rules at all, so the engine was stricter than compat on first-party files.
**Fix:**
```ts
shouldBlock(url, resourceKind?, pageUrl?) {
  const firstParty = pageUrl !== undefined && siteOf(extractAdHostname(url)) === siteOf(extractAdHostname(pageUrl));
  for (const rule of allRules) {
    if (firstParty && rule.pattern.startsWith('/')) continue;   // path rules are for ad servers, not the site
    ...
```
- `installNetworkAdBlocking` takes `pageUrl: () => string | undefined` and passes it on.
- `main.ts` supplies `navController.getCurrentEntry()?.url`. The entry is written when navigation starts, before the page's subresources load.
- `siteOf` takes the last two host labels, or three under a short second level (`co.uk`, `com.au`). It is marked `ponytail:` as a simplification: a public suffix list would replace it if a site is misjudged.

## How It Was Traced
1. **curl, and Nova on the emulator:** both received Microsoft's "Your request has been blocked" page (201 KB, 6 scripts, no clientlib). Microsoft blocks automated requests from this network, so the page couldn't be reproduced that way.
2. **In-app browser:** the real page (320 KB) has the two `type=module` banner scripts. Each is a one-line `import` of `/etc.clientlibs/…/reimagine-resources/…/blades/banner/…/index-v1.42.0.js`.
3. **curl on those URLs:** every script and module returns 200, so the fetch failure was inside Nova.
4. **Every failure path the error message can come from:**
   - load timeout: no, a request takes its slot before its timer starts;
   - status codes: no, all 200;
   - blockers: `TrackerBlocker` passes all four URLs. `AdBlocker.shouldBlock` blocks both banner scripts and the module behind them, and lets `card/card-banner/…` through (there `banner` is not a whole path segment). The matching rule is `/banner/` (`ad-blocker.ts:454`).

## Files Modified
| File | Change |
|------|--------|
| `src/browser/security/ad-blocker.ts` | `shouldBlock(url, kind, pageUrl)`: generic path rules skip the page's site; `siteOf()`; wrapper option `pageUrl` |
| `src/app/main.ts` | passes the current navigation entry's URL to the wrapper |

## Files Created
| File | Purpose |
|------|--------|
| `tests/ad-blocker-first-party-paths-229.test.ts` | own-site `/banner/` and `/ads/` allowed; third party, unknown page, `co.uk` neighbours, own-site `ads.js` and host rules still blocked; wrapper uses the page on screen (both tests fail with the fix reverted) |
| `doc/2026-12-01-nova-ad-blocker-first-party-path-rules.md` | This change log |

## Test Results
```
npx vitest run tests/ad-blocker-first-party-paths-229.test.ts tests/ad-blocker.test.ts tests/ad-block-test-hosts-207.test.ts tests/ad-blocking-network-192.test.ts
  → 4 files, 182 tests passed; the new file with ad-blocker.ts reverted → 2 failed
npx tsc --noEmit -p .  → 0 errors outside src/browser/service-worker (the known idb errors)
npx vitest run         → 374 files, 11,538 tests passed
```

## Verification
- Traced with the real page's script list (in-app browser), direct fetches of each script, and the engine's blockers against those URLs.
- The fixed build was **not** run on microsoft.com: from this network Microsoft serves its block page to Nova and curl. A Pad or realme run on a mobile network would confirm the 13 errors are gone.
- Not checked: whether anything on microsoft.com fails after these scripts load (the sweep's other errors followed from these two).

## Next
- A device run of microsoft.com (Pad or realme) with this build.
- `isFirstPartyToPage` (google-only stub) is now redundant for the network path; it remains for callers that pass a resource kind without a page.
