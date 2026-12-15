'use strict';
/* Permanent authentication-page design standard (owner 2026-12-15): dedicated authentication pages carry no newsletter
   strip and no "Never Miss a Sale" popup; supporting content (an intro video) may appear but the form comes first. */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const PUB = path.join(ROOT, 'public');
const WIDGET = fs.readFileSync(path.join(PUB, 'widgets/shared/local-alerts.js'), 'utf8');

const AUTH_PAGES = ['login', 'become-seller', 'become-professional-seller', 'forgot-password', 'reset-password',
  'verify-email', 'verify-phone', 'verify-documents', 'sign-agreement', 'seller-staff-invite'];

function suppression() {
  const m = WIDGET.match(/var SUPPRESSED_PATHS = new RegExp\(\[([\s\S]*?)\]\.join\('\|'\), 'i'\);/);
  expect(m).toBeTruthy();
  // eslint-disable-next-line no-eval
  return new RegExp(eval('[' + m[1] + ']').join('|'), 'i');
}

describe('authentication pages: no newsletter strip or popup', () => {
  test.each(AUTH_PAGES)('%s.html does not load the local-alerts script', (name) => {
    const html = fs.readFileSync(path.join(PUB, name + '.html'), 'utf8');
    expect(html).not.toMatch(/local-alerts\.js/);
    expect(html).not.toMatch(/data-adv-local-alerts/);
  });

  test.each(AUTH_PAGES)('/%s.html is on the widget suppression list (covers a BD embed too)', (name) => {
    expect(suppression().test('/' + name + '.html')).toBe(true);
  });

  test.each(['/login', '/join', '/register', '/signup', '/forgot', '/password-reset', '/become-professional-seller'])(
    'BD-style route %s is suppressed', (p) => { expect(suppression().test(p)).toBe(true); });

  test('ordinary marketing, marketplace and event pages are NOT suppressed', () => {
    const re = suppression();
    ['/', '/events.html', '/event.html', '/how-it-works.html', '/start-selling', '/all-events', '/estate-sales',
      '/professional-sellers.html', '/storefront.html'].forEach((p) => expect(re.test(p)).toBe(false));
  });

  test('a suppressed page initialises nothing: boot returns before the strip, listeners and timer', () => {
    const boot = WIDGET.slice(WIDGET.indexOf('function boot()'));
    expect(boot.indexOf('isSuppressedPath()')).toBeGreaterThan(-1);
    expect(boot.indexOf('isSuppressedPath()')).toBeLessThan(boot.indexOf('mountStrip()'));
    expect(boot.indexOf('isSuppressedPath()')).toBeLessThan(boot.indexOf('armTriggers()'));
  });

  test('pages that still carry the widget are not authentication pages', () => {
    const re = suppression();
    fs.readdirSync(PUB).filter((f) => f.endsWith('.html')).forEach((f) => {
      const html = fs.readFileSync(path.join(PUB, f), 'utf8');
      if (/local-alerts\.js/.test(html)) expect([f, re.test('/' + f)]).toEqual([f, false]);
    });
  });
});

describe('professional seller registration page: video beside the sign-in, never above it', () => {
  const html = fs.readFileSync(path.join(PUB, 'become-professional-seller.html'), 'utf8');
  test('sign-in/enrolment column precedes the video in the document (mobile order)', () => {
    expect(html.indexOf('ob-split-main')).toBeGreaterThan(-1);
    expect(html.indexOf('id="need-login"')).toBeLessThan(html.indexOf('data-adv-video'));
    expect(html.indexOf('id="form-wrap"')).toBeLessThan(html.indexOf('data-adv-video'));
  });
  test('uses the hosted Video #8 and poster, via the shared player, with no local video file', () => {
    expect(html).toContain('/marketing/website/grow-your-business/v1/video.mp4');
    expect(html).toContain('/marketing/website/grow-your-business/v1/poster.jpg');
    expect(html).toContain('data-label="Discover the Advantage"');
    expect(html).toContain('/widgets/shared/video-player.js');
    expect(html).not.toMatch(/<video/i);
  });
  test('the shared player never autoplays, never preloads, and builds markup with DOM calls', () => {
    const js = fs.readFileSync(path.join(PUB, 'widgets/shared/video-player.js'), 'utf8');
    expect(js.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')).not.toMatch(/autoplay/i);
    expect(js).toMatch(/preload: 'none'/);
    expect(js).not.toMatch(/innerHTML|document\.write|<\//);
  });
  test('no public video files were added to the repository', () => {
    const vids = [];
    (function walk(d) { fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
      const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(mp4|mov|webm)$/i.test(e.name)) vids.push(p); }); })(PUB);
    expect(vids).toEqual([]);
  });
});
