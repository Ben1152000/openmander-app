import type { AnnealProgress } from './optimization';

export type OptimizationRun = {
  id: number;
  maxSteps: number;
  metrics: { name: string; weight: number }[];
};

export type OptimizationSample = {
  runId: number;
  steps: number;
  elapsedMs: number;
  temperature: number | null;
  acceptanceProbability: number | null;
  objective: number;
  metricScores: number[];
};

export type HistoryPoint = {
  sample: OptimizationSample;
  values: number[];
  // Older samples retain a min/max envelope for every plotted trace.
  minimum: number[];
  maximum: number[];
};

export type OptimizationView = {
  run: OptimizationRun | null;
  progress: AnnealProgress;
  points: readonly HistoryPoint[];
  latest: OptimizationSample | null;
  best: { score: number; steps: number } | null;
  outcome: 'complete' | 'stopped' | 'error' | null;
  boundaryFrames: number;
  receivedAtMs: number;
};

export const MAX_HISTORY_POINTS = 4096;

export function sampleValues(sample: OptimizationSample): number[] {
  return [sample.objective, ...sample.metricScores,
    sample.acceptanceProbability ?? NaN,
    sample.temperature !== null && sample.temperature > 0 ? Math.log10(sample.temperature) : NaN];
}

function finiteExtreme(a: number, b: number, minimum: boolean): number {
  if (!Number.isFinite(a)) return b;
  if (!Number.isFinite(b)) return a;
  return minimum ? Math.min(a, b) : Math.max(a, b);
}

/** Imperative bounded store: graph samples never cause the map's React tree to render. */
export class OptimizationStore {
  private run: OptimizationRun | null = null;
  private progress: AnnealProgress = { steps: 0, phase: 'complete' };
  private points: HistoryPoint[] = [];
  private latest: OptimizationSample | null = null;
  private best: OptimizationView['best'] = null;
  private outcome: OptimizationView['outcome'] = null;
  private boundaryFrames = 0;
  private receivedAtMs = 0;
  private frameListeners = new Set<() => void>();
  private runListeners = new Set<() => void>();
  private progressListeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.frameListeners.add(listener);
    return () => { this.frameListeners.delete(listener); };
  };
  subscribeRun = (listener: () => void) => {
    this.runListeners.add(listener);
    return () => { this.runListeners.delete(listener); };
  };
  subscribeProgress = (listener: () => void) => {
    this.progressListeners.add(listener);
    return () => { this.progressListeners.delete(listener); };
  };
  getRun = () => this.run;
  getProgress = () => this.progress;
  getView = (): OptimizationView => ({
    run: this.run, progress: this.progress, points: this.points, latest: this.latest,
    best: this.best, outcome: this.outcome, boundaryFrames: this.boundaryFrames, receivedAtMs: this.receivedAtMs,
  });

  start(run: OptimizationRun) {
    this.run = run;
    this.points = [];
    this.latest = null;
    this.best = null;
    this.outcome = null;
    this.boundaryFrames = 0;
    this.receivedAtMs = 0;
    this.progress = { steps: 0, phase: 'tuning' };
    this.runListeners.forEach(listener => listener());
    this.progressListeners.forEach(listener => listener());
    this.frameListeners.forEach(listener => listener());
  }

  setProgress(progress: AnnealProgress) {
    const phaseChanged = progress.phase !== this.progress.phase;
    this.progress = progress;
    this.progressListeners.forEach(listener => listener());
    if (phaseChanged) this.frameListeners.forEach(listener => listener());
  }

  append(sample: OptimizationSample, receivedAtMs = performance.now()) {
    if (!this.run || sample.runId !== this.run.id || sample.metricScores.length !== this.run.metrics.length) return;
    if (this.latest && sample.steps < this.latest.steps) return;
    const values = sampleValues(sample);
    const point = { sample, values, minimum: values.slice(), maximum: values.slice() };
    if (this.latest?.steps === sample.steps) this.points[this.points.length - 1] = point;
    else {
      if (this.points.length >= MAX_HISTORY_POINTS) this.compact();
      this.points.push(point);
    }
    this.latest = sample;
    this.receivedAtMs = receivedAtMs;
    if (Number.isFinite(sample.objective) && (!this.best || sample.objective > this.best.score)) {
      this.best = { score: sample.objective, steps: sample.steps };
    }
    this.boundaryFrames++;
    this.frameListeners.forEach(listener => listener());
  }

  finish(outcome: NonNullable<OptimizationView['outcome']>) {
    this.outcome = outcome;
    this.setProgress({ steps: Math.max(this.progress.steps, this.latest?.steps ?? 0), phase: 'complete' });
    this.frameListeners.forEach(listener => listener());
  }

  private compact() {
    const compacted = [this.points[0]]; // retain the starting map
    for (let i = 1; i < this.points.length; i += 2) {
      const a = this.points[i];
      const b = this.points[i + 1];
      compacted.push(b ? {
        sample: b.sample,
        values: b.values,
        minimum: a.minimum.map((value, j) => finiteExtreme(value, b.minimum[j], true)),
        maximum: a.maximum.map((value, j) => finiteExtreme(value, b.maximum[j], false)),
      } : a);
    }
    this.points = compacted;
  }
}
