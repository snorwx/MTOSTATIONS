// Collects Ontario 511's current road conditions through its documented API (https://511on.ca/developers/doc),
// which needs a developer key (the ON511_KEY secret) and is not readable from a website. The data set is published
// under the Open Government Licence - Ontario (https://data.ontario.ca/dataset/road-conditions).
// The API has no forecast driving conditions, and allows ten calls a minute; this makes one a round.
// When the call fails nothing is written, so the file published last stays, with its own time of reading.
// Run by hand: ON511_KEY=... node scripts/build-roads-on.mjs [output file]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'out/roads-on.json');

/** Google's encoded polyline as [lon, lat] pairs. */
export function unpack(text) {
  const pts = [];
  let at = 0;
  let lat = 0;
  let lon = 0;
  const next = () => {
    let shift = 0;
    let all = 0;
    let b;
    do {
      b = text.charCodeAt(at++) - 63;
      all |= (b & 31) << shift;
      shift += 5;
    } while (b >= 32 && at < text.length);
    return all & 1 ? ~(all >> 1) : all >> 1;
  };
  while (at < text.length) {
    lat += next();
    lon += next();
    pts.push([lon / 1e5, lat / 1e5]);
  }
  return pts;
}

/** Drops points that sit within `far` degrees of the line through their neighbours (Douglas-Peucker). */
export function thin(pts, far = 0.0002) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const todo = [[0, pts.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop();
    const [ax, ay] = pts[a];
    const dx = pts[b][0] - ax;
    const dy = pts[b][1] - ay;
    const len = dx * dx + dy * dy;
    let worst = 0;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i][0] - ax;
      const py = pts[i][1] - ay;
      const u = len ? Math.max(0, Math.min(1, (px * dx + py * dy) / len)) : 0;
      const d = Math.hypot(px - u * dx, py - u * dy);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > far) {
      keep[at] = 1;
      todo.push([a, at], [at, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** The API's list as the published file's road list; a segment without a line is left out and counted. */
export function shape(list) {
  const roads = [];
  let lost = 0;
  for (const r of list) {
    const lines = (Array.isArray(r.EncodedPolyline) ? r.EncodedPolyline : [r.EncodedPolyline]).filter((x) => typeof x === 'string' && x);
    const cond = (Array.isArray(r.Condition) ? r.Condition : [r.Condition]).filter((x) => typeof x === 'string' && x);
    let drew = false;
    for (const line of lines) {
      const pts = thin(unpack(line)).map((p) => [Math.round(p[0] * 1e4) / 1e4, Math.round(p[1] * 1e4) / 1e4]);
      if (pts.length < 2 || pts.some((p) => !(Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90))) continue;
      drew = true;
      roads.push({
        name: String(r.RoadwayName ?? ''),
        where: String(r.LocationDescription ?? ''),
        region: String(r.Region ?? ''),
        condition: cond,
        visibility: typeof r.Visibility === 'string' ? r.Visibility : '',
        drifting: typeof r.Drifting === 'string' ? r.Drifting : '',
        // the API gives seconds; kept as milliseconds, or null when it gives none
        updated: Number.isFinite(r.LastUpdated) && r.LastUpdated > 0 ? r.LastUpdated * 1000 : null,
        pts,
      });
    }
    if (!drew) lost++;
  }
  return { roads, lost };
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const key = process.env.ON511_KEY;
  if (!key) {
    console.log('ON511_KEY is not set: Ontario road conditions not collected');
    process.exit(0);
  }
  const now = Date.now();
  let list;
  try {
    const res = await fetch(`https://511on.ca/api/v3/get/roadconditions?format=json&lang=en&key=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(40_000) });
    const text = await res.text();
    // the address holds the key, so only the status and the start of the answer are ever printed
    if (!res.ok) throw new Error(`answered ${res.status}: ${text.slice(0, 120).replaceAll(key, '***')}`);
    list = JSON.parse(text);
  } catch (e) {
    throw new Error(`Ontario 511 road conditions: ${String(e?.message ?? e).replaceAll(key, '***')}`);
  }
  if (!Array.isArray(list) || !list.length) throw new Error('Ontario 511 road conditions came back empty');
  const { roads, lost } = shape(list);
  if (!roads.length) throw new Error('Ontario 511 road conditions had no road lines');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(
    out,
    JSON.stringify({
      built: now,
      source: 'Ontario Ministry of Transportation, Ontario 511',
      licence: 'Open Government Licence - Ontario',
      url: 'https://data.ontario.ca/dataset/road-conditions',
      roads,
    }),
  );
  const words = [...new Set(roads.flatMap((r) => r.condition))];
  console.log(`${roads.length} Ontario road lines from ${list.length} segments (${lost} without a line) written to ${out}`);
  console.log(`conditions: ${words.join(' | ')}`);
  console.log(`visibility: ${[...new Set(roads.map((r) => r.visibility))].join(' | ')}; drifting: ${[...new Set(roads.map((r) => r.drifting))].join(' | ')}`);
}
