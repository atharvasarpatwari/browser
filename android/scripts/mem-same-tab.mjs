#!/usr/bin/env node
/**
 * @file android/scripts/mem-same-tab.mjs
 *
 * Memory check for page replacement: loads the given URLs alternately in the CURRENT tab
 * (window.novaNative.navigate over CDP) and records the app's PSS and GL mtrack after each load.
 * A leak shows as PSS/GL climbing load after load (2026-11-22: 234 MB → 3.6 GB over 6 loads);
 * after the fixes it stays flat (~235 MB). See doc/2026-11-22-nova-android-memory-leaks-gpu-and-page-scripts.md.
 *
 * Needs a debuggable build (its WebView devtools socket). Changes nothing on the device apart from
 * navigating the open tab: no install, no force-stop, no data clearing. The app must already be running.
 *
 * USAGE
 *   node android/scripts/mem-same-tab.mjs [--adb <path>] [--serial <id>] [--package com.nova.browser.debug]
 *     [--loads 6] [--settle 20] [--timeout 120] [--port 9335] [--url <a> --url <b> ...]
 */
import { spawnSync } from 'node:child_process';
import { cdpEvaluate } from './cdp-client.mjs';

const opts = { adb: 'adb', serial: null, pkg: 'com.nova.browser.debug', loads: 6, settle: 20, timeout: 120, port: 9335, urls: [] };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i], v = () => argv[++i];
  if (a === '--adb') opts.adb = v();
  else if (a === '--serial') opts.serial = v();
  else if (a === '--package') opts.pkg = v();
  else if (a === '--loads') opts.loads = Number(v());
  else if (a === '--settle') opts.settle = Number(v());
  else if (a === '--timeout') opts.timeout = Number(v());
  else if (a === '--port') opts.port = Number(v());
  else if (a === '--url') opts.urls.push(v());
  else { console.error(`Unknown argument: ${a}`); process.exit(1); }
}
if (opts.urls.length === 0) opts.urls = ['https://en.wikipedia.org/wiki/Main_Page', 'https://www.bbc.com/'];

const adb = (args) => {
  const r = spawnSync(opts.adb, opts.serial ? ['-s', opts.serial, ...args] : args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`adb ${args.join(' ')}: ${r.stderr || r.stdout}`);
  return r.stdout;
};
const sleep = (ms) => new Promise((f) => setTimeout(f, ms));

/** TOTAL PSS and GL mtrack (MB) from `dumpsys meminfo <package>`. */
function memory() {
  const out = adb(['shell', 'dumpsys', 'meminfo', opts.pkg]);
  const kb = (re) => { const m = out.match(re); return m ? Math.round(Number(m[1]) / 1024) : NaN; };
  return { pss: kb(/TOTAL PSS:\s+(\d+)/) || kb(/^\s*TOTAL\s+(\d+)/m), gl: kb(/GL mtrack\s+(\d+)/) };
}

const pid = adb(['shell', 'pidof', opts.pkg]).trim().split(/\s+/)[0];
if (!pid) { console.error(`${opts.pkg} is not running; open it first.`); process.exit(1); }
adb(['forward', `tcp:${opts.port}`, `localabstract:webview_devtools_remote_${pid}`]);
const evaluate = (expr, timeoutMs = 10_000) => cdpEvaluate(opts.port, expr, { timeoutMs });
const activeTab = async () => {
  const s = JSON.parse(await evaluate('window.novaNative.getState()'));
  return s.tabs.find((t) => t.id === s.activeTabId) ?? null;
};

const rows = [{ load: 0, url: '(start)', readyS: '', ...memory() }];
console.log(`pid ${pid}, start: PSS ${rows[0].pss} MB, GL ${rows[0].gl} MB (GL is NaN where dumpsys has no GL mtrack line, e.g. the emulator)`);
try {
  for (let n = 1; n <= opts.loads; n++) {
    const url = opts.urls[(n - 1) % opts.urls.length];
    const alive = spawnSync(opts.adb, [...(opts.serial ? ['-s', opts.serial] : []), 'shell', 'pidof', opts.pkg], { encoding: 'utf8' }).stdout.trim();
    if (alive.split(/\s+/)[0] !== pid) { console.log(`app process ${pid} ended before load ${n} (see logcat for why)`); break; }
    const t0 = Date.now();
    // The page thread can be busy (a script phase, a style pass): retry with a longer wait.
    for (let attempt = 1; ; attempt++) {
      try { await evaluate(`window.novaNative.navigate(${JSON.stringify(url)})`, 30_000); break; }
      catch (e) { if (attempt === 3) throw e; await sleep(2000); }
    }
    const host = new URL(url).hostname.replace(/^www\./, '');
    const onTarget = (t) => { try { return new URL(t.url).hostname.endsWith(host); } catch { return false; } };
    let tab = null;
    // First see the load start (`loading` true, up to 10 s), then wait for it to end on the target host.
    for (const end = Date.now() + 10_000; Date.now() < end; await sleep(250)) {
      try { if ((await activeTab())?.loading) break; } catch { /* busy */ }
    }
    for (;;) {
      try { tab = await activeTab(); } catch { tab = null; }
      if (tab && !tab.loading && onTarget(tab)) break; // `loading` alone is false before the navigation starts
      if (Date.now() - t0 > opts.timeout * 1000) break;
      await sleep(1000);
    }
    const readyS = tab && !tab.loading && onTarget(tab) ? ((Date.now() - t0) / 1000).toFixed(1) : `>${opts.timeout}`;
    await sleep(opts.settle * 1000);
    const row = { load: n, url, readyS, ...memory() };
    rows.push(row);
    console.log(`load ${n} ${url}: ready ${readyS} s${tab?.error ? ` (error ${tab.error.code})` : ''}, PSS ${row.pss} MB, GL ${row.gl} MB`);
  }
} finally {
  spawnSync(opts.adb, [...(opts.serial ? ['-s', opts.serial] : []), 'forward', '--remove', `tcp:${opts.port}`]);
}
console.table(rows);
const pss = rows.slice(1).map((r) => r.pss);
if (pss.length) console.log(`PSS after loads: min ${Math.min(...pss)} MB, max ${Math.max(...pss)} MB, last − first ${pss[pss.length - 1] - pss[0]} MB`);
