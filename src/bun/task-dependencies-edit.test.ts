import { test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Task } from "../shared/types.ts";
import { rmTestDataDir } from "./test-data-dir.ts";

// Top-level: db.ts captures AGETOR_DATA_DIR at first import.
const dataDir = mkdtempSync(path.join(tmpdir(), "agetor-task-deps-edit-"));
process.env.AGETOR_DATA_DIR = dataDir;

let tasks: typeof import("./db.ts").tasks;
let mod: typeof import("./task-dependencies.ts");

beforeAll(async () => {
  ({ tasks } = await import("./db.ts"));
  mod = await import("./task-dependencies.ts");
});

afterAll(() => {
  rmTestDataDir(dataDir);
});

function insert(overrides: Partial<Task> = {}): Task {
  return tasks.insert({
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
    createdAt: 1,
    updatedAt: 1,
    hasOpenableRun: false,
    pendingInteractionCount: 0,
    openTerminalCount: 0,
    archivedAt: null,
    ...overrides,
  });
}

test("validateNewTaskDependencies accepts existing tasks and rejects bad shapes, unknown ids and steps", async () => {
  const a = insert();
  const step = insert({ pipelineParentId: a.id, pipelineStepId: "s" });
  expect(await mod.validateNewTaskDependencies(undefined)).toEqual({ ok: true, dependsOn: [] });
  expect(await mod.validateNewTaskDependencies([a.id, a.id])).toEqual({ ok: true, dependsOn: [a.id] });
  expect(await mod.validateNewTaskDependencies("nope")).toMatchObject({ ok: false });
  expect(await mod.validateNewTaskDependencies([1])).toMatchObject({ ok: false });
  expect(await mod.validateNewTaskDependencies(["missing-id"])).toMatchObject({ ok: false });
  expect(await mod.validateNewTaskDependencies([step.id])).toMatchObject({ ok: false });
});

test("editTaskDependencies adds and removes", async () => {
  const a = insert();
  const b = insert();
  const w = insert();
  const added = await mod.editTaskDependencies(w.id, { add: [a.id, b.id] });
  expect("task" in added && added.task.dependsOn).toEqual([a.id, b.id]);
  const removed = await mod.editTaskDependencies(w.id, { remove: [a.id] });
  expect("task" in removed && removed.task.dependsOn).toEqual([b.id]);
  const cleared = await mod.editTaskDependencies(w.id, { clear: true });
  expect("task" in cleared && cleared.task.dependsOn).toEqual([]);
});

test("editTaskDependencies rejects a self-dependency", async () => {
  const w = insert();
  expect(await mod.editTaskDependencies(w.id, { add: [w.id] })).toMatchObject({ status: 400, code: "self" });
});

test("editTaskDependencies rejects a cycle", async () => {
  const a = insert();
  const b = insert({ dependsOn: [a.id] });
  const c = insert({ dependsOn: [b.id] });
  const r = await mod.editTaskDependencies(a.id, { add: [c.id] });
  expect(r).toMatchObject({ status: 400, code: "cycle" });
  expect(tasks.get(a.id)?.dependsOn).toEqual([]);
});

test("two concurrent edits that would together close a cycle: exactly one wins", async () => {
  const a = insert();
  const b = insert();
  const [r1, r2] = await Promise.all([
    mod.editTaskDependencies(a.id, { add: [b.id] }),
    mod.editTaskDependencies(b.id, { add: [a.id] }),
  ]);
  const wins = [r1, r2].filter((r) => "task" in r).length;
  expect(wins).toBe(1);
});

test("editTaskDependencies: unknown task 404, pipeline step 409", async () => {
  expect(await mod.editTaskDependencies("no-such-task", { add: [] })).toMatchObject({ status: 404 });
  const parent = insert();
  const step = insert({ pipelineParentId: parent.id, pipelineStepId: "s" });
  expect(await mod.editTaskDependencies(step.id, { add: [parent.id] })).toMatchObject({ status: 409 });
});

test("an edit re-arms a task that already auto-started", async () => {
  const a = insert({ column: "done" });
  const w = insert({ dependsOn: [a.id] });
  expect(tasks.claimDependencyAutoStart(w.id, 1, { status: "started", deps: [], startedAt: 1 })).toBe(true);
  await mod.editTaskDependencies(w.id, { add: [a.id] });
  expect(tasks.claimDependencyAutoStart(w.id, 2, { status: "starting", deps: [], startedAt: 2 })).toBe(true);
});
