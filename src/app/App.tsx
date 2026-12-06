import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import maplibregl, { Map } from 'maplibre-gl';
import { Protocol } from 'pmtiles';
import { Map as MapIcon, LayoutList } from 'lucide-react';
import { SidePanel } from '@/app/components/SidePanel';
import { OptimizationDrawer } from '@/app/components/OptimizationDrawer';
import { OptimizationStore } from '@/lib/optimizationTelemetry';
import { MapViewer } from '@/app/components/MapViewer';
import { MapToolbar, type DrawingTool } from '@/app/components/MapToolbar';
import { UnitTooltip } from '@/app/components/UnitTooltip';
import { DistrictTooltip } from '@/app/components/DistrictTooltip';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  DEFAULT_ZOOM, DEFAULT_NUM_DISTRICTS, DEFAULT_LAYER, IL_DEFAULT_BOUNDS, getLayerForZoom,
  ZOOM_THRESHOLD_VTD_TO_BLOCK, midZoomLayer, isPolarState, POLAR_ZOOM_OFFSET,
} from './constants/config';
import { usePackIndex } from './hooks/usePackIndex';
import { OUTLINE_OPACITY } from './constants/colors';
import type { EthnicityMetric, ScalarMetric, EthStatusMetric } from './constants/metrics';
import { useSidebarResize } from './hooks/useSidebarResize';
import { usePackLoader } from './hooks/usePackLoader';
import { useMapMetrics } from './hooks/useMapMetrics';
import { useDistrictData } from './hooks/useDistrictData';
import { useMapLayers } from './hooks/useMapLayers';
import { usePaintHandlers } from './hooks/usePaintHandlers';
import { useVisualizationPaint } from './hooks/useVisualizationPaint';
import { useMetricFeatureState } from './hooks/useMetricFeatureState';
import { WorkerPlan, type DistrictStat, type RegionStats, type WorkerPlanCallbacks } from '@/workers/workerPlan';
import { ANNEALING_PARAMETERS as settings, parseOptimizationStepLimit } from '@/lib/optimization';
import { canEqualizeExactly, POPULATION_SERIES, UNKNOWN_POPULATION_READINESS, type PopulationReadiness } from '@/lib/population';
import { availableSeries, columnsFor, electionSeriesLabel, censusSeriesLabel } from '@/app/lib/unitData';

type DistrictColorMetric = 'default' | 'deviation' | 'partisan' | ScalarMetric | EthnicityMetric | EthStatusMetric;

// How many zoom levels before the VTD→block threshold to start prefetching the block layer.
const BLOCK_PRELOAD_RANGE = 0.5;

/**
 * Returns 'active' | 'preload' | 'none' for a layer given current zoom.
 * 'preload' means visibility:visible, opacity:0 — tiles are fetched but invisible.
 * County and VTD are always preloaded (cheap). Block only near its threshold.
 * Manual overrides use 'none' for all inactive layers.
 */
function layerDisplayMode(name: string, activeLayer: string, zoom: number, layerOverride: string | null, hasVtd: boolean, zoomOffset = 0): 'active' | 'preload' | 'none' {
  if (name === activeLayer) return 'active';
  if (layerOverride !== null) return 'none';
  if (name === 'county' || name === midZoomLayer(hasVtd)) return 'preload';
  if (name === 'block' && zoom >= ZOOM_THRESHOLD_VTD_TO_BLOCK - zoomOffset - BLOCK_PRELOAD_RANGE) return 'preload';
  return 'none';
}

// PMTiles protocol handler - set up once
let pmtilesProtocolSetup = false;
function setupPmtilesProtocol() {
  if (pmtilesProtocolSetup) return;
  const protocol = new Protocol();
  maplibregl.addProtocol('pmtiles', protocol.tile);
  pmtilesProtocolSetup = true;
}


export default function App() {
  const { sidebarWidth, handleMouseDown } = useSidebarResize(400);

  const [isMobile, setIsMobile] = useState(() => window.innerWidth < 768);
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [progressOpen, setProgressOpen] = useState(false);
  const showProgress = useCallback(() => setProgressOpen(true), []);
  const closeProgress = useCallback(() => {
    setProgressOpen(false);
    if (window.innerWidth < 768) setMobileTab('panel');
  }, []);
  const progressOverlay = viewportWidth < sidebarWidth + 600;
  const drawerWidth = progressOverlay ? Math.min(440, viewportWidth) : Math.min(sidebarWidth, viewportWidth - sidebarWidth - 320);
  const [mobileTab, setMobileTab] = useState<'map' | 'panel'>('map');

  useEffect(() => {
    const handler = () => { setIsMobile(window.innerWidth < 768); setViewportWidth(window.innerWidth); };
    window.addEventListener('resize', handler);
    return () => window.removeEventListener('resize', handler);
  }, []);

  useEffect(() => {
    setTimeout(() => mapRef.current?.resize(), 0);
  }, [isMobile]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => mapRef.current?.resize());
    return () => cancelAnimationFrame(frame);
  }, [progressOpen, drawerWidth, progressOverlay]);

  const handleMobileTabChange = (tab: 'map' | 'panel') => {
    setMobileTab(tab);
    if (tab === 'map') {
      // setTimeout ensures the div is visible and has real dimensions before resize()
      setTimeout(() => mapRef.current?.resize(), 0);
    }
  };

  // Worker ready state (replaces wasmLoading/wasmError)
  const [workerReady, setWorkerReady] = useState(false);
  const mapRef = useRef<Map | null>(null);
  const mapDivRef = useRef<HTMLDivElement | null>(null);

  const [numDistricts, setNumDistricts] = useState(DEFAULT_NUM_DISTRICTS);
  const [loadedState, setLoadedState] = useState('');
  const [mapInitialized, setMapInitialized] = useState(false);

  // Loading state (shared across hooks via setLoadingStatus)
  const [loadingStatus, setLoadingStatus] = useState('');

  // Level-of-detail: track current layer
  const [currentZoom, setCurrentZoom] = useState<number>(DEFAULT_ZOOM);
  const [activeLayer, setActiveLayer] = useState<string>(DEFAULT_LAYER);
  const [currentLayer, setCurrentLayer] = useState<string>(DEFAULT_LAYER);
  const previousLayerRef = useRef<string>(DEFAULT_LAYER);
  const activeLayerRef = useRef<string>(DEFAULT_LAYER);
  const loadedSourcesRef = useRef<Set<string>>(new Set());
  const [sourcesVersion, setSourcesVersion] = useState(0);

  // Layer override: null = auto (zoom-based), otherwise a fixed layer name
  const [layerOverride, setLayerOverrideState] = useState<string | null>(null);
  const layerOverrideRef = useRef<string | null>(null);
  const setLayerOverride = (v: string | null) => { layerOverrideRef.current = v; setLayerOverrideState(v); };
  const hasVtdRef = useRef(true);
  const polarZoomOffsetRef = useRef(0);

  // Assignments and painting
  const assignmentsRef = useRef<Record<string, number>>({});
  // Authoritative block-level assignments from WASM (index → district).
  // Updated after every assignment-changing worker operation; used by useMetricFeatureState.
  const blockAssignmentsRef = useRef<Uint32Array | null>(null);
  // Called by useMetricFeatureState; invoke after any assignment change for immediate color update.
  const metricStateUpdateRef = useRef<(() => void) | null>(null);
  const featureHashesRef = useRef<Record<string, string>>({});
  const [alertMessage, setAlertMessage] = useState<string | null>(null);
  const [activeDistrict, setActiveDistrict] = useState<number>(1);
  // Districts locked in the plan worker (no blocks may be added or removed). The ref
  // lets long-lived map handlers check locks without re-subscribing.
  const [lockedDistricts, setLockedDistricts] = useState<Set<number>>(new Set());
  const lockedDistrictsRef = useRef<Set<number>>(new Set());
  const applyLockedDistricts = (locked: Iterable<number>) => {
    const set = new Set(locked);
    lockedDistrictsRef.current = set;
    setLockedDistricts(set);
  };
  const [drawingTool, setDrawingTool] = useState<DrawingTool>('pan');
  const [hoverUnit, setHoverUnit] = useState<{ geoId: string; layer: string; index: number; x: number; y: number } | null>(null);
  const [hoverDistrict, setHoverDistrict] = useState<{ district: number; x: number; y: number } | null>(null);
  const isDistrictHoveredRef = useRef(false);
  const [prevDistrict, setPrevDistrict] = useState<number>(0);

  useEffect(() => {
    if (activeDistrict === 0 && drawingTool === 'paint') setDrawingTool('erase');
    if (activeDistrict !== 0 && drawingTool === 'erase') setDrawingTool('paint');
  }, [activeDistrict]); // eslint-disable-line react-hooks/exhaustive-deps -- only react to district changes, not tool changes

  const handleDrawingToolChange = (tool: DrawingTool) => {
    if (tool === 'erase' && activeDistrict !== 0) {
      setPrevDistrict(activeDistrict);
      setActiveDistrict(0);
    } else if (tool === 'paint' && activeDistrict === 0 && prevDistrict !== 0) {
      setActiveDistrict(prevDistrict);
      setPrevDistrict(0);
    }
    if (tool !== 'pointer') { setHoverUnit(null); setHoverDistrict(null); }
    setDrawingTool(tool);
  };
  const [, setDistrictCounts] = useState<Record<number, number>>({});
  const [unassignedBlocks, setUnassignedBlocks] = useState(0); // from the worker's stats

  // Visualization mode
  const [visualizationMode, setVisualizationMode] = useState<'districts' | 'map'>('districts');
  const visualizationModeRef = useRef<'districts' | 'map'>('districts');

  // District table color metric
  const [districtColorMetric, setDistrictColorMetric] = useState<DistrictColorMetric>('default');
  const districtColorMetricRef = useRef<string>('default');
  districtColorMetricRef.current = districtColorMetric;

  // Unit outline visibility
  const [showOutlines, setShowOutlines] = useState(true);
  const showOutlinesRef = useRef(true);
  showOutlinesRef.current = showOutlines;

  // Automation settings
  const [automationRunning, setAutomationRunning] = useState(false);
  const automationRunningRef = useRef(false);
  const abortRequestedRef = useRef(false);
  const [algorithm, setAlgorithm] = useState<'random-initialization' | 'minimize-county-splits' | 'pop-balance' | 'anneal' | 'equalize-exact' | 'debug-equalization-graph'>('minimize-county-splits');
  const [popTolerance, setPopTolerance] = useState(0.0001);
  const [popIterations, setPopIterations] = useState(300);
  const [annealStepLimit, setAnnealStepLimit] = useState('');
  const [optimizationStore] = useState(() => new OptimizationStore());
  const nextRunIdRef = useRef(0);
  const [runningAlgorithm, setRunningAlgorithm] = useState<typeof algorithm | null>(null);
  const optimizationRunning = runningAlgorithm === 'anneal';
  const [populationReadiness, setPopulationReadiness] = useState<PopulationReadiness>(UNKNOWN_POPULATION_READINESS);
  const populationReadinessRef = useRef<PopulationReadiness>(UNKNOWN_POPULATION_READINESS);
  const [annealObjectives, setAnnealObjectives] = useState<string[]>(['population']);

  // Tab state
  const [activeTab, setActiveTab] = useState<'summary' | 'districts' | 'automation' | 'analysis' | 'debug'>('summary');

  // Available / selected data series (election + census)
  const [availableElections, setAvailableElections] = useState<{ series: string; label: string }[]>([]);
  const [availableCensus, setAvailableCensus] = useState<{ series: string; label: string }[]>([]);
  const [selectedElection, setSelectedElection] = useState('E_20_PRES');
  const [selectedCensus, setSelectedCensus] = useState('T_20_CENS');
  const selectedElectionRef = useRef('E_20_PRES');
  const selectedCensusRef   = useRef('T_20_CENS');
  selectedElectionRef.current = selectedElection;
  selectedCensusRef.current   = selectedCensus;

  // Plan worker for background optimization
  const planRef = useRef<WorkerPlan | null>(null);
  const workerReadyRef = useRef(false);
  // Refs so WorkerPlan callbacks always call the latest hook-provided functions.
  const applyWorkerGeometriesRef = useRef<WorkerPlanCallbacks['onGeometries'] | null>(null);
  const applyWorkerStatsRef = useRef<((ds: DistrictStat[], rs: RegionStats) => void) | null>(null);
  // Latest column request; older responses are ignored so a fast series switch can't be overwritten.
  const columnsRequestRef = useRef(0);
  // Bumped when unit data columns arrive so tooltips re-render with the new values.
  const [, setUnitDataVersion] = useState(0);

  const stateConfigs = usePackIndex();

  // Pack loading (fetches pack files, PMTiles buffer)
  const { mapData, loadingPack, pmtilesBufferReady, layerZoomRanges, hasVtd, resetPmtilesBuffer } = usePackLoader(
    loadedState,
    stateConfigs[loadedState],
    setLoadingStatus,
    () => { setDistrictGeoJson(null); },
  );
  hasVtdRef.current = hasVtd;
  const loadedConfig = loadedState ? stateConfigs[loadedState] : undefined;
  polarZoomOffsetRef.current = loadedConfig && isPolarState(loadedConfig) ? POLAR_ZOOM_OFFSET : 0;

  // Per-unit data (geo_ids, names, data columns), populated from the plan worker
  const { unitDataRef, geoIdByIndexRef, clearMetrics, applyReady, applyColumns } = useMapMetrics();

  // District geometries, stats, swatch colors
  const { districtGeoJson, setDistrictGeoJson, districtStats, regionStats, districtSwatchColors, applyWorkerGeometries, applyWorkerStats, resetDistrictData } =
    useDistrictData(districtColorMetric);

  // Keep the refs current so the stable worker handler always calls the latest version.
  applyWorkerGeometriesRef.current = applyWorkerGeometries;
  applyWorkerStatsRef.current = applyWorkerStats;

  // Map layers (PMTiles vector tile source setup)
  useMapLayers({ mapRef, mapInitialized, pmtilesBufferReady, loadedState, loadedConfig, setLoadingStatus, setSourcesVersion, loadedSourcesRef, workerReadyRef });

  // Apply layer override (or revert to zoom-based layer when override is cleared)
  useEffect(() => {
    if (!mapRef.current || !mapInitialized || sourcesVersion === 0) return;
    const map = mapRef.current;
    const targetLayer = layerOverride ?? getLayerForZoom(map.getZoom(), hasVtdRef.current, polarZoomOffsetRef.current);
    previousLayerRef.current = targetLayer;
    activeLayerRef.current = targetLayer;
    const currentZoom = map.getZoom();
    const allLayers = ['state', 'county', 'tract', 'group', 'vtd', 'block'];
    for (const name of allLayers) {
      const mode = layerDisplayMode(name, targetLayer, currentZoom, layerOverride, hasVtdRef.current, polarZoomOffsetRef.current);
      const isActive = mode === 'active';
      const visible = mode !== 'none';
      if (map.getLayer(`units-${name}-fill`)) {
        map.setLayoutProperty(`units-${name}-fill`, 'visibility', visible ? 'visible' : 'none');
        map.setPaintProperty(`units-${name}-fill`, 'fill-opacity', isActive ? 0.7 : 0);
      }
      if (map.getLayer(`units-${name}-line`)) {
        map.setLayoutProperty(`units-${name}-line`, 'visibility', visible ? 'visible' : 'none');
        const lineOpacity = !isActive || !showOutlinesRef.current ? 0 : OUTLINE_OPACITY;
        map.setPaintProperty(`units-${name}-line`, 'line-opacity', lineOpacity);
      }
    }
    setActiveLayer(targetLayer);
    setCurrentLayer(targetLayer);
  }, [layerOverride, mapInitialized, sourcesVersion]);

  // Imperatively update unit outline opacity when the showOutlines toggle changes.
  useEffect(() => {
    if (!mapRef.current || !mapInitialized || sourcesVersion === 0) return;
    const map = mapRef.current;
    const allLayers = ['state', 'county', 'tract', 'group', 'vtd', 'block'];
    for (const name of allLayers) {
      if (!map.getLayer(`units-${name}-line`)) continue;
      const isActive = name === activeLayerRef.current;
      const lineOpacity = !isActive || !showOutlines ? 0 : OUTLINE_OPACITY;
      map.setPaintProperty(`units-${name}-line`, 'line-opacity', lineOpacity);
    }
  }, [showOutlines, mapInitialized, sourcesVersion]);

  // Auto-clear layer override when the user zooms out past a layer's minimum zoom.
  useEffect(() => {
    if (!layerOverride || Object.keys(layerZoomRanges).length === 0) return;
    const range = layerZoomRanges[layerOverride];
    if (range && (currentZoom < range.minzoom || currentZoom > range.maxzoom)) setLayerOverride(null);
  }, [currentZoom, layerZoomRanges, layerOverride]);

  // Paint/erase click handlers
  usePaintHandlers({
    mapRef, mapInitialized, currentLayer, drawingTool, activeDistrict, assignmentsRef, setDistrictCounts, featureHashesRef,
    geoIdByIndexRef, automationRunning,
    onAssignUnit: (layer, geoId, district) => planRef.current?.assignUnit(layer, geoId, district),
    onAssignUnitsBatch: (layer, geoIds, district) => planRef.current?.assignUnitsBatch(layer, geoIds, district),
    canPaintDistrict: (district) => !rejectLockedPaint(district),
    onHoverUnit: (info) => setHoverUnit(info),
    isDistrictHoveredRef,
  });

  // District hover for pointer tool tooltip + highlight
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapInitialized || drawingTool !== 'pointer' || visualizationMode !== 'districts') {
      setHoverDistrict(null);
      return;
    }

    let hoveredId: number | null = null;
    const clearDistrictHover = () => {
      if (hoveredId != null) {
        // Guard: source may have been removed if districtGeoJson was cleared.
        if (map.getSource('district-boundaries')) {
          map.setFeatureState({ source: 'district-boundaries', id: hoveredId }, { hover: false });
        }
        hoveredId = null;
      }
    };

    const onMove = (e: maplibregl.MapLayerMouseEvent) => {
      const district = e.features?.[0]?.properties?.district as number | undefined;
      if (district == null) return;
      if (district !== hoveredId) {
        clearDistrictHover();
        hoveredId = district;
        map.setFeatureState({ source: 'district-boundaries', id: district }, { hover: true });
      }
      isDistrictHoveredRef.current = true;
      setHoverDistrict({ district, x: e.originalEvent.clientX, y: e.originalEvent.clientY });
    };
    const onLeave = () => { clearDistrictHover(); isDistrictHoveredRef.current = false; setHoverDistrict(null); };

    const onClick = (e: maplibregl.MapLayerMouseEvent) => {
      const district = e.features?.[0]?.properties?.district as number | undefined;
      if (district == null) return;
      setActiveDistrict(district);
      setPrevDistrict(0);
    };

    // Native DOM mousemove on the canvas container — fires even during MapLibre
    // drag-pan, unlike MapLibre's own mousemove which stops during a drag.
    const container = map.getCanvasContainer();
    const nativeMouseMove = (e: MouseEvent) => {
      if (hoveredId == null) return;
      setHoverDistrict(prev => prev ? { ...prev, x: e.clientX, y: e.clientY } : null);
    };

    map.on('mousemove', 'district-boundaries-fill', onMove);
    map.on('mouseleave', 'district-boundaries-fill', onLeave);
    map.on('click', 'district-boundaries-fill', onClick);
    container.addEventListener('mousemove', nativeMouseMove);
    return () => {
      map.off('mousemove', 'district-boundaries-fill', onMove);
      map.off('mouseleave', 'district-boundaries-fill', onLeave);
      map.off('click', 'district-boundaries-fill', onClick);
      container.removeEventListener('mousemove', nativeMouseMove);
      clearDistrictHover();
      isDistrictHoveredRef.current = false;
      setHoverDistrict(null);
    };
  }, [drawingTool, visualizationMode, mapInitialized]);

  // Visualization paint (district overlay + base layer coloring)
  useVisualizationPaint({
    mapRef, mapInitialized, sourcesVersion,
    visualizationMode, visualizationModeRef, districtColorMetric,
    districtGeoJson, districtStats, currentLayer,
    activeLayerRef, showOutlinesRef,
  });

  useMetricFeatureState({
    mapRef,
    mapInitialized: mapInitialized && districtColorMetric !== 'default' && districtColorMetric !== 'deviation',
    sourcesVersion,
    visualizationMode,
    districtColorMetric: districtColorMetric as Exclude<DistrictColorMetric, 'default' | 'deviation'>,
    currentLayer,
    blockAssignmentsRef,
    unitDataRef,
    hasVtd,
    showOutlinesRef,
    updateTriggerRef: metricStateUpdateRef,
  });

  // Fetch the data columns for a series selection (only those not already loaded),
  // then switch the unit data store to that selection and recolor.
  const loadColumns = useCallback((elSeries: string, cenSeries: string) => {
    const plan = planRef.current;
    if (!plan) return;
    const token = ++columnsRequestRef.current;
    const loaded = unitDataRef.current.columns['block'] ?? {};
    const missing = columnsFor(elSeries, cenSeries).filter(name => !(name in loaded));
    const request = missing.length > 0 ? plan.getColumns(missing) : Promise.resolve({});
    request.then(columns => {
      if (token !== columnsRequestRef.current) return;
      applyColumns(columns, elSeries, cenSeries);
      setUnitDataVersion(v => v + 1);
      metricStateUpdateRef.current?.();
    }, err => console.error('[App] Failed to load data columns:', err));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Spawn plan worker eagerly so WASM compilation overlaps with pack fetching.
  useEffect(() => {
    const worker = new Worker(new URL('../workers/planWorker.ts', import.meta.url), { type: 'module' });
    planRef.current = new WorkerPlan(worker, {
      onLog: (message) => console.log(message),
      onAnnealProgress: progress => optimizationStore.setProgress(progress),
      onOptimizationSample: (sample, receivedAtMs) => optimizationStore.append(sample, receivedAtMs),
      onAssignments: (data, done) => {
        // A fresh stats message will recheck the actual population deviation.
        populationReadinessRef.current = UNKNOWN_POPULATION_READINESS;
        setPopulationReadiness(UNKNOWN_POPULATION_READINESS);
        // Always update the authoritative block-level array (source of truth for feature states).
        blockAssignmentsRef.current = data;
        // Immediately refresh metric feature states (painting, automation, import).
        metricStateUpdateRef.current?.();
        if (done) {
          const blockMap = geoIdByIndexRef.current['block'];
          if (blockMap) {
            const dict: Record<string, number> = {};
            const counts: Record<number, number> = {};
            for (let i = 0; i < data.length; i++) {
              const d = data[i];
              if (d > 0) { const g = blockMap[i]; if (g) { dict[g] = d; counts[d] = (counts[d] ?? 0) + 1; } }
            }
            assignmentsRef.current = dict;
            setDistrictCounts(counts);
          }
          if (!automationRunningRef.current) setLoadingStatus('');
        }
      },
      onReady: (payload) => {
        populationReadinessRef.current = UNKNOWN_POPULATION_READINESS;
        setPopulationReadiness(UNKNOWN_POPULATION_READINESS);
        applyReady(payload);
        const { elections, census } = availableSeries(payload.seriesNames);
        setAvailableElections(elections);
        setAvailableCensus(census);
        // Fall back to the first available series if the default isn't in this pack.
        const pick = (list: { series: string }[], current: string) =>
          list.length === 0 || list.some(e => e.series === current) ? current : list[0].series;
        const election = pick(elections, selectedElectionRef.current);
        const censusSeries = pick(census, selectedCensusRef.current);
        if (election !== selectedElectionRef.current || censusSeries !== selectedCensusRef.current) {
          selectedElectionRef.current = election;
          selectedCensusRef.current = censusSeries;
          setSelectedElection(election);
          setSelectedCensus(censusSeries);
          planRef.current?.setDataSeries(election, censusSeries);
        }
        // loadColumns is stable (refs + stable setters only), so the mount-time closure is safe.
        loadColumns(selectedElectionRef.current, selectedCensusRef.current);
      },
      onGeometries: (items, dem, rep) => applyWorkerGeometriesRef.current?.(items, dem, rep),
      onStats: (ds, rs, locked, unassigned, readiness) => {
        populationReadinessRef.current = readiness ?? UNKNOWN_POPULATION_READINESS;
        setPopulationReadiness(populationReadinessRef.current);
        applyWorkerStatsRef.current?.(ds, rs);
        applyLockedDistricts(locked);
        setUnassignedBlocks(unassigned);
      },
    });
    return () => { planRef.current?.terminate(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleElectionChange = useCallback((series: string) => {
    setSelectedElection(series);
    selectedElectionRef.current = series;
    loadColumns(series, selectedCensusRef.current);
    planRef.current?.setDataSeries(series, selectedCensusRef.current);
  }, [loadColumns]);

  const handleCensusChange = useCallback((series: string) => {
    setSelectedCensus(series);
    selectedCensusRef.current = series;
    loadColumns(selectedElectionRef.current, series);
    planRef.current?.setDataSeries(selectedElectionRef.current, series);
  }, [loadColumns]);

  // When pack files arrive, initialise the plan worker (which then supplies unit data on 'ready').
  useEffect(() => {
    if (!mapData?.packFiles || !numDistricts || !planRef.current) return;

    blockAssignmentsRef.current = null;
    workerReadyRef.current = false;
    setWorkerReady(false);
    setDrawingTool('pan');
    setDistrictGeoJson(null);
    clearMetrics();
    setLoadingStatus((Math.random() < 0.01 ? 'Imbibing redistricting eggnog...' : 'Initializing redistricting engine...'));

    // Reset the series selection before init so 'ready' loads columns for the defaults.
    selectedElectionRef.current = 'E_20_PRES';
    selectedCensusRef.current = 'T_20_CENS';
    setSelectedElection('E_20_PRES');
    setSelectedCensus('T_20_CENS');
    setAvailableElections([]);
    setAvailableCensus([]);

    applyLockedDistricts([]); // a fresh plan starts with no locked districts

    // In production, pack buffers are transferred to the worker (detached here) — see WorkerPlan.init.
    planRef.current.init(mapData.packFiles, numDistricts).then(() => {
      workerReadyRef.current = true;
      setWorkerReady(true);
      setLoadingStatus('');
    });
  }, [mapData]); // eslint-disable-line react-hooks/exhaustive-deps

  // Initialize map only once
  useEffect(() => {
    if (!mapDivRef.current || mapRef.current) return;

    setupPmtilesProtocol();

    // Suppress noisy MapLibre WebGL texture warnings (harmless deprecation notices)
    const origWarn = console.warn.bind(console);
    console.warn = (...args: unknown[]) => {
      if (typeof args[0] === 'string' && args[0].includes('Alpha-premult')) return;
      origWarn(...args);
    };

    const map = new maplibregl.Map({
      container: mapDivRef.current,
      style: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
      bounds: stateConfigs['illinois']?.bounds ?? IL_DEFAULT_BOUNDS,
      fitBoundsOptions: { padding: { top: 80, right: 32, bottom: 32, left: 32 } },
      minZoom: 4.0,
      antialias: true,
      fadeDuration: 0,
      pixelRatio: window.devicePixelRatio || 1,
    } as maplibregl.MapOptions);
    mapRef.current = map;

    map.on('load', () => {
      map.on('zoom', () => {
        const zoom = map.getZoom();
        setCurrentZoom(zoom);
        if (layerOverrideRef.current) return; // fixed override: skip auto-switching

        const newLayer = getLayerForZoom(zoom, hasVtdRef.current, polarZoomOffsetRef.current);
        const previousLayer = previousLayerRef.current;

        if (newLayer !== previousLayer) {
          previousLayerRef.current = newLayer;
          activeLayerRef.current = newLayer;

          const allLayers = ['state', 'county', 'tract', 'group', 'vtd', 'block'];
          for (const name of allLayers) {
            const mode = layerDisplayMode(name, newLayer, zoom, null, hasVtdRef.current, polarZoomOffsetRef.current);
            const isActive = mode === 'active';
            const visible = mode !== 'none';
            if (map.getLayer(`units-${name}-fill`)) {
              map.setLayoutProperty(`units-${name}-fill`, 'visibility', visible ? 'visible' : 'none');
              map.setPaintProperty(`units-${name}-fill`, 'fill-opacity', isActive ? 0.7 : 0);
            }
            if (map.getLayer(`units-${name}-line`)) {
              map.setLayoutProperty(`units-${name}-line`, 'visibility', visible ? 'visible' : 'none');
              const lineOpacity = !isActive || !showOutlinesRef.current ? 0 : OUTLINE_OPACITY;
              map.setPaintProperty(`units-${name}-line`, 'line-opacity', lineOpacity);
            }
          }

          setActiveLayer(newLayer);
          setCurrentLayer(newLayer);
        }
      });

      const initialZoom = map.getZoom();
      const initialLayer = getLayerForZoom(initialZoom, hasVtdRef.current, polarZoomOffsetRef.current);
      previousLayerRef.current = initialLayer;
      activeLayerRef.current = initialLayer;
      setActiveLayer(initialLayer);
      setCurrentLayer(initialLayer);
      setCurrentZoom(initialZoom);
      setMapInitialized(true);
    });

    return () => {
      if (mapRef.current) { mapRef.current.remove(); mapRef.current = null; }
      setMapInitialized(false);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Painting into a locked district (or erasing while the unassigned district is locked) is
  // refused by the plan worker; catch it here so the user gets an explanation instead of a
  // silent no-op. Blocks inside locked districts are skipped by the worker.
  const rejectLockedPaint = (district: number) => {
    if (!lockedDistrictsRef.current.has(district)) return false;
    setAlertMessage(district === 0
      ? 'Unassigned blocks are locked. Unlock the "None" row in the Districts table to erase blocks.'
      : `District ${district} is locked. Unlock it in the Districts table to add blocks to it.`);
    return true;
  };

  const handleToggleDistrictLock = (district: number) => {
    const locked = !lockedDistrictsRef.current.has(district);
    planRef.current?.setDistrictLocked(district, locked).then(
      applyLockedDistricts,
      (err: Error) => setAlertMessage(`Error: ${err.message}`),
    );
  };

  const handleRunAutomation = (selectedAlgorithm: typeof algorithm = algorithm) => {
    if (!workerReadyRef.current || !planRef.current || automationRunningRef.current) return;
    if (selectedAlgorithm === 'equalize-exact' && !canEqualizeExactly(populationReadinessRef.current)) return;
    const maxSteps = parseOptimizationStepLimit(annealStepLimit);
    if (selectedAlgorithm === 'anneal' && maxSteps === null) return;
    setLoadingStatus('Running...');
    setAutomationRunning(true);
    setRunningAlgorithm(selectedAlgorithm);
    automationRunningRef.current = true;
    let completed = false;
    const done = (error?: unknown) => {
      if (completed) return;
      completed = true;
      if (selectedAlgorithm === 'anneal') optimizationStore.finish(error ? 'error' : abortRequestedRef.current ? 'stopped' : 'complete');
      automationRunningRef.current = false;
      abortRequestedRef.current = false;
      setAutomationRunning(false);
      setRunningAlgorithm(null);
      setLoadingStatus('');
      if (error) setAlertMessage(`Error: ${error instanceof Error ? error.message : String(error)}`);
    };
    if (selectedAlgorithm === 'random-initialization') {
      planRef.current.randomize().then(done, done);
    } else if (selectedAlgorithm === 'minimize-county-splits') {
      planRef.current.randomizeMinimizeCountySplits(POPULATION_SERIES).then(done, done);
    } else if (selectedAlgorithm === 'pop-balance') {
      planRef.current.equalize(POPULATION_SERIES, popTolerance, popIterations).then(done, done);
    } else if (selectedAlgorithm === 'anneal') {
      const metrics = annealObjectives.map(obj => {
        if (obj === 'population')   return { type: 'PopulationDeviationSmooth', pop_series: POPULATION_SERIES };
        if (obj === 'compactness')  return { type: 'CompactnessPolsbyPopper' };
        if (obj === 'competitive')  return { type: 'CompetitivenessGaussian', dem_series: 'E_20_PRES_Dem', rep_series: 'E_20_PRES_Rep', sigma: settings.competitivenessSigma };
        return null;
      }).filter(Boolean);
      const annealConfig = {
        objectives: [{ metrics, weights: metrics.map(() => settings.metricWeight) }],
        max_iter: maxSteps,
        init_temp: settings.initialTemperature,
        phase_start_probs: [settings.targetAcceptance],
        phase_end_probs: [null],
        phase_cooling_rates: [settings.coolingRate],
        temp_search_batch_size: settings.tuningBatchSize,
        batch_size: settings.coolingBatchSize,
      };
      const runId = ++nextRunIdRef.current;
      optimizationStore.start({
        id: runId, maxSteps: maxSteps!,
        metrics: metrics.map(metric => ({ name: metric!.type, weight: settings.metricWeight })),
      });
      setProgressOpen(true);
      const isEmpty = !districtStats?.some(d => d.population > 0);
      const preStep = isEmpty
        ? planRef.current.randomize().then(() => planRef.current!.equalize(POPULATION_SERIES, settings.emptyPlanBalanceTolerance, settings.emptyPlanBalancePassLimit))
        : Promise.resolve();
      preStep.then(() => abortRequestedRef.current ? done() : planRef.current!.anneal(JSON.stringify(annealConfig), runId)).then(done, done);
    } else if (selectedAlgorithm === 'equalize-exact') {
      planRef.current.equalizeExact(POPULATION_SERIES).then(done, done);
    } else if (selectedAlgorithm === 'debug-equalization-graph') {
      planRef.current.debugEqualizationGraph(POPULATION_SERIES).then(done, done);
    }
  };

  const handleAbortAutomation = useCallback(() => { abortRequestedRef.current = true; planRef.current?.abort(); }, []);

  const handleRefreshDistricts = () => {
    planRef.current?.computeGeometries();
  };

  const handleExportPlan = () => {
    const blockAssignments = blockAssignmentsRef.current;
    const blockIds = geoIdByIndexRef.current['block'];
    if (!blockAssignments || !blockIds) return;
    const rows = ['GEOID20,District'];
    for (let i = 0; i < blockIds.length; i++) {
      const district = blockAssignments[i];
      if (district > 0) rows.push(`${blockIds[i]},${district}`);
    }
    const blob = new Blob([rows.join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${loadedState}-plan.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportPlan = (file: File) => {
    const blockIds = geoIdByIndexRef.current['block'];
    if (!blockIds) { setAlertMessage('Error: Map data not loaded yet.'); return; }
    const geoIdToIndex = new globalThis.Map(blockIds.map((geoId, i) => [geoId, i] as const));
    const size = blockIds.length;

    file.text().then(text => {
      const arr = new Uint32Array(size);
      const newAssignments: Record<string, number> = {};
      const lines = text.split('\n');
      const headers = lines[0].trim().split(',').map(h => h.toLowerCase());
      const geoCol = headers.findIndex(h => h === 'geoid20' || h === 'geo_id');
      const distCol = headers.findIndex(h => h === 'district');
      if (geoCol === -1 || distCol === -1) {
        setAlertMessage('Error: CSV must have a GEOID20 (or geo_id) column and a District column.');
        return;
      }
      let matched = 0, unmatched = 0;
      for (const line of lines.slice(1)) {
        const cols = line.trim().split(',');
        const [geoId, districtStr] = [cols[geoCol], cols[distCol]];
        if (!geoId || !districtStr) continue;
        const district = parseInt(districtStr);
        const idx = geoIdToIndex.get(geoId);
        if (idx != null && district > 0) {
          arr[idx] = district;
          newAssignments[geoId] = district;
          matched++;
        } else if (geoId) {
          unmatched++;
        }
      }
      if (matched === 0) {
        setAlertMessage(`Error: No blocks matched the loaded state. Make sure the CSV is for ${loadedState}.`);
        return;
      }
      const maxDistrict = Object.values(newAssignments).reduce((m, v) => v > m ? v : m, 0);
      if (maxDistrict > numDistricts) {
        setAlertMessage(`Error: CSV contains district ${maxDistrict} but the current plan only has ${numDistricts} district${numDistricts === 1 ? '' : 's'}. Recreate the map with the correct number of districts and try again.`);
        return;
      }
      assignmentsRef.current = newAssignments;
      setDistrictCounts(
        Object.values(newAssignments).reduce<Record<number, number>>((acc, d) => {
          acc[d] = (acc[d] ?? 0) + 1; return acc;
        }, {})
      );
      applyLockedDistricts([]); // the worker unlocks every district before importing
      planRef.current?.setAssignments(arr).then(() => {
        setVisualizationMode('districts');
        if (unmatched > 0) {
          setAlertMessage(`Imported ${matched.toLocaleString()} blocks. Warning: ${unmatched.toLocaleString()} rows did not match any block in the loaded state.`);
        } else {
          setAlertMessage(`Successfully imported ${matched.toLocaleString()} block assignments.`);
        }
      }, (err: Error) => setAlertMessage(`Import failed: ${err.message}`));
    });
  };

  const handleLoadMap = (state: string, districts: number) => {
    assignmentsRef.current = {};
    setDistrictCounts({});
    resetDistrictData();
    setVisualizationMode('districts');
    setDistrictColorMetric('default');
    setShowOutlines(true);
    setLayerOverride(null);
    if (state !== loadedState) {
      // A different state brings a new series list on 'ready'. (Same-state reloads keep the
      // current list: newPlan doesn't re-send 'ready', so clearing it would hide the selectors.)
      setAvailableElections([]);
      setAvailableCensus([]);
      resetPmtilesBuffer();
    } else if (mapData && planRef.current) {
      // Same state — the map is already loaded in the worker; just start a fresh plan on it.
      blockAssignmentsRef.current = null;
      workerReadyRef.current = false;
      setWorkerReady(false);
      setDrawingTool('pan');
      setLoadingStatus('Creating new plan...');
      applyLockedDistricts([]);
      planRef.current.newPlan(districts).then(() => {
        workerReadyRef.current = true;
        setWorkerReady(true);
        setLoadingStatus('');
      });
    }
    setLoadedState(state);
    setNumDistricts(districts);
  };

  const handleClearAssignments = () => {
    assignmentsRef.current = {};
    setDistrictCounts({});
    if (mapRef.current && currentLayer === 'block') {
      const fillLayerId = `units-${currentLayer}-fill`;
      const features = mapRef.current.queryRenderedFeatures({ layers: [fillLayerId] });
      for (const feature of features) {
        const geoId = feature.properties?.geo_id;
        if (geoId) mapRef.current.setFeatureState({ source: 'units-all', sourceLayer: currentLayer, id: geoId }, { district: null });
      }
    }
  };

  const sidePanelProps = {
    activeTab,
    onTabChange: setActiveTab,
    numDistricts,
    onNumDistrictsChange: setNumDistricts,
    loadedState,
    stateConfigs,
    onLoadMap: handleLoadMap,
    onPendingStateChange: (state: string) => {
      if (loadedState) return;
      const config = stateConfigs[state];
      if (config && mapRef.current) {
        mapRef.current.stop();
        mapRef.current.fitBounds(config.bounds, { animate: true, padding: { top: 80, right: 32, bottom: 32, left: 32 }, curve: 0.5 });
      }
    },
    activeDistrict,
    onActiveDistrictChange: (n: number) => { setActiveDistrict(n); if (n !== 0) setPrevDistrict(0); },
    lockedDistricts,
    onToggleDistrictLock: handleToggleDistrictLock,
    unassignedBlocks,
    paintMode: drawingTool === 'paint',
    onPaintModeChange: (enabled: boolean) => setDrawingTool(enabled ? 'paint' : 'pan'),
    visualizationMode,
    onVisualizationModeChange: (mode: string) => setVisualizationMode(mode as 'districts' | 'map'),
    onRefreshDistricts: handleRefreshDistricts,
    onClearAssignments: handleClearAssignments,
    districtColorMetric,
    onDistrictColorMetricChange: (m: string) => {
      setDistrictColorMetric(m as DistrictColorMetric);
      setShowOutlines(m === 'default' || m === 'deviation');
    },
    districtStats,
    regionStats,
    districtSwatchColors,
    workerReady,
    currentZoom,
    currentLayer,
    loadingStatus,
    algorithm,
    onAlgorithmChange: setAlgorithm,
    popTolerance,
    onPopToleranceChange: setPopTolerance,
    popIterations,
    onPopIterationsChange: setPopIterations,
    annealStepLimit,
    onAnnealStepLimitChange: setAnnealStepLimit,
    optimizationStore,
    onShowProgress: showProgress,
    optimizationRunning,
    runningAlgorithm,
    populationReadiness,
    annealObjectives,
    onAnnealObjectivesChange: setAnnealObjectives,
    automationRunning,
    onRunAutomation: handleRunAutomation,
    onAbortAutomation: handleAbortAutomation,
    onExportPlan: handleExportPlan,
    onImportPlan: handleImportPlan,
    availableElections,
    availableCensus,
    selectedElection,
    selectedCensus,
    onElectionChange: handleElectionChange,
    onCensusChange: handleCensusChange,
  };

  const mapViewer = (
    <MapViewer
      mapRef={mapRef}
      mapDivRef={mapDivRef}
      onMapInitialized={() => setMapInitialized(true)}
      loadingPack={loadingPack}
      loadingStatus={loadingStatus}
      activeLayer={activeLayer}
    >
      {drawingTool === 'pointer' && hoverDistrict && (
        <DistrictTooltip
          district={hoverDistrict.district}
          x={hoverDistrict.x}
          y={hoverDistrict.y}
          districtStats={districtStats}
          districtColorMetric={districtColorMetric}
          electionName={electionSeriesLabel(selectedElection)}
          censusName={censusSeriesLabel(selectedCensus)}
        />
      )}
      {drawingTool === 'pointer' && !hoverDistrict && hoverUnit && (
        <UnitTooltip
          geoId={hoverUnit.geoId}
          layer={hoverUnit.layer}
          index={hoverUnit.index}
          x={hoverUnit.x}
          y={hoverUnit.y}
          districtColorMetric={districtColorMetric}
          store={unitDataRef.current}
        />
      )}
      <MapToolbar
        drawingTool={drawingTool}
        onDrawingToolChange={handleDrawingToolChange}
        prevDistrict={prevDistrict}
        visualizationMode={visualizationMode}
        onVisualizationModeChange={(mode) => setVisualizationMode(mode as 'districts' | 'map')}
        districtColorMetric={districtColorMetric}
        onDistrictColorMetricChange={(m) => {
          setDistrictColorMetric(m as DistrictColorMetric);
          setShowOutlines(m === 'default' || m === 'deviation');
        }}
        layerOverride={layerOverride}
        onLayerOverrideChange={setLayerOverride}
        currentZoom={currentZoom}
        layerZoomRanges={layerZoomRanges}
        hasVtd={hasVtd}
        visible={mapInitialized && !loadingPack && pmtilesBufferReady}
        workerReady={workerReady}
        activeDistrict={activeDistrict}
        showOutlines={showOutlines}
        onShowOutlinesChange={setShowOutlines}
      />
    </MapViewer>
  );

  return (
    <>
    <div className="h-screen w-screen overflow-hidden flex flex-col">
      {/* Main content row (desktop) / stack (mobile) */}
      <div className="flex-1 flex overflow-hidden" style={{ flexDirection: isMobile ? 'column' : 'row' }}>
        {/* Sidebar */}
        <div
          className={isMobile && mobileTab !== 'panel' ? 'hidden' : 'overflow-hidden'}
          style={isMobile ? { flex: 1 } : { width: `${sidebarWidth}px`, flexShrink: 0 }}
        >
          <SidePanel {...sidePanelProps} />
        </div>

        {/* Resize handle — always rendered so sibling order stays constant */}
        <div
          onMouseDown={!isMobile ? handleMouseDown : undefined}
          className={isMobile ? 'hidden' : 'w-1 bg-border hover:bg-primary cursor-col-resize flex-shrink-0 transition-colors'}
        />

        <div
          className={progressOverlay ? 'fixed top-0 bottom-0 right-0 z-40 overflow-hidden shadow-xl' : 'shrink-0 overflow-hidden'}
          style={{ width: progressOpen ? drawerWidth : 0 }}
        >
          <OptimizationDrawer store={optimizationStore} open={progressOpen} onClose={closeProgress} width={drawerWidth} mobile={progressOverlay} onStop={handleAbortAutomation} running={optimizationRunning} />
        </div>

        {/* Map — always rendered, hidden on mobile when panel tab is active */}
        <div
          className={isMobile && mobileTab !== 'map' ? 'hidden' : 'overflow-hidden'}
          style={{ flex: 1 }}
        >
          {mapViewer}
        </div>
      </div>

      {/* Mobile tab bar — always rendered so sibling order stays constant */}
      <div className={`border-t bg-background shrink-0 ${isMobile ? 'flex' : 'hidden'}`}>
        <button
          onClick={() => handleMobileTabChange('panel')}
          className={`flex-1 flex flex-col items-center justify-center py-3 gap-1 text-xs font-medium transition-colors ${mobileTab === 'panel' ? 'text-primary' : 'text-muted-foreground'}`}
        >
          <LayoutList className="w-5 h-5" />
          Menu
        </button>
        <button
          onClick={() => handleMobileTabChange('map')}
          className={`flex-1 flex flex-col items-center justify-center py-3 gap-1 text-xs font-medium transition-colors ${mobileTab === 'map' ? 'text-primary' : 'text-muted-foreground'}`}
        >
          <MapIcon className="w-5 h-5" />
          Map
        </button>
      </div>
    </div>

    {alertMessage !== null && createPortal(

      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setAlertMessage(null)}>
        <div className="bg-white rounded-xl shadow-2xl p-6 w-full max-w-md mx-4 flex flex-col gap-4" onClick={e => e.stopPropagation()}>
          <p className="text-sm">{alertMessage}</p>
          <div className="flex justify-end">
            <button
              className="px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors"
              onClick={() => setAlertMessage(null)}
            >
              OK
            </button>
          </div>
        </div>
      </div>,
      document.body
    )}
    </>
  );
}
