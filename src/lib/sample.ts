import type { Activity, Dataset, Effort, Gear, SegmentEffort, Split } from './model';
import { flatEquivalentDistance, resampleProfile, shapeFromXY } from './geo';

/**
 * A believable stand-in for Dad's history, so the whole site can be built and
 * judged before he connects his account. Tuned to his public profile as of
 * Nov 2026: ~1,100 runs since 2013, ~7,600 mi and ~1.17M ft all time, about
 * 170 runs in 2026, a climber's ratio of feet to miles, a handful of ultras.
 *
 * Seeded, so every build produces byte-identical data and snapshots stay
 * stable. Nothing here should ever be mistaken for his real numbers: the site
 * shows a "sample data" ribbon whenever Dataset.sample is true.
 */

const MI = 1609.344;
const FT = 0.3048;
// Calibration against his real lifetime totals: the trail table below reads
// naturally per route, and these bring the 13-year sum back to ~7,600 mi and
// ~1.2M ft.
const DIST_K = 0.75;
const VERT_K = 0.6;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rng = () => number;
const gauss = (r: Rng) => {
  const u = 1 - r();
  const v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};
const pick = <T>(r: Rng, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;

/** Runs per year: a slow build, then the big jump of 2026. */
const PER_YEAR: Record<number, number> = {
  2013: 22,
  2014: 28,
  2015: 34,
  2016: 42,
  2017: 50,
  2018: 58,
  2019: 68,
  2020: 84,
  2021: 90,
  2022: 96,
  2023: 104,
  2024: 114,
  2025: 132,
  2026: 172,
};

const TRAILS = [
  { name: 'Grandeur West', kind: 'climb', mi: 4.6, ftPerMi: 720, seg: 'grandeur' },
  { name: 'The Hill That Must Not Be Named', kind: 'climb', mi: 5.2, ftPerMi: 520, seg: 'hill' },
  { name: 'Mueller Park to Big Rock', kind: 'outback', mi: 6.8, ftPerMi: 230 },
  { name: 'Bountiful B', kind: 'climb', mi: 3.4, ftPerMi: 610 },
  { name: 'Elephant Rock', kind: 'lollipop', mi: 8.0, ftPerMi: 190 },
  { name: 'Bonneville Shoreline', kind: 'outback', mi: 7.4, ftPerMi: 110 },
  { name: 'North Canyon', kind: 'outback', mi: 6.2, ftPerMi: 260 },
  { name: 'Holbrook Canyon loop', kind: 'loop', mi: 9.5, ftPerMi: 240 },
  { name: 'City Creek', kind: 'outback', mi: 10.0, ftPerMi: 120 },
  { name: 'Ensign Peak', kind: 'climb', mi: 2.8, ftPerMi: 330 },
  { name: 'Mill Creek Pipeline', kind: 'outback', mi: 7.0, ftPerMi: 90 },
  { name: 'Neighborhood loop', kind: 'loop', mi: 5.0, ftPerMi: 45, road: true },
  { name: 'Lunch run', kind: 'loop', mi: 4.2, ftPerMi: 35, road: true },
  { name: 'Recovery shuffle', kind: 'loop', mi: 3.5, ftPerMi: 40, road: true },
] as const;

const LONG = [
  { name: 'Wasatch Crest', kind: 'point', mi: 14, ftPerMi: 210 },
  { name: 'Lone Peak attempt', kind: 'climb', mi: 13, ftPerMi: 520 },
  { name: 'Skyline traverse', kind: 'point', mi: 18, ftPerMi: 240 },
  { name: 'Big Mountain to Grandeur', kind: 'point', mi: 22, ftPerMi: 200 },
  { name: 'Long one up Francis', kind: 'loop', mi: 16, ftPerMi: 250 },
] as const;

const RACES: { date: string; name: string; mi: number; ftPerMi: number }[] = [
  { date: '2017-06-10', name: 'Spring trail half', mi: 13.1, ftPerMi: 150 },
  { date: '2018-09-22', name: 'Mountain 25K', mi: 15.5, ftPerMi: 230 },
  { date: '2019-08-17', name: 'First 50K', mi: 31.4, ftPerMi: 190 },
  { date: '2021-07-17', name: 'Alpine 50K', mi: 31.2, ftPerMi: 240 },
  { date: '2022-09-10', name: '50 Mile', mi: 50.3, ftPerMi: 180 },
  { date: '2023-06-03', name: 'Desert 50K', mi: 31.1, ftPerMi: 120 },
  { date: '2024-05-18', name: 'Canyon 100K', mi: 62.4, ftPerMi: 150 },
  { date: '2025-08-23', name: 'High country 50K', mi: 31.5, ftPerMi: 260 },
  { date: '2026-05-16', name: 'Spring 100K', mi: 62.1, ftPerMi: 160 },
  { date: '2026-09-27', name: 'Ridge 50K', mi: 31.0, ftPerMi: 280 },
];

const GEAR: Gear[] = [
  { id: 'g1', name: 'Brooks Cascadia 12', distance: 720 * MI, retired: true },
  { id: 'g2', name: 'Hoka Speedgoat 3', distance: 610 * MI, retired: true },
  { id: 'g3', name: 'Altra Lone Peak 5', distance: 540 * MI, retired: true },
  { id: 'g4', name: 'Norda 001 A', distance: 442.6 * MI, retired: false },
  { id: 'g5', name: 'The North Face Offtrail TR', distance: 357.9 * MI, retired: false },
  { id: 'g6', name: 'Nike Vomero 18', distance: 339.5 * MI, retired: false },
  { id: 'g7', name: 'Norda 055', distance: 256.2 * MI, retired: false },
  { id: 'g8', name: 'Brooks Cascadia Elite', distance: 243.1 * MI, retired: false },
];

/** Smooth random elevation curve whose total climbing is scaled to `gain`. */
function makeProfile(r: Rng, kind: string, distance: number, gain: number): [number, number][] {
  const n = 240;
  const base = 1350 + r() * 250;
  const raw: number[] = [];
  const bumps = Array.from({ length: 3 + Math.floor(r() * 5) }, () => ({
    at: r(),
    w: 0.03 + r() * 0.12,
    h: (r() - 0.35) * 0.5,
  }));
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    let e: number;
    if (kind === 'climb' || kind === 'outback' || kind === 'lollipop') {
      // Up to a high point and back the same way.
      const u = 1 - Math.abs(2 * t - 1);
      e = Math.pow(u, kind === 'climb' ? 0.9 : 1.3);
    } else if (kind === 'point') {
      e = Math.sin(Math.PI * t) * 0.8 + t * 0.2;
    } else {
      e = Math.sin(Math.PI * t) * 0.6;
    }
    for (const b of bumps) e += b.h * Math.exp(-((t - b.at) ** 2) / (2 * b.w * b.w));
    e += gauss(r) * 0.004;
    raw.push(e);
  }
  let up = 0;
  for (let i = 1; i < n; i++) up += Math.max(0, raw[i]! - raw[i - 1]!);
  const k = up > 0 ? gain / up : 0;
  const dist = raw.map((_, i) => (distance * i) / (n - 1));
  const elev = raw.map((e) => base + (e - raw[0]!) * k);
  return resampleProfile(dist, elev);
}

/** A silhouette that reads as a loop, an out-and-back or a lollipop. */
function makeShape(r: Rng, kind: string): [number, number][] {
  const pts: [number, number][] = [];
  if (kind === 'loop') {
    const ax = 0.6 + r() * 0.8;
    const wob = Array.from({ length: 4 }, () => [r() * 0.25, r() * Math.PI * 2] as const);
    for (let i = 0; i <= 80; i++) {
      const th = (i / 80) * Math.PI * 2;
      let rad = 1;
      wob.forEach(([a, ph], j) => (rad += a * Math.sin((j + 2) * th + ph)));
      pts.push([Math.cos(th) * rad * ax, Math.sin(th) * rad]);
    }
    return shapeFromXY(pts);
  }
  // A wandering line out, then (for out-and-backs) the same line home with a
  // slight offset so the two directions read as a doubled trail.
  let x = 0,
    y = 0,
    h = r() * Math.PI * 2;
  const out: [number, number][] = [[0, 0]];
  const steps = 40;
  for (let i = 0; i < steps; i++) {
    h += gauss(r) * 0.45;
    x += Math.cos(h);
    y += Math.sin(h);
    out.push([x, y]);
  }
  if (kind === 'point') return shapeFromXY(out);
  if (kind === 'lollipop') {
    const [cx, cy] = out[out.length - 1]!;
    const loop: [number, number][] = [];
    for (let i = 0; i <= 30; i++) {
      const th = h + (i / 30) * Math.PI * 2;
      loop.push([cx + Math.cos(th) * 4 - Math.cos(h) * 4, cy + Math.sin(th) * 4 - Math.sin(h) * 4]);
    }
    return shapeFromXY([...out, ...loop, ...out.slice().reverse()]);
  }
  const back = out
    .slice()
    .reverse()
    .map(([px, py]) => [px + 0.35, py + 0.35] as [number, number]);
  return shapeFromXY([...out, ...back]);
}

function makeSplits(
  profile: [number, number][],
  moving: number,
  eqTotal: number,
  hr?: number,
): Split[] {
  const total = profile[profile.length - 1]?.[0] ?? 0;
  const splits: Split[] = [];
  for (let start = 0; start < total - 1; start += MI) {
    const end = Math.min(total, start + MI);
    const seg = profile.filter(([d]) => d >= start && d <= end);
    if (seg.length < 2) continue;
    // Damped: Minetti's curve makes steep descents nearly free, which turns
    // into 3-minute miles. Real legs on technical downhill don't do that.
    const eq = 0.45 * flatEquivalentDistance(seg) + 0.55 * (end - start);
    const eqAll = 0.45 * eqTotal + 0.55 * total;
    splits.push({
      distance: Math.round(end - start),
      moving: Math.round((moving * eq) / eqAll),
      elev: Math.round(seg[seg.length - 1]![1] - seg[0]![1]),
      ...(hr ? { hr: Math.round(hr + (eq / (end - start) - 1) * 12) } : {}),
    });
  }
  return splits;
}

const BEST_DISTANCES: [string, number][] = [
  ['1 mile', MI],
  ['5K', 5000],
  ['10K', 10000],
  ['Half-Marathon', 21097.5],
  ['Marathon', 42195],
  ['50k', 50000],
];

export function sampleDataset(now = new Date('2026-11-22T12:00:00')): Dataset {
  const r = mulberry32(298505);
  const activities: Activity[] = [];
  let id = 9_100_000_000;

  for (const [yStr, count] of Object.entries(PER_YEAR)) {
    const year = Number(yStr);
    const yearEnd = year === now.getFullYear() ? now : new Date(year, 11, 31);
    const days = Math.floor((yearEnd.getTime() - new Date(year, 0, 1).getTime()) / 864e5);
    const fitness = (year - 2013) / 13; // 0 → 1 across the history
    const dates = Array.from({ length: count }, () => {
      // Lean toward weekends and the summer months.
      let d = Math.floor(r() * days);
      if (r() < 0.35) {
        const dt = new Date(year, 0, 1 + d);
        d += (6 - dt.getDay() + 7) % 7;
      }
      return Math.min(days, d);
    }).sort((a, b) => a - b);

    for (const d of dates) {
      const date = new Date(year, 0, 1 + d);
      const month = date.getMonth();
      const summer = Math.sin(((month - 2) / 12) * Math.PI * 2) * 0.5 + 0.5; // peaks Jun-Jul
      const weekend = date.getDay() === 6 || date.getDay() === 0;
      const isLong = weekend && r() < 0.35 + fitness * 0.25;
      const t = isLong ? pick(r, LONG) : pick(r, TRAILS);
      const road = 'road' in t && t.road;
      const winterRoad = !road && (month >= 11 || month <= 1) && r() < 0.15;
      const scale = isLong ? 0.75 + fitness * 0.45 : 1;
      const miles = Math.max(2, t.mi * DIST_K * scale * (1 + gauss(r) * 0.15));
      const ftPerMi = Math.max(
        20,
        VERT_K * t.ftPerMi * (0.8 + summer * 0.35) * (1 + gauss(r) * 0.12),
      );
      const distance = miles * MI;
      const gain = miles * ftPerMi * FT;
      const profile = makeProfile(r, t.kind, distance, gain);
      const eq = flatEquivalentDistance(profile);
      // Flat-equivalent pace improves ~1 min/mi over the 13 years, with day noise.
      const flatPace = (10.4 - fitness * 1.1 + gauss(r) * 0.35 + (isLong ? 0.6 : 0)) * 60;
      const moving = Math.round((eq / MI) * flatPace);
      const elapsed = Math.round(moving * (1.04 + r() * 0.12));
      const hasHr = year >= 2016;
      // Same effort costs fewer beats as he gets fitter: the efficiency trend.
      const hr = hasHr
        ? Math.round(
            148 - fitness * 9 + (eq / distance - 1) * 25 + (isLong ? -3 : 0) + gauss(r) * 4,
          )
        : undefined;
      const hour = isLong ? 6 + Math.floor(r() * 3) : pick(r, [6, 6, 7, 12, 16, 17, 18]);
      const startD = new Date(date);
      startD.setHours(hour, Math.floor(r() * 60));

      const bests: Effort[] = [];
      const speed = distance / moving;
      for (const [name, dm] of BEST_DISTANCES) {
        if (dm > distance) break;
        const boost = 1 + (dm < 6000 ? 0.12 : 0.04) + r() * 0.05;
        bests.push({ name, time: Math.round(dm / (speed * boost)) });
      }

      const segments: SegmentEffort[] = [];
      if ('seg' in t) {
        const base = t.seg === 'grandeur' ? 1780 : 690;
        const segTime = base * (1.25 - fitness * 0.25) * (1 + gauss(r) * 0.05);
        segments.push({
          segmentId: t.seg === 'grandeur' ? 's-grandeur' : 's-hill',
          name: t.seg === 'grandeur' ? "Grandeur West Climb - Second 1000' Vert" : 'Little Sh!t',
          time: Math.round(segTime),
        });
      }

      const gearIdx = Math.min(GEAR.length - 1, Math.floor(fitness * (GEAR.length - 1) + r() * 2));
      activities.push({
        id: String(id++),
        name: winterRoad ? 'Snowy road miles' : t.name,
        sport: road ? 'Run' : 'TrailRun',
        start: iso(startD),
        distance: Math.round(distance),
        moving,
        elapsed,
        gain: Math.round(gain),
        ...(hr ? { hr, maxHr: hr + 18 + Math.floor(r() * 10) } : {}),
        race: false,
        gearId: GEAR[gearIdx]!.id,
        kudos: Math.floor(r() * (5 + fitness * 25)),
        profile,
        shape: makeShape(r, t.kind),
        splits: makeSplits(profile, moving, eq, hr),
        bests,
        ...(segments.length ? { segments } : {}),
      });
    }
  }

  for (const race of RACES) {
    const date = new Date(`${race.date}T06:00:00`);
    if (date > now) continue;
    const fitness = (date.getFullYear() - 2013) / 13;
    const distance = race.mi * MI;
    const gain = race.mi * race.ftPerMi * FT;
    const profile = makeProfile(r, 'point', distance, gain);
    const eq = flatEquivalentDistance(profile);
    // Ultras slow with distance (Riegel-ish) but race-day effort helps.
    const flatPace = (9.6 - fitness * 1.2) * 60 * Math.pow(race.mi / 13.1, 0.09);
    const moving = Math.round((eq / MI) * flatPace);
    const hr = Math.round(150 - fitness * 6 - (race.mi > 40 ? 8 : 0));
    activities.push({
      id: String(id++),
      name: race.name,
      sport: 'TrailRun',
      start: iso(date),
      distance: Math.round(distance),
      moving,
      elapsed: Math.round(moving * 1.08),
      gain: Math.round(gain),
      hr,
      maxHr: hr + 22,
      race: true,
      gearId: GEAR[Math.min(GEAR.length - 1, Math.floor(fitness * (GEAR.length - 1)))]!.id,
      kudos: 30 + Math.floor(r() * 40),
      profile,
      shape: makeShape(r, 'point'),
      splits: makeSplits(profile, moving, eq, hr),
      bests: BEST_DISTANCES.filter(([, dm]) => dm <= distance).map(([name, dm]) => ({
        name,
        time: Math.round((dm / distance) * moving * 0.97),
      })),
    });
  }

  activities.sort((a, b) => a.start.localeCompare(b.start));
  return {
    athlete: { name: 'David McBride', city: 'Bountiful, Utah' },
    gear: GEAR,
    activities,
    sample: true,
    generatedAt: now.toISOString(),
  };
}

function iso(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00`;
}
