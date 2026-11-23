import { describe, expect, it } from 'vitest';
import type { Activity } from '../src/lib/model';
import {
  dayOf,
  fitness,
  gapSpeed,
  median,
  rolling,
  segmentHistory,
  totals,
  weekOf,
  weekStreaks,
  weekly,
  yearLines,
} from '../src/lib/stats';
import { minettiCost, normalizeShape, resampleProfile, shapeFromLatLng } from '../src/lib/geo';
import { sampleDataset } from '../src/lib/sample';
import { duration, pace } from '../src/lib/format';

const run = (start: string, over: Partial<Activity> = {}): Activity => ({
  id: start,
  name: 'x',
  sport: 'TrailRun',
  start,
  distance: 10000,
  moving: 3600,
  elapsed: 3700,
  gain: 300,
  race: false,
  ...over,
});

describe('dates', () => {
  it('buckets weeks on Monday without timezone drift', () => {
    // 2026-11-22 is a Sunday; its week starts Monday the 16th.
    expect(weekOf(dayOf('2026-11-22T23:30:00'))).toBe(Date.UTC(2026, 10, 16));
    expect(weekOf(dayOf('2026-11-16T00:10:00'))).toBe(Date.UTC(2026, 10, 16));
  });
});

describe('aggregates', () => {
  it('totals and weekly fill gaps with zeros', () => {
    const acts = [run('2026-11-02T07:00:00'), run('2026-11-20T07:00:00')];
    expect(totals(acts).distance).toBe(20000);
    const w = weekly(acts, Date.UTC(2026, 10, 22));
    expect(w.map((x) => x.count)).toEqual([1, 0, 1]);
  });

  it('rolling and median', () => {
    expect(rolling([2, 4, 6], 2)).toEqual([2, 3, 5]);
    expect(median([5, 1, 3, 2])).toBe(2.5);
  });

  it('streak survives an empty current week', () => {
    const acts = [run('2026-11-02T07:00:00'), run('2026-11-09T07:00:00')];
    const w = weekly(acts, Date.UTC(2026, 10, 17));
    expect(weekStreaks(w)).toEqual({ longest: 2, current: 2 });
  });

  it('year lines are cumulative', () => {
    const [y] = yearLines([run('2026-01-01T07:00:00'), run('2026-01-03T07:00:00')]);
    expect(y!.cum[0]).toBe(10000);
    expect(y!.cum[2]).toBe(20000);
    expect(y!.total).toBe(20000);
  });

  it('fitness rises with load and form goes negative after a big week', () => {
    const acts = Array.from({ length: 7 }, (_, i) => run(`2026-11-0${i + 1}T07:00:00`));
    const f = fitness(acts, Date.UTC(2026, 10, 7));
    const last = f[f.length - 1]!;
    expect(last.fitness).toBeGreaterThan(0);
    expect(last.form).toBeLessThan(0);
  });

  it('segment history flags running PRs', () => {
    const seg = (t: number) => [{ segmentId: 's', name: 's', time: t }];
    const h = segmentHistory(
      [
        run('2026-01-01T07:00:00', { segments: seg(600) }),
        run('2026-01-02T07:00:00', { segments: seg(620) }),
        run('2026-01-03T07:00:00', { segments: seg(590) }),
      ],
      's',
    );
    expect(h.map((x) => x.pr)).toEqual([true, false, true]);
  });
});

describe('geo', () => {
  it('climbing costs more than flat, gentle descent less', () => {
    expect(minettiCost(0.1)).toBeGreaterThan(minettiCost(0));
    expect(minettiCost(-0.1)).toBeLessThan(minettiCost(0));
  });

  it('GAP beats raw speed on a climb', () => {
    const profile = resampleProfile([0, 5000], [1300, 1800]);
    const v = gapSpeed(run('2026-01-01T07:00:00', { distance: 5000, moving: 2400, profile }))!;
    expect(v).toBeGreaterThan(5000 / 2400);
  });

  it('shapes carry no position or scale', () => {
    const a = shapeFromLatLng([
      [40.88, -111.86],
      [40.89, -111.85],
      [40.9, -111.87],
    ]);
    const b = shapeFromLatLng([
      [10.0, 20.0],
      [10.01, 20.01],
      [10.02, 19.99],
    ]);
    for (const [x, y] of a) {
      expect(Math.abs(x)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(y)).toBeLessThanOrEqual(0.5);
    }
    expect(a.length).toBe(b.length);
    expect(normalizeShape([])).toEqual([]);
  });
});

describe('sample data', () => {
  it('is deterministic and close to his real lifetime totals', () => {
    const a = sampleDataset();
    const b = sampleDataset();
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const t = totals(a.activities);
    expect(t.distance / 1609.344).toBeGreaterThan(6500);
    expect(t.distance / 1609.344).toBeLessThan(9500);
    expect(a.activities.every((x) => !('latlng' in x))).toBe(true);
  });
});

describe('format', () => {
  it('formats durations and paces', () => {
    expect(duration(3909)).toBe('1:05:09');
    expect(duration(2892)).toBe('48:12');
    expect(pace(581)).toBe('9:41');
    expect(pace(599.6)).toBe('10:00');
  });
});
