// Collects Ontario 511's forecast driving conditions (four three-hour periods, about the next twelve hours) into one file.
// Ontario 511 does not let another website read these, and each period is a 3.5 MB file that is mostly repeated
// page markup, so the scheduled job (.github/workflows/mto.yml) reads them once for everybody and keeps the road
// lines, the ministry's own wording for each period and the period's times.
// Run by hand: node scripts/build-roads.mjs [output file]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'out/roads-on.json');
const PERIODS = ['CurrentForecast', 'ShortTermForecast', 'MediumTermForecast', 'LongTermForecast'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const ZONES = { EST: -5, EDT: -4, CST: -6, CDT: -5 };

/** "December 6, 2026 extends to December 7, 2026" + "22:00 - 01:00" + "EST" as [from, to] in epoch ms. */
export function span(date, timeframe, zone) {
  const d = /([A-Za-z]+) (\d+), (\d{4})/.exec(date ?? '');
  const t = /(\d\d):(\d\d)\s*-\s*(\d\d):(\d\d)/.exec(timeframe ?? '');
  const month = d ? MONTHS.indexOf(d[1].toLowerCase()) : -1;
  if (!d || !t || month < 0 || !(zone in ZONES)) return null;
  const from = Date.UTC(+d[3], month, +d[2], +t[1] - ZONES[zone], +t[2]);
  let to = Date.UTC(+d[3], month, +d[2], +t[3] - ZONES[zone], +t[4]);
  // a period that ends past midnight ends the next day
  if (to <= from) to += 864e5;
  return [from, to];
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

async function read(name) {
  for (let go = 0; ; go++) {
    try {
      const res = await fetch(`https://511on.ca/NoSession/GetGeoJson?name=${name}`, { headers: { 'user-agent': 'Mozilla/5.0 (OrageWX station collector)' }, signal: AbortSignal.timeout(40_000) });
      if (!res.ok) throw new Error(`${name} answered ${res.status}`);
      const json = await res.json();
      if (!Array.isArray(json.features) || !json.features.length) throw new Error(`${name} came back empty`);
      return json.features;
    } catch (e) {
      // every period must arrive: a file missing one would show an older period's forecast in its place
      if (go === 1) throw e;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const now = Date.now();
  const sets = await Promise.all(PERIODS.map(read));
  const place = (f) => />From ([^<]+)</.exec(f.properties?.description ?? '')?.[1]?.trim() ?? '';
  const key = (f) => `${f.properties?.name}|${place(f)}|${f.geometry?.coordinates?.length}|${f.geometry?.coordinates?.[0]}`;
  // a segment is matched across the four periods by its road, its stretch and its line, not by its position in the file
  const later = sets.slice(1).map((set) => new Map(set.map((f) => [key(f), f])));
  const roads = [];
  const periods = PERIODS.map(() => null);
  for (const f of sets[0]) {
    if (f.geometry?.type !== 'LineString') continue;
    const each = [f, ...later.map((m) => m.get(key(f)))];
    const forecast = each.map((x) => (typeof x?.properties?.forecast === 'string' ? x.properties.forecast : null));
    each.forEach((x, i) => {
      const s = x && span(x.properties.date, x.properties.timeframe, x.properties.timezone);
      if (!s) forecast[i] = null;
      else if (!periods[i]) periods[i] = s;
      // a segment whose period is not the same three hours as the others' is left without a forecast rather than mislabelled
      else if (s[0] !== periods[i][0] || s[1] !== periods[i][1]) forecast[i] = null;
    });
    roads.push({
      name: f.properties.name ?? '',
      where: place(f),
      region: f.properties.region ?? '',
      forecast,
      pts: thin(f.geometry.coordinates).map((p) => [Math.round(p[0] * 1e4) / 1e4, Math.round(p[1] * 1e4) / 1e4]),
    });
  }
  if (!roads.length || periods.some((p) => !p)) throw new Error('Ontario 511 forecast could not be read');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ built: now, source: 'Ontario Ministry of Transportation, Ontario 511', periods, roads }));
  const lost = roads.reduce((n, r) => n + r.forecast.filter((x) => x === null).length, 0);
  console.log(`${roads.length} Ontario road segments over ${periods.length} periods (${lost} forecasts missing) written to ${out}`);
}
