// Task dependencies in the core (docs/architecture/task-dependencies.md):
//   - `validateNewTaskDependencies` / `editTaskDependencies`: the only writers
//     of `depends_on` besides `tasks.insert`, checked against the shared
//     resolver (self, unknown, hidden, cycle, cap). Edits run one at a time
//     (`withDependencyEditLock`), so two concurrent edits cannot each pass the
//     cycle check and together close a cycle.
//   - `createDependencyScheduler`: the only writer of `dependency_state` and
//     `dependency_started_at`. It re-derives every waiting task's state, and
//     starts a backlog task once all its dependencies are satisfied, after
//     winning the compare-and-set claim, so it starts at most once.
// Production wiring (boot pass + change-bus subscription) lives in
// `task-dependency-boot.ts`, which imports the orchestrator; this module does
// not, so the orchestrator can import it.

import {
  applyDependencyEdit,
  evaluateTaskDependencies,
  sameDependencyState,
  shortId,
  validateDependencyIds,
  type DependencyEdit,
  type DependencyNode,
  type TaskDependencyEntry,
  type TaskDependencyState,
} from "../shared/task-dependencies.ts";
import type { ColumnId, Task } from "../shared/types.ts";
import { tasks } from "./db-async.ts";

// ── edits ────────────────────────────────────────────────────────────────

let editChain: Promise<unknown> = Promise.resolve();

/** Run `fn` after every earlier dependency edit settled. */
function withDependencyEditLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = editChain.then(fn, fn);
  editChain = next.catch(() => undefined);
  return next;
}

/** Validate a new task's `dependsOn` (no cycle is possible: nothing waits on it yet). */
export async function validateNewTaskDependencies(
  raw: unknown,
): Promise<{ ok: true; dependsOn: string[] } | { ok: false; error: string }> {
  if (raw === undefined || raw === null) return { ok: true, dependsOn: [] };
  if (!Array.isArray(raw) || raw.some((v) => typeof v !== "string")) {
    return { ok: false, error: "dependsOn must be an array of task ids" };
  }
  const ids = raw as string[];
  const byId = new Map((await tasks.dependencyNodes(ids)).map((n) => [n.id, n]));
  const result = validateDependencyIds(null, ids, { lookup: (id) => byId.get(id), edges: () => [] });
  return result.ok ? result : { ok: false, error: result.error };
}

export type EditDependenciesResult =
  | { task: Task }
  | { error: string; status: 400 | 404 | 409; code?: string };

/** Add/remove/clear a task's dependencies, refusing self-dependencies and cycles. */
export function editTaskDependencies(taskId: string, edit: DependencyEdit): Promise<EditDependenciesResult> {
  return withDependencyEditLock(async (): Promise<EditDependenciesResult> => {
    const task = await tasks.get(taskId);
    if (!task) return { error: "not found", status: 404 };
    if (task.pipelineParentId) {
      return { error: "a pipeline step or helper task cannot have dependencies", status: 409, code: "pipeline-step" };
    }
    const next = applyDependencyEdit(task.dependsOn ?? [], edit);
    const snap = await tasks.dependencySnapshot();
    const byId = new Map(snap.nodes.map((n) => [n.id, n]));
    const unseen = next.filter((id) => !byId.has(id));
    if (unseen.length > 0) for (const n of await tasks.dependencyNodes(unseen)) byId.set(n.id, n);
    const result = validateDependencyIds(taskId, next, {
      lookup: (id) => byId.get(id),
      edges: (id) => byId.get(id)?.dependsOn ?? [],
    });
    if (!result.ok) return { error: result.error, status: 400, code: result.code };
    const updated = await tasks.setDependsOn(taskId, result.dependsOn);
    return updated ? { task: updated } : { error: "not found", status: 404 };
  });
}

// ── scheduler ────────────────────────────────────────────────────────────

export interface DependencySnapshot {
  waiting: Array<{
    id: string;
    column: ColumnId;
    archivedAt: number | null;
    dependsOn: string[];
    dependencyState: TaskDependencyState | null;
    dependencyStartedAt: number | null;
  }>;
  nodes: DependencyNode[];
}

export interface DependencySchedulerDeps {
  snapshot(): Promise<DependencySnapshot>;
  setState(taskId: string, state: TaskDependencyState | null): Promise<void>;
  /** The compare-and-set auto-start claim; true when this caller won it. */
  claim(taskId: string, at: number, state: TaskDependencyState): Promise<boolean>;
  release(taskId: string, state: TaskDependencyState | null): Promise<void>;
  startTask(taskId: string): Promise<{ runId: string; pending?: true } | { error: string; code?: string }>;
  /** Write the auto-start into the task's event history (best-effort). */
  recordAutoStart(taskId: string, runId: string, text: string): Promise<void>;
  now(): number;
  log(message: string): void;
}

export interface DependencySchedulerTiming {
  debounceMs: number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

/** How long a burst of task changes is coalesced before one pass runs. */
export const DEPENDENCY_EVAL_DEBOUNCE_MS = 200;

const DEFAULT_TIMING: DependencySchedulerTiming = {
  debounceMs: DEPENDENCY_EVAL_DEBOUNCE_MS,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface DependencyScheduler {
  /** One pass. `boot` also recovers claims a previous process left in flight. Passes never overlap. */
  evaluate(opts?: { boot?: boolean }): Promise<void>;
  /** Debounced `evaluate()`, for the change bus. */
  schedule(): void;
  /** Resolves once no pass is running or queued. */
  idle(): Promise<void>;
  stop(): void;
  stopped(): boolean;
}

/** The status line written into the auto-started task's history. */
export function autoStartEventText(deps: readonly TaskDependencyEntry[]): string {
  const names = deps.map((d) => `${d.title ?? "?"} (${shortId(d.id)})`).join(", ");
  return `started automatically: all dependencies reached review or done — ${names}`;
}

export function createDependencyScheduler(
  deps: DependencySchedulerDeps,
  timing: DependencySchedulerTiming = DEFAULT_TIMING,
): DependencyScheduler {
  let chain: Promise<void> = Promise.resolve();
  let timer: unknown = null;
  let isStopped = false;

  const startOne = async (taskId: string, entries: TaskDependencyEntry[]): Promise<void> => {
    const at = deps.now();
    const claimed = await deps.claim(taskId, at, { status: "starting", deps: entries, startedAt: at });
    if (!claimed) return;
    let result: Awaited<ReturnType<DependencySchedulerDeps["startTask"]>>;
    try {
      result = await deps.startTask(taskId);
    } catch (err) {
      result = { error: err instanceof Error ? err.message : String(err) };
    }
    if ("error" in result) {
      if (result.code === "launches-frozen") {
        // The core is quitting: give the claim back for the next owner's boot pass.
        await deps.release(taskId, { status: "satisfied", deps: entries });
        isStopped = true;
        return;
      }
      deps.log(`[agetor:deps] auto-start of ${taskId} refused: ${result.error}`);
      await deps.setState(taskId, { status: "start-failed", deps: entries, startedAt: at, error: result.error });
      return;
    }
    await deps.setState(taskId, { status: "started", deps: entries, startedAt: at, runId: result.runId });
    try {
      await deps.recordAutoStart(taskId, result.runId, autoStartEventText(entries));
    } catch (err) {
      deps.log(`[agetor:deps] could not record the auto-start of ${taskId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const pass = async (boot: boolean): Promise<void> => {
    if (isStopped) return;
    const snap = await deps.snapshot();
    const byId = new Map(snap.nodes.map((n) => [n.id, n]));
    for (const w of snap.waiting) {
      if (isStopped) return;
      if (w.archivedAt != null || w.dependsOn.length === 0) continue;
      if (w.dependencyStartedAt != null) {
        // Claimed. Only a boot pass looks again, at a claim a previous process
        // left in `starting`: still in backlog means the start never reached
        // the run (release and evaluate afresh); anywhere else means it did.
        if (!boot || w.dependencyState?.status !== "starting") continue;
        if (w.column !== "backlog") {
          await deps.setState(w.id, { ...w.dependencyState, status: "started" });
          continue;
        }
        await deps.release(w.id, null);
        w.dependencyState = null;
      }
      const evaluated = evaluateTaskDependencies(w.dependsOn, (id) => byId.get(id));
      if (evaluated.status === "satisfied" && w.column === "backlog") {
        await startOne(w.id, evaluated.deps);
        continue;
      }
      const next: TaskDependencyState = { status: evaluated.status, deps: evaluated.deps };
      if (!sameDependencyState(w.dependencyState, next)) await deps.setState(w.id, next);
    }
  };

  const evaluate = (opts: { boot?: boolean } = {}): Promise<void> => {
    const run = chain.then(() => pass(opts.boot === true));
    chain = run.catch((err: unknown) => {
      deps.log(`[agetor:deps] evaluation failed: ${err instanceof Error ? err.message : String(err)}`);
    });
    return run;
  };

  return {
    evaluate,
    schedule() {
      if (isStopped || timer !== null) return;
      timer = timing.setTimer(() => {
        timer = null;
        void evaluate().catch(() => undefined);
      }, timing.debounceMs);
    },
    idle: () => chain,
    stop() {
      isStopped = true;
      if (timer !== null) timing.clearTimer(timer);
      timer = null;
    },
    stopped: () => isStopped,
  };
}
