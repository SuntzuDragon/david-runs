import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRun, type Activity, type Dataset } from './model';
import { sampleDataset } from './sample';

/**
 * Build-time data source. scripts/fetch-data.ts writes data/activities.json
 * from the Worker's /api/export before the build. When it is absent (local
 * dev, CI on a PR) the seeded sample stands in, so there is something to look
 * at and test against.
 *
 * A real export with no runs in it (before Dad has connected, or with only
 * walks so far) is "empty": the site is a welcome page that leads to setup,
 * never sample numbers that could pass for his own.
 */
let cached: Dataset | undefined;

export function loadDataset(): Dataset {
  if (cached) return cached;
  // From the project root, not import.meta.url: at build time this module runs
  // from a bundled chunk inside dist, so a relative URL misses the file and
  // the build silently falls back to the sample.
  const path = join(process.cwd(), 'data/activities.json');
  if (existsSync(path)) {
    const d = JSON.parse(readFileSync(path, 'utf8')) as Dataset;
    d.activities.sort((a, b) => a.start.localeCompare(b.start));
    d.activities = tidy(d.activities);
    cached = d;
    return d;
  }
  cached = sampleDataset();
  return cached;
}

/**
 * True when the build has real data but no runs to draw. Pages check this
 * before calling site(): a history of zero runs has nothing to chart, and it
 * failed a build once.
 */
export const isEmpty = () => !loadDataset().activities.some(isRun);

/**
 * "Today" for the site, as a calendar day in Utah. CI builds in UTC, and an
 * evening build there is already tomorrow, which would put an empty day on the
 * end of every chart.
 */
export function today(d: Dataset): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Denver',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(d.generatedAt));
  return Date.UTC(+parts.slice(0, 4), +parts.slice(5, 7) - 1, +parts.slice(8, 10));
}

/**
 * Recording glitches in real history, repaired at build time so every page
 * sees the same cleaned runs. The database keeps what Strava sent.
 */
export function tidy(acts: Activity[]): Activity[] {
  const out: Activity[] = [];
  for (const a of acts) {
    // A strap that lost contact reports 1 bpm.
    if (a.hr != null && a.hr < 40) delete a.hr;
    if (a.maxHr != null && a.maxHr < 40) delete a.maxHr;
    if (a.profile) {
      const p = fixElevation(a.profile);
      if (p) a.profile = p;
      else delete a.profile;
    }
    // Strava sometimes reports 0 m for a run whose track is miles long.
    if (a.distance <= 0 && a.profile) a.distance = Math.round(a.profile[a.profile.length - 1]![0]);
    // A GPX track's own length drifts from the activity's (GPS jitter): put the
    // profile on the activity's distance so its axis matches the stated miles.
    // Only for drift: a track several times the run's length is a different
    // recording, and squeezing it would steepen every grade.
    const end = a.profile?.[a.profile.length - 1]![0] ?? 0;
    const ratio = a.distance > 0 ? end / a.distance : 0;
    if (a.profile && ratio > 0.8 && ratio < 1.25 && Math.abs(ratio - 1) > 0.02) {
      const k = a.distance / end;
      a.profile = a.profile.map(([x, y]) => [Math.round(x * k), y]);
    }
    // The same run saved twice (watch and phone): same start, same distance.
    const prev = out[out.length - 1];
    if (
      prev &&
      isRun(prev) &&
      isRun(a) &&
      Math.abs(Date.parse(a.start) - Date.parse(prev.start)) < 60_000 &&
      Math.abs(a.distance - prev.distance) <= 0.02 * Math.max(a.distance, prev.distance)
    ) {
      // Keep whichever copy has more detail.
      if (Object.keys(a).length > Object.keys(prev).length) out[out.length - 1] = a;
      continue;
    }
    out.push(a);
  }
  return out;
}

/**
 * Watches log 0 m while the barometer or GPS altitude settles, which draws a
 * cliff from sea level. Where the rest of the track is clearly above sea
 * level, treat those zeros as gaps and bridge them. A track that is mostly
 * zeros has no usable elevation at all.
 */
function fixElevation(p: [number, number][]): [number, number][] | null {
  const zeros = p.filter(([, y]) => y === 0).length;
  if (zeros === 0) return p;
  if (zeros > p.length / 3) return null;
  const real = p.filter(([, y]) => y !== 0).map(([, y]) => y);
  if (Math.min(...real) < 20) return p;
  return p.map(([x, y], i) => {
    if (y !== 0) return [x, y];
    let j = i - 1;
    while (j >= 0 && p[j]![1] === 0) j--;
    let k = i + 1;
    while (k < p.length && p[k]![1] === 0) k++;
    const lo = p[j]?.[1];
    const hi = p[k]?.[1];
    if (lo == null) return [x, hi!];
    if (hi == null) return [x, lo];
    const t = (x - p[j]![0]) / (p[k]![0] - p[j]![0] || 1);
    return [x, Math.round((lo + (hi - lo) * t) * 10) / 10];
  });
}
