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

/** A station's own file at NDBC, newest first: the past week of it, or only its newest hours when `bytes` is given. */
async function past(id, bytes) {
  const text = await fetch(`${NDBC}/data/realtime2/${id}.txt`, { signal: AbortSignal.timeout(30_000), headers: bytes ? { Range: `bytes=0-${bytes - 1}` } : {} })
    .then((res) => (res.ok ? res.text() : ''))
    .catch(() => '');
  const rows = [];
  const all = text.split('\n');
  // a part of the file ends mid-line
  if (bytes) all.pop();
  const head = all[0].replace(/^#/, '').trim().split(/\s+/);
  for (const line of all.slice(2)) {
    const v = line.trim().split(/\s+/);
    if (v.length < head.length) continue;
    const r = Object.fromEntries(head.map((c, i) => [c, v[i]]));
    const time = Date.UTC(+r['YY'], +r.MM - 1, +r.DD, +r.hh, +r.mm);
    if (!(time > now - KEEP)) break;
    if (time > now + 3600_000) continue;
    const row = { time };
    for (const [c, k] of Object.entries(KEYS)) if (r[c] !== undefined && r[c] !== 'MM' && Number.isFinite(+r[c])) row[k] = +r[c];
    rows.push(row);
  }
  return rows;
}

let seeded = 0;
let mended = 0;
let fresher = 0;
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
      // the list of newest reports runs behind each station's own file, and often lacks the waves that file has: the
      // station's last hours are read from there, and its newest reading taken when it is as new or newer
      const recent = await past(b.id, 6000);
      if (recent.length && recent[0].time >= b.time) {
        if (recent[0].time > b.time) fresher++;
        for (const k of FIELDS) delete b[k];
        Object.assign(b, recent[0]);
      }
      const at = new Map(rows.map((r) => [r.time, r]));
      for (const r of recent) at.set(r.time, { ...at.get(r.time), ...r });
      rows = [...at.values()];
      // a break in what was collected is filled from what NDBC still holds, so a missed round leaves no hole
      const newest = rows.reduce((m, r) => Math.max(m, r.time), 0);
      if (rows.length && b.time - newest > 90 * 60_000) {
        const have = new Set(rows.map((r) => r.time));
        for (const r of await past(b.id)) if (!have.has(r.time)) rows.push(r);
        mended++;
      }
      if (!rows.some((r) => r.time === b.time)) rows.push(Object.fromEntries(['time', ...FIELDS].flatMap((k) => (b[k] === undefined ? [] : [[k, b[k]]]))));
      // some stations report every six minutes; one reading per half hour is kept. Waves come with only some of a
      // buoy's reports, so the readings within a half hour are merged rather than the last one taken alone
      const slots = new Map();
      for (const r of rows.sort((x, y) => x.time - y.time)) if (r.time > now - KEEP) slots.set(Math.floor(r.time / 18e5), { ...slots.get(Math.floor(r.time / 18e5)), ...r });
      const kept = [...slots.values()];
      const next = { t: kept.map((r) => r.time) };
      for (const k of FIELDS) if (kept.some((r) => r[k] !== undefined)) next[k] = kept.map((r) => r[k] ?? null);
      writeFileSync(file, JSON.stringify(next));
      // the newest report often comes without waves: the last ones measured in the past two hours go with it
      if (b.wvht === undefined) {
        const last = kept.findLast((r) => r.wvht !== undefined && b.time - r.time < 2 * 3600_000);
        if (last) {
          for (const k of ['wvht', 'dpd', 'apd', 'mwd']) if (last[k] !== undefined) b[k] = last[k];
          b.wtime = last.time;
        }
      }
    }
  }),
);
console.log(`${seeded} histories started, ${mended} mended, ${fresher} newer than the list`);
// m/s, m, s, degrees true, hPa, °C, nautical miles, feet: as NDBC gives them
writeFileSync(out, JSON.stringify({ updated: now, source: 'NOAA National Data Buoy Center', items }));
console.log(`${items.length} buoys and marine stations`);
