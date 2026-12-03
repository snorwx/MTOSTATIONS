// Collects every US rain gauge's newest report into one small file. The Iowa Environmental Mesonet publishes them as two
// downloads of about 1 MB each, uncompressed, and asks each visitor for one request at a time, so the scheduled job
// (.github/workflows/mto.yml) fetches the two once for everybody and publishes the same reports, merged per gauge (positions to 4 decimals).
// Each report keeps its own time; the site falls back to the Mesonet itself when this file is old.
// Run by hand: node scripts/build-rain.mjs [output file]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'out/rain.json');
const IEM = 'https://mesonet.agron.iastate.edu/api/1/shef_currents.json';
async function currents(pe, duration) {
  const res = await fetch(`${IEM}?pe=${pe}&duration=${duration}&days=1`, { headers: { 'user-agent': 'OrageWX station collector' }, signal: AbortSignal.timeout(40_000) });
  if (!res.ok) throw new Error(`IEM answered ${res.status} for ${pe}`);
  const { data } = await res.json();
  if (!Array.isArray(data) || data.length < 1000) throw new Error(`IEM sent only ${data?.length} ${pe} reports`);
  return data;
}

const now = Date.now();
// one after the other, as the Mesonet asks. Both must arrive: half a file would read as gauges gone silent
const hourly = await currents('PP', 'H');
await new Promise((r) => setTimeout(r, 500));
const counter = await currents('PC', 'I');

const seconds = (s) => Math.round(Date.parse(s.endsWith('Z') ? s : s.replace(' ', 'T') + 'Z') / 1000);
const place = (v) => (v === null ? null : +v.toFixed(4));
/** id -> [id, lon, lat, hourly report time, hourly inches, counter report time, counter inches]; null where there is none */
const gauges = new Map();
const add = (list, at) => {
  for (const c of list) {
    const time = seconds(c.utc_valid);
    if (!c.station || !Number.isFinite(time)) continue;
    let g = gauges.get(c.station);
    if (!g) gauges.set(c.station, (g = [c.station, place(c.lon), place(c.lat), null, null, null, null]));
    g[at] = time;
    g[at + 1] = c.value;
  }
};
add(hourly, 3);
add(counter, 5);

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ built: now, gauges: [...gauges.values()] }));
console.log(`${gauges.size} rain gauges (${hourly.length} hourly, ${counter.length} counter reports) written to ${out}`);
