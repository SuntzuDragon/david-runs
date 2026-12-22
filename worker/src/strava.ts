import type { Activity, Effort, Gear, SegmentEffort, Split, Sport } from '../../src/lib/model';
import { resampleProfile } from '../../src/lib/geo';

/**
 * The few Strava endpoints this site needs, and the mapping from Strava's
 * shapes to ours. Strava plans to move its API to v3.api.strava.com in early
 * 2027 (not api-v3.strava.com, as first announced). Keep the current URL until
 * they confirm the date: the new one doesn't work yet. They have also announced
 * header-only tokens for 2027.
 */
const API = 'https://www.strava.com/api/v3';
const OAUTH = 'https://www.strava.com/oauth';

export const SCOPES = 'read,activity:read_all,profile:read_all';

export class RateLimited extends Error {}
export class StravaError extends Error {
  constructor(
    public status: number,
    msg: string,
  ) {
    super(msg);
  }
}

export interface Tokens {
  access: string;
  refresh: string;
  /** Unix seconds. */
  expiresAt: number;
}

export interface Budget {
  /** Reads used / allowed in the current 15-minute window and day. */
  used15: number;
  limit15: number;
  usedDay: number;
  limitDay: number;
}

/** Stop well short of the limits so a webhook can still get through. */
export const hasBudget = (b: Budget | null, need = 1) =>
  !b || (b.used15 + need <= b.limit15 - 5 && b.usedDay + need <= b.limitDay - 40);

export let lastBudget: Budget | null = null;

function readBudget(res: Response) {
  const u = res.headers.get('x-readratelimit-usage') ?? res.headers.get('x-ratelimit-usage');
  const l = res.headers.get('x-readratelimit-limit') ?? res.headers.get('x-ratelimit-limit');
  if (!u || !l) return;
  const [u15, uDay] = u.split(',').map(Number);
  const [l15, lDay] = l.split(',').map(Number);
  if ([u15, uDay, l15, lDay].every((n) => Number.isFinite(n)))
    lastBudget = { used15: u15!, usedDay: uDay!, limit15: l15!, limitDay: lDay! };
}

async function get<T>(token: string, path: string): Promise<T> {
  const res = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${token}` } });
  readBudget(res);
  if (res.status === 429) throw new RateLimited('Strava rate limit');
  if (!res.ok) throw new StravaError(res.status, `${path}: ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}

export async function exchangeCode(clientId: string, secret: string, code: string) {
  const res = await fetch(`${OAUTH}/token`, {
    method: 'POST',
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: secret,
      code,
      grant_type: 'authorization_code',
    }),
  });
  if (!res.ok) throw new StravaError(res.status, `token exchange: ${await res.text()}`);
  const j = (await res.json()) as TokenResponse & { athlete: StravaAthlete };
  return { tokens: toTokens(j), athlete: j.athlete };
}

/**
 * Strava may rotate the refresh token on every refresh and the old one stops
 * working at once, so the caller must persist what this returns before doing
 * anything else.
 */
export async function refresh(clientId: string, secret: string, t: Tokens): Promise<Tokens> {
  if (t.expiresAt - Date.now() / 1000 > 3600) return t;
  const res = await fetch(`${OAUTH}/token`, {
    method: 'POST',
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: secret,
      refresh_token: t.refresh,
      grant_type: 'refresh_token',
    }),
  });
  if (!res.ok) throw new StravaError(res.status, `token refresh: ${await res.text()}`);
  return toTokens((await res.json()) as TokenResponse);
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_at: number;
}
const toTokens = (j: TokenResponse): Tokens => ({
  access: j.access_token,
  refresh: j.refresh_token,
  expiresAt: j.expires_at,
});

export interface StravaAthlete {
  id: number;
  firstname?: string;
  lastname?: string;
  city?: string;
  state?: string;
  shoes?: { id: string; name: string; distance: number; retired?: boolean }[];
}

export const getAthlete = (token: string) => get<StravaAthlete>(token, '/athlete');

export const athleteGear = (a: StravaAthlete): Gear[] =>
  (a.shoes ?? []).map((s) => ({
    id: s.id,
    name: s.name,
    distance: s.distance,
    retired: !!s.retired,
  }));

interface SummaryActivity {
  id: number;
  name: string;
  sport_type?: string;
  type?: string;
  start_date_local: string;
  distance: number;
  moving_time: number;
  elapsed_time: number;
  total_elevation_gain: number;
  average_heartrate?: number;
  max_heartrate?: number;
  workout_type?: number | null;
  gear_id?: string | null;
  kudos_count?: number;
  map?: { summary_polyline?: string | null; polyline?: string | null };
}

interface DetailedActivity extends SummaryActivity {
  splits_standard?: {
    distance: number;
    moving_time: number;
    elevation_difference: number;
    average_speed?: number;
    average_grade_adjusted_speed?: number;
    average_heartrate?: number;
  }[];
  best_efforts?: { name: string; moving_time: number; elapsed_time: number }[];
  segment_efforts?: {
    segment: { id: number; name: string; average_grade?: number };
    elapsed_time: number;
  }[];
}

/**
 * Pages of 30, not Strava's maximum of 200: merging each activity with what
 * is already stored costs CPU, and the free plan allows about 10 ms per
 * invocation. 82 activities in one pass measured 50 ms.
 */
export const PAGE_SIZE = 30;

export async function listActivities(token: string, opts: { page?: number; after?: number }) {
  const q = new URLSearchParams({ per_page: String(PAGE_SIZE), page: String(opts.page ?? 1) });
  if (opts.after) q.set('after', String(opts.after));
  return get<SummaryActivity[]>(token, `/athlete/activities?${q}`);
}

export const getActivity = (token: string, id: string) =>
  get<DetailedActivity>(token, `/activities/${id}?include_all_efforts=false`);

export async function getProfile(token: string, id: string) {
  const s = await get<Record<string, { data: number[] }>>(
    token,
    `/activities/${id}/streams?keys=distance,altitude&key_by_type=true`,
  );
  const d = s.distance?.data;
  const e = s.altitude?.data;
  return d && e ? resampleProfile(d, e) : undefined;
}

const SPORTS: Record<string, Sport> = {
  TrailRun: 'TrailRun',
  Run: 'Run',
  VirtualRun: 'Run',
  Hike: 'Hike',
  Walk: 'Walk',
};

/**
 * An activity as it comes off the API. The route polyline rides along raw and
 * is only decoded into a shape when the stored row doesn't already have one
 * (usually it does, from the archive), which saves most of the CPU of a merge.
 */
export type Incoming = Activity & { _poly?: string };

export function fromSummary(a: SummaryActivity): Incoming {
  const poly = a.map?.polyline || a.map?.summary_polyline;
  return {
    id: String(a.id),
    name: a.name,
    sport: SPORTS[a.sport_type ?? a.type ?? ''] ?? 'Other',
    // Strava marks local time with a misleading Z; it is wall-clock time.
    start: a.start_date_local.slice(0, 19),
    distance: Math.round(a.distance),
    moving: a.moving_time,
    elapsed: a.elapsed_time,
    gain: Math.round(a.total_elevation_gain),
    ...(a.average_heartrate ? { hr: Math.round(a.average_heartrate) } : {}),
    ...(a.max_heartrate ? { maxHr: Math.round(a.max_heartrate) } : {}),
    race: a.workout_type === 1,
    ...(a.gear_id ? { gearId: a.gear_id } : {}),
    // Kudos aren't kept: no page shows them, and a count that ticks up after a
    // run would make every 15-minute pass look like a change worth a rebuild.
    ...(poly ? { _poly: poly } : {}),
  };
}

export function fromDetail(a: DetailedActivity, profile?: [number, number][]): Incoming {
  const base = fromSummary(a);
  const splits: Split[] | undefined = a.splits_standard?.map((s) => ({
    distance: Math.round(s.distance),
    moving: s.moving_time,
    // A decimal kept: rounding to whole meters before converting put feet
    // a couple off Strava's own numbers.
    elev: Math.round((s.elevation_difference ?? 0) * 10) / 10,
    ...(s.average_speed ? { speed: Math.round(s.average_speed * 1000) / 1000 } : {}),
    ...(s.average_grade_adjusted_speed
      ? { gap: Math.round(s.average_grade_adjusted_speed * 1000) / 1000 }
      : {}),
    ...(s.average_heartrate ? { hr: Math.round(s.average_heartrate) } : {}),
  }));
  const bests: Effort[] | undefined = a.best_efforts?.map((b) => ({
    name: b.name,
    time: b.moving_time,
  }));
  const segments: SegmentEffort[] | undefined = a.segment_efforts?.map((s) => ({
    segmentId: String(s.segment.id),
    name: s.segment.name,
    time: s.elapsed_time,
    ...(s.segment.average_grade != null ? { grade: s.segment.average_grade } : {}),
  }));
  return {
    ...base,
    ...(splits?.length ? { splits } : {}),
    ...(bests?.length ? { bests } : {}),
    ...(segments?.length ? { segments } : {}),
    ...(profile?.length ? { profile } : {}),
  };
}

/** Google encoded polyline → [lat, lng][]. Used only to make a shape, then dropped. */
export function decodePolyline(str: string): [number, number][] {
  const out: [number, number][] = [];
  let i = 0,
    lat = 0,
    lng = 0;
  while (i < str.length) {
    for (const which of [0, 1]) {
      let shift = 0,
        result = 0,
        b: number;
      do {
        b = str.charCodeAt(i++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta;
      else lng += delta;
    }
    out.push([lat / 1e5, lng / 1e5]);
  }
  return out;
}

/* ---------- Webhooks ---------- */

export async function ensureSubscription(
  clientId: string,
  secret: string,
  callback: string,
  verify: string,
) {
  const q = new URLSearchParams({ client_id: clientId, client_secret: secret });
  const existing = await fetch(`${API}/push_subscriptions?${q}`);
  if (existing.ok) {
    const subs = (await existing.json()) as { id: number; callback_url: string }[];
    const same = subs.find((s) => s.callback_url === callback);
    if (same) return same.id;
    // One subscription per app: clear a stale one pointing elsewhere.
    for (const s of subs)
      await fetch(`${API}/push_subscriptions/${s.id}?${q}`, { method: 'DELETE' });
  }
  const res = await fetch(`${API}/push_subscriptions`, {
    method: 'POST',
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: secret,
      callback_url: callback,
      verify_token: verify,
    }),
  });
  if (!res.ok) throw new StravaError(res.status, `subscribe: ${await res.text()}`);
  return ((await res.json()) as { id: number }).id;
}
