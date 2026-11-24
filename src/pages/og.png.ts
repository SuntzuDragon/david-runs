import type { APIRoute } from 'astro';
import { join } from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { site } from '../lib/site';
import { isEmpty } from '../lib/data';
import { sampleDataset } from '../lib/sample';
import { isRun } from '../lib/model';
import { ridgeRuns, ridgeline } from '../lib/ridgeline';
import { SEAL_PATH, SEAL_TRANSFORM } from '../lib/seal-path';
import { feet, miles, num } from '../lib/format';

/**
 * The link-preview card iMessage, Slack and friends show when the URL is
 * shared. Rendered once at build time, so it always carries the current
 * totals. 1200x630 is the size every unfurler crops well.
 *
 * An SVG can't read the site's CSS custom properties, so the palette is the
 * tokens from global.css converted to hex.
 */
const C: Record<string, string> = {
  '--paper': '#f6efe3',
  '--paper-edge': '#dccfbc',
  '--sumi': '#18202b',
  '--sumi-soft': '#48505e',
  '--indigo': '#224271',
  '--indigo-mid': '#53749d',
  '--indigo-pale': '#99b1ca',
  '--indigo-mist': '#c4d3e1',
  '--persimmon': '#d96533',
  '--vermilion': '#c43922',
};

// From the project root: at build time this module runs from a bundled chunk,
// so a path relative to import.meta.url would point inside dist.
const font = (f: string) => join(process.cwd(), 'src/og', f);

export const GET: APIRoute = () => {
  const W = 1200;
  const H = 630;
  const ridgeH = 300;
  const shippori = 'font-family="Shippori Mincho B1 ExtraBold" font-weight="800"';
  const inter = 'font-family="Inter Tight" font-weight="600"';
  let climbs;
  let text;
  if (isEmpty()) {
    // No runs yet: the sample's mountains as scenery, and no numbers at all,
    // so a link shared before setup never shows made-up totals.
    climbs = ridgeRuns(sampleDataset().activities.filter(isRun));
    text = `<text x="68" y="290" ${shippori} font-size="92" fill="${C['--sumi']}">Miles and mountains.</text>
  <text x="72" y="342" ${inter} font-size="30" fill="${C['--sumi-soft']}">A trail runner’s years in numbers.</text>`;
  } else {
    const s = site();
    climbs = s.bigClimbs;
    const since = s.first?.start.slice(0, 4) ?? '';
    // From his Strava profile, so escape it before it goes into the SVG.
    const city = (s.data.athlete.city ?? 'Utah')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    text = `<text x="72" y="196" ${inter} font-size="22" letter-spacing="3" fill="${C['--sumi-soft']}">${city.toUpperCase()} · RUNNING SINCE ${since}</text>
  <text x="68" y="290" ${shippori} font-size="92" fill="${C['--sumi']}">${feet(s.life.gain)} feet up.</text>
  <text x="72" y="342" ${inter} font-size="30" fill="${C['--sumi-soft']}">${s.everests.toFixed(1)} Everests · ${num(s.life.count)} runs · ${miles(s.life.distance, 0)} miles</text>`;
  }
  const layers = ridgeline(climbs, W, ridgeH);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="${C['--paper']}"/>
  <circle cx="${W * 0.8}" cy="${H - ridgeH + 40}" r="54" fill="${C['--persimmon']}"/>
  <g transform="translate(0 ${H - ridgeH})">
    ${layers
      .map(
        (l) =>
          `<path d="${l.d}" fill="${C[l.fill] ?? C['--indigo']}"/><path d="${l.edge}" fill="none" stroke="${C['--paper']}" stroke-opacity="0.35" stroke-width="1.5"/>`,
      )
      .join('')}
  </g>
  <g transform="translate(72 64) rotate(-3 32 32)">
    <rect width="64" height="64" rx="7" fill="${C['--vermilion']}"/>
    <path transform="${SEAL_TRANSFORM}" fill="${C['--paper']}" d="${SEAL_PATH}"/>
  </g>
  <text x="156" y="108" ${shippori} font-size="40" fill="${C['--sumi']}">David Runs</text>
  ${text}
</svg>`;

  const png = new Resvg(svg, {
    font: {
      fontFiles: [font('shippori-800.ttf'), font('shippori-500.ttf'), font('inter-tight-600.ttf')],
      loadSystemFonts: false,
      defaultFontFamily: 'Inter Tight',
    },
  })
    .render()
    .asPng();
  return new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } });
};
