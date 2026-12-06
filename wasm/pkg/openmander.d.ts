/* tslint:disable */
/* eslint-disable */

export class WasmMap {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Values of one data series for every unit in a layer, in index order.
     * Returns `undefined` if the series does not exist.
     */
    column(layer: string | null | undefined, series: string): Float64Array | undefined;
    /**
     * Return geo_ids in index order for every layer, as a JSON string.
     * Shape: `{"block": ["geo1", "geo2", ...], "county": [...], ...}`
     * Used by the plan worker to populate geoIdByIndex immediately on ready,
     * without waiting for the metrics worker to parse the full CSV.
     */
    geo_id_index_json(): string;
    /**
     * Return present layers as an array of strings.
     */
    layers_present(): any;
    /**
     * Construct a Map from an in-memory pack:
     * files: { "data/block.parquet": Uint8Array, "adj/block.csr.bin": Uint8Array, ... }
     */
    constructor(files: any);
    /**
     * For each unit in `child`, the index of its parent unit in `parent`
     * (0xFFFFFFFF if none).
     */
    parent_indices(child: string, parent: string): Uint32Array;
    /**
     * Names of all numeric data series in a layer (sorted), as a JS string array.
     */
    series_names(layer?: string | null): any;
    /**
     * Export layer geometries as GeoJSON FeatureCollection.
     * Returns GeoJSON as a JavaScript object.
     * bounds: Optional bounding box [min_lon, min_lat, max_lon, max_lat] to filter features.
     */
    to_geojson(layer?: string | null, bounds?: Float64Array | null): any;
    /**
     * Generate SVG text for a given layer, optionally colored by series.
     * Returns SVG XML string (UI can set innerHTML or create Blob).
     */
    to_svg(layer?: string | null, series?: string | null): string;
    /**
     * Human-readable unit names for a layer, in index order, as a JS string array.
     */
    unit_names(layer?: string | null): any;
}

export class WasmPlan {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Totals for all parts including unassigned (index 0). Returns a JS array of numbers.
     */
    all_part_totals(series: string): any;
    anneal_balance(series: string, max_iter: number, initial_temp: number, final_temp: number, boundary_factor: number): void;
    /**
     * Run a chunk of annealing iterations at a given temperature with geometric cooling.
     * Returns `{ new_temp, avg_prob, any_accepted }` so the caller can manage the schedule.
     *
     * Config format (subset of anneal_from_json):
     * ```json
     * { "objectives": [...], "phase_cooling_rates": [0.001], "batch_size": 1000 }
     * ```
     */
    anneal_chunk_from_json(config_json: string, temperature: number): any;
    /**
     * Run simulated annealing optimization with a JSON config.
     *
     * Config format:
     * ```json
     * {
     *   "objectives": [{ "metrics": [{ "type": "PopulationDeviationSmooth", "pop_series": "T_20_CENS_Total" }], "weights": [1.0] }],
     *   "max_iter": 500000,
     *   "init_temp": 1.0,
     *   "phase_start_probs": [0.8],
     *   "phase_end_probs": [null],
     *   "phase_cooling_rates": [0.001],
     *   "early_stop_iters": 100000,
     *   "temp_search_batch_size": 1000,
     *   "batch_size": 1000
     * }
     * ```
     */
    anneal_from_json(config_json: string): void;
    /**
     * Read the exact configured metric scores without advancing or changing the plan.
     * Parsed metrics are cached; evaluation uses existing per-district aggregates.
     */
    anneal_metrics_from_json(config_json: string): any;
    /**
     * Tune temperature via binary search until average acceptance probability reaches `target_prob`.
     * Returns the tuned temperature. Runs blocking (fast: ~10-20 batches).
     *
     * Config format (subset of anneal_from_json):
     * ```json
     * { "objectives": [...], "init_temp": 1.0, "phase_start_probs": [0.8], "temp_search_batch_size": 1000 }
     * ```
     */
    anneal_tune_temp_from_json(config_json: string): number;
    /**
     * Assign all blocks belonging to a geographic unit to a given district.
     * `layer`: geographic level ("block", "vtd", "tract", "county", etc.)
     * `geo_id`: FIPS identifier for the unit at that level.
     * `district`: target district (1-indexed; 0 = unassigned). Contiguity is not enforced.
     */
    assign_unit(layer: string, geo_id: string, district: number): void;
    /**
     * Assign all blocks belonging to multiple geographic units to a district in one pass.
     * `geo_ids`: JS array of FIPS strings. Processes all units before returning, so only
     * one geometry/stats recomputation is needed instead of one per unit.
     */
    assign_units_batch(layer: string, geo_ids: Array<any>, district: number): void;
    /**
     * Compatibility assignments export: returns { "geoid": district } (slow for blocks).
     */
    assignments_dict(): any;
    /**
     * FAST assignments export: return a Uint32Array of length = #units in active layer.
     */
    assignments_u32(): Uint32Array;
    /**
     * Get district geometries as WKB bytes.
     *
     * Returns a JavaScript array of objects: [{ district: number, wkb: Uint8Array }, ...]
     * Districts 1 through num_districts are included. District 0 (unassigned) is excluded.
     */
    district_geometries_wkb(): Array<any>;
    /**
     * District totals for a series. Returns a JS array of numbers.
     */
    district_totals(series: string): any;
    equalize(series: string, tolerance: number, max_iter: number): void;
    /**
     * Perform exact population equalization using ILP block swaps.
     * Returns the number of blocks moved (fallback edge count is not
     * exposed in the WASM binding).
     */
    equalize_exact(series: string): number;
    /**
     * Build the equalization graph and spanning tree for the current partition.
     * Prints all edges and feasible net_flows to the browser console, and
     * returns a one-line summary string.  Intended for development/debugging.
     */
    equalize_exact_debug(series: string): string;
    /**
     * Run one outer iteration of equalization. Returns `true` if converged.
     */
    equalize_step(series: string, tolerance: number): boolean;
    /**
     * Load assignments from CSV *text* (browser has no file paths).
     * Accepts full block assignments and prefix-compressed files.
     */
    load_csv_text(csv: string): void;
    /**
     * The locked districts, in ascending order (0 = unassigned).
     */
    locked_districts(): Uint32Array;
    constructor(map: WasmMap, num_districts: number);
    num_districts(): number;
    randomize(): void;
    randomize_minimize_county_splits(series: string): void;
    recombine(a: number, b: number): void;
    /**
     * Series available in the map's weights.
     */
    series(): any;
    /**
     * Set assignments from a Uint32Array (index-based).
     */
    set_assignments_u32(arr: Uint32Array): void;
    /**
     * Lock or unlock a district (0 = unassigned). While locked, no blocks can be added to or
     * removed from it, and optimization algorithms leave it unchanged.
     */
    set_district_locked(district: number, locked: boolean): void;
    tabu_balance(series: string, max_iter: number, tabu_tenure: number, boundary_factor: number, candidates_per_iter: number): void;
    /**
     * Export CSV as *text*. With `compress`, writes `geo_id_prefix,district` rows.
     */
    to_csv_text(compress?: boolean | null): string;
    /**
     * Export layer geometries as GeoJSON FeatureCollection with district assignments.
     * Returns GeoJSON as a JavaScript object.
     * Note: assignments are for the base layer (blocks), so this only works for the base layer.
     * bounds: Optional bounding box [min_lon, min_lat, max_lon, max_lat] to filter features.
     */
    to_geojson(layer?: string | null, bounds?: Float64Array | null): any;
}

/**
 * Called automatically when the WASM module is instantiated.
 * Sets up panic hook so Rust panics appear as console.error in the browser.
 */
export function init(): void;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_wasmplan_free: (a: number, b: number) => void;
    readonly wasmplan_all_part_totals: (a: number, b: number, c: number) => [number, number, number];
    readonly wasmplan_anneal_balance: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly wasmplan_anneal_chunk_from_json: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly wasmplan_anneal_from_json: (a: number, b: number, c: number) => [number, number];
    readonly wasmplan_anneal_metrics_from_json: (a: number, b: number, c: number) => [number, number, number];
    readonly wasmplan_anneal_tune_temp_from_json: (a: number, b: number, c: number) => [number, number, number];
    readonly wasmplan_assign_unit: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly wasmplan_assign_units_batch: (a: number, b: number, c: number, d: any, e: number) => [number, number];
    readonly wasmplan_assignments_dict: (a: number) => [number, number, number];
    readonly wasmplan_assignments_u32: (a: number) => [number, number, number];
    readonly wasmplan_district_geometries_wkb: (a: number) => [number, number, number];
    readonly wasmplan_district_totals: (a: number, b: number, c: number) => [number, number, number];
    readonly wasmplan_equalize: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly wasmplan_equalize_exact: (a: number, b: number, c: number) => [number, number, number];
    readonly wasmplan_equalize_exact_debug: (a: number, b: number, c: number) => [number, number, number, number];
    readonly wasmplan_equalize_step: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly wasmplan_load_csv_text: (a: number, b: number, c: number) => [number, number];
    readonly wasmplan_locked_districts: (a: number) => any;
    readonly wasmplan_new: (a: number, b: number) => [number, number, number];
    readonly wasmplan_num_districts: (a: number) => number;
    readonly wasmplan_randomize: (a: number) => [number, number];
    readonly wasmplan_randomize_minimize_county_splits: (a: number, b: number, c: number) => [number, number];
    readonly wasmplan_recombine: (a: number, b: number, c: number) => [number, number];
    readonly wasmplan_series: (a: number) => [number, number, number];
    readonly wasmplan_set_assignments_u32: (a: number, b: any) => [number, number];
    readonly wasmplan_set_district_locked: (a: number, b: number, c: number) => [number, number];
    readonly wasmplan_tabu_balance: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly wasmplan_to_csv_text: (a: number, b: number) => [number, number, number, number];
    readonly wasmplan_to_geojson: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly __wbg_wasmmap_free: (a: number, b: number) => void;
    readonly wasmmap_column: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly wasmmap_geo_id_index_json: (a: number) => [number, number, number, number];
    readonly wasmmap_layers_present: (a: number) => [number, number, number];
    readonly wasmmap_new: (a: any) => [number, number, number];
    readonly wasmmap_parent_indices: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly wasmmap_series_names: (a: number, b: number, c: number) => [number, number, number];
    readonly wasmmap_to_geojson: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly wasmmap_to_svg: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly wasmmap_unit_names: (a: number, b: number, c: number) => [number, number, number];
    readonly init: () => void;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
