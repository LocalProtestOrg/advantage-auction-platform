# Authentication Page Design Standard (permanent, owner decision 2026-12-15)

Dedicated authentication pages give a clean, focused, distraction-free experience.

**Rules**
1. No newsletter signup and no marketing popup on login, registration, account creation, password recovery, password
   reset or account verification pages.
2. Supporting content (e.g. an introductory video) is allowed when the form remains the primary focus and comes first on
   mobile (single column, form first in the DOM).
3. Apply to every future authentication page.

**Where the newsletter strip and popup come from.** Both are one Railway-hosted script,
`public/widgets/shared/local-alerts.js` ("Never Miss a Sale Near You Again!"). Railway pages include it by `<script>` tag;
Brilliant Directors loads the same file from its global footer
(`<script src="https://bid.advantage.bid/widgets/shared/local-alerts.js" data-placement="bd_footer" defer>`).
No separate Brilliant Directors newsletter element was found on its login or join pages (only theme CSS).

**How it is enforced**
- Railway authentication pages do not include the script (`tests/auth-pages-design-standard.test.js`).
- `SUPPRESSED_PATHS` in the script covers Railway and Brilliant Directors authentication routes (`/login`, `/join`,
  `/register`, `/signup`, `/forgot`, `/password…`, `/reset…`, `/verify…`, `/become-…`); `boot()` returns before mounting the
  strip, adding listeners or starting the engagement timer when the path is suppressed. Because BD loads the same file, BD
  authentication routes are covered with no BD change; ordinary marketing, marketplace and event pages are unaffected.

**Shared video player.** `public/widgets/shared/video-player.{css,js}`: a `data-adv-video` container builds a native
`<video controls playsinline preload="none">` with a centred play button and a separate label. No autoplay, no third-party
code. Videos are hosted on Cloudflare R2 (never in the repository); the r2.dev address is the test host (production URL:
roadmap `docs/projects/professional-storefront-roadmap.md` §15).
