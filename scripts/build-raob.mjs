// Collects the newest weather balloon soundings (radiosondes) from Canadian upper-air stations into one small file.
// They come from Environment Canada's Datamart (vertical_profile/observation/csv), which a web page is not allowed to
// read directly, so the scheduled job (.github/workflows/mto.yml) runs this beside the MTO stations.
// The files are loosely laid out; what is kept is only what can be read without guessing: pressure, temperature and
// dew point at each level, and each wind with the pressure or the height it was measured at. Heights of the levels are
// worked out by whoever reads the file.
// Run by hand: node scripts/build-raob.mjs [output file]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'out/raob.json');
const BASE = 'https://dd.weather.gc.ca';
/** where each station is: [name, province or territory, longitude, latitude] */
const PLACES = {
  CWEU: ['Eureka', 'NU', -85.93, 79.98],
  CWLT: ['Alert', 'NU', -62.33, 82.5],
  CWMW: ['Maniwaki', 'QC', -76.01, 46.3],
  CWSE: ['Edmonton Stony Plain', 'AB', -114.1, 53.55],
  CWVK: ['Vernon', 'BC', -119.29, 50.24],
  CYAH: ['La Grande IV', 'QC', -73.67, 53.75],
  CYBK: ['Baker Lake', 'NU', -96.0, 64.3],
  CYCB: ['Cambridge Bay', 'NU', -105.13, 69.13],
  CYEV: ['Inuvik', 'NT', -133.52, 68.32],
  CYFB: ['Iqaluit', 'NU', -68.55, 63.75],
  CYJT: ['Stephenville', 'NL', -58.55, 48.53],
  CYPH: ['Inukjuak', 'QC', -78.08, 58.47],
  CYPL: ['Pickle Lake', 'ON', -90.2, 51.45],
  CYQD: ['The Pas', 'MB', -101.1, 53.97],
  CYQI: ['Yarmouth', 'NS', -66.1, 43.87],
  CYRB: ['Resolute', 'NU', -94.97, 74.72],
  CYSM: ['Fort Smith', 'NT', -111.93, 60.03],
  CYUX: ['Sanirajak (Hall Beach)', 'NU', -81.25, 68.78],
  CYVP: ['Kuujjuaq', 'QC', -68.42, 58.1],
  CYVQ: ['Norman Wells', 'NT', -126.8, 65.28],
  CYXY: ['Whitehorse', 'YT', -135.1, 60.72],
  CYYE: ['Fort Nelson', 'BC', -122.6, 58.83],
  CYYQ: ['Churchill', 'MB', -94.07, 58.75],
  CYYR: ['Goose Bay', 'NL', -60.37, 53.3],
  CYYT: ["St. John's", 'NL', -52.75, 47.62],
  CYZS: ['Coral Harbour', 'NU', -83.37, 64.2],
  CYZT: ['Port Hardy', 'BC', -127.37, 50.68],
  CYZV: ['Sept-Îles', 'QC', -66.25, 50.22],
  CZXS: ['Prince George', 'BC', -122.79, 53.9],
};

const num = (s) => (s !== undefined && /^-?\d+(\.\d*)?$/.test(s.trim()) ? +s : NaN);
const wind = (dir, kt) => dir >= 0 && dir <= 360 && kt >= 0 && kt < 300;

/** One file: the ground's height, [pressure, temperature, dew point] going up, and [pressure or null, height or null, from, knots]. */
export function parse(text) {
  const [upper, lower = ''] = text.split(/\n\s*Pres,Level/);
  const levels = [];
  const winds = [];
  let elev;
  for (const line of upper.split('\n').slice(2)) {
    const f = line.split(',').map((s) => s.trim());
    const p = num(f[0]);
    if (!(p > 0)) continue;
    let t = NaN;
    let spread = NaN;
    if (/^[A-Z]{3}$/.test(f[7] ?? '')) {
      // a standard level: its height is in a short code and is not used
      if (elev === undefined) continue;
      t = num(f[3]);
      spread = num(f[4]);
      if (wind(num(f[10]), num(f[8]))) winds.push([p, null, num(f[10]), num(f[8])]);
    } else if ((f[7] === '-1' && f[8] === '-1') || (f[8] === '-1' && f[9] === '-1')) {
      // a level between the standard ones; a few carry a wind (from, knots) where the others have zeros
      if (elev === undefined) continue;
      t = num(f[1]);
      spread = num(f[2]);
      if (f[7] !== '-1' && num(f[7]) > 0 && wind(num(f[6]), num(f[7]))) winds.push([p, null, num(f[6]), num(f[7])]);
    } else if (f.length >= 8 && num(f[7]) > 0 && num(f[7]) <= 100) {
      // the ground, or a standard level beside it, with its height written out
      t = num(f[4]);
      spread = num(f[5]);
      if (elev === undefined) {
        if (!(num(f[1]) > -100 && num(f[1]) < 3000)) continue;
        elev = num(f[1]);
      }
      if (wind(num(f[10]), num(f[8]))) winds.push([p, null, num(f[10]), num(f[8])]);
    } else continue;
    if (!(t > -120 && t < 60) || !(spread >= 0 && spread < 80)) continue;
    if (levels.length && p >= levels[levels.length - 1][0]) continue;
    // a row laid out some other way reads as a wild jump: left out rather than passed on
    if (levels.length && Math.abs(t - levels[levels.length - 1][1]) > 15 && levels[levels.length - 1][0] - p < 40) continue;
    levels.push([p, t, Math.round((t - spread) * 10) / 10]);
  }
  for (const line of lower.split('\n').slice(2)) {
    const f = line.split(',').map((s) => s.trim());
    while (f.length && f[f.length - 1] === '') f.pop();
    if (f[0] === '-1') f.shift();
    const v = f.map(num);
    if (v.some((x) => x !== x)) continue;
    const feet = (m, ft) => Math.abs(ft - m * 3.28084) < 3;
    // a wind at a height: metres, feet, from, knots
    if (v.length === 4 && feet(v[0], v[1]) && wind(v[2], v[3])) winds.push([null, v[0], v[2], v[3]]);
    // a wind at a pressure: the strongest wind found (pressure, from, knots)
    else if (v.length === 3 && v[0] > 0 && v[0] < 1100 && wind(v[1], v[2])) winds.push([v[0], null, v[1], v[2]]);
    // a wind at a standard level: pressure, coded height, feet, from, knots
    else if (v.length === 5 && v[0] > 0 && v[0] < 1100 && wind(v[3], v[4])) winds.push([v[0], null, v[3], v[4]]);
  }
  return { elev, levels, winds };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const get = async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`${url} answered ${res.status}`);
    return res.text();
  };
  // today's and yesterday's launches, 00 and 12 UTC
  const days = [0, 1].map((d) => new Date(Date.now() - d * 86400e3).toISOString().slice(0, 10).replaceAll('-', ''));
  const items = [];
  let failed = 0;
  for (const day of days) {
    const dir = `${BASE}/${day}/WXO-DD/vertical_profile/observation/csv/`;
    let listing = '';
    try {
      listing = await get(dir);
    } catch (e) {
      console.error(String(e));
      failed++;
      continue;
    }
    const files = [...new Set([...listing.matchAll(/ObsTephi_(00|12)_([A-Z0-9]{4})\.csv/g)].map((m) => m[0]))];
    for (let i = 0; i < files.length; i += 6)
      await Promise.all(
        files.slice(i, i + 6).map(async (name) => {
          const [, hour, site] = /ObsTephi_(\d\d)_(\w{4})/.exec(name);
          const place = PLACES[site];
          if (!place) return;
          try {
            const got = parse(await get(dir + name));
            // a launch that ended low, or lost its winds, is no sounding
            if (got.elev === undefined || got.levels.length < 10 || got.levels[got.levels.length - 1][0] > 400 || got.winds.length < 5) return;
            const time = Date.UTC(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6, 8), +hour);
            items.push({ site, name: place[0], region: place[1], lon: place[2], lat: place[3], time, ...got });
          } catch (e) {
            console.error(String(e));
          }
        }),
      );
  }
  if (failed === days.length || !items.length) throw new Error('no soundings could be read');
  items.sort((a, b) => a.site.localeCompare(b.site) || b.time - a.time);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ time: Date.now(), source: 'Environment and Climate Change Canada', items }));
  console.log(`${items.length} soundings from ${new Set(items.map((i) => i.site)).size} stations`);
}
