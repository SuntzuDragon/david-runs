import { gunzipSync, strFromU8 } from 'fflate';
import type { Activity, Sport } from './model';
import { resampleProfile, shapeFromLatLng } from './geo';

/**
 * Turns Strava's "Download your account" archive into Activity records, in
 * the browser. activities.csv gives the numbers; each original track file
 * (FIT, GPX or TCX, often gzipped) gives the elevation profile, the route
 * shape and the true local start time. Coordinates are reduced to a shape
 * here and never leave the browser.
 */

/** RFC 4180-ish CSV: quoted fields, doubled quotes, newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export interface CsvActivity {
  id: string;
  name: string;
  type: string;
  /** UTC, as Strava writes it in the CSV. */
  dateUtc: Date;
  distance: number;
  moving: number;
  elapsed: number;
  gain: number;
  hr?: number;
  maxHr?: number;
  filename?: string;
}

/**
 * activities.csv repeats some headers ("Distance" in display units, then
 * again in meters; "Elapsed Time" and "Max Heart Rate" twice). The later
 * column is the precise one when it has a value, but it is often empty
 * (whole years of max heart rate), so take the last copy that isn't.
 */
export function readActivitiesCsv(text: string): CsvActivity[] {
  const [header, ...rows] = parseCsv(text.replace(/^﻿/, ''));
  if (!header) return [];
  const cols = new Map<string, number[]>();
  header.forEach((h, i) => cols.set(h.trim(), [...(cols.get(h.trim()) ?? []), i]));
  const get = (r: string[], name: string, lastOnly = false) => {
    const idx = cols.get(name) ?? [];
    for (let j = idx.length - 1; j >= (lastOnly ? idx.length - 1 : 0); j--) {
      const v = (r[idx[j]!] ?? '').trim();
      if (v) return v;
    }
    return '';
  };
  const num = (s: string) => {
    const n = parseFloat(s.replace(/,/g, ''));
    return Number.isFinite(n) ? n : 0;
  };
  return rows
    .filter((r) => get(r, 'Activity ID'))
    .map((r) => {
      const hr = num(get(r, 'Average Heart Rate'));
      const maxHr = num(get(r, 'Max Heart Rate'));
      return {
        id: get(r, 'Activity ID'),
        name: get(r, 'Activity Name'),
        type: get(r, 'Activity Type'),
        dateUtc: parseCsvDate(get(r, 'Activity Date')),
        // The first Distance column is km (display units): never fall back to it.
        distance: num(get(r, 'Distance', true)),
        moving: num(get(r, 'Moving Time')) || num(get(r, 'Elapsed Time')),
        elapsed: num(get(r, 'Elapsed Time')),
        gain: num(get(r, 'Elevation Gain')),
        ...(hr ? { hr: Math.round(hr) } : {}),
        ...(maxHr ? { maxHr: Math.round(maxHr) } : {}),
        filename: get(r, 'Filename') || undefined,
      };
    })
    .filter((a) => !Number.isNaN(a.dateUtc.getTime()));
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * "Nov 21, 2026, 4:23:00 PM" in UTC. Parsed by hand because Safari's Date
 * parser rejects this format and returns Invalid Date.
 */
export function parseCsvDate(s: string): Date {
  const m = s.match(/([A-Za-z]{3})\w* (\d{1,2}), (\d{4}),? (\d{1,2}):(\d{2}):(\d{2})\s*([AP]M)?/i);
  if (!m) return new Date(Number.NaN);
  let h = +m[4]!;
  const pm = m[7]?.toUpperCase() === 'PM';
  if (m[7]) h = (h % 12) + (pm ? 12 : 0);
  return new Date(Date.UTC(+m[3]!, MON.indexOf(m[1]!.slice(0, 3)), +m[2]!, h, +m[5]!, +m[6]!));
}

export interface Track {
  dist: number[];
  elev: number[];
  latlng: [number, number][];
  /** Wall-clock local start, ISO without offset, when the file knows it. */
  localStart?: string;
}

const FIT_EPOCH = 631065600;
const SEMI = 180 / 2 ** 31;

async function parseFit(bytes: Uint8Array): Promise<Track> {
  const { Decoder, Stream } = await import('@garmin/fitsdk');
  const { messages } = new Decoder(Stream.fromByteArray(bytes)).read();
  const recs = (messages.recordMesgs ?? []) as {
    distance?: number;
    enhancedAltitude?: number;
    altitude?: number;
    positionLat?: number;
    positionLong?: number;
  }[];
  const t: Track = { dist: [], elev: [], latlng: [] };
  for (const r of recs) {
    const e = r.enhancedAltitude ?? r.altitude;
    if (r.distance != null && e != null) {
      t.dist.push(r.distance);
      t.elev.push(e);
    }
    if (r.positionLat != null && r.positionLong != null)
      t.latlng.push([r.positionLat * SEMI, r.positionLong * SEMI]);
  }
  const act = (messages.activityMesgs ?? [])[0] as { localTimestamp?: number } | undefined;
  const sess = (messages.sessionMesgs ?? [])[0] as
    { startTime?: Date; totalElapsedTime?: number } | undefined;
  if (act?.localTimestamp && sess?.startTime) {
    // local_timestamp is the activity *end* in local time; shift by the
    // offset between it and the UTC end to get the local start.
    const endUtc = sess.startTime.getTime() / 1000 + (sess.totalElapsedTime ?? 0);
    const offset = act.localTimestamp + FIT_EPOCH - endUtc;
    t.localStart = isoLocal(new Date((sess.startTime.getTime() / 1000 + offset) * 1000));
  }
  return t;
}

/**
 * GPX and TCX by pattern rather than DOMParser, which does not exist inside a
 * Web Worker (where this runs). Tags may carry a namespace prefix.
 */
function parseXmlTrack(text: string, kind: 'gpx' | 'tcx'): Track {
  const t: Track = { dist: [], elev: [], latlng: [] };
  const tag = (body: string, name: string) =>
    body.match(new RegExp(`<(?:\\w+:)?${name}>\\s*([^<]+?)\\s*</(?:\\w+:)?${name}>`))?.[1];
  if (kind === 'gpx') {
    let d = 0;
    let prev: [number, number] | undefined;
    for (const m of text.matchAll(/<(?:\w+:)?trkpt\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?trkpt>/g)) {
      const lat = m[1]!.match(/lat="([^"]+)"/)?.[1];
      const lon = m[1]!.match(/lon="([^"]+)"/)?.[1];
      if (!lat || !lon) continue;
      const ll: [number, number] = [+lat, +lon];
      if (prev) d += haversine(prev, ll);
      prev = ll;
      t.latlng.push(ll);
      const ele = tag(m[2]!, 'ele');
      if (ele) {
        t.dist.push(d);
        t.elev.push(+ele);
      }
    }
  } else {
    for (const m of text.matchAll(/<(?:\w+:)?Trackpoint>([\s\S]*?)<\/(?:\w+:)?Trackpoint>/g)) {
      const body = m[1]!;
      const lat = tag(body, 'LatitudeDegrees');
      const lng = tag(body, 'LongitudeDegrees');
      if (lat && lng) t.latlng.push([+lat, +lng]);
      const alt = tag(body, 'AltitudeMeters');
      const dist = tag(body, 'DistanceMeters');
      if (alt && dist) {
        t.dist.push(+dist);
        t.elev.push(+alt);
      }
    }
  }
  return t;
}

export async function parseTrack(name: string, raw: Uint8Array): Promise<Track | null> {
  const bytes = name.endsWith('.gz') ? gunzipSync(raw) : raw;
  const base = name.replace(/\.gz$/, '').toLowerCase();
  try {
    if (base.endsWith('.fit')) return await parseFit(bytes);
    // TCX files from some watches start with whitespace that breaks XML parsing.
    if (base.endsWith('.gpx')) return parseXmlTrack(strFromU8(bytes).trimStart(), 'gpx');
    if (base.endsWith('.tcx')) return parseXmlTrack(strFromU8(bytes).trimStart(), 'tcx');
  } catch {
    // A corrupt file costs one run its profile, not the whole import.
  }
  return null;
}

const SPORTS: Record<string, Sport> = {
  Run: 'Run',
  'Trail Run': 'TrailRun',
  'Virtual Run': 'Run',
  Hike: 'Hike',
  Walk: 'Walk',
};

/** CSV row + its track → the Activity the Worker stores. No coordinates survive. */
export function toActivity(c: CsvActivity, track: Track | null): Activity {
  return {
    id: c.id,
    name: c.name,
    sport: SPORTS[c.type] ?? 'Other',
    start: track?.localStart ?? utcToUtah(c.dateUtc),
    distance: Math.round(c.distance),
    moving: Math.round(c.moving),
    elapsed: Math.round(c.elapsed),
    gain: Math.round(c.gain),
    ...(c.hr ? { hr: c.hr } : {}),
    ...(c.maxHr ? { maxHr: c.maxHr } : {}),
    race: false,
    ...(track && track.dist.length > 1 ? { profile: resampleProfile(track.dist, track.elev) } : {}),
    ...(track && track.latlng.length > 1 ? { shape: shapeFromLatLng(track.latlng) } : {}),
  };
}

/** Without a track file, assume Utah: he runs from home almost always. */
function utcToUtah(d: Date): string {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Denver',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? '00';
  return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}:${g('second')}`;
}

function isoLocal(d: Date): string {
  return d.toISOString().slice(0, 19);
}

function haversine([a1, o1]: [number, number], [a2, o2]: [number, number]): number {
  const R = 6371000;
  const r = Math.PI / 180;
  const da = (a2 - a1) * r;
  const dn = (o2 - o1) * r;
  const h = Math.sin(da / 2) ** 2 + Math.cos(a1 * r) * Math.cos(a2 * r) * Math.sin(dn / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
