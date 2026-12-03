// Collects the flood messages on Ontario's flood map (conservation authorities and MNR districts) into one file.
// The province's server refuses bursts, and the map is nine layers, so the scheduled job (.github/workflows/mto.yml)
// asks for them one at a time, once for everybody. The features are published as the server gave them; the site
// reads them exactly as it would from the province, and goes to the province itself when this file is old.
// Run by hand: node scripts/build-flood.mjs [output file]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'out/flood-on.json');
const ROOT = 'https://ws.services.geospatial.gov.on.ca/arcgis1/rest/services/Flood_Monitoring/Flood_Monitoring_Map/MapServer';
const LAYERS = [1, 2, 3, 5, 6, 7, 9, 10, 11];
const q = new URLSearchParams({ where: '1=1', outFields: '*', outSR: '4326', maxAllowableOffset: '0.003', geometryPrecision: '4', f: 'geojson' });

const now = Date.now();
const layers = {};
for (const layer of LAYERS) {
  for (let go = 0; ; go++) {
    try {
      const res = await fetch(`${ROOT}/${layer}/query?${q}`, { headers: { 'user-agent': 'OrageWX station collector' }, signal: AbortSignal.timeout(25_000) });
      if (!res.ok) throw new Error(`layer ${layer} answered ${res.status}`);
      const json = await res.json();
      if (!Array.isArray(json.features)) throw new Error(`layer ${layer} was refused`);
      layers[layer] = json.features.map((f) => ({ geometry: f.geometry, properties: f.properties }));
      break;
    } catch (e) {
      // every layer must arrive: a file missing one would read as that kind of message having ended
      if (go === 2) throw e;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  await new Promise((r) => setTimeout(r, 200));
}

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ built: now, layers }));
console.log(`${Object.values(layers).reduce((n, l) => n + l.length, 0)} Ontario flood messages in ${LAYERS.length} layers written to ${out}`);
