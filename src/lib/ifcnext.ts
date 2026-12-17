import * as three from 'three';
import type { ViewerAdapter } from '../types';

// The published viewer has no TypeScript declarations.
interface NextViewer {
  info: { schema?: string };
  model: { progress(): { readyInView: number; inView: number; drawn: number } };
  load(file: File): Promise<{ ms: number; tiles: number; products: number; cached: boolean } | null>;
  on(event: 'loading', listener: (data: { text: string; fraction?: number }) => void): () => void;
  fit(): void;
  dispose(): void;
}

interface ViewerModule {
  Viewer: {
    create(host: HTMLElement, options: {
      three: typeof three;
      theme: string;
      engineOptions: { cache: boolean };
    }): Promise<NextViewer>;
  };
}

export function createIfcNextAdapter(host: HTMLDivElement): ViewerAdapter {
  let viewer: NextViewer | undefined;
  return {
    async init() {
      const url = import.meta.env.BASE_URL + 'ifcnext/ifcnext-viewer.js';
      const { Viewer }: ViewerModule = await import(/* @vite-ignore */ url);
      viewer = await Viewer.create(host, { three, theme: 'dark', engineOptions: { cache: false } });
    },
    reset() { viewer?.fit(); },
    dispose() {
      viewer?.dispose();
      viewer = undefined;
    },
    async load({ file, onLog, onProgress, onReady, onMetrics }) {
      if (!viewer) throw new Error('ifc-next viewer is not initialized');
      const active = viewer;
      onLog('ifc-next: using default tessellation and workers, tile cache disabled.');
      const off = active.on('loading', ({ text, fraction }) => {
        onProgress({ phase: text, percent: Math.min(99, (fraction ?? 0) * 100) });
      });
      const start = performance.now();
      try {
        const result = await active.load(file);
        if (!result || !result.tiles) throw new Error('ifc-next returned no geometry tiles');
        if (result.cached) throw new Error('Unexpected cached result in cold benchmark');
        // The load promise covers conversion. Wait for the viewer to draw the
        // visible tiles too, without the 150 ms polling interval of its status UI.
        const deadline = performance.now() + 60_000;
        while (true) {
          await new Promise(requestAnimationFrame);
          if (viewer !== active) return;
          const p = active.model.progress();
          if (p.inView > 0 && p.readyInView === p.inView && p.drawn >= 1) break;
          if (performance.now() > deadline) throw new Error('ifc-next timed out drawing visible tiles');
        }
        const elapsed = performance.now() - start;
        onReady?.();
        onMetrics([
          { label: 'IFC conversion time', value: Math.round(result.ms) + ' ms' },
          { label: 'Render ready time', value: Math.round(elapsed) + ' ms' },
          { label: 'Products', value: String(result.products) },
          { label: 'Tiles', value: String(result.tiles) },
          { label: 'Schema', value: active.info.schema ?? '—' },
        ]);
        onProgress({ phase: 'Complete', percent: 100 });
      } finally {
        off();
      }
    },
  };
}
