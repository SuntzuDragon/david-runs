import {
  RateLimited,
  athleteGear,
  fromDetail,
  fromSummary,
  getActivity,
  getAthlete,
  getProfile,
  hasBudget,
  lastBudget,
  listActivities,
  refresh,
} from './strava';
import {
  getApp,
  getKv,
  getTokens,
  markDetailed,
  putGear,
  putKv,
  putTokens,
  undetailed,
  upsertActivities,
  type AthleteInfo,
} from './store';
import type { Env } from './types';

/**
 * One bounded pass of syncing. Called by the cron, by "Sync now" on the setup
 * page and after webhook events. Each call does at most `maxReads` Strava
 * reads, which keeps it inside the free plan's 50 subrequests per invocation
 * and Strava's 100-reads-per-15-minutes. The history backfill simply spreads
 * itself across as many calls as it needs.
 */
export async function syncStep(env: Env, maxReads = 24) {
  const report = {
    listed: 0,
    detailed: 0,
    changed: 0,
    // Changes from the activity lists (new or edited runs) as opposed to
    // detail backfill on old ones. Only these deserve an immediate rebuild.
    changedListed: 0,
    backfillDone: false,
    stoppedFor: '',
  };
  const token = await accessToken(env);
  if (!token) {
    report.stoppedFor = 'not connected';
    return report;
  }
  let reads = 0;
  try {
    // 1. History: page through every activity summary, oldest pages last.
    const bf = (await getKv<{ page: number; done: boolean }>(env, 'backfill')) ?? {
      page: 1,
      done: false,
    };
    while (!bf.done && reads < maxReads && hasBudget(lastBudget)) {
      const page = await listActivities(token, { page: bf.page });
      reads++;
      report.listed += page.length;
      const n = await upsertActivities(env, page.map(fromSummary), 'api');
      report.changed += n;
      report.changedListed += n;
      if (page.length < 200) bf.done = true;
      else bf.page++;
      await putKv(env, 'backfill', bf);
    }
    report.backfillDone = bf.done;

    // 2. Anything new since the newest run we have (a day of slack for timezones).
    if (bf.done && reads < maxReads && hasBudget(lastBudget)) {
      const newest = await env.DB.prepare('SELECT MAX(start) AS s FROM activities').first<{
        s: string | null;
      }>();
      const after = newest?.s ? Math.floor(Date.parse(`${newest.s}Z`) / 1000) - 86400 : 0;
      const page = await listActivities(token, { after });
      reads++;
      report.listed += page.length;
      const n = await upsertActivities(env, page.map(fromSummary), 'api');
      report.changed += n;
      report.changedListed += n;
    }

    // 3. Detail and elevation for runs that don't have them yet: two reads each.
    for (const id of await undetailed(env, Math.floor((maxReads - reads) / 2))) {
      if (!hasBudget(lastBudget, 2)) break;
      report.changed += await detailOne(env, token, id);
      reads += 2;
      report.detailed++;
    }

    // 4. Shoes, at most once a day.
    const gearAt = (await getKv<number>(env, 'gear_at')) ?? 0;
    if (Date.now() - gearAt > 864e5 && hasBudget(lastBudget)) {
      const a = await getAthlete(token);
      await putGear(env, athleteGear(a));
      await putKv(env, 'gear_at', Date.now());
    }
  } catch (e) {
    if (e instanceof RateLimited) report.stoppedFor = 'rate limit';
    else throw e;
  }
  if (!hasBudget(lastBudget)) report.stoppedFor ||= 'saving rate limit for later';
  await putKv(env, 'last_sync', { at: Date.now(), ...report, budget: lastBudget });
  return report;
}

export async function detailOne(env: Env, token: string, id: string) {
  const [detail, profile] = await Promise.all([
    getActivity(token, id),
    getProfile(token, id).catch(() => undefined),
  ]);
  const n = await upsertActivities(env, [fromDetail(detail, profile)], 'api', { detailed: true });
  await markDetailed(env, id);
  return n;
}

/** A usable access token, refreshing (and persisting the rotated refresh token) first. */
export async function accessToken(env: Env): Promise<string | null> {
  const [app, tokens] = await Promise.all([getApp(env), getTokens(env)]);
  if (!app || !tokens) return null;
  const fresh = await refresh(app.clientId, app.secret, tokens);
  if (fresh !== tokens) await putTokens(env, fresh);
  return fresh.access;
}

/**
 * Ask Workers Builds to rebuild the site with the new data, via the Worker's
 * deploy hook. Debounced: a burst of webhook events (an upload, then three
 * edits to the title) becomes one build, and the cron fires the deferred one.
 */
export async function requestRebuild(env: Env, why: string, minGapMs = 5 * 60_000) {
  if (!env.DEPLOY_HOOK_URL) return false;
  const urgent = minGapMs <= 5 * 60_000;
  const last = (await getKv<number>(env, 'last_dispatch')) ?? 0;
  if (Date.now() - last < minGapMs) {
    // Remember what kind of rebuild is owed, never downgrading an urgent one
    // to a batched one, so the cron fires it on the right schedule.
    const owed = await getKv<string | boolean>(env, 'rebuild_pending');
    await putKv(env, 'rebuild_pending', urgent || owed === 'urgent' ? 'urgent' : 'batch');
    return false;
  }
  const res = await fetch(env.DEPLOY_HOOK_URL, { method: 'POST' });
  if (res.ok) {
    await putKv(env, 'last_dispatch', Date.now());
    await putKv(env, 'rebuild_pending', false);
  } else {
    console.error(`deploy hook (${why}): ${res.status} ${await res.text()}`);
  }
  return res.ok;
}

export type { AthleteInfo };
