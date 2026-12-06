import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { FinalizePanel } from '../src/app/components/FinalizePanel';
import { FixedParameters } from '../src/app/components/FixedParameters';
import { canEqualizeExactly, getPopulationReadiness, type PopulationReadiness } from '../src/lib/population';

function render(populationReadiness: PopulationReadiness, options: {
  automationRunning?: boolean; workerReady?: boolean; popTolerance?: number;
} = {}) {
  const { automationRunning = false, workerReady = true, popTolerance = 0.0001 } = options;
  return renderToStaticMarkup(
    <FinalizePanel
      populationReadiness={populationReadiness} automationRunning={automationRunning} workerReady={workerReady}
      runningAlgorithm={automationRunning ? 'pop-balance' : null}
      popTolerance={popTolerance} popIterations={300}
      onPopToleranceChange={() => {}} onPopIterationsChange={() => {}}
      onRun={() => {}} onStop={() => {}}
    />,
  );
}

function exactButtonDisabled(markup: string) {
  const button = [...markup.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)]
    .find(match => match[2].includes('Equalize exactly'));
  assert.ok(button, 'exact equalization action is present');
  return /\bdisabled=/.test(button[1]);
}

test('exact equality unlocks from current population totals, with no prior balance-run flag', () => {
  const readiness = getPopulationReadiness([0, 100, 100], true);
  assert.equal(readiness.maxDeviationPercent, 0);
  assert.equal(exactButtonDisabled(render(readiness)), false);
});

test('the one-percent boundary is inclusive, but deviations above it are blocked', () => {
  const boundary = getPopulationReadiness([0, 99, 101], true);
  assert.equal(boundary.maxDeviationPercent, 1);
  assert.equal(exactButtonDisabled(render(boundary)), false);
  assert.equal(exactButtonDisabled(render(getPopulationReadiness([0, 98.999, 101.001], true))), true);
});

test('loosening the balance slider cannot unlock a map outside one percent', () => {
  const readiness = getPopulationReadiness([0, 95, 105], true);
  assert.equal(exactButtonDisabled(render(readiness, { popTolerance: 1 })), true);
});

test('unassigned blocks prevent exact equalization, even when those blocks have zero population', () => {
  assert.equal(canEqualizeExactly(getPopulationReadiness([0, 100, 100], false)), false);
  assert.equal(canEqualizeExactly(getPopulationReadiness([2, 99, 99], true)), false);
});

test('missing, empty, and invalid population data fail closed', () => {
  for (const totals of [[], [0], [0, 0, 0], [0, NaN, 100], [0, -1, 100]]) {
    assert.equal(canEqualizeExactly(getPopulationReadiness(totals, true)), false);
  }
});

test('edited maps are re-evaluated using the latest totals', () => {
  assert.equal(canEqualizeExactly(getPopulationReadiness([0, 99.5, 100.5], true)), true);
  assert.equal(canEqualizeExactly(getPopulationReadiness([0, 98, 102], true)), false);
  assert.equal(canEqualizeExactly(getPopulationReadiness([0, 100.5, 99.5], true)), true);
});

test('busy or unavailable workers still disable exact equalization', () => {
  const readiness = getPopulationReadiness([0, 100, 100], true);
  assert.equal(exactButtonDisabled(render(readiness, { automationRunning: true })), true);
  assert.equal(exactButtonDisabled(render(readiness, { workerReady: false })), true);
});

test('Debug shows the effective iteration limit and separates tuning from cooling', () => {
  const markup = renderToStaticMarkup(<FixedParameters stepLimit="1250" popTolerance={0.0001} popIterations={300} />);
  assert.match(markup, /Fixed parameters/);
  assert.match(markup, /1,250/);
  assert.match(markup, /2,000,000/);
  assert.match(markup, /100,000/);
  assert.match(markup, /Tuning proposals are separate from the cooling iteration limit/);
});
