# Analytics To-Do — One-Click Copy Button

**Date:** 2026-11-28
**Session:** Add a per-task copy control to the Tomorrow's To-Do list
**Status:** Completed

---

## Summary
Each task in the Tomorrow's To-Do list now has a 📋 button that copies the task's
text to the clipboard in one click, reusing the existing clipboard + toast pattern.

## Files Modified
| File | Change |
|------|--------|
| `doc/analytics.html` | Added `.todo-copy` style, a 📋 button per todo item, and a `copy` branch in the todo-list click handler; registered this doc in the DOCS array |
| `doc/README.md` | Indexed this change log |

## Files Created
| File | Purpose |
|------|---------|
| `doc/2026-11-28-analytics-todo-copy-button.md` | This change log |

## Implementation
- `renderTodos()` now emits `<button class="todo-copy" data-action="copy" title="Copy task text">📋</button>` before the delete button.
- Click handler adds: `action==='copy'` → `copyText(t.text)` then `showToast('Copied task')`, with a catch for unavailable clipboard. The raw task text is copied (not the HTML-escaped render output).

## Root Cause (clipboard fallback)
**File:** `doc/analytics.html`
**Problem:** Copy buttons showed "Could not copy — clipboard unavailable" when the file is opened over `file://` (or any non-secure context), because `navigator.clipboard` is undefined there. Affected every copy button, not just the new to-do one.
**Fix:** Added a shared `copyText(text)` helper. It calls `navigator.clipboard.writeText` and falls back to a hidden-`<textarea>` + `document.execCommand('copy')` **on rejection** (not just when the API is absent), so it also covers contexts where the async API exists but write permission is denied. Routed all five copy sites (to-do, commit hash, Copy as Markdown, Copy Standup Summary, Copy Link) through it.

## Test Results
```
node -e '<handler logic self-check>'
ok: copy returns raw task text for the clicked id
```
Live verification in the browser pane (served over http://127.0.0.1:8731): added a task,
clicked its 📋 button — toast showed **"Copied task"**, confirming the `execCommand`
fallback resolved after the pane denied the async clipboard API.
