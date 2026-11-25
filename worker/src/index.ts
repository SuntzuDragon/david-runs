import type { Activity } from '../../src/lib/model';
import { randomToken, safeEqual, sha256Hex, signSession, verifySession } from './crypto';
import { SCOPES, StravaError, athleteGear, ensureSubscription, exchangeCode } from './strava';
import {
  counts,
  delKv,
  deleteActivity,
  exportDataset,
  getApp,
  getKv,
  getTokens,
  putGear,
  putKv,
  putSecret,
  putTokens,
  upsertActivities,
  type AthleteInfo,
} from './store';
import { accessToken, detailOne, requestRebuild, syncStep } from './sync';
import { alertIfFailed, getBuild, liveDataAt, setStage, type Stage } from './build';
import type { Env } from './types';

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    ...init,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...(init.headers ?? {}),
    },
  });
const fail = (status: number, error: string) => json({ error }, { status });

const COOKIE = 'dr_admin';
const SESSION_MS = 30 * 864e5;

function cookie(req: Request, name: string): string | null {
  const m = req.headers.get('cookie')?.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]!) : null;
}

const isAdmin = (env: Env, req: Request) => verifySession(env.ENC_KEY, cookie(req, COOKIE));

/**
 * Same-origin check for state-changing requests, on top of SameSite=Strict.
 * Compared with the request's own origin rather than SITE_URL because
 * `wrangler dev` rewrites both to the production host, keeping them in step.
 */
const sameOrigin = (req: Request) => req.headers.get('origin') === new URL(req.url).origin;

export default {
  async fetch(req, env, ctx): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    if (!path.startsWith('/api/')) return env.ASSETS.fetch(req);

    try {
      if (path === '/api/strava/webhook') return webhook(req, env, ctx, url);
      if (path === '/api/export') return exportRoute(req, env);
      if (path === '/api/build-report' && req.method === 'POST') return buildReport(req, env, ctx);
      if (path === '/api/setup/unlock' && req.method === 'POST') return unlock(req, env);
      // Strava redirects here cross-site, so the SameSite=Strict cookie is not
      // sent. The one-time OAuth state, minted behind the cookie, protects it.
      if (path === '/api/strava/callback') return callback(env, url, ctx);

      // Everything below is the setup page, behind the admin cookie.
      if (!(await isAdmin(env, req))) return fail(401, 'locked');
      if (req.method === 'POST' && !sameOrigin(req)) return fail(403, 'bad origin');

      if (path === '/api/setup/status') return status(env);
      if (path === '/api/setup/app' && req.method === 'POST') return saveApp(req, env);
      if (path === '/api/strava/connect') return connect(env);
      if (path === '/api/sync' && req.method === 'POST') {
        const report = await syncStep(env);
        if (report.changedListed) ctx.waitUntil(requestRebuild(env, 'manual sync', 0, false));
        else if (report.changed) ctx.waitUntil(requestRebuild(env, 'manual detail', 2 * 3600_000));
        return json(report);
      }
      if (path === '/api/upload' && req.method === 'POST') return upload(req, env, ctx);
      if (path === '/api/rebuild' && req.method === 'POST') {
        await delKv(env, 'last_dispatch');
        return json({ ok: await requestRebuild(env, 'manual', 0, false) });
      }
      return fail(404, 'not found');
    } catch (e) {
      console.error(e);
      const msg = e instanceof StravaError ? e.message : 'server error';
      return fail(e instanceof StravaError ? 502 : 500, msg);
    }
  },

  /** Every 15 minutes: one bounded sync pass, plus any rebuild a debounce deferred. */
  async scheduled(_event, env, ctx) {
    await alertIfFailed(env);
    const report = await syncStep(env);
    const pending = await getKv<string | boolean>(env, 'rebuild_pending');
    // New or edited runs rebuild within minutes. Detail backfill on old runs
    // (two days of it for a long history) batches into one rebuild every two
    // hours instead of one per 15-minute pass.
    if (report.changedListed || pending === 'urgent')
      ctx.waitUntil(requestRebuild(env, 'new runs'));
    else if (report.changed || pending)
      ctx.waitUntil(requestRebuild(env, 'detail backfill', 2 * 3600_000));
    else ctx.waitUntil(catchUp(env));
  },
} satisfies ExportedHandler<Env>;

/* ---------- unlock ---------- */

async function unlock(req: Request, env: Env) {
  const { code } = (await req.json().catch(() => ({}))) as { code?: string };
  // Hash both sides so the compare is constant-time regardless of length.
  const ok =
    typeof code === 'string' &&
    safeEqual(await sha256Hex(code.trim()), await sha256Hex(env.SETUP_CODE));
  if (!ok) {
    // A slow failure makes guessing the code by brute force impractical.
    await new Promise((r) => setTimeout(r, 1200));
    return fail(401, 'That code doesn’t match.');
  }
  const token = await signSession(env.ENC_KEY, SESSION_MS);
  return json(
    { ok: true },
    {
      headers: {
        'set-cookie': `${COOKIE}=${token}; Path=/api; Max-Age=${SESSION_MS / 1000}; HttpOnly; Secure; SameSite=Strict`,
      },
    },
  );
}

/* ---------- setup ---------- */

async function status(env: Env) {
  const [app, tokens, athlete, webhookId, lastSync, backfill, c, lastDispatch, rebuildPending] =
    await Promise.all([
      getApp(env),
      getTokens(env),
      getKv<AthleteInfo>(env, 'athlete'),
      getKv<number>(env, 'webhook_id'),
      getKv<Record<string, unknown>>(env, 'last_sync'),
      getKv<{ done: boolean }>(env, 'backfill'),
      counts(env),
      getKv<number>(env, 'last_dispatch'),
      getKv<string | boolean>(env, 'rebuild_pending'),
    ]);
  return json({
    app: app ? { clientId: app.clientId } : null,
    connected: !!tokens,
    athlete,
    webhook: !!webhookId,
    backfillDone: !!backfill?.done,
    lastSync,
    counts: c,
    callbackDomain: new URL(env.SITE_URL).hostname,
    rebuilds: !!env.DEPLOY_HOOK_URL,
    build: await getBuild(env),
    lastDispatch,
    rebuildPending: !!rebuildPending,
  });
}

async function saveApp(req: Request, env: Env) {
  const body = (await req.json().catch(() => ({}))) as { clientId?: string; secret?: string };
  const clientId = body.clientId?.trim() ?? '';
  const secret = body.secret?.trim() ?? '';
  if (!/^\d{3,10}$/.test(clientId))
    return fail(400, 'The Client ID is a short number, like 123456.');
  if (!/^[0-9a-f]{40}$/i.test(secret))
    return fail(
      400,
      'The Client Secret is 40 letters and numbers. Use “show” on Strava’s page to copy it.',
    );
  await putSecret(env, 'app', { clientId, secret });
  return json({ ok: true });
}

async function connect(env: Env) {
  const app = await getApp(env);
  if (!app) return fail(400, 'Save the app details first.');
  const state = randomToken();
  await putKv(env, 'oauth_state', { state, at: Date.now() });
  const q = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: `${env.SITE_URL}/api/strava/callback`,
    response_type: 'code',
    approval_prompt: 'auto',
    scope: SCOPES,
    state,
  });
  return Response.redirect(`https://www.strava.com/oauth/authorize?${q}`, 302);
}

async function callback(env: Env, url: URL, ctx: ExecutionContext) {
  const back = (q: string) => Response.redirect(`${env.SITE_URL}/setup?${q}`, 302);
  const saved = await getKv<{ state: string; at: number }>(env, 'oauth_state');
  const state = url.searchParams.get('state') ?? '';
  if (!saved || !safeEqual(saved.state, state) || Date.now() - saved.at > 15 * 60_000)
    return back('error=state');
  await delKv(env, 'oauth_state');
  if (url.searchParams.get('error')) return back('error=denied');
  // He can untick scopes on Strava's consent screen; without read_all the
  // private runs and the full history are missing.
  const scope = url.searchParams.get('scope') ?? '';
  if (!scope.includes('activity:read_all')) return back('error=scope');
  const app = await getApp(env);
  if (!app) return back('error=app');
  let exchanged;
  try {
    exchanged = await exchangeCode(app.clientId, app.secret, url.searchParams.get('code') ?? '');
  } catch (e) {
    console.error(e);
    return back('error=exchange');
  }
  const { tokens, athlete } = exchanged;
  await putTokens(env, tokens);
  await putKv(env, 'athlete', {
    id: athlete.id,
    name: [athlete.firstname, athlete.lastname].filter(Boolean).join(' '),
    city: [athlete.city, athlete.state].filter(Boolean).join(', ') || undefined,
  } satisfies AthleteInfo);
  await putGear(env, athleteGear(athlete));
  let verify = await getKv<string>(env, 'webhook_verify');
  if (!verify) {
    verify = randomToken();
    await putKv(env, 'webhook_verify', verify);
  }
  try {
    const id = await ensureSubscription(
      app.clientId,
      app.secret,
      `${env.SITE_URL}/api/strava/webhook`,
      verify,
    );
    await putKv(env, 'webhook_id', id);
  } catch (e) {
    // Not fatal: the 15-minute cron still picks up new runs, just later.
    console.error('webhook subscribe failed', e);
  }
  // First look at Strava right away rather than at the next 15-minute cron,
  // so the status box isn't stuck on "not yet" after connecting.
  ctx.waitUntil(
    syncStep(env).then(async (r) => {
      if (r.changedListed) await requestRebuild(env, 'first sync');
    }),
  );
  return back('connected=1');
}

/* ---------- webhook ---------- */

interface WebhookEvent {
  object_type: 'activity' | 'athlete';
  object_id: number;
  aspect_type: 'create' | 'update' | 'delete';
  owner_id: number;
  updates?: Record<string, string>;
}

async function webhook(req: Request, env: Env, ctx: ExecutionContext, url: URL) {
  if (req.method === 'GET') {
    // Strava's subscription handshake: echo the challenge if the token is ours.
    const verify = await getKv<string>(env, 'webhook_verify');
    const given = url.searchParams.get('hub.verify_token') ?? '';
    if (!verify || !safeEqual(verify, given)) return fail(403, 'bad verify token');
    return json({ 'hub.challenge': url.searchParams.get('hub.challenge') });
  }
  const ev = (await req.json().catch(() => null)) as WebhookEvent | null;
  const athlete = await getKv<AthleteInfo>(env, 'athlete');
  // Strava wants a 200 within 2 seconds: acknowledge now, work afterwards.
  if (ev && athlete && ev.owner_id === athlete.id) ctx.waitUntil(handleEvent(env, ev));
  return json({ ok: true });
}

async function handleEvent(env: Env, ev: WebhookEvent) {
  if (ev.object_type === 'athlete') {
    if (ev.updates?.authorized === 'false') {
      // He revoked access on Strava: forget the tokens, keep the history.
      await delKv(env, 'tokens');
      await delKv(env, 'webhook_id');
    }
    return;
  }
  const id = String(ev.object_id);
  if (ev.aspect_type === 'delete') {
    await deleteActivity(env, id);
  } else {
    const token = await accessToken(env);
    if (!token) return;
    await detailOne(env, token, id);
  }
  await requestRebuild(env, `activity ${ev.aspect_type}`, 0, false);
}

/* ---------- export upload ---------- */

async function upload(req: Request, env: Env, ctx: ExecutionContext) {
  const body = (await req.json().catch(() => null)) as {
    activities?: Activity[];
    last?: boolean;
  } | null;
  const acts = body?.activities;
  if (!Array.isArray(acts) || acts.length > 200)
    return fail(400, 'Send up to 200 activities at a time.');
  for (const a of acts) {
    if (typeof a?.id !== 'string' || typeof a.start !== 'string' || !(a.distance >= 0))
      return fail(400, 'Malformed activity.');
    // Belt and braces: whatever the browser sent, nothing locational is kept.
    for (const k of Object.keys(a))
      if (/lat|lng|lon|poly|map/i.test(k)) delete (a as unknown as Record<string, unknown>)[k];
  }
  const changed = await upsertActivities(env, acts, 'export');
  // Awaited, not waitUntil: the page asks for status straight after this
  // returns and must already see the rebuild, or it says the wrong thing.
  if (body?.last) await requestRebuild(env, 'export upload', 0, false);
  return json({ changed });
}

/* ---------- build progress ---------- */

/**
 * The build and deploy commands report their stage here (see
 * scripts/report-build.mjs). Same bearer token as /api/export.
 */
async function buildReport(req: Request, env: Env, ctx: ExecutionContext) {
  if (!(await bearerOk(req, env))) return fail(401, 'unauthorized');
  const body = (await req.json().catch(() => null)) as { stage?: Stage; step?: string } | null;
  const stage = body?.stage;
  if (!stage || !['building', 'deploying', 'done', 'failed'].includes(stage))
    return fail(400, 'bad stage');
  const prev = await getBuild(env);
  await setStage(env, stage, { why: prev?.why, step: body?.step?.slice(0, 80) });
  if (stage === 'failed') ctx.waitUntil(alertIfFailed(env));
  return json({ ok: true });
}

/**
 * Safety net: if the database has changes the live site doesn't, and no build
 * is running or owed, start one. Retries a failed build at most every two
 * hours rather than every pass.
 */
async function catchUp(env: Env) {
  const b = await getBuild(env);
  if (b && (b.stage === 'queued' || b.stage === 'building' || b.stage === 'deploying')) return;
  const [c, live] = await Promise.all([counts(env), liveDataAt(env)]);
  // After a failed build, wait two hours between tries on every path, so a
  // broken build can't retry (and re-alert) every hour all day.
  const gap = b?.stage === 'failed' ? 2 * 3600_000 : 3600_000;
  if (c.lastChange && c.lastChange > live) await requestRebuild(env, 'catch up', 2 * 3600_000);
  // "This week", streaks and "so far this year" are as of the build's day. On
  // days with no new runs nothing else rebuilds, so the home page would keep
  // last week's numbers under "This week". Rebuild once each new Utah day.
  else if (live && utahDay(live) !== utahDay(Date.now())) await requestRebuild(env, 'new day', gap);
}

const utahDay = (ms: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver' }).format(new Date(ms));

/* ---------- export for the build ---------- */

async function bearerOk(req: Request, env: Env) {
  const auth = req.headers.get('authorization') ?? '';
  return safeEqual(await sha256Hex(auth), await sha256Hex(`Bearer ${env.EXPORT_TOKEN}`));
}

async function exportRoute(req: Request, env: Env) {
  if (!(await bearerOk(req, env))) return fail(401, 'unauthorized');
  return new Response(await exportDataset(env), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}
