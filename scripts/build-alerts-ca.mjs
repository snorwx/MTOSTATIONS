// Keeps the Environment Canada alerts that ended in the last twelve hours, so the site's radar loop can show the
// alerts that were in force at an earlier frame. Environment Canada's open feed lists only what is in force now and
// its archive cannot be read by a page, so the job (.github/workflows/alerts.yml) asks the feed every minute and
// notes when each region's alert leaves it. The file is read back at the start of each round, so nothing is lost
// between rounds or runs. It is rewritten only when something changed, or every five minutes to show it is alive.
// Run by hand: node scripts/build-alerts-ca.mjs [output file]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'out/alerts-ca.json');
const FEED = 'https://api.weather.gc.ca/collections/weather-alerts/items?f=json&limit=2000';
const KEEP = 12 * 3600_000;
// what the site reads of each alert; the French wording is left out
const FIELDS = ['alert_name_en', 'alert_type', 'risk_colour_en', 'impact_en', 'confidence_en', 'province', 'alert_text_en', 'feature_name_en', 'publication_datetime', 'expiration_datetime', 'validity_datetime', 'event_end_datetime', 'status_en'];

const now = Date.now();
let had = { built: 0, checked: 0, empty: 0, live: [], ended: [], regions: {} };
if (existsSync(out)) {
  try {
    had = { ...had, ...JSON.parse(readFileSync(out, 'utf8')) };
  } catch {
    // a damaged file starts the history again
  }
}

const res = await fetch(FEED, { headers: { 'user-agent': 'OrageWX station collector' }, signal: AbortSignal.timeout(25_000) });
if (!res.ok) throw new Error(`Environment Canada feed answered ${res.status}`);
const json = await res.json();
if (!Array.isArray(json.features)) throw new Error('Environment Canada feed sent something else');

// about 100 m, which is finer than the regions are drawn
const round = (c) => (typeof c[0] === 'number' ? [Math.round(c[0] * 1000) / 1000, Math.round(c[1] * 1000) / 1000] : c.map(round));
const regions = { ...had.regions };
const live = [];
for (const f of json.features) {
  const p = f.properties ?? {};
  if (!f.id || !f.geometry || !p.feature_id || p.status_en === 'ended') continue;
  regions[p.feature_id] = { type: f.geometry.type, coordinates: round(f.geometry.coordinates) };
  live.push({ id: String(f.id), r: p.feature_id, p: Object.fromEntries(FIELDS.map((k) => [k, p[k] ?? null])) });
}

// a feed that suddenly lists nothing is taken at its word only on the third round running
let empty = 0;
if (!live.length && had.live.length > 5 && had.empty < 2) {
  empty = had.empty + 1;
  live.push(...had.live);
}

const ids = new Set(live.map((a) => a.id));
const left = had.live.filter((a) => !ids.has(a.id)).map((a) => ({ ...a, until: now }));
const ended = [...had.ended, ...left].filter((a) => a.until > now - KEEP);
const used = new Set([...live, ...ended].map((a) => a.r));
for (const r of Object.keys(regions)) if (!used.has(r)) delete regions[r];

const same = !left.length && ended.length === had.ended.length && live.length === had.live.length && had.live.every((a) => ids.has(a.id));
if (same && empty === had.empty && now - had.built < 5 * 60_000) {
  console.log(`no change: ${live.length} in force, ${ended.length} ended`);
} else {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ built: now, since: had.since ?? now, empty, live, ended, regions }));
  console.log(`${live.length} in force, ${left.length} just ended, ${ended.length} ended in the last twelve hours, written to ${out}`);
}
