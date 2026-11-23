# david-runs: working rules

A birthday present: a stats site for a trail runner's Strava history, at
`david-runs.imcb.dev`. Astro 7 static site plus one Cloudflare Worker
(`worker/`) for the Strava connection, deployed together as a single Worker
with static assets. `README.md` explains _why_ it is built this way; this
file states the _rules_.

## Conventions

- **pnpm, not npm.** Pinned by `packageManager`. CI runs `pnpm/action-setup`
  _before_ `setup-node` because `cache: pnpm` needs pnpm on PATH.
- Commit subjects: one short sentence, no body, **no attribution lines of any
  kind** (no Co-Authored-By, no generated-with, no session links).
- Comments explain **why**, and name the browser or platform behaviour that
  forced the code. Don't "simplify" those away.
- Third-party actions are pinned by commit SHA with a `# vX` comment.
- Units are SI in data (`src/lib/model.ts`), converted to miles and feet only
  in `src/lib/format.ts`.

## Hard requirements

- **Safari first.** He uses an iPhone 17 Pro with Safari, and a MacBook with
  Safari or Chrome. Check WebKit before Chromium (Playwright's WebKit runs on
  the Windows side of this machine). Keep the iPhone safe-area padding:
  `viewport-fit=cover` means content runs under the Dynamic Island in
  landscape unless `.wrap` and the footer pad for it.

- **No coordinates are ever stored or shipped.** Routes become anonymous
  shapes (`src/lib/geo.ts`) before they leave the browser or the Worker. Many
  runs start at his house. The upload route strips any key that looks
  locational as a second line of defence; keep it.
- **It must cost $0 and need no card.** Workers Free, D1 Free, static assets.
  No R2 (it asks for a card even on the free tier), no paid Workers features.
  The Worker gets 10 ms CPU per request: never JSON.parse/stringify the whole
  dataset in it (see `exportDataset`).
- **Respect Strava's rate limits.** All reads go through `worker/src/strava.ts`,
  which tracks the budget from response headers; sync passes stop early.
- **Follow Strava's brand rules.** "Powered by Strava" logo in the footer,
  "View on Strava" links in Strava orange, official Connect button, never
  "Strava" in the site's own name, Strava orange (`--strava`) used for nothing
  else.
- **Decoration never gates content.** Everything animated is visible if the
  animation never runs; `prefers-reduced-motion` turns motion off.
- **Pages stay light.** CI fails the build if the home page exceeds 60 KB
  gzipped. Charts are SVG built at build time with rounded coordinates.

## Data flow

1. Dad opens `/setup` with the code, registers a Strava API app on his own
   account, pastes its id and secret, and connects. Secrets are stored
   AES-GCM encrypted in D1.
2. The Worker backfills history in bounded passes (cron every 15 min), gets
   new runs from Strava's webhook, and accepts the bulk-export zip parsed in
   his browser (`src/lib/export-worker.ts`).
3. When data changes the Worker POSTs to its Workers Builds deploy hook;
   Cloudflare checks out `main`, runs `pnpm test && pnpm data && pnpm build`
   (pulling `/api/export`) and deploys. The Worker's cron retries a rebuild a
   debounce deferred.
4. Without an export (PRs, local dev) the build uses the seeded sample in
   `src/lib/sample.ts`, and the site says so. A real export with no runs yet
   (before he connects) builds only a welcome page that leads to `/setup`;
   the other pages redirect home. Never show sample numbers on the live site.

## Design

- **No colours outside the tokens** in `src/styles/global.css`. Woodblock &
  Wasatch: washi paper, sumi and indigo ink, persimmon, vermilion seal, moss.
- Charts use `ChartFrame.astro`: stretchable SVG marks with
  non-scaling strokes, HTML labels. Read its comment before adding a chart.

## Voice

Copy is Ian's voice, tuned for a page Dad may share: plain, warm, short.
It speaks to Dad directly ("The climbs you keep coming back to", "What carried
you"), never about him in the third person.
Sentence case, short sentences, American spelling, prose keeps its periods.

- Never: em or en dashes, semicolons, brochure adjectives (breathtaking,
  vibrant, nestled), formal connectives (however, moreover, additionally),
  consultant verbs (utilize, ensure, leverage).
- No texting shorthand (probs, idk, tmrw) on public pages.
- Don't explain what a runner already knows. "Climbing miles are slow" was
  cut for that reason.
- Keep "Made for Dad by Ian" and "Get to the mountains!" (his own bio) as is.

## Checking your work

Run `pnpm verify` (format, typecheck, tests, build) and read the whole tail of
the output. For UI changes, look at the page at 390 px wide and at desktop
width, with and without reduced motion.

## Deploying

Cloudflare Workers Builds deploys `main` on every push and whenever the
Worker calls its deploy hook (new data). The trigger runs, with
`SKIP_DEPENDENCY_INSTALL=1` so the install is ours and reports as "Building":

- build: `node scripts/report-build.mjs building && pnpm install --frozen-lockfile --prefer-offline && pnpm test && pnpm data && pnpm build`
- deploy: `node scripts/report-build.mjs deploying && wrangler d1 migrations apply david-runs --remote && wrangler deploy && node scripts/report-build.mjs done`

Each command reports `failed` (and exits 1) on error; the Worker emails Ian.
`EXPORT_TOKEN` is a secret build variable. GitHub Actions only runs CI.

Keep per-build values (dates, times) off the pages: a value that changes on
every build changes every HTML file, and wrangler then re-uploads all ~1,100.
The setup page reads build time from `/build.json` instead.
