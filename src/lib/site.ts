import { loadDataset, today } from './data';
import type { Activity } from './model';
import {
  EVEREST_M,
  FT,
  MI,
  bestByYear,
  dayOf,
  efficiencyTrend,
  fitness,
  frequentSegments,
  gapTrend,
  hourHistogram,
  median,
  runs,
  segmentHistory,
  totals,
  vertRatioTrend,
  weekStreaks,
  weekly,
  yearLines,
  yearOf,
} from './stats';

/**
 * Everything the pages need, computed once per build. Astro renders each page
 * in the same process, so the memo saves recomputing the ~1,100-run history
 * for every one of ~1,100 run pages.
 */
let memo: ReturnType<typeof compute> | undefined;
export const site = () => (memo ??= compute());

function compute() {
  const data = loadDataset();
  const now = today(data);
  const all = runs(data.activities);
  const year = new Date(now).getUTCFullYear();
  const thisYear = all.filter((a) => yearOf(a) === year);
  const lastYear = all.filter((a) => yearOf(a) === year - 1);
  const dayOfYear = Math.floor((now - Date.UTC(year, 0, 1)) / 864e5);
  const lastYearToDate = lastYear.filter(
    (a) => dayOf(a.start) - Date.UTC(year - 1, 0, 1) <= dayOfYear * 864e5,
  );

  const weeks = weekly(all, now);
  const thisWeek = weeks[weeks.length - 1];
  const prior12 = weeks.slice(-13, -1);
  const typicalWeek = {
    distance: median(prior12.map((w) => w.distance)),
    gain: median(prior12.map((w) => w.gain)),
  };

  const life = totals(all);
  const first = all[0];

  // Biggest climbs, for the hero ridgeline: one per name so the layers differ.
  const seen = new Set<string>();
  const bigClimbs = [...all]
    .sort((a, b) => b.gain - a.gain)
    .filter((a) => {
      if (seen.has(a.name) || !a.profile) return false;
      seen.add(a.name);
      return true;
    })
    // Five runs per layer across the wider hero range.
    .slice(0, 25)
    .reverse();

  const fit = fitness(all, now);
  const fitYear = fit.slice(-365);

  const races = all.filter((a) => a.race).reverse();
  const longest = [...all].sort((a, b) => b.distance - a.distance).slice(0, 10);

  const bestNames = ['1 mile', '5k', '10k', 'Half-Marathon', 'Marathon', '50k'];
  const bests = bestNames
    .map((name) => ({ name, byYear: bestByYear(all, name) }))
    .filter((b) => b.byYear.size > 0);

  const segments = frequentSegments(all).map((s) => ({
    ...s,
    history: segmentHistory(all, s.id),
  }));

  const gear = data.gear
    .map((g) => ({ ...g, runs: all.filter((a) => a.gearId === g.id).length }))
    .sort((a, b) => b.distance - a.distance);

  return {
    data,
    now,
    year,
    dayOfYear,
    all,
    life,
    first,
    everests: life.gain / EVEREST_M,
    thisYear: totals(thisYear),
    lastYearToDate: totals(lastYearToDate),
    weeks,
    thisWeek,
    typicalWeek,
    streaks: weekStreaks(weeks),
    bigClimbs,
    fitYear,
    fitNow: fit[fit.length - 1],
    yearDistance: yearLines(all, 'distance'),
    yearGain: yearLines(all, 'gain'),
    gap: gapTrend(all),
    efficiency: efficiencyTrend(all),
    vertRatio: vertRatioTrend(all),
    hours: hourHistogram(all),
    races,
    longest,
    bests,
    segments,
    gear,
    recent: all.slice(-12).reverse(),
    byId: new Map<string, Activity>(all.map((a) => [a.id, a])),
    ftPerMile: life.gain / FT / (life.distance / MI),
  };
}
