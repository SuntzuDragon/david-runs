import { existsSync, readFileSync } from 'node:fs';
import type { Dataset } from './model';
import { sampleDataset } from './sample';

/**
 * Build-time data source. scripts/fetch-data.ts writes data/activities.json
 * from the Worker's /api/export before the build; when it is absent (local dev,
 * CI on a PR, or before Dad has connected) the seeded sample stands in.
 */
let cached: Dataset | undefined;

export function loadDataset(): Dataset {
  if (cached) return cached;
  const path = new URL('../../data/activities.json', import.meta.url);
  if (existsSync(path)) {
    const d = JSON.parse(readFileSync(path, 'utf8')) as Dataset;
    if (d.activities.length > 0) {
      d.activities.sort((a, b) => a.start.localeCompare(b.start));
      cached = d;
      return d;
    }
  }
  cached = sampleDataset();
  return cached;
}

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
