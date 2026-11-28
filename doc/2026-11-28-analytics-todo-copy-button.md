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
- Click handler adds: `action==='copy'` → `navigator.clipboard.writeText(t.text)` then `showToast('Copied task')`, with a catch for unavailable clipboard. The raw task text is copied (not the HTML-escaped render output).

## Test Results
```
node -e '<handler logic self-check>'
ok: copy returns raw task text for the clicked id
```
Browser verification was unavailable (local server / file:// access denied in this session); logic verified via node self-check.
