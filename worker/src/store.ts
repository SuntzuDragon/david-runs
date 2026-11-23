import type { Activity, Gear } from '../../src/lib/model';
import { mergeActivity } from '../../src/lib/merge';
import { shapeFromLatLng } from '../../src/lib/geo';
import { decodePolyline } from './strava';
import { decryptSecret, encryptSecret } from './crypto';
import type { Tokens } from './strava';
import type { Env } from './types';

/* ---------- kv ---------- */

export async function getKv<T>(env: Env, key: string): Promise<T | null> {
  const row = await env.DB.prepare('SELECT value FROM kv WHERE key = ?')
    .bind(key)
    .first<{ value: string }>();
  return row ? (JSON.parse(row.value) as T) : null;
}

export async function putKv(env: Env, key: string, value: unknown) {
  await env.DB.prepare(
    'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  )
    .bind(key, JSON.stringify(value))
    .run();
}

export const delKv = (env: Env, key: string) =>
  env.DB.prepare('DELETE FROM kv WHERE key = ?').bind(key).run();

/** Secrets go through AES-GCM so a D1 export or a stray query never shows them. */
export async function getSecret<T>(env: Env, key: string): Promise<T | null> {
  const blob = await getKv<string>(env, key);
  if (!blob) return null;
  const plain = await decryptSecret(env.ENC_KEY, blob);
  return plain ? (JSON.parse(plain) as T) : null;
}

export async function putSecret(env: Env, key: string, value: unknown) {
  await putKv(env, key, await encryptSecret(env.ENC_KEY, JSON.stringify(value)));
}

export interface App {
  clientId: string;
  secret: string;
}
export const getApp = (env: Env) => getSecret<App>(env, 'app');
export const getTokens = (env: Env) => getSecret<Tokens>(env, 'tokens');
export const putTokens = (env: Env, t: Tokens) => putSecret(env, 'tokens', t);

export interface AthleteInfo {
  id: number;
  name: string;
  city?: string;
}

/* ---------- activities ---------- */

/**
 * Merge a batch into the table: one read for the existing rows, one batch of
 * writes. Returns how many rows actually changed, so callers know whether a
 * rebuild is worth triggering.
 */
export async function upsertActivities(
  env: Env,
  incoming: Activity[],
  source: 'api' | 'export',
  opts: { detailed?: boolean } = {},
): Promise<number> {
  if (incoming.length === 0) return 0;
  const existing = new Map<string, { json: string; sources: string; detailed: number }>();
  // D1 caps bound parameters per statement, so look rows up in chunks.
  for (let i = 0; i < incoming.length; i += 90) {
    const ids = incoming.slice(i, i + 90).map((a) => a.id);
    const { results } = await env.DB.prepare(
      `SELECT id, json, sources, detailed FROM activities WHERE id IN (${ids.map(() => '?').join(',')})`,
    )
      .bind(...ids)
      .all<{ id: string; json: string; sources: string; detailed: number }>();
    for (const r of results) existing.set(r.id, r);
  }
  const now = Date.now();
  const stmts: D1PreparedStatement[] = [];
  for (const a of incoming) {
    const prev = existing.get(a.id);
    const prevAct = prev ? (JSON.parse(prev.json) as Activity) : undefined;
    // Decode the route only if we have no shape yet (see Incoming in strava.ts).
    const { _poly, ...rest } = a as Activity & { _poly?: string };
    if (_poly && !prevAct?.shape?.length) {
      const shape = shapeFromLatLng(decodePolyline(_poly));
      if (shape.length) rest.shape = shape;
    }
    const merged = mergeActivity(prevAct, rest, source);
    const json = JSON.stringify(merged);
    const sources = [
      ...new Set([...(prev?.sources.split(',').filter(Boolean) ?? []), source]),
    ].join(',');
    const detailed = opts.detailed || prev?.detailed ? 1 : 0;
    if (prev && prev.json === json && prev.sources === sources && prev.detailed === detailed)
      continue;
    stmts.push(
      env.DB.prepare(
        `INSERT INTO activities (id, start, json, sources, detailed, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET start = excluded.start, json = excluded.json,
           sources = excluded.sources, detailed = excluded.detailed, updated_at = excluded.updated_at`,
      ).bind(a.id, merged.start, json, sources, detailed, now),
    );
  }
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  return stmts.length;
}

export const deleteActivity = (env: Env, id: string) =>
  env.DB.prepare('DELETE FROM activities WHERE id = ?').bind(id).run();

/** Runs still waiting for their detail + streams fetch, newest first. */
export async function undetailed(env: Env, limit: number): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT id FROM activities WHERE detailed = 0
       AND json_extract(json, '$.sport') IN ('Run', 'TrailRun')
     ORDER BY start DESC LIMIT ?`,
  )
    .bind(limit)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

export async function markDetailed(env: Env, id: string) {
  await env.DB.prepare('UPDATE activities SET detailed = 1 WHERE id = ?').bind(id).run();
}

export async function counts(env: Env) {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS total, SUM(detailed) AS detailed,
            SUM(CASE WHEN sources LIKE '%export%' THEN 1 ELSE 0 END) AS exported,
            SUM(CASE WHEN json_extract(json, '$.sport') IN ('Run', 'TrailRun') THEN 1 ELSE 0 END) AS runs,
            SUM(CASE WHEN json_extract(json, '$.sport') IN ('Run', 'TrailRun') AND detailed = 1
                THEN 1 ELSE 0 END) AS runsDetailed,
            MAX(start) AS newest, MIN(start) AS oldest, MAX(updated_at) AS lastChange
       FROM activities`,
  ).first<{
    total: number;
    detailed: number | null;
    exported: number | null;
    runs: number | null;
    runsDetailed: number | null;
    newest: string | null;
    oldest: string | null;
    lastChange: number | null;
  }>();
  return {
    total: row?.total ?? 0,
    detailed: row?.detailed ?? 0,
    exported: row?.exported ?? 0,
    runs: row?.runs ?? 0,
    runsDetailed: row?.runsDetailed ?? 0,
    newest: row?.newest ?? null,
    oldest: row?.oldest ?? null,
    lastChange: row?.lastChange ?? null,
  };
}

export async function putGear(env: Env, gear: Gear[]) {
  if (gear.length === 0) return;
  await env.DB.batch(
    gear.map((g) =>
      env.DB.prepare(
        'INSERT INTO gear (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json',
      ).bind(g.id, JSON.stringify(g)),
    ),
  );
}

/**
 * The whole dataset as one JSON string, assembled from the stored JSON text
 * rather than parsed and re-serialised: a few MB of JSON.stringify would blow
 * the free plan's 10 ms CPU budget, string joins don't.
 */
export async function exportDataset(env: Env): Promise<string> {
  const [acts, gear, athlete] = await Promise.all([
    env.DB.prepare('SELECT json FROM activities ORDER BY start').all<{ json: string }>(),
    env.DB.prepare('SELECT json FROM gear').all<{ json: string }>(),
    getKv<AthleteInfo>(env, 'athlete'),
  ]);
  const head = JSON.stringify({
    athlete: {
      name: athlete?.name ?? 'David McBride',
      city: athlete?.city,
      stravaId: athlete ? String(athlete.id) : undefined,
    },
    sample: false,
    generatedAt: new Date().toISOString(),
  });
  return `${head.slice(0, -1)},"gear":[${gear.results.map((r) => r.json).join(',')}],"activities":[${acts.results
    .map((r) => r.json)
    .join(',')}]}`;
}
