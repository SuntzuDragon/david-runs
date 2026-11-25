import type { Activity } from './model';
import { isRun } from './model';
import { flatEquivalentDistance } from './geo';

/**
 * Every number on the site comes from here, computed once at build time.
 * Pure functions over Activity[] so they can be unit-tested without a build.
 *
 * Dates: Activity.start is local wall-clock time, so all bucketing works on
 * the string's calendar fields and never goes through a timezone.
 */

export const MI = 1609.344;
export const FT = 0.3048;
export const EVEREST_M = 8849;

const DAY = 864e5;

/** Calendar date at local midnight, as UTC millis, from an ISO local string. */
export const dayOf = (start: string) =>
  Date.UTC(+start.slice(0, 4), +start.slice(5, 7) - 1, +start.slice(8, 10));

/** Monday of the week containing `t` (UTC millis of a local date). */
export const weekOf = (t: number) => t - ((new Date(t).getUTCDay() + 6) % 7) * DAY;

export const yearOf = (a: Activity) => +a.start.slice(0, 4);

export interface Totals {
  count: number;
  distance: number;
  moving: number;
  gain: number;
}

export function totals(acts: Activity[]): Totals {
  const t = { count: 0, distance: 0, moving: 0, gain: 0 };
  for (const a of acts) {
    t.count++;
    t.distance += a.distance;
    t.moving += a.moving;
    t.gain += a.gain;
  }
  return t;
}

export const runs = (acts: Activity[]) => acts.filter(isRun);

export interface Week {
  /** UTC millis of the Monday. */
  week: number;
  distance: number;
  gain: number;
  moving: number;
  count: number;
}

/** One entry per calendar week from the first run to `until`, zeros included. */
export function weekly(acts: Activity[], until: number): Week[] {
  if (acts.length === 0) return [];
  const map = new Map<number, Week>();
  for (const a of acts) {
    const w = weekOf(dayOf(a.start));
    const e = map.get(w) ?? { week: w, distance: 0, gain: 0, moving: 0, count: 0 };
    e.distance += a.distance;
    e.gain += a.gain;
    e.moving += a.moving;
    e.count++;
    map.set(w, e);
  }
  const first = Math.min(...map.keys());
  const out: Week[] = [];
  for (let w = first; w <= weekOf(until); w += 7 * DAY) {
    out.push(map.get(w) ?? { week: w, distance: 0, gain: 0, moving: 0, count: 0 });
  }
  return out;
}

/** Trailing mean over `n` entries; early entries average what exists. */
export function rolling(xs: number[], n: number): number[] {
  let sum = 0;
  return xs.map((x, i) => {
    sum += x;
    if (i >= n) sum -= xs[i - n]!;
    return sum / Math.min(n, i + 1);
  });
}

export function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/**
 * Grade-adjusted speed in m/s: flat-equivalent distance over moving time.
 * Null without a usable profile. The profile is resampled to ~96 points,
 * which smooths short steep pitches; the climb is scaled back up to the
 * recorded gain to make up for it.
 */
export function gapSpeed(a: Activity): number | null {
  // Strava's own grade-adjusted pace, from its splits, when we have it: the
  // number he sees in the app. Its model is fitted to its runners' data, so it
  // differs a little from the lab curve below, which covers everything else.
  const sp = a.splits;
  if (sp?.length && sp.every((x) => x.gap && x.gap > 0)) {
    const dist = sp.reduce((t, x) => t + x.distance, 0);
    const time = sp.reduce((t, x) => t + x.distance / x.gap!, 0);
    if (dist > 0 && time > 0) return dist / time;
  }
  if (!a.profile || a.profile.length < 2 || a.moving <= 0 || a.distance <= 0) return null;
  const eq = flatEquivalentDistance(a.profile);
  // The elevation track can be longer or shorter than the run's own distance
  // (a watch left running, GPS drift): use its grade mix, at the run's length.
  const trackLength = a.profile[a.profile.length - 1]![0];
  if (eq <= 0 || trackLength <= 0) return null;
  // The stored profile is ~96 points, so on a long run each point spans half
  // a mile and short steep pitches average out: a 37 mile day kept only 76% of
  // its climb. Scale the hill part back up to the climb Strava recorded (never
  // down: smoothing only ever loses climb).
  let climbed = 0;
  for (let i = 1; i < a.profile.length; i++)
    climbed += Math.max(0, a.profile[i]![1] - a.profile[i - 1]![1]);
  const k = climbed > 0 && a.gain > climbed ? Math.min(2, a.gain / climbed) : 1;
  const adjusted = trackLength + (eq - trackLength) * k;
  return ((adjusted / trackLength) * a.distance) / a.moving;
}

export interface MonthPoint {
  /** UTC millis of the 1st of the month. */
  month: number;
  value: number;
  n: number;
}

function byMonth(acts: Activity[], f: (a: Activity) => number | null, minN = 3): MonthPoint[] {
  const map = new Map<number, number[]>();
  for (const a of acts) {
    const v = f(a);
    if (v == null || !Number.isFinite(v)) continue;
    const m = Date.UTC(+a.start.slice(0, 4), +a.start.slice(5, 7) - 1, 1);
    const xs = map.get(m) ?? [];
    xs.push(v);
    map.set(m, xs);
  }
  return [...map.entries()]
    .filter(([, xs]) => xs.length >= minN)
    .sort(([a], [b]) => a - b)
    .map(([month, xs]) => ({ month, value: median(xs), n: xs.length }));
}

/** Easy-ish runs only: races and very short jogs distort an efficiency trend. */
const trendable = (a: Activity) => isRun(a) && !a.race && a.distance >= 5000;

/** Median grade-adjusted pace per month, in seconds per mile. */
export function gapTrend(acts: Activity[]): MonthPoint[] {
  return byMonth(acts.filter(trendable), (a) => {
    const v = gapSpeed(a);
    return v ? MI / v : null;
  });
}

/**
 * Aerobic efficiency: grade-adjusted meters covered per heartbeat. Rising
 * means the same effort buys more ground, the clearest single sign of fitness
 * that holds up on trails where raw pace is meaningless.
 */
export function efficiencyTrend(acts: Activity[]): MonthPoint[] {
  return byMonth(acts.filter(trendable), (a) => {
    const v = gapSpeed(a);
    return v && a.hr ? (v * 60) / a.hr : null;
  });
}

/**
 * Drop a few early months stranded before a long gap: one month in 2017,
 * then nothing until 2019, would spend a third of a chart's width on a
 * straight line across years with no data, and anchor any first-vs-latest
 * comparison on that lone month.
 */
export function trimSparseStart(points: MonthPoint[], gapMonths = 12, few = 6): MonthPoint[] {
  let start = 0;
  for (let i = 1; i < points.length; i++) {
    const gap = (points[i]!.month - points[i - 1]!.month) / (30.44 * DAY);
    if (gap > gapMonths && i - start < few) start = i;
  }
  return points.slice(start);
}

/** Feet climbed per mile, month by month (sums, not medians). */
export function vertRatioTrend(acts: Activity[]): MonthPoint[] {
  const map = new Map<number, { d: number; g: number; n: number }>();
  for (const a of acts) {
    const m = Date.UTC(+a.start.slice(0, 4), +a.start.slice(5, 7) - 1, 1);
    const e = map.get(m) ?? { d: 0, g: 0, n: 0 };
    e.d += a.distance;
    e.g += a.gain;
    e.n++;
    map.set(m, e);
  }
  return (
    [...map.entries()]
      .sort(([a], [b]) => a - b)
      // A month with one or two runs says more about those runs than the month.
      .filter(([, e]) => e.d > 0 && e.n >= 3)
      .map(([month, e]) => ({ month, value: e.g / FT / (e.d / MI), n: e.n }))
  );
}

/**
 * Training load as "effort miles": distance plus one mile per 500 ft of
 * climbing, a common trail rule of thumb (Naismith-style). It needs no heart
 * rate, so it covers the years before he wore a strap.
 */
export const effortMiles = (a: Activity) => a.distance / MI + a.gain / FT / 500;

export interface FitnessPoint {
  day: number;
  fitness: number;
  fatigue: number;
  form: number;
}

/**
 * Banister impulse-response: fitness is a 42-day and fatigue a 7-day
 * exponentially weighted load, form is the difference. Same model as
 * Strava's Fitness & Freshness and TrainingPeaks' CTL/ATL/TSB, fed by
 * effort miles instead of a paid metric.
 */
export function fitness(acts: Activity[], until: number): FitnessPoint[] {
  if (acts.length === 0) return [];
  const load = new Map<number, number>();
  for (const a of acts) {
    const d = dayOf(a.start);
    load.set(d, (load.get(d) ?? 0) + effortMiles(a));
  }
  const first = Math.min(...load.keys());
  const kF = 1 - Math.exp(-1 / 42);
  const kA = 1 - Math.exp(-1 / 7);
  let f = 0,
    a = 0;
  const out: FitnessPoint[] = [];
  for (let d = first; d <= until; d += DAY) {
    const l = load.get(d) ?? 0;
    f += (l - f) * kF;
    a += (l - a) * kA;
    // Scaled to a weekly figure so the numbers read as "miles a week".
    out.push({ day: d, fitness: f * 7, fatigue: a * 7, form: (f - a) * 7 });
  }
  return out;
}

export interface YearLine {
  year: number;
  /** Cumulative distance by day of year (index 0 = Jan 1). */
  cum: number[];
  total: number;
}

/** Cumulative distance per year, for racing this year against past ones. */
export function yearLines(acts: Activity[], metric: 'distance' | 'gain' = 'distance'): YearLine[] {
  const by = new Map<number, number[]>();
  for (const a of acts) {
    const y = yearOf(a);
    const doy = Math.floor((dayOf(a.start) - Date.UTC(y, 0, 1)) / DAY);
    const xs = by.get(y) ?? new Array<number>(366).fill(0);
    xs[doy] = (xs[doy] ?? 0) + a[metric];
    by.set(y, xs);
  }
  return [...by.entries()]
    .sort(([a], [b]) => a - b)
    .map(([year, xs]) => {
      let s = 0;
      const cum = xs.map((x) => (s += x));
      return { year, cum, total: s };
    });
}

/** Longest and current runs of consecutive weeks with at least one run. */
export function weekStreaks(weeks: Week[]): { longest: number; current: number } {
  let longest = 0,
    cur = 0;
  for (const w of weeks) {
    cur = w.count > 0 ? cur + 1 : 0;
    longest = Math.max(longest, cur);
  }
  // The week in progress shouldn't break a streak just because it's Monday.
  const last = weeks[weeks.length - 1];
  const current = last && last.count === 0 ? countBack(weeks.slice(0, -1)) : cur;
  return { longest, current };
}

function countBack(weeks: Week[]): number {
  let n = 0;
  for (let i = weeks.length - 1; i >= 0 && weeks[i]!.count > 0; i--) n++;
  return n;
}

export interface BestPoint {
  id: string;
  start: string;
  time: number;
}

/** For one best-effort name, the fastest time in each year. */
export function bestByYear(acts: Activity[], name: string): Map<number, BestPoint> {
  const out = new Map<number, BestPoint>();
  for (const a of acts) {
    const e = a.bests?.find((b) => b.name === name);
    if (!e) continue;
    const y = yearOf(a);
    const cur = out.get(y);
    if (!cur || e.time < cur.time) out.set(y, { id: a.id, start: a.start, time: e.time });
  }
  return out;
}

/** Every effort on one segment, oldest first, with running-best flags. */
export function segmentHistory(acts: Activity[], segmentId: string) {
  let best = Infinity;
  const out: { id: string; start: string; time: number; pr: boolean }[] = [];
  for (const a of acts) {
    for (const s of a.segments ?? []) {
      if (s.segmentId !== segmentId) continue;
      const pr = s.time < best;
      if (pr) best = s.time;
      out.push({ id: a.id, start: a.start, time: s.time, pr });
    }
  }
  return out;
}

/**
 * The climbs page: uphill segments run on at least `min` different days, most
 * run first, capped. Counted by run, not effort, so hill repeats inside one run
 * don't promote a segment. Flat segments ("Home stretch") aren't climbs; a
 * grade we don't know yet doesn't rule one out.
 */
export function frequentSegments(acts: Activity[], min = 5, max = 10, minGrade = 3) {
  const map = new Map<string, { id: string; name: string; n: number; grade?: number }>();
  for (const a of acts) {
    const seen = new Set<string>();
    for (const s of a.segments ?? []) {
      if (seen.has(s.segmentId)) continue;
      seen.add(s.segmentId);
      const e = map.get(s.segmentId) ?? { id: s.segmentId, name: s.name, n: 0 };
      e.n++;
      if (s.grade != null) e.grade = s.grade;
      map.set(s.segmentId, e);
    }
  }
  return [...map.values()]
    .filter((s) => s.n >= min && (s.grade == null || s.grade >= minGrade))
    .sort((a, b) => b.n - a.n)
    .slice(0, max);
}

/** Runs per hour of day, 0-23, for the "when he runs" clock. */
export function hourHistogram(acts: Activity[]): number[] {
  const h = new Array<number>(24).fill(0);
  for (const a of acts) h[+a.start.slice(11, 13)]!++;
  return h;
}
