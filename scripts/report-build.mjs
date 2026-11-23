/**
 * Tells the Worker what stage this build is at, so the setup page can show
 * real progress and the Worker can email Ian when a build fails. Called from
 * the Workers Builds build and deploy commands:
 *
 *   node scripts/report-build.mjs building
 *   node scripts/report-build.mjs failed build
 *
 * It must never fail or slow a build itself: any error is printed and
 * swallowed, and the request gives up after five seconds.
 */
const [stage, step] = process.argv.slice(2);
const token = process.env.EXPORT_TOKEN;
const url = process.env.REPORT_URL ?? 'https://david-runs.imcb.dev/api/build-report';

if (!token) {
  console.log('report-build: no EXPORT_TOKEN, skipping');
} else {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ stage, step }),
      signal: AbortSignal.timeout(5000),
    });
    console.log(`report-build: ${stage}${step ? ` (${step})` : ''} -> ${res.status}`);
  } catch (e) {
    console.log(`report-build: could not report ${stage}: ${e}`);
  }
}
