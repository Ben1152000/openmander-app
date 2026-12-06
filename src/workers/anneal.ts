import { ANNEALING_PARAMETERS, DEFAULT_OPTIMIZATION_STEPS, type AnnealProgress } from '../lib/optimization';

type AnnealEngine = {
  assignments_u32(): Uint32Array;
  set_assignments_u32(assignments: Uint32Array): void;
  anneal_tune_temp_from_json(configJson: string): number;
  anneal_chunk_from_json(configJson: string, temperature: number): { new_temp: number; avg_prob?: number };
};

export type AnnealUpdate = {
  steps: number;
  temperature: number | null;
  averageAcceptance: number | null;
  proposals: number;
};

type AnnealCallbacks = {
  shouldStop: () => boolean;
  onProgress: (progress: AnnealProgress) => void;
  onUpdate: (update: AnnealUpdate) => void;
  log: (message: string) => void;
  yieldControl: () => Promise<void>;
};

/** Count cooling steps directly; temperature tuning is a separate setup phase. */
export async function runAnnealing(engine: AnnealEngine, configJson: string, callbacks: AnnealCallbacks) {
  const config = JSON.parse(configJson);
  const maxSteps: number = config.max_iter ?? DEFAULT_OPTIMIZATION_STEPS;
  const batchSize: number = config.batch_size ?? ANNEALING_PARAMETERS.coolingBatchSize;
  if (!Number.isSafeInteger(maxSteps) || maxSteps <= 0 ||
      !Number.isSafeInteger(batchSize) || batchSize <= 0) {
    throw new Error('Optimization steps and batch size must be positive whole numbers');
  }

  let steps = 0;
  callbacks.onProgress({ steps, phase: 'tuning' });
  await callbacks.yieldControl();

  if (!callbacks.shouldStop()) {
    callbacks.log('[Worker] Annealing: tuning temperature...');
    let temperature: number;
    {
      // Own a snapshot independent of WASM memory. Trial moves used to find
      // temperature must not become the starting map for optimization.
      const startingAssignments = engine.assignments_u32().slice();
      try {
        temperature = engine.anneal_tune_temp_from_json(configJson);
      } finally {
        // Restore even when tuning fails. Do not publish trial assignments.
        engine.set_assignments_u32(startingAssignments);
      }
    }
    if (!Number.isFinite(temperature) || temperature <= 0) {
      throw new Error('Temperature tuning returned an invalid temperature');
    }
    callbacks.log(`[Worker] Tuned temperature: ${temperature}`);
    callbacks.log('[Worker] Starting map restored');
    callbacks.onUpdate({ steps, temperature, averageAcceptance: null, proposals: 0 });
    await callbacks.yieldControl();
    if (!callbacks.shouldStop()) callbacks.onProgress({ steps, phase: 'optimizing' });

    while (steps < maxSteps && !callbacks.shouldStop()) {
      const chunkSize = Math.min(batchSize, maxSteps - steps);
      const chunkJson = JSON.stringify({ ...config, batch_size: chunkSize });
      const usedTemperature = temperature;
      const result = engine.anneal_chunk_from_json(chunkJson, temperature);
      temperature = result.new_temp;
      steps += chunkSize;
      callbacks.onProgress({ steps, phase: 'optimizing' });
      callbacks.onUpdate({ steps, temperature: usedTemperature, averageAcceptance: result.avg_prob ?? null, proposals: chunkSize });
      if (steps < maxSteps) await callbacks.yieldControl();
    }
  }

  callbacks.onProgress({ steps, phase: 'complete' });
  callbacks.log(`[Worker] Anneal ${callbacks.shouldStop() ? 'stopped' : 'complete'} after ${steps.toLocaleString()} steps`);
}
