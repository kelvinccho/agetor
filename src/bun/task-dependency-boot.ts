// Production wiring of the dependency scheduler (docs/architecture/task-dependencies.md):
// boot calls `startDependencyScheduler()` once, after the boot gate opened, in
// whichever core owns the port (index.ts, headless.ts). It runs one boot pass
// (re-evaluating every waiting task and recovering a claim a previous process
// left in flight), then re-evaluates, debounced, on every task change the
// change bus announces: a column move, a run's status, an archive, a delete.

import { tasks } from "./db-async.ts";
import { recordTaskStatusLine, startTask } from "./orchestrator.ts";
import { onTasksChanged } from "./task-change-bus.ts";
import { createDependencyScheduler, type DependencyScheduler } from "./task-dependencies.ts";

let current: { scheduler: DependencyScheduler; unsubscribe: () => void } | null = null;

export function startDependencyScheduler(): () => void {
  if (current) return stopDependencyScheduler;
  const scheduler = createDependencyScheduler({
    snapshot: () => tasks.dependencySnapshot(),
    setState: (id, state) => tasks.setDependencyState(id, state),
    claim: (id, at, state) => tasks.claimDependencyAutoStart(id, at, state),
    release: (id, state) => tasks.releaseDependencyAutoStart(id, state),
    startTask: (id) => startTask(id),
    recordAutoStart: (taskId, runId, text) => recordTaskStatusLine(taskId, runId, text),
    now: () => Date.now(),
    log: (m) => console.warn(m),
  });
  const unsubscribe = onTasksChanged(() => scheduler.schedule());
  current = { scheduler, unsubscribe };
  scheduler.evaluate({ boot: true }).catch((err: unknown) => {
    console.error("[agetor:deps] boot evaluation failed:", err instanceof Error ? err.message : err);
  });
  return stopDependencyScheduler;
}

export function stopDependencyScheduler(): void {
  if (!current) return;
  current.unsubscribe();
  current.scheduler.stop();
  current = null;
}
