# Android Dead-Code Sweep

**Date:** 2026-12-12
**Session:** "/ponytail ultra improvise the android app": deletion before addition, while the OnePlus Pad is offline (the NPR device check from a1cbc22 is still pending)
**Status:** Completed

---

## Summary
- **Kotlin declarations:** every top-level and member declaration in `android/app/src/main` was checked for a reference anywhere in the app's sources or tests. Only two were unused: `NovaGoldMuted` and `WarningAmber` in `ui/theme/Color.kt`. Both were deleted.
- **Value resources:** every name in `res/values` was checked for a reference in the sources, resources or manifest. None was unused.

## Files Modified
| File | Change |
|------|--------|
| `android/app/src/main/java/com/nova/browser/ui/theme/Color.kt` | Deleted the unused `NovaGoldMuted` and `WarningAmber` |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-12-nova-android-dead-code-sweep.md` | This change log |

## Test Results
```
grep -rn "NovaGoldMuted\|WarningAmber" android/ src/   → only the two declarations
gradlew :app:compileDebugKotlin                         → no errors
```
