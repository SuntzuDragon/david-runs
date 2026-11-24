import { FT, MI } from './stats';

/** Display formatting. US units: he thinks in miles and feet. */

const nf0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 });

export const miles = (m: number, digits: 0 | 1 = 1) => (digits ? nf1 : nf0).format(m / MI);
export const feet = (m: number) => nf0.format(m / FT);
export const num = (n: number) => nf0.format(n);

/** 1:05:09 or 48:12. */
export function duration(s: number): string {
  s = Math.round(s);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(sec)}` : `${m}:${p(sec)}`;
}

/** "312h" for big totals, where minutes are noise. */
export const hours = (s: number) => `${nf0.format(s / 3600)}h`;

/** Pace from seconds-per-mile: 9:41. */
export function pace(secPerMile: number): string {
  // A run with no distance has no pace: never print "Infinity:NaN".
  if (!Number.isFinite(secPerMile) || secPerMile <= 0) return '·';
  const m = Math.floor(secPerMile / 60);
  const s = Math.round(secPerMile % 60);
  return s === 60 ? `${m + 1}:00` : `${m}:${String(s).padStart(2, '0')}`;
}

export const paceOf = (distance: number, moving: number) => pace(moving / (distance / MI));

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Nov 21, 2026" from an ISO local string, without touching timezones. */
export function date(start: string, withYear = true): string {
  const s = `${MONTHS[+start.slice(5, 7) - 1]} ${+start.slice(8, 10)}`;
  return withYear ? `${s}, ${start.slice(0, 4)}` : s;
}

export function timeOfDay(start: string): string {
  const h = +start.slice(11, 13);
  const m = start.slice(14, 16);
  return `${h % 12 || 12}:${m} ${h < 12 ? 'am' : 'pm'}`;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const weekday = (start: string) =>
  DAYS[
    new Date(Date.UTC(+start.slice(0, 4), +start.slice(5, 7) - 1, +start.slice(8, 10))).getUTCDay()
  ]!;
