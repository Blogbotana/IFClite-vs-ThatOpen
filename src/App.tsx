import { useEffect, useMemo, useRef, useState } from 'react';
import { getPersistedArtifactUrl } from './lib/file-system';
import {
  type BenchPhase,
  type DetailKey,
  type EngineId,
  type EngineResult,
  ALL_ENGINES,
  DETAILS,
  DETAIL_CIRCLE_SEGMENTS,
  armEngine,
  clearBenchSession,
  getBenchFileName,
  getBenchFileSize,
  getDetailPref,
  getInstancingPref,
  getParallelPref,
  getRunDetail,
  getRunInstancing,
  getRunParallel,
  getSelectedEngine,
  loadBenchFile,
  loadEngineResult,
  saveEngineResult,
  setDetailPref,
  setInstancingPref,
  setParallelPref,
  setSelectedEngine,
  startBench,
} from './lib/bench-store';
import type {
  ArtifactInfo,
  EntitySummary,
  TreeNode,
  ViewerAdapter,
  ViewerMetric,
  ViewerState,
} from './types';

type Accent = EngineId;

interface EngineDef {
  id: EngineId;
  title: string;
  subtitle: string;
  accent: Accent;
  kind: 'canvas' | 'host';
}

const ENGINE_DEFS: Record<EngineId, EngineDef> = {
  ifclite: { id: 'ifclite', title: 'IFClite', subtitle: 'WebGPU', accent: 'ifclite', kind: 'canvas' },
  ifcnext: { id: 'ifcnext', title: 'ifc-next', subtitle: 'WASM / WebGL2', accent: 'ifcnext', kind: 'host' },
  thatopen: { id: 'thatopen', title: 'ThatOpen', subtitle: 'web-ifc', accent: 'thatopen', kind: 'host' },
};

async function createAdapter(id: EngineId, el: HTMLElement): Promise<ViewerAdapter> {
  const detail = getRunDetail();
  if (id === 'ifclite') {
    const { createIfcLiteAdapter } = await import(/* webpackChunkName: "viewer-ifclite" */ './lib/ifclite');
    return createIfcLiteAdapter(el as HTMLCanvasElement, {
      tessellationQuality: detail,
      parallel: getRunParallel(),
      instancing: getRunInstancing(),
    });
  }
  if (id === 'ifcnext') {
    const { createIfcNextAdapter } = await import('./lib/ifcnext');
    return createIfcNextAdapter(el as HTMLDivElement);
  }
  const { createThatOpenAdapter } = await import(/* webpackChunkName: "viewer-thatopen" */ './lib/thatopen');
  return createThatOpenAdapter(el as HTMLDivElement, { circleSegments: DETAIL_CIRCLE_SEGMENTS[detail] });
}

function IconBase({ children }: { children: React.ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

function HomeIcon() {
  return (
    <IconBase>
      <path d="M3 11.5 12 4l9 7.5" />
      <path d="M6 10.5V20h12v-9.5" />
    </IconBase>
  );
}

function IconToolbarButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button className="toolbar-icon-btn" onClick={onClick} type="button" title={label} aria-label={label}>
      {children}
    </button>
  );
}

const initialViewerState = (): ViewerState => ({
  ready: false,
  busy: false,
  progress: { phase: 'Idle', percent: 0 },
  logs: ['Waiting for IFC file...'],
  metrics: [],
  artifacts: [],
  tree: [],
  entityIndex: {},
});

function viewerLabelValue(metrics: ViewerMetric[], label: string): string {
  return metrics.find((metric) => metric.label === label)?.value ?? '—';
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)} s`;
}

// Extract a comparable number from a formatted metric string, normalising to a
// base unit (time → ms, size → bytes, counts → plain).
function parseMetricNumber(value: string): number | null {
  const match = value.match(/([\d.,]+)\s*(ms|s|MB|KB|B)?/i);
  if (!match) return null;
  const n = parseFloat(match[1].replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  switch ((match[2] ?? '').toLowerCase()) {
    case 's':
      return n * 1000;
    case 'mb':
      return n * 1024 * 1024;
    case 'kb':
      return n * 1024;
    default:
      return n;
  }
}

function useViewerState(title: string) {
  const [state, setState] = useState<ViewerState>(initialViewerState);

  const api = useMemo(
    () => ({
      resetForRun(phase = 'Initializing') {
        setState({
          ready: true,
          busy: true,
          progress: { phase, percent: 0 },
          logs: [`${title}: reset`, `${title}: waiting for parsing pipeline`],
          metrics: [],
          artifacts: [],
          tree: [],
          entityIndex: {},
          openStartedAt: undefined,
          openMs: undefined,
          reopenMs: undefined,
        });
      },
      startTimer() {
        setState((current) => ({ ...current, openStartedAt: performance.now(), openMs: undefined }));
      },
      markReady() {
        setState((current) => ({ ...current, ready: true }));
      },
      // Stop the open-timer at render-ready (fired by the adapter's onReady,
      // before any artifact export). Wins over finish(): once set, it sticks.
      markOpen() {
        setState((current) =>
          current.openMs !== undefined || current.openStartedAt === undefined
            ? current
            : { ...current, openMs: performance.now() - current.openStartedAt },
        );
      },
      setError(error: string) {
        setState((current) => ({
          ...current,
          busy: false,
          error,
          openMs: undefined,
          logs: [...current.logs, `${title}: ERROR ${error}`],
        }));
      },
      finish() {
        setState((current) => ({
          ...current,
          busy: false,
          // Keep the render-ready open time if onReady already set it; else
          // fall back to the full load duration (adapters without onReady).
          openMs:
            current.openMs !== undefined
              ? current.openMs
              : current.openStartedAt !== undefined
                ? performance.now() - current.openStartedAt
                : current.openMs,
        }));
      },
      setProgress(phase: string, percent: number) {
        setState((current) => ({ ...current, progress: { phase, percent } }));
      },
      appendLog(message: string) {
        setState((current) => ({ ...current, logs: [...current.logs, message].slice(-120) }));
      },
      setMetrics(metrics: ViewerMetric[]) {
        setState((current) => ({ ...current, metrics }));
      },
      setArtifacts(artifacts: ViewerState['artifacts']) {
        setState((current) => ({ ...current, artifacts }));
      },
      setTree(tree: TreeNode[]) {
        setState((current) => ({ ...current, tree }));
      },
      setEntityIndex(entityIndex: Record<number, EntitySummary>) {
        setState((current) => ({ ...current, entityIndex }));
      },
      setSelected(entity?: EntitySummary) {
        setState((current) => ({ ...current, selected: entity }));
      },
      setReopen(ms: number) {
        setState((current) => ({ ...current, reopenMs: ms }));
      },
      hydrate(result: EngineResult) {
        setState((current) => ({
          ...current,
          ready: true,
          busy: false,
          error: result.error,
          progress: { phase: result.error ? 'Error' : 'Complete', percent: 100 },
          logs: result.logs,
          metrics: result.metrics,
          artifacts: result.artifacts,
          openMs: result.openMs,
          reopenMs: result.reopenMs,
        }));
      },
    }),
    [title],
  );

  return { state, api };
}

type ViewerApi = ReturnType<typeof useViewerState>['api'];

// ---------------------------------------------------------------------------
// Comparison table (engines side by side, in run order)
// ---------------------------------------------------------------------------
interface CompareEngine {
  def: EngineDef;
  state: ViewerState;
}

interface CompareRow {
  label: string;
  get: (state: ViewerState, id: EngineId) => string;
  kind?: 'time' | 'size';
}

const COMPARE_ROWS: CompareRow[] = [
  { label: 'Open time', get: (s) => (s.openMs !== undefined ? formatSeconds(s.openMs) : '—'), kind: 'time' },
  { label: 'Re-open (cache)', get: (s) => (s.reopenMs !== undefined ? formatSeconds(s.reopenMs) : '—'), kind: 'time' },
  { label: 'End-to-end', get: (s) => viewerLabelValue(s.metrics, 'End-to-end time'), kind: 'time' },
  {
    label: 'Parse / convert',
    get: (s, id) => viewerLabelValue(s.metrics, id === 'ifclite' ? 'IFC parsing time' : 'IFC conversion time'),
    kind: 'time',
  },
  { label: 'Render ready', get: (s) => viewerLabelValue(s.metrics, 'Render ready time'), kind: 'time' },
  {
    label: 'First frame',
    get: (s, id) => (id === 'thatopen' ? '—' : viewerLabelValue(s.metrics, 'First geometry frame')),
    kind: 'time',
  },
  { label: 'Artifact size', get: (s) => viewerLabelValue(s.metrics, 'Artifact size'), kind: 'size' },
  { label: 'Entities', get: (s, id) => (id === 'thatopen' ? '—' : viewerLabelValue(s.metrics, 'Entities')) },
  {
    label: 'Meshes / Fragments',
    get: (s, id) => viewerLabelValue(s.metrics, id === 'thatopen' ? 'Fragments' : 'Meshes'),
  },
  { label: 'Products', get: (s) => viewerLabelValue(s.metrics, 'Products') },
  { label: 'Tiles', get: (s) => viewerLabelValue(s.metrics, 'Tiles') },
  { label: 'Schema', get: (s) => viewerLabelValue(s.metrics, 'Schema') },
];

function ComparisonTable({ engines }: { engines: CompareEngine[] }) {
  const gridStyle = { ['--cols' as string]: String(engines.length) } as React.CSSProperties;
  const hasData = engines.some((e) => e.state.metrics.length > 0);

  if (!hasData) {
    return <div className="cmp-empty">Browse for an IFC file, then run each engine to compare results here.</div>;
  }

  return (
    <div className="cmp-table" role="table" aria-label="Engine comparison" style={gridStyle}>
      <div className="cmp-row cmp-head" role="row">
        <span className="cmp-label" role="columnheader">Metric</span>
        {engines.map((e) => (
          <span className={`cmp-cell cmp-engine ${e.def.accent}`} role="columnheader" key={e.def.id}>
            {e.def.title} <span className="cmp-sub">{e.def.subtitle}</span>
          </span>
        ))}
      </div>
      {COMPARE_ROWS.map((row) => {
        const values = engines.map((e) => e.state.error ? '—' : row.get(e.state, e.def.id));
        const nums = values.map((v) => (row.kind ? parseMetricNumber(v) : null));
        const valid = nums.filter((n): n is number => n !== null);

        let winnerIdx = -1;
        let badge: string | null = null;
        if (row.kind && valid.length >= 2) {
          const min = Math.min(...valid);
          const max = Math.max(...valid);
          if (min !== max) {
            winnerIdx = nums.findIndex((n) => n === min);
            const ratio = min > 0 ? max / min : 0;
            if (ratio >= 1.05) {
              badge = `×${ratio >= 10 ? ratio.toFixed(0) : ratio.toFixed(1)} ${row.kind === 'size' ? 'smaller' : 'faster'}`;
            }
          }
        }

        return (
          <div className="cmp-row" role="row" key={row.label}>
            <span className="cmp-label" role="rowheader">{row.label}</span>
            {engines.map((e, i) => (
              <span className={`cmp-cell${i === winnerIdx ? ' win' : ''}`} role="cell" key={e.def.id}>
                <span className="cmp-value">{values[i]}</span>
                {i === winnerIdx && badge && <span className="cmp-badge">{badge}</span>}
              </span>
            ))}
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Artifact download links per engine
// ---------------------------------------------------------------------------
function ArtifactLinks({ artifacts }: { artifacts: ArtifactInfo[] }) {
  const [urls, setUrls] = useState<Record<string, string>>({});

  useEffect(() => {
    let active = true;
    const created: string[] = [];
    void (async () => {
      const entries = await Promise.all(
        artifacts.map(async (a) => {
          if (a.path === 'browser-memory') return [a.path, ''] as const;
          const url = await getPersistedArtifactUrl(a.path);
          if (url) created.push(url);
          return [a.path, url ?? ''] as const;
        }),
      );
      if (!active) {
        created.forEach((u) => URL.revokeObjectURL(u));
        return;
      }
      setUrls(Object.fromEntries(entries.filter((e): e is readonly [string, string] => Boolean(e[1]))));
    })();
    return () => {
      active = false;
      created.forEach((u) => URL.revokeObjectURL(u));
      setUrls({});
    };
  }, [artifacts]);

  if (artifacts.length === 0) {
    return <span className="artifact-empty">—</span>;
  }

  return (
    <ul className="artifact-list">
      {artifacts.map((a) => (
        <li key={a.path}>
          {urls[a.path] ? (
            <a className="artifact-link" href={urls[a.path]} target="_blank" rel="noreferrer" download={a.name}>
              {a.name}
            </a>
          ) : (
            <span>{a.name}</span>
          )}
          <span className="artifact-size">{(a.size / 1024).toFixed(1)} KB</span>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Bottom dock: comparison / logs
// ---------------------------------------------------------------------------
function Dock({ engines }: { engines: CompareEngine[] }) {
  const [tab, setTab] = useState<'comparison' | 'logs'>('comparison');
  const gridStyle = { ['--cols' as string]: String(engines.length) } as React.CSSProperties;

  return (
    <section className="dock">
      <div className="dock-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'comparison'}
          className={`dock-tab${tab === 'comparison' ? ' active' : ''}`}
          onClick={() => setTab('comparison')}
        >
          Comparison
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'logs'}
          className={`dock-tab${tab === 'logs' ? ' active' : ''}`}
          onClick={() => setTab('logs')}
        >
          Logs
        </button>
      </div>

      <div className="dock-body">
        {tab === 'comparison' ? (
          <>
            <ComparisonTable engines={engines} />
            <div className="artifacts-row" style={gridStyle}>
              <span className="cmp-label">Artifacts</span>
              {engines.map((e) => (
                <div className="artifact-col" key={e.def.id}>
                  <ArtifactLinks artifacts={e.state.artifacts} />
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className="logs-view" style={gridStyle}>
            {engines.map((e) => (
              <div className="logs-col" key={e.def.id}>
                <h4 className={`cmp-engine ${e.def.accent}`}>
                  {e.def.title} <span className="cmp-sub">{e.def.subtitle}</span>
                </h4>
                <pre className="log-pre">{e.state.logs.join('\n')}</pre>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Heads-up display: live model-open timer
// ---------------------------------------------------------------------------
function ViewerHud({ state }: { state: ViewerState }) {
  const [, forceTick] = useState(0);

  const isTiming = state.busy && state.openStartedAt !== undefined && state.openMs === undefined;
  useEffect(() => {
    if (!isTiming) {
      return undefined;
    }
    let raf = 0;
    const loop = () => {
      forceTick((n) => (n + 1) & 0xffff);
      raf = window.requestAnimationFrame(loop);
    };
    raf = window.requestAnimationFrame(loop);
    return () => window.cancelAnimationFrame(raf);
  }, [isTiming]);

  const openLabel = (() => {
    if (state.openMs !== undefined) return formatSeconds(state.openMs);
    if (isTiming && state.openStartedAt !== undefined) return formatSeconds(performance.now() - state.openStartedAt);
    return '—';
  })();

  return (
    <div className="viewer-hud" aria-label="Open time">
      <span className="hud-label">Open time</span>
      <span className={`hud-value${isTiming ? ' active' : ''}`}>{openLabel}</span>
    </div>
  );
}

function ViewerPanel({
  def,
  state,
  elRef,
  onReset,
  note,
}: {
  def: EngineDef;
  state: ViewerState;
  elRef: React.RefObject<HTMLCanvasElement | null> | React.RefObject<HTMLDivElement | null>;
  onReset: () => void;
  note?: string;
}) {
  const percent = Math.round(state.progress.percent);
  const showProgress = state.busy && percent < 100;

  return (
    <section className="viewer-panel">
      <header className="viewer-header">
        <div className="viewer-title">
          <span className={`viewer-dot ${def.accent}`} aria-hidden="true" />
          <h2>{def.title}</h2>
          <span className="viewer-sub">{def.subtitle}</span>
          {state.busy && <span className="viewer-phase">{state.progress.phase}</span>}
        </div>
        <div className="viewer-header-actions" role="toolbar" aria-label={`${def.title} viewer tools`}>
          <IconToolbarButton label="Reset view" onClick={onReset}>
            <HomeIcon />
          </IconToolbarButton>
        </div>
      </header>

      <div className="viewer-top">
        <div className={`canvas-shell ${def.id}`}>
          {def.kind === 'canvas' ? (
            <canvas ref={elRef as React.RefObject<HTMLCanvasElement | null>} className="viewer-canvas" />
          ) : (
            <div ref={elRef as React.RefObject<HTMLDivElement | null>} className="viewer-host" />
          )}
          {(state.error || note) && <div className="viewport-note">{state.error || note}</div>}
          <ViewerHud state={state} />
          {showProgress && (
            <div className="viewer-progress" aria-hidden="true">
              <div className={`viewer-progress-bar ${def.accent}`} style={{ width: `${percent}%` }} />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

export default function App() {
  const ifcLiteCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const nextHostRef = useRef<HTMLDivElement | null>(null);
  const nextAdapterRef = useRef<ViewerAdapter | null>(null);
  const thatOpenHostRef = useRef<HTMLDivElement | null>(null);
  const ifcLiteAdapterRef = useRef<ViewerAdapter | null>(null);
  const thatOpenAdapterRef = useRef<ViewerAdapter | null>(null);

  const elRefs: Record<EngineId, React.RefObject<HTMLCanvasElement | null> | React.RefObject<HTMLDivElement | null>> = {
    ifclite: ifcLiteCanvasRef,
    ifcnext: nextHostRef,
    thatopen: thatOpenHostRef,
  };
  const adapterRefs: Record<EngineId, React.MutableRefObject<ViewerAdapter | null>> = {
    ifclite: ifcLiteAdapterRef,
    ifcnext: nextAdapterRef,
    thatopen: thatOpenAdapterRef,
  };

  const sIfc = useViewerState('IFClite');
  const sNext = useViewerState('ifc-next');
  const sThat = useViewerState('ThatOpen');
  const states: Record<EngineId, { state: ViewerState; api: ViewerApi }> = {
    ifclite: sIfc,
    ifcnext: sNext,
    thatopen: sThat,
  };

  // Always start idle and NEVER auto-run on mount — a run only begins when the
  // user clicks Run / Browse (which sets `phase` in React state). Freshness comes
  // from the user manually restarting the browser between engines; results + file
  // persist in localStorage / IndexedDB so the comparison survives the restart.
  const [phase, setPhase] = useState<BenchPhase>('idle');

  // Which single engine the next Run measures (one engine per fresh-browser run).
  const [selectedEngine, setSelectedEngineState] = useState<EngineId>(getSelectedEngine);
  const [detailPref, setDetailPrefState] = useState<DetailKey>(getDetailPref);
  const [parallelPref, setParallelPrefState] = useState<boolean>(getParallelPref);
  const [instancingPref, setInstancingPrefState] = useState<boolean>(getInstancingPref);

  const selectedFileName = getBenchFileName() ?? 'No IFC file selected';
  const hasFile = getBenchFileName() !== null;
  const benchSize = getBenchFileSize();
  const selectedFileSize = benchSize !== null ? formatBytes(benchSize) : null;

  const fileSchema = (() => {
    for (const id of ALL_ENGINES) {
      const s = viewerLabelValue(states[id].state.metrics, 'Schema');
      if (s !== '—') return s;
    }
    return null;
  })();

  // The engine shown on the single canvas: the one being measured (or just
  // measured) while a run is live, else the currently-selected engine.
  const activeEngine: EngineId = phase === 'idle' || phase === 'done' ? selectedEngine : phase;
  const measuring = phase !== 'idle' && phase !== 'done';

  useEffect(() => {
    let disposed = false;
    let createdAdapter: ViewerAdapter | null = null;

    const measure = async (api: ViewerApi, adapter: ViewerAdapter, title: string, file: { name: string; buffer: ArrayBuffer }): Promise<EngineResult> => {
      const logs: string[] = [];
      let metrics: ViewerMetric[] = [];
      let artifacts: ArtifactInfo[] = [];
      let error: string | undefined;

      api.resetForRun();
      api.startTimer();
      const startedAt = performance.now();
      // Render-ready open time (model on screen), excluding artifact export.
      // Falls back to full load duration if the adapter never fires onReady.
      let openMsAtReady: number | undefined;
      try {
        await adapter.load({
          file: new File([file.buffer], file.name),
          buffer: file.buffer,
          onProgress: ({ phase: p, percent }) => !disposed && api.setProgress(p, percent),
          onLog: (message) => {
            logs.push(message);
            if (!disposed) api.appendLog(message);
          },
          onMetrics: (m) => {
            metrics = m;
            if (!disposed) api.setMetrics(m);
          },
          onArtifacts: (a) => {
            artifacts = a;
            if (!disposed) api.setArtifacts(a);
          },
          onReady: () => {
            if (openMsAtReady === undefined) {
              openMsAtReady = performance.now() - startedAt;
              if (!disposed) api.markOpen();
            }
          },
          onTree: () => {},
          onEntityIndex: () => {},
          onSelected: (entity) => !disposed && api.setSelected(entity),
        });
        logs.push(`${title}: pipeline completed.`);
        if (!disposed) {
          api.finish();
          api.appendLog(`${title}: pipeline completed.`);
        }
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
        logs.push(error);
        if (!disposed) api.setError(error);
      }

      // Headline open time = render-ready (model on screen), not full load
      // (which includes the artifact export). Fall back to full load if the
      // adapter never signalled onReady (e.g. it errored before render-ready).
      const openMs = error ? undefined : openMsAtReady ?? performance.now() - startedAt;

      // Warm re-open: reload the geometry the cold load just cached (no parse,
      // no CSG) and time it. Only for adapters that implement reopen().
      let reopenMs: number | undefined;
      if (!error && !disposed && adapter.reopen) {
        try {
          const reopenStart = performance.now();
          await adapter.reopen({
            file: new File([file.buffer], file.name),
            buffer: file.buffer,
            onProgress: ({ phase: p, percent }) => !disposed && api.setProgress(p, percent),
            onLog: (message) => {
              logs.push(message);
              if (!disposed) api.appendLog(message);
            },
            onMetrics: () => {},
            onArtifacts: () => {},
            onTree: () => {},
            onEntityIndex: () => {},
            onSelected: () => {},
          });
          reopenMs = performance.now() - reopenStart;
          if (!disposed) api.setReopen(reopenMs);
        } catch (e) {
          logs.push(`${title}: re-open failed: ${e instanceof Error ? e.message : String(e)}`);
          if (!disposed) api.appendLog(logs[logs.length - 1]);
        }
      }

      return { metrics, artifacts, logs, openMs, reopenMs, error };
    };

    const orchestrate = async () => {
      // Always surface previously-saved results from localStorage (the OTHER
      // engine, or a prior run of this one) so the comparison table stays filled.
      for (const id of ALL_ENGINES) {
        if (id === phase) continue; // the live engine (if any) is measured below
        const stored = loadEngineResult(id);
        if (stored) states[id].api.hydrate(stored);
      }
      // idle / done: nothing to measure — just show the saved results above.
      if (phase === 'idle' || phase === 'done') return;

      const def = ENGINE_DEFS[phase];
      const el = elRefs[phase].current;
      if (!def || !el) return;

      const file = await loadBenchFile();
      if (!file || disposed) return;

      // Dispose any adapter left from a prior run so we don't stack GPU contexts
      // on the canvas. The just-finished model stays on screen until the NEXT run.
      ALL_ENGINES.forEach((id) => {
        adapterRefs[id].current?.dispose();
        adapterRefs[id].current = null;
      });
      createdAdapter = await createAdapter(phase, el);
      adapterRefs[phase].current = createdAdapter;
      await createdAdapter.init();
      if (disposed) return;
      states[phase].api.markReady();

      const result = await measure(states[phase].api, createdAdapter, def.title, file);
      if (disposed) return;
      saveEngineResult(phase, result);
      // One engine per run — no auto-advance. Show the result; the user restarts
      // the browser and picks the other engine for its own fresh run.
      if (!disposed) setPhase('done');
    };

    void orchestrate().catch((cause: unknown) => {
      if (disposed || phase === 'idle' || phase === 'done') return;
      createdAdapter?.dispose();
      adapterRefs[phase].current = null;
      const error = cause instanceof Error ? cause.message : String(cause);
      states[phase].api.setError(error);
      saveEngineResult(phase, { error, logs: [error], artifacts: [], metrics: [] });
      setPhase('done');
    });

    return () => {
      // Only stop async continuation — do NOT dispose the adapter, so the rendered
      // model stays on screen after the run finishes. The next run disposes the
      // previous adapter (above) before creating its own.
      disposed = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const onBrowse = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.currentTarget.value = '';
    if (!file) {
      return;
    }
    // Load-only: store the file, wipe old results, reset to an idle empty view.
    // The user then clicks Run {engine}. Reload is safe — we always start idle.
    await startBench(file);
    window.location.reload();
  };

  // Measure `engine` on the already-loaded file, keeping the other engine's saved
  // result. Restart the browser first for an honest measurement.
  const run = (engine: EngineId) => {
    setSelectedEngine(engine);
    setSelectedEngineState(engine);
    armEngine(engine);
    setPhase(engine);
  };

  const selectDetail = (key: DetailKey) => {
    setDetailPref(key);
    setDetailPrefState(key);
  };

  const toggleParallel = (on: boolean) => {
    setParallelPref(on);
    setParallelPrefState(on);
  };

  const toggleInstancing = (on: boolean) => {
    setInstancingPref(on);
    setInstancingPrefState(on);
  };

  // Wipe every persisted engine result + run state (localStorage) and reset the
  // page to an empty comparison, ready for a fresh set of runs.
  const clearMetrics = () => {
    clearBenchSession();
    window.location.reload();
  };

  const measuringDef = measuring ? ENGINE_DEFS[phase as EngineId] : null;
  const statusLabel = measuringDef ? `Measuring ${measuringDef.title}…` : null;

  // One canvas shows the active engine; the comparison table shows all engines'
  // results, hydrated from localStorage (so the other engine's stays visible).
  const activeDef = ENGINE_DEFS[activeEngine];
  const compareEngines: CompareEngine[] = ALL_ENGINES.map((id) => ({
    def: ENGINE_DEFS[id],
    state: states[id].state,
  }));
  const gridStyle = { ['--cols' as string]: '1' } as React.CSSProperties;

  return (
    <main className="app-shell">
      <header className="topbar">
        <label className="browse-button" htmlFor="ifc-file-input">
          Browse
        </label>
        <input id="ifc-file-input" type="file" accept=".ifc" onChange={onBrowse} hidden />

        <div className="order-toggle" role="group" aria-label="Run an engine">
          {ALL_ENGINES.map((id) => (
            <button
              key={id}
              type="button"
              className="browse-button"
              disabled={measuring || !hasFile}
              title={
                hasFile
                  ? `Measure ${ENGINE_DEFS[id].title} on the loaded file (restart the browser first for a fresh number)`
                  : 'Browse for an IFC file first'
              }
              onClick={() => run(id)}
            >
              Run {ENGINE_DEFS[id].title}
            </button>
          ))}
        </div>

        <label className="detail-control" title="Curved-surface tessellation detail (ifc-lite tessellationQuality / ThatOpen CIRCLE_SEGMENTS). ifc-next uses its defaults.">
          <span className="detail-label">Detail</span>
          <select
            className="detail-select"
            value={detailPref}
            disabled={measuring}
            onChange={(e) => selectDetail(e.target.value as DetailKey)}
          >
            {DETAILS.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
        </label>

        <div
          className="order-toggle"
          role="group"
          aria-label="ifc-lite threads"
          title="ifc-lite geometry: multi-core worker pool (processParallel) vs single thread (processStreaming). ThatOpen and ifc-next use their own workers."
        >
          {[
            { on: true, label: 'Multi-core' },
            { on: false, label: '1 thread' },
          ].map(({ on, label }) => (
            <button
              key={label}
              className={`order-btn${parallelPref === on ? ' active' : ''}`}
              aria-pressed={parallelPref === on}
              disabled={measuring}
              onClick={() => toggleParallel(on)}
              type="button"
            >
              {label}
            </button>
          ))}
        </div>

        <div
          className="order-toggle"
          role="group"
          aria-label="ifc-lite instancing"
          title={
            parallelPref
              ? 'ifc-lite GPU instancing: repeated parts meshed once and instanced (Instanced) vs every part meshed individually (Flat).'
              : 'Instancing only engages on the Multi-core (worker pool) path — single-thread is always Flat. Switch to Multi-core to enable.'
          }
        >
          {[
            { on: true, label: 'Instanced' },
            { on: false, label: 'Flat' },
          ].map(({ on, label }) => (
            <button
              key={label}
              className={`order-btn${parallelPref && instancingPref === on ? ' active' : ''}`}
              aria-pressed={parallelPref && instancingPref === on}
              disabled={measuring || !parallelPref}
              onClick={() => toggleInstancing(on)}
              type="button"
            >
              {label}
            </button>
          ))}
        </div>

        <div className="file-pill">
          <span className="file-pill-name" title={selectedFileName}>{selectedFileName}</span>
          {selectedFileSize && <span className="file-chip">{selectedFileSize}</span>}
          {fileSchema && <span className="file-chip">{fileSchema}</span>}
          {statusLabel && <span className={`file-status${phase === 'done' ? ' done' : ''}`}>{statusLabel}</span>}
        </div>

        <button
          type="button"
          className="order-btn"
          disabled={measuring}
          title="Wipe all saved benchmark results (localStorage) and reset the comparison"
          onClick={clearMetrics}
        >
          Clear metrics
        </button>
      </header>

      <div
        role="note"
        style={{
          margin: '0 8px 8px',
          padding: '8px 12px',
          borderRadius: '8px',
          background: 'rgba(180,83,9,0.12)',
          color: '#ffc58a',
          fontSize: '13px',
          lineHeight: 1.45,
        }}
      >
        ⚠️ For an honest, real measurement, <strong>fully restart the browser before each
        engine</strong> (close every window — a plain reload keeps leftover heap/GPU memory and
        inflates the number). Results persist across restarts (localStorage); use{' '}
        <strong>Clear metrics</strong> to reset.
      </div>

      <section className="comparison-grid" style={gridStyle}>
        <ViewerPanel
          key={activeDef.id}
          def={activeDef}
          state={states[activeDef.id].state}
          elRef={elRefs[activeDef.id]}
          onReset={() => void adapterRefs[activeDef.id].current?.reset()}
          note={statusLabel ?? undefined}
        />
      </section>

      <Dock engines={compareEngines} />
    </main>
  );
}
