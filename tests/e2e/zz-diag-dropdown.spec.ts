// TEMPORARY diagnostics (to be removed): repeat the 'dropdown rows' flow and log what re-renders the dropdown.
import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { launchNova, startTestSite, dropdown, typeInOmnibox, openPage } from './helpers/electron-app';

for (let i = 0; i < 10; i++) test(`DIAG dropdown flow #${i}`, async () => {
  test.setTimeout(150_000);
  const site = await startTestSite();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-diag-'));
  const nova = await launchNova(profile);
  const { page } = nova;
  const external: string[] = [];
  page.on('request', (r) => { if (!/^(https?:\/\/127\.0\.0\.1|file:|data:|blob:|devtools:|chrome)/.test(r.url())) external.push(r.url().slice(0, 120)); });
  try {
    const stored = await page.evaluate(() => localStorage.getItem('nova-settings'));
    await openPage(page, `${site.origin}/quasar`);
    await page.evaluate(() => {
      const w = window as unknown as { __log: string[] };
      w.__log = [];
      const t0 = performance.now();
      const dd = document.querySelector('.nova-dropdown')!;
      new MutationObserver(() => {
        const rows = [...dd.querySelectorAll('.nova-dropdown-item')].map((r) => (r as HTMLElement).dataset.type ?? '?');
        w.__log.push(`${Math.round(performance.now() - t0)}ms display=${(dd as HTMLElement).style.display} rows=[${rows.join(',')}]`);
      }).observe(dd, { childList: true, attributes: true, attributeFilter: ['style'] });
    });
    const row = dropdown(page).locator('.nova-dropdown-item[data-type="history"]').first();
    const t = Date.now();
    let attempts = 0;
    await expect(async () => { attempts++; await typeInOmnibox(page, 'quasar'); await expect(row).toBeVisible({ timeout: 2_000 }); }).toPass({ timeout: 30_000 }).catch(() => undefined);
    const visibleAfter = Date.now() - t;
    await page.waitForTimeout(4_000);
    const log = await page.evaluate(() => (window as unknown as { __log: string[] }).__log);
    const end = await row.count();
    console.log(`DIAG#${i} ${end ? 'OK  ' : 'LOST'} attempts=${attempts} visibleAfter=${visibleAfter}ms historyRowsAtEnd=${end} stored=${stored} external=[${external.join(' ')}]\n  ` + log.join('\n  '));
  } finally {
    await nova.app.close().catch(() => undefined);
    await site.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
