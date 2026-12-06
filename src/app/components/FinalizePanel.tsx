import { Check, Lock } from 'lucide-react';
import { Button } from './ui/button';
import { Label } from './ui/label';
import { StopButton } from './StopButton';
import { canEqualizeExactly, type PopulationReadiness } from '@/lib/population';

type FinalizeAlgorithm = 'pop-balance' | 'equalize-exact' | 'debug-equalization-graph';

type FinalizePanelProps = {
  populationReadiness: PopulationReadiness;
  workerReady: boolean;
  automationRunning: boolean;
  runningAlgorithm: string | null;
  popTolerance: number;
  onPopToleranceChange: (value: number) => void;
  popIterations: number;
  onPopIterationsChange: (value: number) => void;
  onRun: (algorithm: FinalizeAlgorithm) => void;
  onStop: () => void;
};

function sliderToValue(value: number, min: number, max: number) {
  return Math.exp(Math.log(min) + value / 100 * (Math.log(max) - Math.log(min)));
}

function valueToSlider(value: number, min: number, max: number) {
  return (Math.log(value) - Math.log(min)) / (Math.log(max) - Math.log(min)) * 100;
}

export function FinalizePanel(props: FinalizePanelProps) {
  const { populationReadiness, workerReady, automationRunning, runningAlgorithm, popTolerance,
    onPopToleranceChange, popIterations, onPopIterationsChange, onRun, onStop } = props;
  const ready = canEqualizeExactly(populationReadiness);
  const unavailable = automationRunning || !workerReady;

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Bring every district within ±1% of the ideal population, then make the final exact adjustments.</p>

      <section className="rounded-lg border bg-background/60 p-3 space-y-4" aria-label="1. Balance population">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">1. Balance population</h3>
          {ready && <span className="flex items-center gap-1 text-xs text-green-700"><Check className="size-3" />Within 1%</span>}
        </div>
        <div>
          <div className="flex items-center justify-between mb-2">
            <Label htmlFor="finalize-tolerance">Population tolerance</Label>
            <span className="text-sm text-muted-foreground">{+(popTolerance * 100).toPrecision(2)}%</span>
          </div>
          <input
            id="finalize-tolerance" type="range" min={0} max={100} step={1}
            value={valueToSlider(popTolerance, 1e-6, 1)}
            disabled={automationRunning}
            onChange={e => onPopToleranceChange(sliderToValue(Number(e.target.value), 1e-6, 1))}
            className="w-full h-2 bg-muted rounded-lg cursor-pointer accent-primary"
          />
        </div>
        <div>
          <div className="flex items-center justify-between mb-2">
            <Label htmlFor="finalize-iterations">Iterations</Label>
            <span className="text-sm text-muted-foreground">{Math.round(popIterations).toLocaleString()}</span>
          </div>
          <input
            id="finalize-iterations" type="range" min={0} max={100} step={1}
            value={valueToSlider(popIterations, 1, 10000)}
            disabled={automationRunning}
            onChange={e => onPopIterationsChange(Math.round(sliderToValue(Number(e.target.value), 1, 10000)))}
            className="w-full h-2 bg-muted rounded-lg cursor-pointer accent-primary"
          />
        </div>
        <div className="flex gap-2">
          <Button className="h-10 flex-1 min-w-0" disabled={unavailable} onClick={() => onRun('pop-balance')}>
            {runningAlgorithm === 'pop-balance' ? 'Balancing…' : 'Balance population'}
          </Button>
          <StopButton disabled={runningAlgorithm !== 'pop-balance'} onClick={onStop} />
        </div>
      </section>

      <section className="rounded-lg border bg-background/60 p-3 space-y-3" aria-label="2. Exact equalization">
        <h3 className="text-sm font-semibold">2. Exact equalization</h3>
        <p className="text-sm text-muted-foreground">
          {ready ? 'Every district is within ±1%. Apply the final block transfers to target exact equality.' : 'Available when every district is within ±1% of ideal population on the current map.'}
        </p>
        <p className="text-xs text-muted-foreground" role="status">
          {populationReadiness.maxDeviationPercent === null
            ? 'Current population deviation is not yet available.'
            : `Current maximum deviation: ±${populationReadiness.maxDeviationPercent.toLocaleString(undefined, { maximumFractionDigits: 4 })}% (2020 Census).`}
          {!populationReadiness.fullyAssigned && ' Assign all blocks to districts first.'}
        </p>
        <div className="flex gap-2">
          <Button className="h-10 flex-1 min-w-0" disabled={unavailable || !ready} onClick={() => onRun('equalize-exact')}>
            {!ready && <Lock className="size-3" aria-hidden="true" />}
            {runningAlgorithm === 'equalize-exact' ? 'Equalizing…' : 'Equalize exactly'}
          </Button>
          <StopButton disabled={runningAlgorithm !== 'equalize-exact'} onClick={onStop} />
        </div>
        <p className="text-xs text-muted-foreground">Availability is checked again whenever the map changes.</p>
      </section>

      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">Advanced tools</summary>
        <div className="flex gap-2 mt-3">
          <Button variant="outline" className="h-10 flex-1 min-w-0 text-xs" disabled={unavailable} onClick={() => onRun('debug-equalization-graph')}>
            Inspect equalization graph
          </Button>
          <StopButton disabled={runningAlgorithm !== 'debug-equalization-graph'} onClick={onStop} />
        </div>
      </details>
    </div>
  );
}
