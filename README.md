# David Runs

A home for Dad's trail running: thirteen years of Strava, turned into the
things Strava doesn't show. How much more ground the same heartbeat buys now
than in 2016, grade-adjusted pace that makes a Grandeur climb comparable with
a road loop, fitness and fatigue from effort miles, every year raced against
the others, and every run drawn as a shape.

Live at **https://david-runs.imcb.dev**.

## How it works

```
Strava ──webhook / cron──▶ Worker ──▶ D1 (runs, encrypted tokens)
   ▲                         │
   │ OAuth (his own app)     │ repository_dispatch
/setup ◀── Dad               ▼
                       GitHub Actions: fetch /api/export → astro build → deploy
```

- **Static first.** Every page is HTML and SVG computed at build time, so a
  visit costs no Worker invocation, no database read and no chart library.
- **His app, his data.** Strava's API only lets an app read the account that
  registered it, so `/setup` walks him through registering one. Ian never
  needs his password.
- **Two ways in.** The API backfills history slowly (Strava allows about a
  thousand reads a day). The account-export zip is the shortcut: his browser
  reads it and sends only numbers and shapes.
- **No maps.** Routes are reduced to unscaled, unpositioned silhouettes. You
  can tell a loop from an out-and-back; you can't find the house.
- **Free.** Cloudflare Workers Free and D1 Free (no card on file), GitHub
  Actions on a private repo (a build is about two minutes).

## Things that were not obvious

- Strava's `start_date_local` ends in `Z` but is wall-clock local time.
- Strava rotates the refresh token on refresh and the old one dies at once,
  so the new one is saved before anything else happens.
- The OAuth callback arrives cross-site, so it can't rely on the
  `SameSite=Strict` admin cookie; the one-time `state` protects it instead.
- `DOMParser` doesn't exist in a Web Worker, so GPX and TCX are scanned with
  patterns.
- A 1000-unit SVG scaled to a phone shrinks its text to 4 px. Charts stretch
  their marks and keep labels as HTML (`ChartFrame.astro`).
- Safari can't parse the dates in Strava's `activities.csv`.

## Local development

```sh
pnpm install
pnpm dev            # site with sample data at localhost:4321
pnpm verify         # format, typecheck, tests, build
```

To run the Worker too: create `.dev.vars` with `ENC_KEY` (`openssl rand
-base64 32`), `SETUP_CODE`, `EXPORT_TOKEN` and `SITE_URL=http://localhost:8787`,
then `pnpm exec wrangler d1 migrations apply david-runs --local`, `pnpm build`
and `pnpm exec wrangler dev`.

Not affiliated with Strava. Powered by Strava.
