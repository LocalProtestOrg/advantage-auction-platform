'use strict';

/**
 * Focused verification of the authentication-page work (owner 2026-12-15), on the isolated full-stack environment
 * (real app, real migrations; never production):
 *   - /become-professional-seller.html: sign-in first, intro video second (mobile); two columns (desktop); no overflow;
 *   - the shared player: centred play button + separate label, plays, overlay hides/returns;
 *   - real sign-in, account creation (with validation messages), enrolment and redirect, unchanged;
 *   - the newsletter strip and popup never initialise on authentication pages, and still run on marketing pages.
 */
const { chromium } = require('playwright');
const { startStack } = require('../fullstack/stack');
const seed = require('../fullstack/seed');

jest.setTimeout(240000);
let stack; let browser;
const NEW = 'auth-video@fullstack.test';
const AUTH = ['/login.html', '/become-seller.html', '/become-professional-seller.html', '/forgot-password.html', '/reset-password.html', '/verify-email.html'];

beforeAll(async () => {
  stack = await startStack({ fakeStorage: true });
  await seed.sellerAgreementTemplate(stack);
  browser = await chromium.launch();
});
afterAll(async () => { if (browser) await browser.close(); if (stack) await stack.stop(); });

const box = (page, sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
async function dismissConsent(page) { await page.evaluate(() => { const c = document.querySelector('.adv-consent'); if (c) c.remove(); }); }

test('desktop: two columns, sign-in left and video right, no overflow, no console errors', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage(); const errs = [];
  page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => { if (m.type() === 'error' && !/r2\.dev|Failed to load resource/.test(m.text())) errs.push(m.text()); });
  await page.goto(stack.baseUrl + '/become-professional-seller.html');
  await page.waitForSelector('.advvp-overlay'); await page.waitForSelector('#need-login', { state: 'visible' });
  const main = await box(page, '.ob-split-main'); const vid = await box(page, '.advvp');
  expect(vid.x).toBeGreaterThan(main.x + main.w);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const icon = await box(page, '.advvp-icon'); const label = await box(page, '.advvp-label');
  expect(Math.round(icon.w)).toBe(90);
  expect(Math.abs((icon.x + icon.w / 2) - (vid.x + vid.w / 2))).toBeLessThan(2);
  expect(label.y).toBeGreaterThanOrEqual(icon.y + icon.h);          // a separate label beneath the circle
  expect(await page.$eval('.advvp-label', (e) => e.textContent)).toBe('Discover the Advantage');
  expect(await page.$eval('.advvp-label', (e) => getComputedStyle(e).whiteSpace)).toBe('nowrap');
  expect(await page.$eval('.advvp', (e) => getComputedStyle(e).borderRadius)).toBe('15px');
  expect(await page.$eval('.advvp-video', (e) => e.autoplay || e.preload !== 'none')).toBe(false);
  await dismissConsent(page);
  await page.click('.advvp-icon');
  await page.waitForFunction(() => document.querySelector('.advvp-overlay').hidden === true);
  await page.evaluate(() => document.querySelector('.advvp-video').pause());
  await page.waitForFunction(() => document.querySelector('.advvp-overlay').hidden === false);
  expect(errs).toEqual([]);
  await ctx.close();
});

test('mobile: sign-in first, video second, no horizontal scroll, scaled play button', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(stack.baseUrl + '/become-professional-seller.html');
  await page.waitForSelector('.advvp-overlay'); await page.waitForSelector('#need-login', { state: 'visible' });
  const login = await box(page, '#login-link'); const vid = await box(page, '.advvp');
  expect(login.y).toBeLessThan(vid.y);
  expect(login.y + login.h).toBeLessThan(844);                       // the sign-in button is on the first screen
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(Math.round((await box(page, '.advvp-icon')).w)).toBe(64);
  await ctx.close();
});

test('real account creation validates, registers and returns to enrolment; enrolment redirects to the agreement', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  const page = await ctx.newPage(); page.setDefaultTimeout(20000);
  await page.goto(stack.baseUrl + '/become-professional-seller.html');
  await Promise.all([page.waitForURL(/\/login\.html\?next=/), page.click('#login-link')]);
  await page.click('#tab-register');
  await page.fill('#reg-email', NEW); await page.fill('#reg-password', 'short'); await page.fill('#reg-confirm', 'short');
  await page.click('#register-btn');
  expect(await page.textContent('#register-error')).toMatch(/at least 8 characters/);
  await page.fill('#reg-password', seed.TEST_PASSWORD); await page.fill('#reg-confirm', 'different-password-1');
  await page.click('#register-btn');
  expect(await page.textContent('#register-error')).toMatch(/do not match/);
  await page.fill('#reg-confirm', seed.TEST_PASSWORD);
  await page.click('#register-btn');
  expect(await page.textContent('#register-error')).toMatch(/agree to the Terms/);
  await page.check('#reg-terms');
  await Promise.all([page.waitForURL(/\/become-professional-seller\.html/, { timeout: 30000 }), page.click('#register-btn')]);
  await page.waitForSelector('#form-wrap', { state: 'visible' });
  // enrolment form: validation unchanged, then success redirects to the agreement
  await page.click('#submit-btn');
  expect(await page.textContent('#form-err')).toMatch(/select at least one type of business/);
  await page.check('input[name="biz-cat"][value="estate_sale_company"]');
  await page.fill('#company-name', 'Auth Video Estates'); await page.fill('#legal-name', 'Pat Owner'); await page.fill('#phone', '2015550123'); await page.fill('#state', 'NJ');
  await Promise.all([page.waitForURL(/\/sign-agreement\.html/, { timeout: 30000 }), page.click('#submit-btn')]);
  const sp = (await stack.query(`SELECT seller_type, display_name FROM seller_profiles sp JOIN users u ON u.id = sp.user_id WHERE u.email = $1`, [NEW])).rows[0];
  expect(sp).toMatchObject({ seller_type: 'estate_sale_company', display_name: 'Auth Video Estates' });
  // an existing account still signs in and lands on its next page
  const ctx2 = await browser.newContext(); const p2 = await ctx2.newPage(); p2.setDefaultTimeout(20000);
  await seed.browserLogin(p2, stack, NEW, seed.TEST_PASSWORD, '/become-professional-seller.html');
  expect(p2.url()).toMatch(/\/(become-professional-seller|sign-agreement)\.html/);
  await ctx2.close(); await ctx.close();
});

test('the newsletter strip and popup never initialise on authentication pages, and still run on marketing pages', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  for (const p of AUTH) {
    const page = await ctx.newPage();
    await page.goto(stack.baseUrl + p); await page.waitForTimeout(1500);
    const s = await page.evaluate(() => ({ strip: !!document.querySelector('.advla-strip'), booted: !!window.__advLocalAlertsBooted, api: !!window.AdvLocalAlerts }));
    expect([p, s]).toEqual([p, { strip: false, booted: false, api: false }]);
    await page.close();
  }
  const page = await ctx.newPage();
  await page.goto(stack.baseUrl + '/how-it-works.html'); await page.waitForSelector('.advla-strip', { timeout: 15000 });
  expect(await page.evaluate(() => !!window.__advLocalAlertsBooted)).toBe(true);
  await ctx.close();
});
