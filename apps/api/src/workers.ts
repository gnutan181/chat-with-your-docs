import { runDeletionOnce, type DeletionDeps } from './deletion/worker.js';
import { runIngestionOnce, type IngestionDeps } from './ingestion/worker.js';

/**
 * In-process background workers. Work is claimed from Postgres with SKIP LOCKED leases,
 * so it survives restarts and is safe with several API instances.
 */
export function startWorkers(deps: IngestionDeps & DeletionDeps, opts: { idleMs?: number } = {}) {
  const idleMs = opts.idleMs ?? 2000;
  let stopped = false;
  const timers = new Set<NodeJS.Timeout>();

  const loop = (name: string, once: () => Promise<boolean>) => {
    const tick = async () => {
      if (stopped) return;
      let didWork = false;
      try {
        didWork = await once();
      } catch (err) {
        console.error(`${name} worker error`, err);
      }
      if (stopped) return;
      const t = setTimeout(tick, didWork ? 0 : idleMs);
      timers.add(t);
    };
    void tick();
  };

  loop('ingestion', () => runIngestionOnce(deps));
  loop('deletion', () => runDeletionOnce(deps));

  return () => {
    stopped = true;
    for (const t of timers) clearTimeout(t);
  };
}
