import { describe, expect, it } from 'vitest';
import { parseCsv, parseCsvDate, readActivitiesCsv, toActivity } from '../src/lib/export-parse';
import { mergeActivity } from '../src/lib/merge';
import { decodePolyline, fromSummary } from '../worker/src/strava';
import type { Activity } from '../src/lib/model';

describe('export CSV', () => {
  it('handles quotes, doubled quotes and newlines in fields', () => {
    expect(parseCsv('a,"b ""x"", y","c\nd"\n1,2,3')).toEqual([
      ['a', 'b "x", y', 'c\nd'],
      ['1', '2', '3'],
    ]);
  });

  it('parses Strava dates without relying on Date.parse', () => {
    expect(parseCsvDate('Nov 21, 2026, 4:23:00 PM').toISOString()).toBe('2026-11-21T16:23:00.000Z');
    expect(parseCsvDate('Jan 2, 2014, 12:05:09 AM').toISOString()).toBe('2014-01-02T00:05:09.000Z');
  });

  it('takes the later of duplicated columns (meters, not display units)', () => {
    const csv =
      'Activity ID,Activity Date,Activity Name,Activity Type,Elapsed Time,Distance,Filename,Elapsed Time,Moving Time,Distance,Elevation Gain,Average Heart Rate\n' +
      '123,"Nov 21, 2026, 4:23:00 PM",Grandeur,Run,3600,11.47,activities/123.fit.gz,3600,3300,18459.2,518.0,141.6\n';
    const [a] = readActivitiesCsv(csv);
    expect(a!.distance).toBeCloseTo(18459.2);
    expect(a!.moving).toBe(3300);
    const act = toActivity(a!, null);
    // No track file: assume Utah. 16:23 UTC is 09:23 MST.
    expect(act.start).toBe('2026-11-21T09:23:00');
    expect(act.hr).toBe(142);
  });
});

describe('Strava API mapping', () => {
  it('decodes the reference polyline from Google’s docs', () => {
    const pts = decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
    expect(pts).toEqual([
      [38.5, -120.2],
      [40.7, -120.95],
      [43.252, -126.453],
    ]);
  });

  it('keeps wall-clock start, marks races and never stores coordinates', () => {
    const a = fromSummary({
      id: 1,
      name: 'Ridge 50K',
      sport_type: 'TrailRun',
      start_date_local: '2026-09-27T06:00:00Z',
      distance: 50000,
      moving_time: 30000,
      elapsed_time: 32000,
      total_elevation_gain: 2600,
      workout_type: 1,
      map: { summary_polyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' },
    });
    expect(a.start).toBe('2026-09-27T06:00:00');
    expect(a.race).toBe(true);
    expect(JSON.stringify(a)).not.toMatch(/38\.5|120\.2|polyline/);
  });
});

describe('merge', () => {
  const base: Activity = {
    id: '1',
    name: 'Run',
    sport: 'Run',
    start: '2026-01-01T07:00:00',
    distance: 1,
    moving: 1,
    elapsed: 1,
    gain: 1,
    race: false,
  };
  it('API wins descriptive fields; an export never downgrades trail or race', () => {
    const api = {
      ...base,
      name: 'Grandeur',
      sport: 'TrailRun' as const,
      race: true,
      segments: [{ segmentId: 's', name: 's', time: 1 }],
    };
    const exp = {
      ...base,
      name: 'Morning Run',
      profile: [
        [0, 1],
        [1, 2],
      ] as [number, number][],
    };
    const m = mergeActivity(api, exp, 'export');
    expect(m.name).toBe('Grandeur');
    expect(m.sport).toBe('TrailRun');
    expect(m.race).toBe(true);
    expect(m.profile).toHaveLength(2);
    expect(m.segments).toHaveLength(1);
  });
  it('lets the API clear a race or trail tag it set before', () => {
    const was = { ...base, sport: 'TrailRun' as const, race: true };
    const m = mergeActivity(was, { ...base, sport: 'Run', race: false }, 'api');
    expect(m.sport).toBe('Run');
    expect(m.race).toBe(false);
  });
});

describe('track files', () => {
  it('reads GPX and TCX without a DOM (the parser runs in a Web Worker)', async () => {
    const { parseTrack } = await import('../src/lib/export-parse');
    const enc = new TextEncoder();
    const gpx = `<gpx><trk><trkseg>
      <trkpt lon="-111.86" lat="40.88"><ele>1400</ele></trkpt>
      <trkpt lat="40.89" lon="-111.85"><ele>1500.5</ele></trkpt>
    </trkseg></trk></gpx>`;
    const g = await parseTrack('activities/1.gpx', enc.encode(gpx));
    expect(g!.latlng).toEqual([
      [40.88, -111.86],
      [40.89, -111.85],
    ]);
    expect(g!.elev).toEqual([1400, 1500.5]);
    expect(g!.dist[1]).toBeGreaterThan(1000);
    const tcx = `  <TrainingCenterDatabase><Trackpoint><Position><LatitudeDegrees>40.1</LatitudeDegrees><LongitudeDegrees>-111.1</LongitudeDegrees></Position><AltitudeMeters>1300</AltitudeMeters><DistanceMeters>0</DistanceMeters></Trackpoint></TrainingCenterDatabase>`;
    const t = await parseTrack('activities/2.tcx', enc.encode(tcx));
    expect(t!.latlng).toEqual([[40.1, -111.1]]);
    expect(t!.elev).toEqual([1300]);
  });
});
