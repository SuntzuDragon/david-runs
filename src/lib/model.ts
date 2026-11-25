/**
 * The one shape every run takes, whichever way it arrived (Strava API sync,
 * the bulk-export upload, or the sample generator). Units are SI throughout;
 * conversion to miles and feet happens only at display time in format.ts.
 *
 * Deliberately absent: coordinates. No latlng, no start point, no polyline.
 * Many of his runs start at the house, so anything that could be put on a map
 * is reduced to an abstract shape before it is ever stored. See shape below.
 */
export interface Activity {
  /** Strava activity id as a string (ids exceed 2^53 in a few years). */
  id: string;
  name: string;
  sport: Sport;
  /** Local wall-clock start, ISO without offset, e.g. 2026-11-21T09:23:00. */
  start: string;
  /** Meters. */
  distance: number;
  /** Seconds. */
  moving: number;
  /** Seconds. */
  elapsed: number;
  /** Meters climbed. */
  gain: number;
  /** Average heart rate, bpm. */
  hr?: number;
  maxHr?: number;
  /** Strava workout_type 1 (race) for runs. */
  race: boolean;
  gearId?: string;
  kudos?: number;
  /** [distance m, elevation m] pairs, resampled to at most PROFILE_POINTS. */
  profile?: [number, number][];
  /**
   * Route silhouette: points in a unit box centered on 0,0, longest side 1,
   * north-up, with no scale or position information. Enough to recognise a
   * loop or an out-and-back, not enough to find a house.
   */
  shape?: [number, number][];
  /** Per-mile splits where known. */
  splits?: Split[];
  /** Strava best efforts (fastest 1 mi, 5K, ...) inside this activity. */
  bests?: Effort[];
  /** Segment efforts on his named home climbs. */
  segments?: SegmentEffort[];
}

export type Sport = 'TrailRun' | 'Run' | 'Hike' | 'Walk' | 'Other';

export interface Split {
  /** Meters covered in this split (the last one is usually short). */
  distance: number;
  /** Seconds. */
  moving: number;
  /** Net elevation change, meters. */
  elev: number;
  /** Strava's average speed for the split, m/s: its pace, to the second. */
  speed?: number;
  /** Strava's grade-adjusted speed for the split, m/s. */
  gap?: number;
  hr?: number;
}

export interface Effort {
  /** Strava's best-effort name: '1 mile', '5K', 'Half-Marathon', '50k', ... */
  name: string;
  /** Seconds. */
  time: number;
}

export interface SegmentEffort {
  segmentId: string;
  name: string;
  /** Seconds. */
  time: number;
  /** Segment's average grade, percent. Missing on efforts saved before it was kept. */
  grade?: number;
}

export interface Gear {
  id: string;
  name: string;
  /** Meters, as Strava reports it (includes runs we may not have). */
  distance: number;
  retired: boolean;
}

export interface Dataset {
  athlete: { name: string; city?: string; stravaId?: string };
  gear: Gear[];
  activities: Activity[];
  /** True when built from the generator, so the site can say so. */
  sample: boolean;
  /** ISO time the data was produced. */
  generatedAt: string;
}

export const PROFILE_POINTS = 96;
export const SHAPE_POINTS = 64;

export const isRun = (a: Activity) => a.sport === 'TrailRun' || a.sport === 'Run';
