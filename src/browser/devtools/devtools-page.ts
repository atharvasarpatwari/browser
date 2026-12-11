/**
 * devtools-page.ts — the nova://devtools page: a read-only snapshot of the Elements tree and the
 * Console log, as HTML the engine renders like any other page. Live updates would need a
 * re-render; step 2 takes the snapshot when the page is opened.
 */
import type { ConsoleEntry, DOMNodeLike } from '../networking/devtools';

const MAX_ELEMENT_ROWS = 400;
const MAX_DEPTH = 8;
const MAX_CONSOLE_ROWS = 200;

export interface DevToolsSnapshot {
  tree: DOMNodeLike | null;
  console: ConsoleEntry[];
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Attributes as the DOMNodeLike record or the DOM's Map, whichever the node carries. */
function attr(node: DOMNodeLike, name: string): string {
  const raw = node.attributes as unknown;
  if (raw instanceof Map) return (raw.get(name) as string | undefined) ?? '';
  return (raw as Record<string, string> | undefined)?.[name] ?? '';
}

function describeElement(node: DOMNodeLike): string {
  const idValue = attr(node, 'id');
  const id = idValue ? `#${idValue}` : '';
  const classValue = attr(node, 'class');
  const cls = classValue ? classValue.trim().split(/\s+/).filter(Boolean).map((c) => `.${c}`).join('') : '';
  return `<span class="tag">&lt;${escapeHtml(node.tagName.toLowerCase())}&gt;</span><span class="id">${escapeHtml(id)}</span><span class="cls">${escapeHtml(cls)}</span>`;
}

function elementRows(node: DOMNodeLike, depth: number, out: string[]): void {
  if (out.length >= MAX_ELEMENT_ROWS || depth > MAX_DEPTH) return;
  // The document node (and other non-elements) has no tagName: no row, its children keep this depth.
  const isElement = typeof node.tagName === 'string' && node.tagName.length > 0;
  if (isElement) out.push(`<div class="row" style="padding-left:${depth * 14}px">${describeElement(node)}</div>`);
  for (const child of node.children ?? []) {
    if (out.length >= MAX_ELEMENT_ROWS) break;
    elementRows(child, isElement ? depth + 1 : depth, out);
  }
}

function consoleRows(entries: ConsoleEntry[]): string {
  const shown = entries.slice(-MAX_CONSOLE_ROWS);
  if (shown.length === 0) return '<p class="empty">No console messages yet.</p>';
  return shown.map((e) => {
    const repeat = e.repeatCount > 1 ? ` <span class="repeat">×${e.repeatCount}</span>` : '';
    return `<div class="log ${escapeHtml(String(e.level))}"><span class="lvl">${escapeHtml(String(e.level))}</span> ${escapeHtml(e.message)}${repeat}</div>`;
  }).join('\n');
}

export function renderDevToolsPage(snapshot: DevToolsSnapshot): string {
  const rows: string[] = [];
  if (snapshot.tree) elementRows(snapshot.tree, 0, rows);
  const elements = rows.length > 0 ? rows.join('\n') : '<p class="empty">No page is loaded.</p>';
  const truncated = rows.length >= MAX_ELEMENT_ROWS ? `<p class="empty">Showing the first ${MAX_ELEMENT_ROWS} elements.</p>` : '';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Developer tools</title>
<style>
body{font-family:sans-serif;margin:16px;color:#1b1c22;background:#f6f6f2}
h1{font-size:20px;margin:0 0 12px}
h2{font-size:15px;margin:20px 0 8px}
.row{font-family:monospace;font-size:12px;line-height:1.6;white-space:nowrap}
.tag{color:#1b5fc4}.id{color:#b5651d}.cls{color:#2e7d32}
.log{font-family:monospace;font-size:12px;padding:3px 6px;border-bottom:1px solid #ddd;white-space:pre-wrap}
.log.warn{background:#fff6dd}.log.error{background:#fde8e8;color:#8a1c1c}
.lvl{font-weight:bold;margin-right:6px;color:#555}
.repeat{color:#777}
.empty{color:#777;font-size:13px}
@media (prefers-color-scheme: dark){body{color:#e6e6ea;background:#10111a}.row{color:#e6e6ea}.log{border-color:#333}.log.warn{background:#3a3212}.log.error{background:#3d1d1d;color:#ffb4b4}.lvl{color:#aaa}}
</style></head><body>
<h1>Developer tools</h1>
<h2>Elements</h2>
${elements}
${truncated}
<h2>Console</h2>
${consoleRows(snapshot.console)}
</body></html>`;
}
