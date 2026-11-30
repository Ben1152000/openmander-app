// Persistent Web Worker for plan computation.
// The WasmMap is loaded once on 'init' and reused across calls.
//
// Messages in:
//   { type: 'init', packFiles: Record<string, Uint8Array>, numDistricts: number }
//   { type: 'randomize' }
//   { type: 'randomize-minimize-county-splits', series: string }
//   { type: 'equalize', series: string, tolerance: number, maxIter: number, chunkSize?: number }
//   { type: 'compute-geometries' }
//   { type: 'assign-unit', layer: string, geoId: string, district: number }
//   { type: 'anneal', configJson: string }
//   { type: 'new-plan', numDistricts: number }                 — fresh plan on the already-loaded map
//   { type: 'get-columns', id: number, series: string[] }      — per-layer data columns (answered out of band)
//   { type: 'set-district-locked', id, district, locked }      — lock/unlock a district (answered out of band)
//
// Messages out:
//   { type: 'ready', geoIdIndex, unitNames, blockParents, seriesNames } — init complete
//   { type: 'response', id, result?, error? }                  — reply to an out-of-band request
//     get-columns → Record<layer, Record<series, Float64Array>> (buffers transferred)
//     set-district-locked → number[] (all locked districts)
//   { type: 'assignments', data: Uint32Array, done: boolean } — progress or completion (buffer transferred)
//   { type: 'geometries', items: {district: number, wkb: Uint8Array}[] } — WKB per district (buffers transferred)
//   { type: 'stats', districtStats, regionStats, lockedDistricts, unassignedBlocks, unsolicited? } — district/region stats
//     (lockedDistricts: current locks, since an operation can change them, e.g. randomizing
//     releases an unassigned-district lock that covers every block)
//     (unsolicited: sent without a pending request, e.g. after set-data-series)
//   { type: 'log', message: string }                          — forwarded console.log (worker runs off main thread)
//   { type: 'error', message: string }

import init, { WasmMap, WasmPlan } from '../../wasm/pkg/openmander';

// Forward logs to the main thread so they appear in the DevTools console under the page context.
function log(message: string) {
  (self as any).postMessage({ type: 'log', message });
}

// Intercept console methods so WASM output (web_sys::console::log etc.) is forwarded to the main thread.
// Must run before WASM init so the patched console is in place when the module loads.
const stringify = (arg: any): string => {
  if (typeof arg === 'string') return arg;
  if (arg === null || arg === undefined) return String(arg);
  try { return JSON.stringify(arg) ?? String(arg); } catch { return String(arg); }
};

(['log', 'warn', 'error', 'info', 'debug'] as const).forEach((method) => {
  const original = console[method].bind(console);
  (console as any)[method] = (...args: any[]) => {
    original(...args); // still visible in worker DevTools context
    (self as any).postMessage({ type: 'log', message: args.map(stringify).join(' ') });
  };
});

// Start WASM compilation immediately when the worker is spawned so it overlaps
// with pack file fetching on the main thread instead of running sequentially.
const wasmReady = init();

let wasmMap: WasmMap | null = null;
let wasmPlan: WasmPlan | null = null;
let abortRequested = false;

let electionSeries = 'E_20_PRES';
let censusSeries   = 'T_20_CENS';
function vapColumn() {
  const m = censusSeries.match(/^T_(\d\d)_CENS$/);
  return m ? `V_${m[1]}_VAP_Total` : 'V_20_VAP_Total';
}

const GEOMETRY_UPDATE_INTERVAL_MS = 500;
let lastGeometryMs = 0;

const GOLDEN_ANGLE = 137.50776405;

function districtColorWorker(index: number): string {
  const hue = (index * GOLDEN_ANGLE + 10) % 360;
  return `hsl(${hue.toFixed(1)} 65% 52%)`;
}

function sendGeometries() {
  if (!wasmPlan) return;
  const raw = wasmPlan.district_geometries_wkb();
  const items: { district: number; wkb: Uint8Array }[] = [];
  for (let i = 0; i < (raw as any).length; i++) {
    const entry = (raw as any)[i];
    items.push({ district: entry.district as number, wkb: entry.wkb as Uint8Array });
  }

  // Include partisan totals so the main thread doesn't need to call plan.district_totals()
  const available: string[] = (wasmPlan as any).series() as string[];
  const demTotals: number[] | null = available.includes(`${electionSeries}_Dem`)
    ? Array.from((wasmPlan as any).district_totals(`${electionSeries}_Dem`) as number[]) : null;
  const repTotals: number[] | null = available.includes(`${electionSeries}_Rep`)
    ? Array.from((wasmPlan as any).district_totals(`${electionSeries}_Rep`) as number[]) : null;

  const transferables = items.map(item => item.wkb.buffer as ArrayBuffer);
  (self as any).postMessage({ type: 'geometries', items, demTotals, repTotals }, transferables);
  lastGeometryMs = performance.now();
}

function sendStats(unsolicited = false) {
  if (!wasmPlan) return;
  const available: string[] = Array.from((wasmPlan as any).series() as any) as string[];

  const sumAll = (series: string): number => {
    if (!available.includes(series)) return 0;
    return (Array.from((wasmPlan as any).all_part_totals(series) as any) as number[]).reduce((a, b) => a + b, 0);
  };

  // Region stats
  const regionPop = sumAll(`${censusSeries}_Total`);
  const regionDem = sumAll(`${electionSeries}_Dem`);
  const regionRep = sumAll(`${electionSeries}_Rep`);
  const epct = (series: string) => regionPop > 0 ? (sumAll(series) / regionPop) * 100 : 0;
  const regionStats = {
    totalPop: regionPop,
    demVotes: regionDem,
    repVotes: regionRep,
    whitePct:    epct(`${censusSeries}_White`),
    blackPct:    epct(`${censusSeries}_Black`),
    hispanicPct: epct(`${censusSeries}_Hispanic`),
    asianPct:    epct(`${censusSeries}_Asian`),
    nativePct:   epct(`${censusSeries}_Native`),
    pacificPct:  epct(`${censusSeries}_Pacific`),
  };

  // Per-district stats
  const populations: number[] = available.includes(`${censusSeries}_Total`)
    ? Array.from((wasmPlan as any).district_totals(`${censusSeries}_Total`) as any) as number[]
    : [];

  // With the unassigned district locked, its blocks are out of every district, so districts
  // share only the assigned population (matches the core's population-deviation metrics).
  const lockedDistricts = Array.from(wasmPlan.locked_districts());
  const districtedPop = lockedDistricts.includes(0) ? populations.reduce((a, b) => a + b, 0) : regionPop;
  const ideal = districtedPop > 0 && populations.length > 0 ? districtedPop / populations.length : 0;

  const demVotes: number[] | null = available.includes(`${electionSeries}_Dem`)
    ? Array.from((wasmPlan as any).district_totals(`${electionSeries}_Dem`) as any) as number[] : null;
  const repVotes: number[] | null = available.includes(`${electionSeries}_Rep`)
    ? Array.from((wasmPlan as any).district_totals(`${electionSeries}_Rep`) as any) as number[] : null;
  const landM2: number[] | null = available.includes('land_m2')
    ? Array.from((wasmPlan as any).district_totals('land_m2') as any) as number[] : null;
  const presTotal: number[] | null = available.includes(`${electionSeries}_Total`)
    ? Array.from((wasmPlan as any).district_totals(`${electionSeries}_Total`) as any) as number[] : null;
  const vapCol = vapColumn();
  const vap20: number[] | null = available.includes(vapCol)
    ? Array.from((wasmPlan as any).district_totals(vapCol) as any) as number[] : null;

  const ethnicGroups = ['White', 'Black', 'Hispanic', 'Asian', 'Native', 'Pacific'] as const;
  const ethnicTotals: Record<string, number[] | null> = {};
  for (const g of ethnicGroups) {
    const col = `${censusSeries}_${g}`;
    ethnicTotals[g] = available.includes(col)
      ? Array.from((wasmPlan as any).district_totals(col) as any) as number[]
      : null;
  }

  const districtStats = populations.map((pop, i) => {
    const pct = (arr: number[] | null) => arr && pop > 0 ? (arr[i] / pop) * 100 : 0;
    return {
      district: i + 1,
      color: districtColorWorker(i),
      population: pop,
      deviation: ideal > 0 && pop > 0 ? ((pop - ideal) / ideal) * 100 : 0,
      demVotes: demVotes?.[i] ?? 0,
      repVotes: repVotes?.[i] ?? 0,
      areaSqKm: landM2 ? landM2[i] / 1e6 : 0,
      populationDensity: landM2 && landM2[i] > 0 ? pop / (landM2[i] / 1e6) : 0,
      votesCast: presTotal ? presTotal[i] : ((demVotes?.[i] ?? 0) + (repVotes?.[i] ?? 0)),
      turnout: vap20 && vap20[i] > 0
        ? (presTotal ? presTotal[i] : ((demVotes?.[i] ?? 0) + (repVotes?.[i] ?? 0))) / vap20[i]
        : 0,
      vap: vap20?.[i] ?? 0,
      whitePct:    pct(ethnicTotals['White']),
      blackPct:    pct(ethnicTotals['Black']),
      hispanicPct: pct(ethnicTotals['Hispanic']),
      asianPct:    pct(ethnicTotals['Asian']),
      nativePct:   pct(ethnicTotals['Native']),
      pacificPct:  pct(ethnicTotals['Pacific']),
    };
  });

  // Blocks in no district (including zero-population water blocks); drives the "None" row.
  let unassignedBlocks = 0;
  for (const d of wasmPlan.assignments_u32()) if (d === 0) unassignedBlocks++;

  (self as any).postMessage({ type: 'stats', districtStats, regionStats, lockedDistricts, unassignedBlocks, unsolicited });
}

/// Answer an out-of-band request: run `handler` and post its result (or error) tagged with `id`.
function respond(id: number, handler: () => { result: unknown; transfer?: ArrayBuffer[] }) {
  try {
    const { result, transfer = [] } = handler();
    (self as any).postMessage({ type: 'response', id, result }, transfer);
  } catch (err) {
    (self as any).postMessage({ type: 'response', id, error: String(err) });
  }
}

/// Every requested series that exists, for every layer.
function getColumns(series: string[]) {
  if (!wasmMap) throw new Error('Worker not initialized');
  const columns: Record<string, Record<string, Float64Array>> = {};
  const transfer: ArrayBuffer[] = [];
  for (const layer of wasmMap.layers_present() as string[]) {
    const layerCols: Record<string, Float64Array> = {};
    for (const name of series) {
      const col = wasmMap.column(layer, name);
      if (col) { layerCols[name] = col; transfer.push(col.buffer as ArrayBuffer); }
    }
    columns[layer] = layerCols;
  }
  return { result: columns, transfer };
}

/// Lock or unlock a district; returns the full list of locked districts.
function setDistrictLocked(district: number, locked: boolean) {
  if (!wasmPlan) throw new Error('Worker not initialized');
  wasmPlan.set_district_locked(district, locked);
  return { result: Array.from(wasmPlan.locked_districts()) };
}

self.onmessage = async (e: MessageEvent) => {
  const msg = e.data as
    | { type: 'init'; packFiles: Record<string, Uint8Array>; numDistricts: number }
    | { type: 'randomize' }
    | { type: 'randomize-minimize-county-splits'; series: string }
    | { type: 'equalize'; series: string; tolerance: number; maxIter: number; chunkSize?: number }
    | { type: 'equalize-exact'; series: string }
    | { type: 'debug-equalization-graph'; series: string }
    | { type: 'compute-geometries' }
    | { type: 'assign-unit'; layer: string; geoId: string; district: number }
    | { type: 'assign-units-batch'; layer: string; geoIds: string[]; district: number }
    | { type: 'set-assignments'; data: Uint32Array }
    | { type: 'anneal'; configJson: string }
    | { type: 'abort' }
    | { type: 'set-data-series'; electionSeries: string; censusSeries: string }
    | { type: 'new-plan'; numDistricts: number }
    | { type: 'get-columns'; id: number; series: string[] }
    | { type: 'set-district-locked'; id: number; district: number; locked: boolean };

  try {
    if (msg.type === 'abort') {
      abortRequested = true;
      return;
    }

    if (msg.type === 'set-data-series') {
      electionSeries = msg.electionSeries;
      censusSeries   = msg.censusSeries;
      sendStats(true);
      if (lastGeometryMs > 0) sendGeometries();
      return;
    }

    if (msg.type === 'get-columns') {
      respond(msg.id, () => getColumns(msg.series));
      return;
    }

    if (msg.type === 'set-district-locked') {
      respond(msg.id, () => setDistrictLocked(msg.district, msg.locked));
      return;
    }

    if (msg.type === 'init') {
      await wasmReady;

      wasmMap?.free();
      wasmPlan?.free();

      // Reset series to defaults for the new map.
      electionSeries = 'E_20_PRES';
      censusSeries   = 'T_20_CENS';

      wasmMap = new WasmMap(msg.packFiles);
      // Pack bytes are now in WASM linear memory; drop JS references so GC can
      // reclaim the ~1 GB of JS ArrayBuffers before Plan allocation begins.
      for (const key in msg.packFiles) delete (msg.packFiles as any)[key];
      wasmPlan = new WasmPlan(wasmMap, msg.numDistricts);
      lastGeometryMs = 0;

      // Unit identity data for the main thread (painting, tooltips, coarse-layer coloring).
      // Numeric columns are requested separately via 'get-columns'.
      const geoIdIndex: Record<string, string[]> = JSON.parse(wasmMap.geo_id_index_json());
      const layers = Object.keys(geoIdIndex);
      const unitNames: Record<string, string[]> = {};
      const blockParents: Record<string, Uint32Array> = {};
      for (const layer of layers) {
        unitNames[layer] = wasmMap.unit_names(layer) as string[];
        if (layer !== 'block') blockParents[layer] = wasmMap.parent_indices('block', layer);
      }
      const seriesNames = wasmMap.series_names('block') as string[];

      sendStats();
      log('[Worker] Ready');
      (self as any).postMessage(
        { type: 'ready', geoIdIndex, unitNames, blockParents, seriesNames },
        Object.values(blockParents).map(a => a.buffer),
      );

    } else if (msg.type === 'new-plan') {
      if (!wasmMap) throw new Error('Worker not initialized');
      wasmPlan?.free();
      wasmPlan = new WasmPlan(wasmMap, msg.numDistricts);
      lastGeometryMs = 0;
      const emptyAssignments = new Uint32Array(wasmPlan.assignments_u32());
      (self as any).postMessage({ type: 'assignments', data: emptyAssignments, done: true }, [emptyAssignments.buffer]);
      sendStats();

    } else if (msg.type === 'randomize') {
      if (!wasmPlan) throw new Error('Worker not initialized');

      log('[Worker] Randomizing...');
      wasmPlan.randomize();
      log('[Worker] Randomize done');

      const assignments = new Uint32Array(wasmPlan.assignments_u32());
      (self as any).postMessage({ type: 'assignments', data: assignments, done: true }, [assignments.buffer]);
      sendGeometries();
      sendStats();

    } else if (msg.type === 'randomize-minimize-county-splits') {
      if (!wasmPlan) throw new Error('Worker not initialized');

      log('[Worker] Randomizing (minimize county splits)...');
      (wasmPlan as any).randomize_minimize_county_splits(msg.series);
      log('[Worker] Randomize done');

      const assignments = new Uint32Array(wasmPlan.assignments_u32());
      (self as any).postMessage({ type: 'assignments', data: assignments, done: true }, [assignments.buffer]);
      sendGeometries();
      sendStats();

    } else if (msg.type === 'equalize') {
      if (!wasmPlan) throw new Error('Worker not initialized');

      const { series, tolerance, maxIter, chunkSize = 20 } = msg;

      for (let iter = 0; iter < maxIter;) {
        let converged = false;
        const end = Math.min(iter + chunkSize, maxIter);
        for (; iter < end; iter++) {
          converged = wasmPlan.equalize_step(series, tolerance);
          if (converged) break;
        }

        const done = converged || iter >= maxIter;
        const assignments = new Uint32Array(wasmPlan.assignments_u32());
        (self as any).postMessage({ type: 'assignments', data: assignments, done }, [assignments.buffer]);

        if (done || performance.now() - lastGeometryMs >= GEOMETRY_UPDATE_INTERVAL_MS) {
          sendGeometries();
        }

        if (done) {
          if (!converged) log(`Equalization incomplete after ${maxIter} iterations`);
          sendStats();
          break;
        }

        // Yield so the worker event loop can process a cancel/abort message before the next chunk.
        await new Promise<void>(r => setTimeout(r, 0));
        if (abortRequested) {
          abortRequested = false;
          sendStats();
          break;
        }
      }

    } else if (msg.type === 'equalize-exact') {
      if (!wasmPlan) throw new Error('Worker not initialized');
      log('[Worker] Running exact equalization...');
      const blocksMoved: number = (wasmPlan as any).equalize_exact(msg.series);
      log(`[Worker] Exact equalization complete: ${blocksMoved} block(s) moved`);
      const assignments = new Uint32Array(wasmPlan.assignments_u32());
      (self as any).postMessage({ type: 'assignments', data: assignments, done: true }, [assignments.buffer]);
      sendGeometries();
      sendStats();

    } else if (msg.type === 'debug-equalization-graph') {
      if (!wasmPlan) throw new Error('Worker not initialized');
      log('[Worker] Building equalization graph...');
      const summary: string = (wasmPlan as any).equalize_exact_debug(msg.series);
      log(`[Worker] ${summary}`);
      sendStats();

    } else if (msg.type === 'compute-geometries') {
      sendGeometries();
      sendStats();

    } else if (msg.type === 'set-assignments') {
      if (!wasmPlan) throw new Error('Worker not initialized');
      // Importing replaces the whole plan, so it starts with every district unlocked
      // (the core rejects replacing a locked district's blocks).
      for (const district of wasmPlan.locked_districts()) wasmPlan.set_district_locked(district, false);
      wasmPlan.set_assignments_u32(msg.data);
      const setAssignments = new Uint32Array(wasmPlan.assignments_u32());
      (self as any).postMessage({ type: 'assignments', data: setAssignments, done: true }, [setAssignments.buffer]);
      sendGeometries();
      sendStats();

    } else if (msg.type === 'assign-unit') {
      if (!wasmPlan) throw new Error('Worker not initialized');
      (wasmPlan as any).assign_unit(msg.layer, msg.geoId, msg.district);
      // done: false — incremental update for feature-state display only; does not
      // trigger assignmentsRef / districtCounts recalculation on the main thread.
      const unitAssignments = new Uint32Array(wasmPlan.assignments_u32());
      (self as any).postMessage({ type: 'assignments', data: unitAssignments, done: false }, [unitAssignments.buffer]);
      sendGeometries();
      sendStats();

    } else if (msg.type === 'anneal') {
      if (!wasmPlan) throw new Error('Worker not initialized');
      const config = JSON.parse(msg.configJson);
      const earlyStopIters: number = config.early_stop_iters ?? 100000;
      const batchSize: number = config.batch_size ?? 1000;

      // Phase 1: temperature tuning (blocking, ~10-20 batches)
      log('[Worker] Annealing: tuning temperature...');
      let temperature: number = (wasmPlan as any).anneal_tune_temp_from_json(msg.configJson);
      log(`[Worker] Tuned temperature: ${temperature}`);

      // Send intermediate state after tuning so the map updates
      const tuneAssignments = new Uint32Array(wasmPlan.assignments_u32());
      (self as any).postMessage({ type: 'assignments', data: tuneAssignments, done: false }, [tuneAssignments.buffer]);
      sendGeometries();
      await new Promise<void>(r => setTimeout(r, 0));

      // Phase 2: cooling loop, chunked with UI updates between each batch
      let itersSinceChange = 0;
      while (true) {
        const result: { new_temp: number; avg_prob: number; any_accepted: boolean } =
          (wasmPlan as any).anneal_chunk_from_json(msg.configJson, temperature);
        temperature = result.new_temp;

        if (result.any_accepted) { itersSinceChange = 0; }
        else { itersSinceChange += batchSize; }

        const done = itersSinceChange >= earlyStopIters;
        const coolAssignments = new Uint32Array(wasmPlan.assignments_u32());
        (self as any).postMessage({ type: 'assignments', data: coolAssignments, done }, [coolAssignments.buffer]);
        sendGeometries();
        if (done) sendStats();

        if (done) break;
        await new Promise<void>(r => setTimeout(r, 0));
        if (abortRequested) {
          abortRequested = false;
          sendStats();
          break;
        }
      }

      log('[Worker] Anneal complete');

    } else if (msg.type === 'assign-units-batch') {
      if (!wasmPlan) throw new Error('Worker not initialized');
      // Single Rust call processes all geo_ids in one block-table pass; geometry/stats
      // are recomputed once at the end instead of once per unit.
      (wasmPlan as any).assign_units_batch(msg.layer, msg.geoIds, msg.district);
      const batchAssignments = new Uint32Array(wasmPlan.assignments_u32());
      (self as any).postMessage({ type: 'assignments', data: batchAssignments, done: true }, [batchAssignments.buffer]);
      sendGeometries();
      sendStats();
    }
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err) });
  }
};
