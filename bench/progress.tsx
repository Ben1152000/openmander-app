// Development-only rendering/latency harness. Not an application build entry point.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { OptimizationDrawer } from '../src/app/components/OptimizationDrawer';
import { OptimizationStore, type OptimizationSample } from '../src/lib/optimizationTelemetry';
import reference from './reference-progress.json';
import '../src/styles/index.css';

const store = new OptimizationStore();
let runId = 0;
function begin() {
  store.start({ id: ++runId, maxSteps: 2e6, metrics: [
    { name: 'PopulationDeviation', weight: 0.5 },
    { name: 'CompactnessPolsbyPopper', weight: 0.001 },
    { name: 'CompetitivenessQuadratic', weight: 0.5 },
  ] });
  store.setProgress({ steps: 0, phase: 'optimizing' });
}
begin();
for (const row of reference) store.append({ ...row, runId });
store.finish('complete');
const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

export default function App() {
  const [open, setOpen] = useState(true);
  const [result, setResult] = useState('Ready: actual IL_17_13 reference data');
  const [running, setRunning] = useState(false);
  const [width, setWidth] = useState(400);
  const benchmark = async (prefill = 8192) => {
    setOpen(true); setRunning(true); setResult('Running stress replay…');
    begin();
    const base = reference.at(-1)!;
    const make = (i: number): OptimizationSample => ({
      ...base, runId, steps: i * 1000, elapsedMs: i * 500,
      objective: 0.3 + 0.03 * (1 - Math.exp(-i / 2000)) + 0.001 * Math.sin(i / 40),
      metricScores: [0, 0.06 + 0.01 * Math.sin(i / 100), 0.6 + 0.01 * Math.sin(i / 45)],
      temperature: 1e-6 * Math.exp(-i / 2000), acceptanceProbability: 0.8 + 0.03 * Math.sin(i / 65),
    });
    for (let i = 0; i < prefill; i++) store.append(make(i));
    const renderTimes: number[] = [];
    const ticks: number[] = [];
    let lastTime = performance.now();
    for (let i = prefill; i < prefill + 120; i++) {
      store.append(make(i));
      store.setProgress({ steps: i * 1000, phase: 'optimizing' });
      await nextFrame();
      const now = performance.now(); ticks.push(now - lastTime); lastTime = now;
      const drawer = document.querySelector<HTMLElement>('[data-testid="optimization-drawer"]');
      renderTimes.push(Number(drawer?.dataset.renderMs ?? 0));
    }
    await nextFrame();
    store.finish('complete');
    renderTimes.sort((a,b) => a-b); ticks.sort((a,b) => a-b);
    const output = {
      samples: store.getView().boundaryFrames, retained: store.getView().points.length,
      drawMedianMs: renderTimes[60], drawP95Ms: renderTimes[114], drawMaxMs: renderTimes.at(-1),
      frameIntervalMedianMs: ticks[60], frameIntervalP95Ms: ticks[114],
      latestSteps: store.getView().latest?.steps,
    };
    setResult(JSON.stringify(output, null, 2)); setRunning(false);
  };
  return <main className="flex min-h-screen bg-background text-foreground">
    <section className="w-80 shrink-0 p-5 space-y-5 border-r">
      <h1 className="text-xl font-semibold">Progress verification</h1>
      <p className="text-sm text-muted-foreground">Production Canvas renderer and store. Reference: IL_17_13.</p>
      <div className="flex flex-col gap-3">
        <button onClick={() => setOpen(!open)}>Toggle drawer</button>
        <button disabled={running} onClick={() => benchmark()}>Stress benchmark</button>
        <button disabled={running} onClick={() => benchmark(3900)}>Max-density benchmark</button>
        <button onClick={() => setWidth(width === 400 ? 310 : 400)}>Toggle narrow width</button>
        <button onClick={() => { begin(); for (const row of reference) store.append({ ...row, runId }); store.finish('complete'); setOpen(true); setResult('Reference restored'); }}>Restore reference</button>
      </div>
      <pre data-testid="benchmark-result" className="text-xs whitespace-pre-wrap break-words">{result}</pre>
    </section>
    <div className="h-screen overflow-hidden" style={{width: open ? width : 0}}>
      <OptimizationDrawer store={store} open={open} onClose={() => setOpen(false)} width={width} />
    </div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<App />);
