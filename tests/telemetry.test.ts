import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_HISTORY_POINTS, OptimizationStore, type OptimizationSample } from '../src/lib/optimizationTelemetry';
import { WorkerPlan } from '../src/workers/workerPlan';

function sample(steps: number, metric = -0.002): OptimizationSample {
  return { runId: 1, steps, elapsedMs: steps, objective: steps / 1e5, metricScores: [metric], temperature: 0.1, acceptanceProbability: 0.8 };
}
function store() {
  const result = new OptimizationStore();
  result.start({ id: 1, maxSteps: 2e6, metrics: [{ name: 'PopulationDeviation', weight: 0.5 }] });
  return result;
}

test('plotted metric values, signs, names, and weights are unchanged', () => {
  const s = store();
  s.append(sample(1000, -0.002));
  assert.equal(s.getView().points[0].values[1], -0.002);
  assert.deepEqual(s.getRun()?.metrics, [{ name: 'PopulationDeviation', weight: 0.5 }]);
});

test('history stays bounded and retains every series extreme and the starting point', () => {
  const s = store();
  for (let i = 0; i < MAX_HISTORY_POINTS * 8; i++) s.append(sample(i, i === 123 ? -100 : i === 150 ? 100 : 0));
  const points = s.getView().points;
  assert.ok(points.length <= MAX_HISTORY_POINTS);
  assert.equal(points[0].sample.steps, 0);
  assert.equal(Math.min(...points.map(p => p.minimum[1])), -100);
  assert.equal(Math.max(...points.map(p => p.maximum[1])), 100);
  assert.equal(points.at(-1)?.sample.steps, MAX_HISTORY_POINTS * 8 - 1);
});

test('stale run frames and out-of-order samples cannot contaminate a new run', () => {
  const s = store();
  s.append(sample(2000));
  s.append(sample(1000));
  assert.equal(s.getView().points.length, 1);
  s.start({ id: 2, maxSteps: 10, metrics: [{ name: 'PopulationDeviation', weight: 1 }] });
  s.append(sample(3000));
  assert.equal(s.getView().points.length, 0);
});

test('same-step final frames replace the point without losing the best observation', () => {
  const s = store();
  s.append({ ...sample(1000), objective: 0.9 });
  s.append({ ...sample(1000), objective: 0.8 });
  assert.equal(s.getView().points.length, 1);
  assert.equal(s.getView().best?.score, 0.9);
  assert.equal(s.getView().boundaryFrames, 2);
});

test('step updates notify the small counter without redrawing charts or the map', () => {
  const s = store();
  let counters = 0, frames = 0, runs = 0;
  s.subscribeProgress(() => counters++);
  s.subscribe(() => frames++);
  s.subscribeRun(() => runs++);
  s.setProgress({ steps: 1000, phase: 'optimizing' });
  frames = 0;
  for (let i = 2; i < 100; i++) s.setProgress({ steps: i * 1000, phase: 'optimizing' });
  assert.equal(counters, 99);
  assert.equal(frames, 0);
  assert.equal(runs, 0);
});

test('one worker frame delivers matching assignments, boundaries, and graph data atomically', async () => {
  let listener: (e: MessageEvent) => void = () => {};
  const events: string[] = [];
  const worker = { addEventListener: (type: string, fn: typeof listener) => { if (type === 'message') listener = fn; }, postMessage: () => {} };
  const plan = new WorkerPlan(worker as unknown as Worker, {
    onAssignments: (_, done) => events.push(`assignments:${done}`),
    onGeometries: () => events.push('boundaries'),
    onOptimizationSample: value => events.push(`plot:${value.steps}`),
    onStats: () => {}, onReady: () => {}, onLog: () => {}, onAnnealProgress: () => {},
  });
  let settled = false;
  const pending = plan.anneal('{}', 1).then(() => { settled = true; });
  listener({ data: { type: 'optimization-frame', assignments: new Uint32Array([1]), done: true, items: [], sample: sample(1000) } } as MessageEvent);
  assert.deepEqual(events, ['assignments:true', 'boundaries', 'plot:1000']);
  assert.equal(settled, false);
  listener({ data: { type: 'stats', districtStats: [], regionStats: {}, populationReadiness: {} } } as MessageEvent);
  await pending;
  assert.equal(settled, true);
});

test('lock replies and population readiness coexist with a pending optimization', async () => {
  let listener: (e: MessageEvent) => void = () => {};
  const messages: { type: string; id?: number }[] = [];
  const worker = {
    addEventListener: (type: string, fn: typeof listener) => { if (type === 'message') listener = fn; },
    postMessage: (message: typeof messages[number]) => messages.push(message),
  };
  let stats: unknown[] = [];
  const plan = new WorkerPlan(worker as unknown as Worker, {
    onAssignments: () => {}, onGeometries: () => {}, onOptimizationSample: () => {},
    onStats: (...values) => { stats = values; }, onReady: () => {}, onLog: () => {}, onAnnealProgress: () => {},
  });
  let settled = false;
  const pending = plan.anneal('{}', 1).then(() => { settled = true; });
  const locking = plan.setDistrictLocked(0, true);
  listener({ data: { type: 'response', id: messages.at(-1)!.id, result: [0, 3] } } as MessageEvent);
  assert.deepEqual(await locking, [0, 3]);
  assert.equal(settled, false, 'a lock reply must not finish the optimization');
  const readiness = { maxDeviationPercent: 0.5, fullyAssigned: false };
  listener({ data: {
    type: 'stats', districtStats: [], regionStats: {}, lockedDistricts: [0, 3],
    unassignedBlocks: 42, populationReadiness: readiness,
  } } as MessageEvent);
  await pending;
  assert.deepEqual(stats.slice(2), [[0, 3], 42, readiness]);
  assert.equal(settled, true);
});
