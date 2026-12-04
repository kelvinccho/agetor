// Task dependencies (docs/architecture/task-dependencies.md): the one resolver
// the core, the CLI and the webview share. Pure, no runtime imports from either
// process.
//
// A task lists the task ids it waits on (`Task.dependsOn`). A dependency is
// satisfied once it reaches `review` or `done` and is not archived. A
// dependency in the `blocked` column, or sent back to `backlog`/`ready` by a
// failed, cancelled or orphaned run, has failed; an archived or deleted one
// blocks too. Every state is re-derived from the dependency's current row, so
// re-running a failed dependency to `review` un-blocks the waiter.

import type { ColumnId, RunStatus } from "./types.ts";

/** At most this many dependencies per task. */
export const MAX_TASK_DEPENDENCIES = 20;

/** The columns that satisfy a dependency. */
export const DEPENDENCY_SATISFIED_COLUMNS: readonly ColumnId[] = ["review", "done"];

/** Last-run statuses that mark a dependency sent back to backlog/ready as failed. */
const FAILED_RUN_STATUSES: readonly RunStatus[] = ["failed", "cancelled", "orphaned"];

/** One dependency's state, as the waiting task sees it. */
export type DependencyEntryState = "pending" | "satisfied" | "failed" | "archived" | "missing";

const ENTRY_STATES: readonly DependencyEntryState[] = ["pending", "satisfied", "failed", "archived", "missing"];

export interface TaskDependencyEntry {
  id: string;
  /** The dependency's title when last evaluated; null once it was deleted. */
  title: string | null;
  column: ColumnId | null;
  state: DependencyEntryState;
}

/**
 * The waiting task's dependency status, written by the core's scheduler only.
 *   - `waiting`: some dependency is still pending, none failed.
 *   - `blocked`: a dependency failed, was archived or was deleted; no auto-start.
 *   - `satisfied`: every dependency is done (shown on a task outside backlog,
 *     which never auto-starts).
 *   - `starting`: the auto-start is claimed and the start is in flight.
 *   - `started`: the auto-start ran (`startedAt`, `runId`). Never re-evaluated
 *     until the task's dependencies are edited.
 *   - `start-failed`: the auto-start ran and the start was refused (`error`).
 */
export type TaskDependencyStatus = "waiting" | "blocked" | "satisfied" | "starting" | "started" | "start-failed";

const STATUSES: readonly TaskDependencyStatus[] = ["waiting", "blocked", "satisfied", "starting", "started", "start-failed"];

export interface TaskDependencyState {
  status: TaskDependencyStatus;
  deps: TaskDependencyEntry[];
  startedAt?: number;
  runId?: string | null;
  error?: string | null;
}

/** What the resolver needs to know about a task (a dependency, or a node of the graph). */
export interface DependencyNode {
  id: string;
  title: string;
  column: ColumnId;
  archivedAt: number | null;
  /** Status of the task's newest run; null when it never ran. */
  lastRunStatus: RunStatus | null;
  /** The task's own dependencies (the graph's outgoing edges). */
  dependsOn: string[];
  /** A hidden pipeline step or helper task: never a dependency, never a waiter. */
  hidden: boolean;
}

/** Stored JSON (or a wire array) → a clean, deduped id list. Junk reads as none. */
export function parseDependsOn(raw: unknown): string[] {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const v of value) {
    if (typeof v !== "string") continue;
    const id = v.trim();
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

export function classifyDependency(dep: DependencyNode | undefined): DependencyEntryState {
  if (!dep) return "missing";
  if (dep.archivedAt != null) return "archived";
  if (DEPENDENCY_SATISFIED_COLUMNS.includes(dep.column)) return "satisfied";
  if (dep.column === "blocked") return "failed";
  if ((dep.column === "backlog" || dep.column === "ready") && dep.lastRunStatus && FAILED_RUN_STATUSES.includes(dep.lastRunStatus)) {
    return "failed";
  }
  return "pending";
}

/** The derived status of a task's dependencies (never `starting`/`started`/`start-failed`, which the scheduler writes). */
export function evaluateTaskDependencies(
  dependsOn: readonly string[],
  lookup: (id: string) => DependencyNode | undefined,
): { status: "waiting" | "blocked" | "satisfied"; deps: TaskDependencyEntry[] } {
  const deps = dependsOn.map((id): TaskDependencyEntry => {
    const dep = lookup(id);
    return { id, title: dep?.title ?? null, column: dep?.column ?? null, state: classifyDependency(dep) };
  });
  if (deps.some((d) => d.state === "failed" || d.state === "archived" || d.state === "missing")) {
    return { status: "blocked", deps };
  }
  return { status: deps.every((d) => d.state === "satisfied") ? "satisfied" : "waiting", deps };
}

/**
 * Would giving `taskId` the dependencies `nextDeps` close a cycle? Returns the
 * cycle as a path starting and ending at `taskId`, or null. `edges` gives every
 * other task's current dependencies; `taskId`'s own current ones are replaced
 * by `nextDeps`.
 */
export function findDependencyCycle(
  taskId: string,
  nextDeps: readonly string[],
  edges: (id: string) => readonly string[],
): string[] | null {
  const visited = new Set<string>();
  const walk = (id: string, path: string[]): string[] | null => {
    if (id === taskId) return [...path, id];
    if (visited.has(id)) return null;
    visited.add(id);
    for (const next of edges(id)) {
      const found = walk(next, [...path, id]);
      if (found) return found;
    }
    return null;
  };
  for (const dep of nextDeps) {
    const found = walk(dep, [taskId]);
    if (found) return found;
  }
  return null;
}

export type DependencyValidation =
  | { ok: true; dependsOn: string[] }
  | { ok: false; code: "self" | "unknown" | "hidden" | "cycle" | "too-many"; error: string };

/**
 * Check a task's new dependency list. `taskId` is null for a task being
 * created (it cannot be in a cycle yet: nothing waits on it).
 */
export function validateDependencyIds(
  taskId: string | null,
  ids: readonly string[],
  ctx: { lookup: (id: string) => DependencyNode | undefined; edges: (id: string) => readonly string[] },
): DependencyValidation {
  const dependsOn = parseDependsOn([...ids]);
  if (dependsOn.length > MAX_TASK_DEPENDENCIES) {
    return { ok: false, code: "too-many", error: `a task can depend on at most ${MAX_TASK_DEPENDENCIES} tasks` };
  }
  if (taskId && dependsOn.includes(taskId)) {
    return { ok: false, code: "self", error: "a task cannot depend on itself" };
  }
  const unknown = dependsOn.filter((id) => !ctx.lookup(id));
  if (unknown.length > 0) {
    return { ok: false, code: "unknown", error: `unknown task${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}` };
  }
  const hidden = dependsOn.filter((id) => ctx.lookup(id)?.hidden);
  if (hidden.length > 0) {
    return { ok: false, code: "hidden", error: `a pipeline step or helper task cannot be a dependency: ${hidden.join(", ")}` };
  }
  if (taskId) {
    const cycle = findDependencyCycle(taskId, dependsOn, ctx.edges);
    if (cycle) {
      return { ok: false, code: "cycle", error: `dependency cycle: ${cycle.map(shortId).join(" → ")}` };
    }
  }
  return { ok: true, dependsOn };
}

export interface DependencyEdit {
  add?: readonly string[];
  remove?: readonly string[];
  /** Drop every current dependency first (`add` still applies). */
  clear?: boolean;
}

/** Apply an add/remove/clear edit to a current list, keeping order. */
export function applyDependencyEdit(current: readonly string[], edit: DependencyEdit): string[] {
  const remove = new Set(edit.remove ?? []);
  const kept = edit.clear ? [] : current.filter((id) => !remove.has(id));
  return parseDependsOn([...kept, ...(edit.add ?? []).filter((id) => !remove.has(id))]);
}

export function parseTaskDependencyState(raw: unknown): TaskDependencyState | null {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (!STATUSES.includes(v.status as TaskDependencyStatus) || !Array.isArray(v.deps)) return null;
  const deps: TaskDependencyEntry[] = [];
  for (const d of v.deps as unknown[]) {
    if (!d || typeof d !== "object") continue;
    const e = d as Record<string, unknown>;
    if (typeof e.id !== "string" || !ENTRY_STATES.includes(e.state as DependencyEntryState)) continue;
    deps.push({
      id: e.id,
      title: typeof e.title === "string" ? e.title : null,
      column: typeof e.column === "string" ? (e.column as ColumnId) : null,
      state: e.state as DependencyEntryState,
    });
  }
  const state: TaskDependencyState = { status: v.status as TaskDependencyStatus, deps };
  if (typeof v.startedAt === "number") state.startedAt = v.startedAt;
  if (typeof v.runId === "string" || v.runId === null) state.runId = v.runId as string | null;
  if (typeof v.error === "string" || v.error === null) state.error = v.error as string | null;
  return state;
}

export function sameDependencyState(a: TaskDependencyState | null, b: TaskDependencyState | null): boolean {
  if (a === null || b === null) return a === b;
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}

function normalize(s: TaskDependencyState): unknown {
  return {
    status: s.status,
    deps: s.deps.map((d) => [d.id, d.title, d.column, d.state]),
    startedAt: s.startedAt ?? null,
    runId: s.runId ?? null,
    error: s.error ?? null,
  };
}

/** The dependencies still in the way (everything not satisfied). */
export function dependencyBlockers(state: TaskDependencyState): TaskDependencyEntry[] {
  return state.deps.filter((d) => d.state !== "satisfied");
}

/** Whether the board/CLI show the task as waiting on its dependencies. */
export function isDependencyWaitVisible(t: {
  column: ColumnId;
  archivedAt: number | null;
  dependencyState?: TaskDependencyState | null;
}): boolean {
  const status = t.dependencyState?.status;
  if (t.column !== "backlog" || t.archivedAt != null || !status) return false;
  return status === "waiting" || status === "blocked" || status === "start-failed";
}

/** Short label of one dependency's problem, e.g. `failed`, `deleted`. */
export function dependencyEntryLabel(state: DependencyEntryState): string {
  switch (state) {
    case "pending": return "pending";
    case "satisfied": return "done";
    case "failed": return "failed";
    case "archived": return "archived";
    case "missing": return "deleted";
  }
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}
