export const DEFAULT_OPTIMIZATION_STEPS = 2_000_000;

// Used both to run the website's annealing and to display its Debug reference.
export const ANNEALING_PARAMETERS = {
  initialTemperature: 1,
  targetAcceptance: 0.8,
  tuningBatchSize: 1000,
  coolingBatchSize: 1000,
  coolingRate: 0.001,
  metricWeight: 1,
  competitivenessSigma: 0.1,
  populationBalanceBatchSize: 20,
  emptyPlanBalanceTolerance: 0.01,
  emptyPlanBalancePassLimit: 500,
} as const;

// Read-only reference values in openmander-core, not settings passed to WASM.
// Keep these in sync with partition/algorithm/{anneal,equalize}.rs.
export const CORE_FIXED_PARAMETERS = {
  tuningMaxBatches: 100,
  tuningAcceptanceTolerance: 0.05,
  tuningLowerTemperatureMultiplier: 1e-10,
  tuningUpperTemperatureMultiplier: 1e10,
  exactSearchNodeBudget: 200_000,
  exactKnapsackPopulationCap: 500_000,
  exactCounterflowPairLimit: 200,
} as const;

/** An empty field means run until stopped, with the default safety limit. */
export function parseOptimizationStepLimit(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === '') return DEFAULT_OPTIMIZATION_STEPS;
  if (!/^\d+$/.test(trimmed)) return null;
  const steps = Number(trimmed);
  return Number.isSafeInteger(steps) && steps > 0 ? steps : null;
}

export type AnnealProgress = {
  steps: number;
  phase: 'tuning' | 'optimizing' | 'complete';
};
