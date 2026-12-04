import { test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Task } from "../shared/types.ts";
import type { TaskDependencyState } from "../shared/task-dependencies.ts";
import { rmTestDataDir } from "./test-data-dir.ts";

// Top-level: db.ts captures AGETOR_DATA_DIR at first import.
const dataDir = mkdtempSync(path.join(tmpdir(), "agetor-db-task-deps-"));
process.env.AGETOR_DATA_DIR = dataDir;

let db: typeof import("./db.ts").db;
let tasks: typeof import("./db.ts").tasks;
let runs: typeof import("./db.ts").runs;

beforeAll(async () => {
  ({ db, tasks, runs } = await import("./db.ts"));
});

afterAll(() => {
  rmTestDataDir(dataDir);
});

function makeTaskRow(overrides: Partial<Task> = {}): Task {
  return {
    id: randomUUID(),
    title: "t",
    prompt: "p",
    agent: "codex",
    workdir: "/tmp",
    isolation: "none",
    taskType: "task",
    branch: null,
    branchSource: "created",
    worktreePath: null,
    baseRef: null,
    prUrl: null,
    mode: null,
    model: null,
    effort: null,
    speed: "off",
    maxMode: false,
    opencodeServer: "shared",
    references: [],
    backlog: [],
    plans: [],
    draft: null,
    column: "backlog",
    runId: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    hasOpenableRun: false,
    pendingInteractionCount: 0,
    openTerminalCount: 0,
    archivedAt: null,
    ...overrides,
  };
}

const waitingState: TaskDependencyState = { status: "waiting", deps: [{ id: "x", title: "X", column: "running", state: "pending" }] };

function raw(id: string) {
  return db
    .query<{ depends_on: string | null; dependency_started_at: number | null; updated_at: number }, [string]>(
      `SELECT depends_on, dependency_started_at, updated_at FROM tasks WHERE id = ?`,
    )
    .get(id);
}

test("a task inserted without dependencies reads [] / null and stores NULL", () => {
  const t = tasks.insert(makeTaskRow());
  expect(t.dependsOn).toEqual([]);
  expect(t.dependencyState).toBeNull();
  expect(raw(t.id)?.depends_on).toBeNull();
});

test("insert persists dependsOn, deduped", () => {
  const a = tasks.insert(makeTaskRow());
  const b = tasks.insert(makeTaskRow({ dependsOn: [a.id, a.id] }));
  expect(tasks.get(b.id)?.dependsOn).toEqual([a.id]);
});

test("the generic update never touches dependsOn", () => {
  const a = tasks.insert(makeTaskRow());
  const b = tasks.insert(makeTaskRow({ dependsOn: [a.id] }));
  tasks.update(b.id, { title: "renamed", dependsOn: [] });
  expect(tasks.get(b.id)?.dependsOn).toEqual([a.id]);
});

test("setDependsOn replaces the list, resets state and claim, and does not bump updated_at", () => {
  const a = tasks.insert(makeTaskRow());
  const c = tasks.insert(makeTaskRow());
  const b = tasks.insert(makeTaskRow({ dependsOn: [a.id] }));
  expect(tasks.claimDependencyAutoStart(b.id, 5, { ...waitingState, status: "starting", startedAt: 5 })).toBe(true);
  const before = raw(b.id)!.updated_at;
  const updated = tasks.setDependsOn(b.id, [c.id]);
  expect(updated?.dependsOn).toEqual([c.id]);
  expect(updated?.dependencyState).toBeNull();
  expect(raw(b.id)?.dependency_started_at).toBeNull();
  expect(raw(b.id)?.updated_at).toBe(before);
  // Clearing stores NULL.
  tasks.setDependsOn(b.id, []);
  expect(raw(b.id)?.depends_on).toBeNull();
});

test("claimDependencyAutoStart succeeds exactly once", () => {
  const a = tasks.insert(makeTaskRow());
  const b = tasks.insert(makeTaskRow({ dependsOn: [a.id] }));
  const st: TaskDependencyState = { ...waitingState, status: "starting", startedAt: 7 };
  expect(tasks.claimDependencyAutoStart(b.id, 7, st)).toBe(true);
  expect(tasks.claimDependencyAutoStart(b.id, 8, st)).toBe(false);
  expect(tasks.get(b.id)?.dependencyState?.status).toBe("starting");
});

test("claimDependencyAutoStart refuses a task outside backlog, archived, or without dependencies", () => {
  const a = tasks.insert(makeTaskRow());
  const ready = tasks.insert(makeTaskRow({ dependsOn: [a.id], column: "ready" }));
  const archived = tasks.insert(makeTaskRow({ dependsOn: [a.id], archivedAt: 3 }));
  const none = tasks.insert(makeTaskRow());
  const st: TaskDependencyState = { ...waitingState, status: "starting", startedAt: 1 };
  expect(tasks.claimDependencyAutoStart(ready.id, 1, st)).toBe(false);
  expect(tasks.claimDependencyAutoStart(archived.id, 1, st)).toBe(false);
  expect(tasks.claimDependencyAutoStart(none.id, 1, st)).toBe(false);
});

test("releaseDependencyAutoStart gives the claim back so it can be claimed again", () => {
  const a = tasks.insert(makeTaskRow());
  const b = tasks.insert(makeTaskRow({ dependsOn: [a.id] }));
  const st: TaskDependencyState = { ...waitingState, status: "starting", startedAt: 1 };
  expect(tasks.claimDependencyAutoStart(b.id, 1, st)).toBe(true);
  tasks.releaseDependencyAutoStart(b.id, waitingState);
  expect(tasks.get(b.id)?.dependencyState).toEqual(waitingState);
  expect(tasks.claimDependencyAutoStart(b.id, 2, st)).toBe(true);
});

test("setDependencyState writes, and an identical write bumps no revision", () => {
  const a = tasks.insert(makeTaskRow());
  const b = tasks.insert(makeTaskRow({ dependsOn: [a.id] }));
  tasks.setDependencyState(b.id, waitingState);
  expect(tasks.get(b.id)?.dependencyState).toEqual(waitingState);
  const rev = () => db.query<{ rev: number }, []>(`SELECT rev FROM task_rev_meta WHERE id = 1`).get()!.rev;
  const r0 = rev();
  tasks.setDependencyState(b.id, waitingState);
  expect(rev()).toBe(r0);
});

test("dependencySnapshot returns waiting rows and nodes with the latest run status; deleted deps have no node", () => {
  const a = tasks.insert(makeTaskRow({ title: "A", column: "ready" }));
  const gone = tasks.insert(makeTaskRow({ title: "gone" }));
  const step = tasks.insert(makeTaskRow({ title: "step", pipelineParentId: a.id, pipelineStepId: "s1" }));
  const b = tasks.insert(makeTaskRow({ title: "B", dependsOn: [a.id, gone.id] }));
  runs.insert({ id: randomUUID(), taskId: a.id, agent: "codex", status: "succeeded", startedAt: 10, endedAt: 11, exitCode: 0 } as never);
  runs.insert({ id: randomUUID(), taskId: a.id, agent: "codex", status: "failed", startedAt: 20, endedAt: 21, exitCode: 1 } as never);
  tasks.delete(gone.id);
  const snap = tasks.dependencySnapshot();
  const w = snap.waiting.find((x) => x.id === b.id)!;
  expect(w.dependsOn).toEqual([a.id, gone.id]);
  expect(w.column).toBe("backlog");
  const nodeA = snap.nodes.find((n) => n.id === a.id)!;
  expect(nodeA).toMatchObject({ title: "A", column: "ready", lastRunStatus: "failed", hidden: false });
  expect(snap.nodes.find((n) => n.id === gone.id)).toBeUndefined();
  expect(tasks.dependencyNodes([step.id])[0]?.hidden).toBe(true);
});
