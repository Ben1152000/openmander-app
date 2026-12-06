import { ANNEALING_PARAMETERS as settings, CORE_FIXED_PARAMETERS as core,
  DEFAULT_OPTIMIZATION_STEPS, parseOptimizationStepLimit } from '@/lib/optimization';
import { EXACT_EQUALIZATION_TOLERANCE_PERCENT, POPULATION_SERIES } from '@/lib/population';

function ParameterGroup({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <div className="space-y-2">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h4>
      <dl className="text-xs space-y-2">
        {rows.map(([label, value]) => (
          <div key={label} className="grid grid-cols-[1fr_auto] gap-3">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-right tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function FixedParameters({ stepLimit, popTolerance, popIterations }: {
  stepLimit: string; popTolerance: number; popIterations: number;
}) {
  const maxSteps = parseOptimizationStepLimit(stepLimit);
  return (
    <section className="rounded-lg border p-3 space-y-5" aria-label="Fixed parameters">
      <h3 className="text-sm font-medium">Fixed parameters</h3>
      <ParameterGroup title="Run limits" rows={[
        ['Current max iterations (cooling)', maxSteps?.toLocaleString() ?? 'Invalid step input'],
        ['Default max iterations (empty field)', DEFAULT_OPTIMIZATION_STEPS.toLocaleString()],
        ['Cooling batch size', `${settings.coolingBatchSize.toLocaleString()} proposals`],
        ['Early stopping for stagnation', 'Disabled'],
        ['Stop checks', 'Between batches'],
        ['Live plots and counters', 'Every district-boundary update'],
      ]} />
      <ParameterGroup title="Temperature tuning" rows={[
        ['Initial temperature guess', String(settings.initialTemperature)],
        ['Tuning batch size', `${settings.tuningBatchSize.toLocaleString()} proposals`],
        ['Target average acceptance probability', `${settings.targetAcceptance * 100}%`],
        ['Target tolerance', `±${core.tuningAcceptanceTolerance * 100} percentage points`],
        ['Maximum tuning batches', String(core.tuningMaxBatches)],
        ['Maximum tuning proposals', (settings.tuningBatchSize * core.tuningMaxBatches).toLocaleString()],
        ['Search bounds × initial temperature', `${core.tuningLowerTemperatureMultiplier.toExponential()} – ${core.tuningUpperTemperatureMultiplier.toExponential()}`],
        ['Included in displayed iteration count', 'No'],
        ['Tuning moves kept', 'No — starting map restored'],
      ]} />
      <ParameterGroup title="Cooling and objectives" rows={[
        ['Temperature multiplier per batch', String(1 - settings.coolingRate)],
        ['Cooling rate per batch', `${settings.coolingRate * 100}%`],
        ['Objective phases used by website', '1 combined objective'],
        ['Weight per selected metric', String(settings.metricWeight)],
        ['Competitiveness Gaussian sigma', String(settings.competitivenessSigma)],
        ['Population series used by automation', POPULATION_SERIES],
      ]} />
      <ParameterGroup title="Finalization" rows={[
        ['Exact equalization availability', `Every district within ±${EXACT_EQUALIZATION_TOLERANCE_PERCENT}%`],
        ['Current balance tolerance', `±${+(popTolerance * 100).toPrecision(3)}%`],
        ['Current balance pass limit', popIterations.toLocaleString()],
        ['Balance passes per worker batch', String(settings.populationBalanceBatchSize)],
        ['Empty-plan fallback balance tolerance', `±${settings.emptyPlanBalanceTolerance * 100}%`],
        ['Empty-plan fallback balance pass limit', String(settings.emptyPlanBalancePassLimit)],
        ['Exact solver search nodes per call', core.exactSearchNodeBudget.toLocaleString()],
        ['Exact solver primary DP population cap', core.exactKnapsackPopulationCap.toLocaleString()],
        ['Exact solver counterflow pairs tried', String(core.exactCounterflowPairLimit)],
      ]} />
      <p className="text-xs text-muted-foreground">
        Read-only reference. Tuning and exact-solver internal limits reflect the current core implementation.
        Tuning proposals are separate from the cooling iteration limit.
      </p>
    </section>
  );
}
