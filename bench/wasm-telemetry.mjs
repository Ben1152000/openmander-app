// Real Illinois pack/plan benchmark. No plotting or Python; writes results to stdout.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import init, { WasmMap, WasmPlan } from '../wasm/pkg/openmander.js';

const root = path.resolve(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), '..');
const pack = path.join(root, 'public/packs/IL/IL_2020_webpack');
const manifest = JSON.parse(fs.readFileSync(path.join(pack, 'manifest.json'), 'utf8'));
const groups = new Map();
for (const name of Object.keys(manifest.files)) {
  const base = name.replace(/\.part\d+$/, '');
  if (base.endsWith('.pmtiles')) continue;
  if (!groups.has(base)) groups.set(base, []);
  groups.get(base).push(name);
}
console.log('Loading local Illinois WASM pack...');
const files = {};
for (const [base, names] of groups) files[base] = new Uint8Array(Buffer.concat(names.sort().map(name => fs.readFileSync(path.join(pack, name)))));
await init({ module_or_path: fs.readFileSync(path.join(root, 'wasm/pkg/openmander_bg.wasm')) });
const map = new WasmMap(files);
for (const key of Object.keys(files)) delete files[key];
global.gc?.();
const plan = new WasmPlan(map, 17);
const csv = fs.readFileSync(path.join(root, '../openmander-core/experiments/artifacts/IL_17_13/IL_17_13_final.csv'), 'utf8');
const byId = new Map(csv.trim().split(/\r?\n/).slice(1).map(row => { const [id, district] = row.split(','); return [id, Number(district)]; }));
const ids = JSON.parse(map.geo_id_index_json()).block;
const imported = Uint32Array.from(ids, id => byId.get(id));
assert.ok(imported.every(district => district > 0 && district <= 17));
plan.set_assignments_u32(imported);
console.log('Reference plan loaded through indexed assignments.');
const config = {
  objectives: [{ metrics: [
    { type: 'PopulationDeviation', pop_series: 'T_20_CENS_Total' },
    { type: 'CompactnessPolsbyPopper' },
    { type: 'CompetitivenessQuadratic', dem_series: 'E_20_PRES_Dem', rep_series: 'E_20_PRES_Rep', threshold: 0.015 },
  ], weights: [0.5, 0.001, 0.5] }],
  max_iter: 1000, init_temp: 1, phase_start_probs: [0.8], phase_end_probs: [null], phase_cooling_rates: [0.001], batch_size: 1000,
};
const json = JSON.stringify(config);
const before = plan.assignments_u32();
const first = plan.anneal_metrics_from_json(json);
const totals = plan.all_part_totals('T_20_CENS_Total');
const ideal = totals.reduce((a, b) => a + b, 0) / 17;
const expectedPopulation = totals.slice(1).reduce((sum, value) => sum + value / ideal - 1, 0) / 17;
assert.ok(Math.abs(first.metric_scores[0] - expectedPopulation) < 1e-12, 'original signed population metric preserved');
assert.ok(Math.abs(first.objective - first.metric_scores.reduce((sum, value, i) => sum + value * config.objectives[0].weights[i], 0) / 1.001) < 1e-12);
const times = [];
for (let i = 0; i < 1000; i++) {
  const started = performance.now();
  plan.anneal_metrics_from_json(json);
  times.push(performance.now() - started);
}
assert.deepEqual(plan.assignments_u32(), before, 'observer must not mutate assignments');
times.sort((a, b) => a - b);
const geometryTimes = [];
for (let i = 0; i < 5; i++) {
  const started = performance.now();
  plan.district_geometries_wkb();
  geometryTimes.push(performance.now() - started);
}
const result = {
  blocks: before.length, observations: times.length,
  observationMedianMs: times[500], observationP95Ms: times[950],
  geometryMeanMs: geometryTimes.reduce((a,b) => a+b,0) / geometryTimes.length,
  metricScores: first.metric_scores, objective: first.objective,
  observerLeavesAssignmentsUnchanged: true,
};
console.log(JSON.stringify(result, null, 2));
fs.writeFileSync('/private/tmp/openmander-wasm-telemetry-benchmark.json', JSON.stringify(result, null, 2));
plan.free(); map.free();
