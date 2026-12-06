import type { HistoryPoint, OptimizationView } from '@/lib/optimizationTelemetry';

export const METRIC_COLORS = ['#16a34a', '#9333ea', '#ea8a00', '#0891b2', '#be185d'];
const OBJECTIVE_COLOR = '#2563eb';
const ACCEPTANCE_COLOR = '#dc2626';
const TEMPERATURE_COLOR = '#2563eb';
const PADDING = { left: 46, right: 47, top: 15, bottom: 31 };

export function shortNumber(value: number): string {
  if (Math.abs(value) >= 1e6) return `${+(value / 1e6).toFixed(1)}M`;
  if (Math.abs(value) >= 1e3) return `${+(value / 1e3).toFixed(1)}k`;
  if (Math.abs(value) > 0 && Math.abs(value) < 0.001) return value.toExponential(1);
  return String(+value.toFixed(3));
}

function range(points: readonly HistoryPoint[], series: number[]): [number, number] {
  let min = Infinity, max = -Infinity;
  for (const point of points) for (const index of series) {
    if (Number.isFinite(point.minimum[index])) min = Math.min(min, point.minimum[index]);
    if (Number.isFinite(point.maximum[index])) max = Math.max(max, point.maximum[index]);
  }
  if (!Number.isFinite(min)) return [0, 1];
  const pad = max > min ? (max - min) * 0.1 : Math.max(0.01, Math.abs(max) * 0.05);
  return [min - pad, max + pad];
}

function prepare(canvas: HTMLCanvasElement) {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (width <= 0 || height <= 0) return null;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.font = '10px system-ui, sans-serif';
  return { ctx, width, height };
}

export function drawProgressCanvas(canvas: HTMLCanvasElement, view: OptimizationView, kind: 'quality' | 'activity') {
  const prepared = prepare(canvas);
  if (!prepared) return;
  const { ctx, width, height } = prepared;
  const w = Math.max(1, width - PADDING.left - PADDING.right);
  const h = Math.max(1, height - PADDING.top - PADDING.bottom);
  const maxSteps = Math.max(1, view.latest?.steps ?? 1);
  const x = (steps: number) => PADDING.left + steps / maxSteps * w;
  const count = view.run?.metrics.length ?? 0;
  const qualityIndices = Array.from({ length: count + 1 }, (_, i) => i);
  const domain = kind === 'quality' ? range(view.points, qualityIndices) : [0, 1];
  const tempDomain = range(view.points, [count + 2]);
  const y = (value: number) => PADDING.top + h - (value - domain[0]) / (domain[1] - domain[0]) * h;
  const ty = (value: number) => PADDING.top + h - (value - tempDomain[0]) / (tempDomain[1] - tempDomain[0]) * h;

  ctx.lineWidth = 1;
  for (let tick = 0; tick <= 4; tick++) {
    const f = tick / 4;
    const yy = PADDING.top + h * (1 - f);
    ctx.strokeStyle = 'rgba(148,163,184,0.22)';
    ctx.beginPath(); ctx.moveTo(PADDING.left, yy); ctx.lineTo(PADDING.left + w, yy); ctx.stroke();
    ctx.fillStyle = '#64748b'; ctx.textAlign = 'right';
    ctx.fillText(kind === 'activity' ? `${Math.round(f * 100)}%` : shortNumber(domain[0] + f * (domain[1] - domain[0])), PADDING.left - 7, yy + 3);
    if (kind === 'activity') {
      ctx.fillStyle = TEMPERATURE_COLOR; ctx.textAlign = 'left';
      ctx.fillText(Math.pow(10, tempDomain[0] + f * (tempDomain[1] - tempDomain[0])).toExponential(1), PADDING.left + w + 6, yy + 3);
    }
    const xx = PADDING.left + f * w;
    ctx.fillStyle = '#64748b'; ctx.textAlign = 'center';
    ctx.fillText(shortNumber(f * maxSteps), xx, height - 13);
  }

  ctx.save();
  ctx.beginPath(); ctx.rect(PADDING.left, PADDING.top, w, h); ctx.clip();
  const trace = (index: number, color: string, scale: (value: number) => number, dashed = false) => {
    ctx.strokeStyle = color; ctx.lineWidth = index === 0 ? 2.2 : 1.5;
    ctx.setLineDash(dashed ? [5, 3] : []);
    ctx.beginPath();
    let started = false;
    for (const point of view.points) {
      const value = point.values[index];
      if (!Number.isFinite(value)) { started = false; continue; }
      const xx = x(point.sample.steps), yy = scale(value);
      if (started) ctx.lineTo(xx, yy); else ctx.moveTo(xx, yy);
      started = true;
    }
    ctx.stroke();
    ctx.setLineDash([]); ctx.globalAlpha = 0.4;
    ctx.beginPath();
    for (const point of view.points) {
      const min = point.minimum[index], max = point.maximum[index];
      if (Number.isFinite(min) && Number.isFinite(max) && max > min) {
        const xx = x(point.sample.steps);
        ctx.moveTo(xx, scale(min)); ctx.lineTo(xx, scale(max));
      }
    }
    ctx.stroke(); ctx.globalAlpha = 1;
  };

  if (kind === 'quality') {
    for (let i = 0; i < count; i++) trace(i + 1, METRIC_COLORS[i % METRIC_COLORS.length], y, true);
    trace(0, OBJECTIVE_COLOR, y);
    if (view.best) {
      ctx.strokeStyle = '#a16207'; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(x(view.best.steps), PADDING.top); ctx.lineTo(x(view.best.steps), PADDING.top + h); ctx.stroke();
      ctx.setLineDash([]); ctx.fillStyle = '#a16207';
      ctx.beginPath(); ctx.arc(x(view.best.steps), y(view.best.score), 3, 0, 2 * Math.PI); ctx.fill();
    }
  } else {
    trace(count + 1, ACCEPTANCE_COLOR, y);
    trace(count + 2, TEMPERATURE_COLOR, ty);
  }
  ctx.restore();
  if (view.points.length === 0) {
    ctx.fillStyle = '#64748b'; ctx.textAlign = 'center'; ctx.font = '12px system-ui, sans-serif';
    ctx.fillText(view.progress.phase === 'tuning' ? 'Preparing the search…' : 'Run Optimize to see progress', width / 2, height / 2);
  }
}
