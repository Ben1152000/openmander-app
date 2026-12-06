import { memo, useEffect, useRef, useSyncExternalStore } from 'react';
import { ChevronLeft, X } from 'lucide-react';
import { OptimizationStore } from '@/lib/optimizationTelemetry';
import { drawProgressCanvas, METRIC_COLORS, shortNumber } from '@/app/lib/progressCanvas';
import { Button } from './ui/button';
import { StopButton } from './StopButton';

const noRun = () => null;

export function OptimizationCounter({ store }: { store: OptimizationStore }) {
  const progress = useSyncExternalStore(store.subscribeProgress, store.getProgress, store.getProgress);
  return <p className="text-sm text-muted-foreground tabular-nums" aria-live="polite" aria-atomic="true">
    Steps: {progress.steps.toLocaleString()}{progress.phase === 'tuning' && ' · Tuning temperature…'}
  </p>;
}

function formatElapsed(ms: number) {
  const seconds = Math.max(0, ms / 1000);
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s` : `${seconds.toFixed(1)}s`;
}

export const OptimizationDrawer = memo(function OptimizationDrawer({ store, open, onClose, width, mobile = false, onStop, running = false }: {
  store: OptimizationStore; open: boolean; onClose: () => void; width: number; mobile?: boolean; onStop?: () => void; running?: boolean;
}) {
  const run = useSyncExternalStore(store.subscribeRun, store.getRun, noRun);
  const rootRef = useRef<HTMLElement>(null);
  const qualityRef = useRef<HTMLCanvasElement>(null);
  const activityRef = useRef<HTMLCanvasElement>(null);
  const statusRef = useRef<HTMLSpanElement>(null);
  const stepsRef = useRef<HTMLSpanElement>(null);
  const elapsedRef = useRef<HTMLSpanElement>(null);
  const speedRef = useRef<HTMLSpanElement>(null);
  const bestRef = useRef<HTMLSpanElement>(null);
  const metricValuesRef = useRef<(HTMLSpanElement | null)[]>([]);

  useEffect(() => {
    if (!open) return;
    let frame = 0;
    let painted = 0;
    let paintedBoundaryFrames = store.getView().boundaryFrames;
    const render = () => {
      frame = 0;
      const started = performance.now();
      const view = store.getView();
      if (qualityRef.current) drawProgressCanvas(qualityRef.current, view, 'quality');
      if (activityRef.current) drawProgressCanvas(activityRef.current, view, 'activity');
      if (statusRef.current) statusRef.current.textContent = view.outcome === 'error' ? 'Run ended with an error' :
        view.progress.phase === 'tuning' ? 'Tuning temperature…' : view.progress.phase === 'optimizing' ? 'Live' :
          view.outcome === 'stopped' ? 'Stopped' : view.run ? 'Complete' : 'Ready';
      if (stepsRef.current) stepsRef.current.textContent = view.progress.steps.toLocaleString();
      if (elapsedRef.current) elapsedRef.current.textContent = formatElapsed(view.latest?.elapsedMs ?? 0);
      if (speedRef.current) {
        const last = view.latest;
        const earlier = view.points[Math.max(0, view.points.length - 6)]?.sample;
        const deltaMs = last && earlier ? last.elapsedMs - earlier.elapsedMs : 0;
        speedRef.current.textContent = deltaMs > 0 ? `${shortNumber((last!.steps - earlier!.steps) * 1000 / deltaMs)}/s` : '—';
      }
      if (bestRef.current) bestRef.current.textContent = view.best ? `${shortNumber(view.best.score)} at ${view.best.steps.toLocaleString()} steps` : '—';
      metricValuesRef.current.forEach((node, index) => {
        if (node) {
          const value = index === 0 ? view.latest?.objective : view.latest?.metricScores[index - 1];
          node.textContent = value !== undefined && Number.isFinite(value) ? value.toPrecision(5) : '—';
        }
      });
      painted++;
      if (rootRef.current) {
        rootRef.current.dataset.paintCount = String(painted);
        rootRef.current.dataset.boundaryFrames = String(view.boundaryFrames);
        rootRef.current.dataset.historyPoints = String(view.points.length);
        rootRef.current.dataset.renderMs = String(performance.now() - started);
        rootRef.current.dataset.sampleSteps = String(view.latest?.steps ?? 0);
        if (view.boundaryFrames > paintedBoundaryFrames) {
          rootRef.current.dataset.frameToPaintMs = String(performance.now() - view.receivedAtMs);
        }
        paintedBoundaryFrames = view.boundaryFrames;
      }
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(render); };
    const unsubscribe = store.subscribe(schedule);
    const resize = new ResizeObserver(schedule);
    if (rootRef.current) resize.observe(rootRef.current);
    schedule();
    return () => { unsubscribe(); resize.disconnect(); if (frame) cancelAnimationFrame(frame); };
  }, [store, open, run]);

  return (
    <aside
      ref={rootRef}
      aria-label="Optimization progress"
      aria-hidden={!open}
      data-testid="optimization-drawer"
      className={`h-full bg-background border-l flex flex-col overflow-hidden transition-transform duration-200 motion-reduce:transition-none ${open ? 'translate-x-0' : '-translate-x-full'}`}
      style={{ width, visibility: open ? 'visible' : 'hidden' }}
    >
      <div className="p-4 border-b flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">Optimization progress</h2>
          <span ref={statusRef} className="text-xs text-muted-foreground">Ready</span>
        </div>
        <div className="flex items-center gap-1">
          {onStop && <StopButton disabled={!running} onClick={onStop} />}
          <Button variant="ghost" size="icon" aria-label={mobile ? 'Back to controls' : 'Close progress'} onClick={onClose}>
            {mobile ? <ChevronLeft className="size-4" /> : <X className="size-4" />}
          </Button>
        </div>
      </div>
      <div className="overflow-y-auto flex-1 min-h-0 p-4 space-y-4">
        <dl className="grid grid-cols-3 gap-3 text-xs tabular-nums">
          <div><dt className="text-muted-foreground">Steps</dt><dd ref={stepsRef} className="font-medium mt-1">0</dd></div>
          <div><dt className="text-muted-foreground">Elapsed</dt><dd ref={elapsedRef} className="font-medium mt-1">0s</dd></div>
          <div><dt className="text-muted-foreground">Steps / second</dt><dd ref={speedRef} className="font-medium mt-1">—</dd></div>
        </dl>
        <section aria-label="Objective and metric scores" className="space-y-2">
          <h3 className="text-sm font-medium">Objective and metrics</h3>
          <canvas ref={qualityRef} role="img" aria-label="Line graph of objective and the exact configured metric scores versus optimization steps" className="w-full h-[clamp(112px,18vh,224px)]" />
          <div className="space-y-1.5 text-xs">
            {[{ name: 'Objective', weight: 1 }, ...(run?.metrics ?? [])].map((metric, index) => (
              <div key={index} className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2 min-w-0" title={index ? `Weight: ${metric.weight}` : 'Weighted objective'}>
                  <span className="w-4 shrink-0 border-t-2" style={{ borderColor: index ? METRIC_COLORS[(index - 1) % METRIC_COLORS.length] : '#2563eb', borderStyle: index ? 'dashed' : 'solid' }} />
                  <span className="break-words">{metric.name.replace(/([a-z])([A-Z])/g, '$1 $2')}</span>
                </span>
                <span ref={node => { metricValuesRef.current[index] = node; }} className="tabular-nums shrink-0">—</span>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">Best observed: <span ref={bestRef} className="tabular-nums">—</span></p>
        </section>
        <section aria-label="Acceptance probability and temperature" className="space-y-2 border-t pt-4">
          <h3 className="text-sm font-medium">Acceptance probability and temperature</h3>
          <canvas ref={activityRef} role="img" aria-label="Line graph of average acceptance probability and temperature on a logarithmic scale versus optimization steps" className="w-full h-[clamp(112px,18vh,224px)]" />
          <div className="text-xs flex flex-wrap gap-x-4 gap-y-2">
            <span className="flex items-center gap-2"><span className="w-4 border-t-2 border-red-600" />Acceptance chance</span>
            <span className="flex items-center gap-2"><span className="w-4 border-t-2 border-blue-600" />Temperature (log scale)</span>
          </div>
        </section>
        <p className="text-xs text-muted-foreground">Plots update with district boundaries. Tuning trials are discarded before the plotted optimization begins.</p>
      </div>
    </aside>
  );
});
