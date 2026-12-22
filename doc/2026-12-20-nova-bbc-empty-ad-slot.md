# BBC's empty ad slot is hidden when the ad blocker is on

**Date:** 2026-12-20
**Session:** 2.17 round, phase 2 of the approved plan ("hide empty ad slots"). Branch `claude/android-2.17`.
**Status:** Completed in code. Tablet check pending: the sweep that included BBC was stopped when the usage limit was reached.

## Summary
BBC reserves each ad's box (`.eUnTEB{background-color:#f6f6f6;height:278px}` at the top of the page, at widths of 1008 px and up). Nova blocks the ad's requests, so the box stayed: an empty grey block under the menu. BBC's slots are `[data-component="ad-slot"]`. That selector now joins the per-site hiding list for `bbc.com` and `bbc.co.uk`, so it applies only on BBC and only while the blocker is on.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/security/ad-blocker.ts` | `SITE_HIDING_SELECTORS`: `bbc.com`, `bbc.co.uk` → `[data-component="ad-slot"]` |
| `tests/ad-blocking-network-192.test.ts` | BBC's slot hidden, its story kept; the same markup on another site untouched |
| `doc/README.md`, `doc/analytics.html` | This doc registered |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-20-nova-bbc-empty-ad-slot.md` | This change log |

## Test Results
```
before the selector:  × sponsored search results are hidden … (expected 'block' to be 'none')
after:                npx vitest run tests/ad-blocking-network-192.test.ts → 7 passed
```

## Found for phase 3, not yet fixed
- **Half-leading:** text segments in the inline context (`formatting/inline-context.ts`, `pushTextSegment`) put their baseline at `0.8 × font size` from the line's top, with no half-leading `(lineHeight − fontSize) / 2`.
  - Text sits high in tall lines: Google's 48 px tabs, NPR's 32 px Donate button. With `line-height: 1.5`, ordinary text sits about 4.5 px too high.
  - The fix also needs line height computed as (largest ascent above the baseline) + (largest descent below it) in `finalize`, so inline-blocks aligned to the lower baseline don't stick out of their line.
- **Text-transform width:** a shrink-to-fit flex item whose text is `text-transform: uppercase` is measured from the original-case text. NPR's "DONATE" button was 69–80 px wide, and its text ran past its red background.
