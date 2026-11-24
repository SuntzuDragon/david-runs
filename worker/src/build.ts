import { EmailMessage } from 'cloudflare:email';
import { getKv, putKv } from './store';
import type { Env } from './types';

/**
 * Where the latest site build is. Cloudflare's builds API only accepts
 * user-owned tokens, so instead the build reports on itself: the build and
 * deploy commands call scripts/report-build.mjs at each stage (authenticated
 * with EXPORT_TOKEN, which the build already has). "live" is never reported;
 * the setup page sees that from /build.json catching up.
 */
export type Stage = 'queued' | 'building' | 'deploying' | 'done' | 'failed';

export interface BuildState {
  stage: Stage;
  /** When this stage began, ms. */
  at: number;
  why?: string;
  /** Which step failed, from the report. */
  step?: string;
  /** Set once the failure email has gone out, so it goes out once. */
  alerted?: boolean;
}

/**
 * A build that has said nothing for this long is treated as failed. Queued
 * gets longer: on the free plan an account runs one build at a time, so it
 * can wait behind another project's build without anything being wrong.
 */
const SILENT_MS = 10 * 60_000;
const QUEUED_MS = 30 * 60_000;

export async function getBuild(env: Env): Promise<BuildState | null> {
  const b = await getKv<BuildState>(env, 'build');
  if (b && (b.stage === 'queued' || b.stage === 'building' || b.stage === 'deploying')) {
    if (Date.now() - b.at > (b.stage === 'queued' ? QUEUED_MS : SILENT_MS)) {
      const failed: BuildState = { ...b, stage: 'failed', step: `went silent while ${b.stage}` };
      await putKv(env, 'build', failed);
      return failed;
    }
  }
  return b;
}

export async function setStage(env: Env, stage: Stage, extra: Partial<BuildState> = {}) {
  const prev = await getKv<BuildState>(env, 'build');
  const next: BuildState = { ...extra, stage, at: Date.now() };
  // One email per breakage, not per retry: the alert flag survives retries
  // and only a build that finishes clears it.
  if (stage !== 'done' && prev?.alerted) next.alerted = true;
  await putKv(env, 'build', next);
  return next;
}

/** Email Ian once per failed build. Silent no-op without the binding. */
export async function alertIfFailed(env: Env) {
  const b = await getBuild(env);
  if (!b || b.stage !== 'failed' || b.alerted || !env.ALERT || !env.ALERT_EMAIL) return;
  const from = 'david-runs@imcb.dev';
  const body = [
    `From: David Runs <${from}>`,
    `To: ${env.ALERT_EMAIL}`,
    'Subject: David Runs: a site rebuild failed',
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@imcb.dev>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    '',
    `A rebuild of david-runs.imcb.dev failed (${b.step ?? 'unknown step'}).`,
    `It was started for: ${b.why ?? 'a code push'}.`,
    '',
    'The live site still shows the previous version. Build logs:',
    'https://dash.cloudflare.com/?to=/:account/workers/services/view/david-runs/production/builds',
  ].join('\r\n');
  try {
    await env.ALERT.send(new EmailMessage(from, env.ALERT_EMAIL, body));
    await putKv(env, 'build', { ...b, alerted: true });
  } catch (e) {
    console.error('alert email failed', e);
  }
}

/**
 * What the live site was built from, read from the deployed /build.json. Lets
 * the cron notice the site is behind the database with nothing running, and
 * start a rebuild instead of leaving the status stuck.
 */
export async function liveDataAt(env: Env): Promise<number> {
  try {
    const res = await env.ASSETS.fetch(new Request(`${env.SITE_URL}/build.json`));
    if (!res.ok) return 0;
    const b = (await res.json()) as { dataAt: string; sample: boolean };
    return b.sample ? 0 : Date.parse(b.dataAt);
  } catch {
    return 0;
  }
}
