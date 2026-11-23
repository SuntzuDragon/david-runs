import type { APIRoute } from 'astro';
import { site } from '../lib/site';

/**
 * What this deployed build contains. The setup page compares it with the
 * database to say whether the live site is up to date, rebuilding, or behind,
 * without needing any API access to Cloudflare's build system.
 */
export const GET: APIRoute = () => {
  const s = site();
  return new Response(
    JSON.stringify({
      builtAt: new Date().toISOString(),
      dataAt: s.data.generatedAt,
      sample: s.data.sample,
      runs: s.all.length,
      newest: s.all[s.all.length - 1]?.start ?? null,
    }),
    { headers: { 'content-type': 'application/json' } },
  );
};
