import type { Activity } from './model';

type Source = 'api' | 'export';

/**
 * Combine what two sources know about one activity. The API knows things the
 * export doesn't (trail vs road, race flag, best efforts, segments, kudos);
 * the export's original files carry the full-resolution track. Each field
 * takes the API's value when it has one, the other side's otherwise, and the
 * route data takes whichever side has more points.
 */
export function mergeActivity(
  prev: Activity | undefined,
  next: Activity,
  nextSource: Source,
): Activity {
  if (!prev) return next;
  const [api, other] = nextSource === 'api' ? [next, prev] : [prev, next];
  const a = api as unknown as Record<string, unknown>;
  const o = other as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(o)])) {
    const v = a[k] ?? o[k];
    if (v !== undefined) out[k] = v;
  }
  const m = out as unknown as Activity;
  if (nextSource === 'api') {
    // Strava is the authority on trail and race: re-tagging a run there (in
    // either direction) must reach the site.
    m.sport = next.sport;
    m.race = next.race;
  } else {
    // An export never knows a run was on trail or a race: never let it downgrade.
    if (prev.sport === 'TrailRun') m.sport = 'TrailRun';
    m.race = prev.race || next.race;
  }
  const longer = <T>(x?: T[], y?: T[]) => ((x?.length ?? 0) >= (y?.length ?? 0) ? x : y);
  const profile = longer(prev.profile, next.profile);
  const shape = longer(prev.shape, next.shape);
  if (profile) m.profile = profile;
  if (shape) m.shape = shape;
  return m;
}
