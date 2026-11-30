// Collects the newest report from every buoy and coastal marine station around North America into one small file:
// waves, wind, pressure, air and water temperature. They come from NOAA's National Data Buoy Center, which also relays
// Environment Canada's buoys but does not let a web page read its files, so the scheduled job
// (.github/workflows/mto.yml) runs this beside the MTO stations.
// Each station's readings of the past week are kept beside it in buoy-hist/<station>.json, one list per reading, oldest
// first. A station with no history yet is given what NDBC still holds for it, up to that week.
// Run by hand: node scripts/build-buoys.mjs [output file]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'out/buoys.json');
const NDBC = 'https://www.ndbc.noaa.gov';
const get = async (path) => {
  const res = await fetch(`${NDBC}${path}`, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${path} answered ${res.status}`);
  return res.text();
};

const [obs, list] = await Promise.all([get('/data/latest_obs/latest_obs.txt'), get('/activestations.xml').catch(() => '')]);
const about = new Map();
for (const m of list.matchAll(/<station ([^>]*)\/>/g)) {
  const a = Object.fromEntries([...m[1].matchAll(/(\w+)="([^"]*)"/g)].map((x) => [x[1], x[2].replace(/&amp;/g, '&').replace(/&apos;/g, "'").replace(/&quot;/g, '"')]));
  about.set(a.id.toUpperCase(), a);
}

const lines = obs.split('\n');
const cols = lines[0].replace(/^#/, '').trim().split(/\s+/);
const now = Date.now();
const KEYS = { WDIR: 'wdir', WSPD: 'wspd', GST: 'gust', WVHT: 'wvht', DPD: 'dpd', APD: 'apd', MWD: 'mwd', PRES: 'pres', PTDY: 'ptdy', ATMP: 'atmp', WTMP: 'wtmp', DEWP: 'dewp', VIS: 'vis', TIDE: 'tide' };
const items = [];
for (const line of lines.slice(2)) {
  const v = line.trim().split(/\s+/);
  if (v.length < cols.length) continue;
  const r = Object.fromEntries(cols.map((c, i) => [c, v[i]]));
  const lat = +r.LAT;
  const lon = +r.LON;
  // Canada, the United States and their waters, Hawaii and the Aleutians included
  if (!(lat > 14 && lat < 86 && (lon < -45 || lon > 165))) continue;
  const time = Date.UTC(+r.YYYY, +r.MM - 1, +r.DD, +r.hh, +r.mm);
  if (!(now - time < 6 * 3600_000)) continue;
  const item = { id: r.STN, name: '', kind: 'buoy', owner: '', lon, lat, time };
  let any = false;
  for (const [c, k] of Object.entries(KEYS)) {
    if (r[c] === undefined || r[c] === 'MM') continue;
    const n = +r[c];
    if (!Number.isFinite(n)) continue;
    item[k] = n;
    any = true;
  }
  if (!any) continue;
  const a = about.get(r.STN.toUpperCase());
  if (a) {
    item.name = a.name ?? '';
    item.kind = a.type ?? 'buoy';
    item.owner = a.owner ?? '';
  }
  items.push(item);
}
if (!items.length) throw new Error('no buoy reports');
mkdirSync(dirname(out), { recursive: true });

const histDir = resolve(dirname(out), 'buoy-hist');
mkdirSync(histDir, { recursive: true });
const KEEP = 7 * 864e5;
const FIELDS = Object.values(KEYS);

/** What NDBC still holds for a station, newest first in its file: the past week of it. */
async function past(id) {
  const text = await get(`/data/realtime2/${id}.txt`).catch(() => '');
  const rows = [];
  const head = text.split('\n', 1)[0].replace(/^#/, '').trim().split(/\s+/);
  for (const line of text.split('\n').slice(2)) {
    const v = line.trim().split(/\s+/);
    if (v.length < head.length) continue;
    const r = Object.fromEntries(head.map((c, i) => [c, v[i]]));
    const time = Date.UTC(+r['YY'], +r.MM - 1, +r.DD, +r.hh, +r.mm);
    if (!(time > now - KEEP)) break;
    const row = { time };
    for (const [c, k] of Object.entries(KEYS)) if (r[c] !== undefined && r[c] !== 'MM' && Number.isFinite(+r[c])) row[k] = +r[c];
    rows.push(row);
  }
  return rows;
}

let seeded = 0;
const queue = [...items];
await Promise.all(
  Array.from({ length: 12 }, async () => {
    for (let b; (b = queue.pop()); ) {
      const file = resolve(histDir, `${b.id}.json`);
      let rows = [];
      if (existsSync(file)) {
        try {
          const h = JSON.parse(readFileSync(file, 'utf8'));
          rows = h.t.map((t, i) => ({ time: t, ...Object.fromEntries(FIELDS.flatMap((k) => (h[k]?.[i] == null ? [] : [[k, h[k][i]]]))) }));
        } catch {
          rows = [];
        }
      } else {
        rows = await past(b.id);
        seeded++;
      }
      if (!rows.some((r) => r.time === b.time)) rows.push(b);
      // some stations report every six minutes; one reading per half hour is kept
      const slots = new Map();
      for (const r of rows.sort((x, y) => x.time - y.time)) if (r.time > now - KEEP) slots.set(Math.floor(r.time / 18e5), r);
      const kept = [...slots.values()];
      const next = { t: kept.map((r) => r.time) };
      for (const k of FIELDS) if (kept.some((r) => r[k] !== undefined)) next[k] = kept.map((r) => r[k] ?? null);
      writeFileSync(file, JSON.stringify(next));
    }
  }),
);
console.log(`${seeded} histories started`);
// m/s, m, s, degrees true, hPa, °C, nautical miles, feet: as NDBC gives them
writeFileSync(out, JSON.stringify({ updated: now, source: 'NOAA National Data Buoy Center', items }));
console.log(`${items.length} buoys and marine stations`);
