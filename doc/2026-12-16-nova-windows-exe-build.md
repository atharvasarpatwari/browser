# Windows .exe Build of Nova Browser 2.16.7

**Date:** 2026-12-16
**Session:** "get me the application in .exe format for the nova browser"
**Status:** Completed (build only, no source changes)

---

## Summary
Built the Windows installer and a portable copy of Nova Browser from `claude/ecstatic-fermi-f08bd5` at `8f78b02` (version 2.16.7, the live Windows app; `main` is 192 commits behind at 1.0.0). The packaged app starts and its health log is green.

## Root Causes
None (build session).

## Outputs (gitignored, `release/`)
| Path | What |
|------|------|
| `E:\nova_1\release\2.16.7\Nova Browser Setup 2.16.7.exe` | NSIS installer, 97,914,764 B, unsigned, x64 |
| `E:\nova_1\release\2.16.7\Nova Browser (portable)\Nova Browser.exe` | Unpacked app, runs without installing |

## How it was built
- `git archive claude/ecstatic-fermi-f08bd5` extracted to a scratch folder, `node_modules` junctioned to `E:\nova_1\node_modules` (same dependency list as `main`).
- `npm run build:win` (= `vite build && electron-builder --win`, config `electron-builder.yml`, NSIS target). The NSIS step took ~1 h on this PC.

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-16-nova-windows-exe-build.md` | This record |

## Test Results
```
npm run build:win  → exit 0
  release/Nova Browser Setup 2.16.7.exe  97,914,764 B
  release/win-unpacked/Nova Browser.exe
Packaged app, --user-data-dir=<scratch profile>, nova-health.log:
  SECURITY_POLICIES_INSTALLED, APP_READY
  AUTO_UPDATE_UNAVAILABLE (electron-updater not bundled: unchanged, known)
  ALIVE probe={"ok":true,"running":true,"mounted":true,"title":"Nova Browser","readyState":"complete"} every 5 s
  then stopped (process killed)
```

## Verification Steps
1. Launched the unpacked exe with a throwaway profile; read `nova-health.log` after 15 s.
2. Confirmed the installer copied to `release/2.16.7` with the same byte size.

## Notes
- Unsigned: Windows SmartScreen will warn on first run ("More info" → "Run anyway").
- The installer itself was not run (it would install into the user's profile).
