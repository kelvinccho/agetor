import { describe, expect, test } from "bun:test";
import type { TaskDependencyState } from "../../shared/task-dependencies.ts";
import { dependencyBadge } from "./dependency-badge.ts";

const A = "aaaaaaaa1111";
const B = "bbbbbbbb2222";

const base = { column: "backlog" as const, archivedAt: null };

describe("dependencyBadge", () => {
  test("waiting: 'Blocked by' the unfinished dependencies, every one in the tooltip", () => {
    const st: TaskDependencyState = {
      status: "waiting",
      deps: [
        { id: A, title: "Build API", column: "running", state: "pending" },
        { id: B, title: "Schema", column: "done", state: "satisfied" },
      ],
    };
    const badge = dependencyBadge({ ...base, dependencyState: st })!;
    expect(badge.kind).toBe("waiting");
    expect(badge.text).toBe("Blocked by Build API");
    expect(badge.title).toContain("Build API (aaaaaaaa) — pending");
    expect(badge.title).toContain("Schema (bbbbbbbb) — done");
    expect(badge.title).toContain("review or done");
  });
  test("blocked: names the failed/archived/deleted dependency and why", () => {
    const st: TaskDependencyState = {
      status: "blocked",
      deps: [
        { id: A, title: "Build API", column: "blocked", state: "failed" },
        { id: B, title: null, column: null, state: "missing" },
      ],
    };
    const badge = dependencyBadge({ ...base, dependencyState: st })!;
    expect(badge.kind).toBe("blocked");
    expect(badge.text).toBe("Blocked: Build API failed +1");
    expect(badge.title).toContain("bbbbbbbb — deleted");
    expect(badge.title).toContain("won't start");
  });
  test("start-failed shows the error in the tooltip", () => {
    const st: TaskDependencyState = { status: "start-failed", deps: [], startedAt: 1, error: "harness is logged out" };
    const badge = dependencyBadge({ ...base, dependencyState: st })!;
    expect(badge.text).toBe("Auto-start failed");
    expect(badge.title).toContain("harness is logged out");
  });
  test("no badge outside backlog, when archived, once started, or without state", () => {
    const st: TaskDependencyState = { status: "waiting", deps: [{ id: A, title: "A", column: "running", state: "pending" }] };
    expect(dependencyBadge({ column: "ready", archivedAt: null, dependencyState: st })).toBeNull();
    expect(dependencyBadge({ column: "backlog", archivedAt: 5, dependencyState: st })).toBeNull();
    expect(dependencyBadge({ ...base, dependencyState: { ...st, status: "started", startedAt: 1 } })).toBeNull();
    expect(dependencyBadge({ ...base, dependencyState: null })).toBeNull();
  });
});
