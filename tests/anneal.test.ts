import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_OPTIMIZATION_STEPS, parseOptimizationStepLimit, type AnnealProgress } from '../src/lib/optimization';
import { runAnnealing } from '../src/workers/anneal';

function fixture(stopOnYield = Infinity) {
  const batches: number[] = [];
  const progress: AnnealProgress[] = [];
  const coolingStarts: number[][] = [];
  const coolingTemperatures: number[] = [];
  const updates: number[][] = [];
  let assignments = new Uint32Array([1, 1, 2, 2]);
  let restorations = 0;
  let yields = 0;
  let tuningCalls = 0;
  const engine = {
    assignments_u32: () => assignments,
    set_assignments_u32: (saved: Uint32Array) => { assignments = saved.slice(); restorations++; },
    anneal_tune_temp_from_json: () => { tuningCalls++; assignments.fill(2); return 1; },
    anneal_chunk_from_json: (json: string, temperature: number) => {
      coolingStarts.push(Array.from(assignments));
      coolingTemperatures.push(temperature);
      batches.push(JSON.parse(json).batch_size);
      assignments[0] = 2;
      return { new_temp: 0.9, any_accepted: false };
    },
  };
  const callbacks = {
    shouldStop: () => yields >= stopOnYield,
    onProgress: (value: AnnealProgress) => progress.push(value),
    onUpdate: () => { updates.push(Array.from(assignments)); },
    log: () => {},
    yieldControl: async () => { yields++; },
  };
  return { engine, callbacks, batches, progress, coolingStarts, coolingTemperatures, updates,
    tuningCalls: () => tuningCalls, restorations: () => restorations,
    assignments: () => Array.from(assignments) };
}

test('empty input uses 2M; custom input requires a positive safe integer', () => {
  assert.equal(parseOptimizationStepLimit(''), DEFAULT_OPTIMIZATION_STEPS);
  assert.equal(parseOptimizationStepLimit('  '), 2_000_000);
  assert.equal(parseOptimizationStepLimit('1250'), 1250);
  for (const value of ['0', '-1', '1.5', '2e3', 'hello', '9007199254740992']) {
    assert.equal(parseOptimizationStepLimit(value), null, value);
  }
});

test('honors an exact limit with a partial last batch and no early stagnation exit', async () => {
  const f = fixture();
  await runAnnealing(f.engine, JSON.stringify({ max_iter: 1250, batch_size: 1000, early_stop_iters: 1 }), f.callbacks);
  assert.deepEqual(f.batches, [1000, 250]);
  assert.deepEqual(f.progress, [
    { steps: 0, phase: 'tuning' },
    { steps: 0, phase: 'optimizing' },
    { steps: 1000, phase: 'optimizing' },
    { steps: 1250, phase: 'optimizing' },
    { steps: 1250, phase: 'complete' },
  ]);
});

test('default limit caps the run at exactly two million steps', async () => {
  const f = fixture();
  await runAnnealing(f.engine, JSON.stringify({ batch_size: 700_000 }), f.callbacks);
  assert.deepEqual(f.batches, [700_000, 700_000, 600_000]);
  assert.equal(f.progress.at(-1)?.steps, 2_000_000);
});

test('Stop before tuning prevents work', async () => {
  const f = fixture(1);
  await runAnnealing(f.engine, '{}', f.callbacks);
  assert.equal(f.tuningCalls(), 0);
  assert.deepEqual(f.batches, []);
  assert.deepEqual(f.progress.at(-1), { steps: 0, phase: 'complete' });
});

test('Stop during tuning prevents the first cooling batch', async () => {
  const f = fixture(2);
  await runAnnealing(f.engine, '{}', f.callbacks);
  assert.equal(f.tuningCalls(), 1);
  assert.deepEqual(f.batches, []);
  assert.deepEqual(f.assignments(), [1, 1, 2, 2]);
  assert.equal(f.restorations(), 1);
});

test('tuning restores the starting map before updates and cooling, while cooling moves remain', async () => {
  const f = fixture();
  const tune = f.engine.anneal_tune_temp_from_json;
  f.engine.anneal_tune_temp_from_json = () => { tune(); return 0.025; };
  await runAnnealing(f.engine, JSON.stringify({ max_iter: 1000 }), f.callbacks);
  assert.deepEqual(f.coolingStarts[0], [1, 1, 2, 2]);
  assert.deepEqual(f.updates[0], [1, 1, 2, 2]);
  assert.deepEqual(f.assignments(), [2, 1, 2, 2]);
  assert.equal(f.restorations(), 1);
  assert.deepEqual(f.coolingTemperatures, [0.025]);
});

test('a tuning error restores the map and never starts cooling', async () => {
  const f = fixture();
  const tune = f.engine.anneal_tune_temp_from_json;
  f.engine.anneal_tune_temp_from_json = () => { tune(); throw new Error('Tuning failed'); };
  await assert.rejects(runAnnealing(f.engine, '{}', f.callbacks), /Tuning failed/);
  assert.deepEqual(f.assignments(), [1, 1, 2, 2]);
  assert.deepEqual(f.batches, []);
  assert.deepEqual(f.updates, []);
});

test('an invalid tuned temperature restores the map and never starts cooling', async () => {
  const f = fixture();
  const tune = f.engine.anneal_tune_temp_from_json;
  f.engine.anneal_tune_temp_from_json = () => { tune(); return NaN; };
  await assert.rejects(runAnnealing(f.engine, '{}', f.callbacks), /invalid temperature/);
  assert.deepEqual(f.assignments(), [1, 1, 2, 2]);
  assert.deepEqual(f.batches, []);
});

test('Stop between batches preserves the completed count and skips the next batch', async () => {
  const f = fixture(3);
  await runAnnealing(f.engine, JSON.stringify({ max_iter: 5000, batch_size: 1000 }), f.callbacks);
  assert.deepEqual(f.batches, [1000]);
  assert.deepEqual(f.progress.at(-1), { steps: 1000, phase: 'complete' });
});

test('invalid worker budgets fail before calling WASM', async () => {
  for (const config of [{ max_iter: 0 }, { max_iter: -1 }, { batch_size: 0 }, { batch_size: 1.5 }]) {
    const f = fixture();
    await assert.rejects(runAnnealing(f.engine, JSON.stringify(config), f.callbacks), /positive whole numbers/);
    assert.equal(f.tuningCalls(), 0);
  }
});
