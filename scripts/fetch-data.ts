/**
 * Pulls the real dataset from the Worker before `astro build`. Without
 * EXPORT_TOKEN (local dev, pull requests) it does nothing and the build uses
 * the seeded sample, so a PR can never leak or depend on his real data. An
 * export with no runs builds the welcome page instead (see isEmpty).
 */
import { mkdirSync, writeFileSync } from 'node:fs';

const token = process.env.EXPORT_TOKEN;
const url = process.env.EXPORT_URL ?? 'https://david-runs.imcb.dev/api/export';

if (!token) {
  console.log('fetch-data: no EXPORT_TOKEN, building with sample data');
  process.exit(0);
}

const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
if (!res.ok) {
  // Fail loudly: deploying the sample over his real site would be worse than not deploying.
  console.error(`fetch-data: ${res.status} ${await res.text()}`);
  process.exit(1);
}
const body = await res.text();
const data = JSON.parse(body) as { activities: unknown[] };
mkdirSync('data', { recursive: true });
writeFileSync('data/activities.json', body);
console.log(`fetch-data: ${data.activities.length} activities`);
