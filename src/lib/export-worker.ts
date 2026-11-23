/// <reference lib="webworker" />
import { Unzip, UnzipInflate, strFromU8 } from 'fflate';
import { parseTrack, readActivitiesCsv, toActivity, type Track } from './export-parse';

/**
 * Runs off the main thread so the setup page stays responsive while a
 * multi-hundred-MB archive streams through. Only activities.csv and the track
 * files are ever decompressed; photos and everything else are skipped unread.
 * Each track is reduced to a profile and shape the moment it finishes, so
 * memory holds one file at a time, not the whole archive.
 */

type Msg =
  | { kind: 'progress'; read: number; total: number; tracks: number }
  | { kind: 'done'; activities: ReturnType<typeof toActivity>[]; skipped: number }
  | { kind: 'error'; message: string };

const post = (m: Msg) => (self as unknown as Worker).postMessage(m);

self.onmessage = async (e: MessageEvent<File>) => {
  try {
    await run(e.data);
  } catch (err) {
    post({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};

async function run(file: File) {
  const tracks = new Map<string, Track | null>();
  const pending: Promise<void>[] = [];
  let csv = '';
  const wanted = (n: string) =>
    n.endsWith('activities.csv') || /activities\/[^/]+\.(fit|gpx|tcx)(\.gz)?$/i.test(n);

  const uz = new Unzip();
  uz.register(UnzipInflate);
  uz.onfile = (f) => {
    if (!wanted(f.name)) return;
    const chunks: Uint8Array[] = [];
    f.ondata = (err, data, final) => {
      if (err) return;
      chunks.push(data);
      if (!final) return;
      const bytes = concat(chunks);
      if (f.name.endsWith('activities.csv')) csv = strFromU8(bytes);
      else {
        const key = f.name.slice(f.name.indexOf('activities/'));
        pending.push(parseTrack(key, bytes).then((t) => void tracks.set(key, t)));
      }
    };
    f.start();
  };

  const reader = file.stream().getReader();
  let read = 0;
  let lastPost = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) {
      uz.push(new Uint8Array(0), true);
      break;
    }
    uz.push(value);
    read += value.length;
    if (read - lastPost > 4 << 20) {
      lastPost = read;
      post({ kind: 'progress', read, total: file.size, tracks: tracks.size });
    }
  }
  await Promise.all(pending);
  if (!csv) throw new Error('No activities.csv in this file. Is it the Strava archive zip?');

  const rows = readActivitiesCsv(csv);
  const activities = rows.map((r) =>
    toActivity(r, r.filename ? (tracks.get(r.filename) ?? null) : null),
  );
  post({
    kind: 'done',
    activities,
    skipped: rows.filter((r) => !r.filename || !tracks.get(r.filename)).length,
  });
}

function concat(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}
