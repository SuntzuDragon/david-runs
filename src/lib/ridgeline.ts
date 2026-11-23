import { area, curveLinear } from 'd3-shape';
import type { Activity } from './model';

/**
 * The woodblock mountain layers, shared by the home hero and the link-preview
 * image so both draw the same range from his real climbs. Back layers come
 * first (palest, farthest), the front one last (darkest).
 */
export interface RidgeLayer {
  d: string;
  edge: string;
  /** Token name, e.g. '--indigo'. */
  fill: string;
  names: string[];
}

/**
 * Which runs make the range: the biggest climbs, one per name so the layers
 * differ, five per layer. Smallest first, so the biggest land in front.
 */
export function ridgeRuns(all: Activity[]): Activity[] {
  const seen = new Set<string>();
  return [...all]
    .sort((a, b) => b.gain - a.gain)
    .filter((a) => {
      if (seen.has(a.name) || !a.profile) return false;
      seen.add(a.name);
      return true;
    })
    .slice(0, 25)
    .reverse();
}

const FILLS = ['--indigo-mist', '--indigo-pale', '--indigo-mid', '--indigo', '--sumi'];

export function ridgeline(runs: Activity[], W: number, H: number, layers = 5): RidgeLayer[] {
  const withProfiles = runs.filter((r) => r.profile && r.profile.length > 2);
  // Several runs end to end per layer, so each layer is a range with several
  // peaks instead of one smooth out-and-back hill.
  const groups = Array.from({ length: layers }, (_, i) =>
    withProfiles.filter((_, j) => j % layers === i),
  ).filter((g) => g.length > 0);

  return groups.map((group, i) => {
    // Each run takes an equal share of the width, whatever its real length,
    // is scaled to its own range, and is tapered to zero at both ends, so
    // neighbours meet in a valley instead of a cliff where one run finished
    // higher than the next one started.
    const pts: [number, number][] = [];
    group.forEach((r, k) => {
      const p = r.profile!;
      const total = p[p.length - 1]![0] || 1;
      const plo = Math.min(...p.map((x) => x[1]));
      const phi = Math.max(...p.map((x) => x[1]));
      const prel = phi - plo || 1;
      // Every other point: plenty at hero scale, and half the bytes.
      for (const [d, e] of p.filter((_, j) => j % 2 === 0 || j === p.length - 1)) {
        const t = d / total;
        const taper = Math.pow(Math.sin(Math.PI * t), 0.35);
        pts.push([
          (k + t) / group.length,
          ((e - plo) / prel) * taper * (0.75 + 0.25 * ((k + i) % 2)),
        ]);
      }
    });
    // Far layers sit high and low-contrast, the near one is darkest and lowest.
    const depth = i / Math.max(1, groups.length - 1);
    const base = H * (0.5 + depth * 0.36);
    const amp = H * (0.34 + depth * 0.1);
    const flip = i % 2 === 1;
    const gen = area<[number, number]>()
      .x(([t]) => {
        // Stagger each layer sideways so valleys don't stack into one column.
        const x = t * (W * 1.2167) - W * 0.1083 + (((i * 0.37) % 1) - 0.5) * W * 0.175;
        return flip ? W - x : x;
      })
      .y0(H)
      .y1(([, e]) => base - e * amp)
      // Straight segments keep the carved, slightly faceted edge of a woodblock.
      .curve(curveLinear)
      .digits(1);
    return {
      d: gen(pts) ?? '',
      edge: gen.lineY1()(pts) ?? '',
      fill: FILLS[FILLS.length - groups.length + i] ?? '--indigo',
      names: group.map((g) => g.name),
    };
  });
}
