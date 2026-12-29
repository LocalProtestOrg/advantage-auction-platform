'use strict';
// Real-browser check of the Command Center page on the isolated full-stack environment. Run: node tests/commandCenter/browser-check.js
const { chromium } = require('playwright');
const { startStack } = require('../fullstack/stack'); const seed = require('../fullstack/seed');
(async () => {
  const stack = await startStack(); const errors = []; let bad = 0;
  try {
    await seed.user(stack, { email: 'owner.admin@fullstack.test', role: 'admin' });
    const browser = await chromium.launch(); 
    for (const vp of [{ width: 1280, height: 900 }, { width: 390, height: 800 }]) {
      const page = await (await browser.newContext({ viewport: vp })).newPage();
      page.on('pageerror', (e) => errors.push('pageerror ' + e.message)); page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|ERR_|favicon|Failed to load resource/.test(m.text())) errors.push('console ' + m.text()); });
      await seed.browserLogin(page, stack, 'owner.admin@fullstack.test', undefined, '/admin/command-center.html');
      await page.waitForSelector('.tab'); 
      const tabs = await page.$$eval('.tab', (t) => t.map((x) => x.getAttribute('data-tab')));
      if (tabs.length !== 7) { bad++; console.log('FAIL tab count', tabs.length); }
      for (const t of tabs) {
        await page.click('.tab[data-tab="' + t + '"]'); await page.waitForFunction(() => !/^Loading/.test(document.getElementById('view').textContent), null, { timeout: 20000 });
        const txt = await page.$eval('#view', (v) => v.textContent);
        if (/could not be loaded/.test(txt) || txt.length < 40) { bad++; console.log('FAIL tab', t, vp.width, txt.slice(0, 160)); } else console.log('PASS tab', t, vp.width);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
      if (overflow && vp.width < 500) console.log('NOTE horizontal overflow at phone width (tables scroll inside cards?)');
      const aiText = await page.evaluate(() => /\bAI\b/.test(document.body.innerText)); if (aiText) { bad++; console.log('FAIL visible "AI" wording'); }
      if (vp.width === 1280) { await page.click('.tab[data-tab="overview"]'); await page.selectOption('#period', 'current_month'); await page.waitForTimeout(800); console.log('period note:', await page.$eval('#periodNote', (e) => e.textContent)); }
    }
    await browser.close();
  } finally { await stack.stop(); }
  if (errors.length) { bad++; console.log('ERRORS', errors.slice(0, 8)); }
  console.log(bad ? bad + ' problems' : 'all passed'); process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
