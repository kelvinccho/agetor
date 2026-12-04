import { describe, expect, test } from "bun:test";
import type { ColumnId } from "../shared/types.ts";
import type { DependencyNode, TaskDependencyState } from "../shared/task-dependencies.ts";
import { createDependencyScheduler, type DependencySchedulerDeps, type DependencySnapshot } from "./task-dependencies.ts";

// An in-memory stand-in for the tasks table: the scheduler only sees it through
// the injected deps, exactly like the production wiring over db-async.
interface FakeTask {
  id: string;
  title: string;
  column: ColumnId;
  archivedAt: number | null;
  lastRunStatus: DependencyNode["lastRunStatus"];
  dependsOn: string[];
  dependencyState: TaskDependencyState | null;
  dependencyStartedAt: number | null;
}

function harness(initial: Array<Partial<FakeTask> & { id: string }>) {
  const rows = new Map<string, FakeTask>();
  for (const t of initial) {
    rows.set(t.id, {
      title: t.id.toUpperCase(),
      column: "backlog",
      archivedAt: null,
      lastRunStatus: null,
      dependsOn: [],
      dependencyState: null,
      dependencyStartedAt: null,
      ...t,
    });
  }
  const starts: string[] = [];
  const events: Array<{ taskId: string; runId: string; text: string }> = [];
  let startResult: (id: string) => Awaited<ReturnType<DependencySchedulerDeps["startTask"]>> = (id) => {
    const row = rows.get(id)!;
    row.column = "running";
    return { runId: `run-${id}` };
  };
  let clock = 1_000;
  const deps: DependencySchedulerDeps = {
    snapshot: async (): Promise<DependencySnapshot> => {
      const all = [...rows.values()];
      return {
        waiting: all
          .filter((t) => t.dependsOn.length > 0)
          .map((t) => ({
            id: t.id,
            column: t.column,
            archivedAt: t.archivedAt,
            dependsOn: [...t.dependsOn],
            dependencyState: t.dependencyState ? structuredClone(t.dependencyState) : null,
            dependencyStartedAt: t.dependencyStartedAt,
          })),
        nodes: all.map((t) => ({
          id: t.id,
          title: t.title,
          column: t.column,
          archivedAt: t.archivedAt,
          lastRunStatus: t.lastRunStatus,
          dependsOn: [...t.dependsOn],
          hidden: false,
        })),
      };
    },
    setState: async (id, state) => {
      const row = rows.get(id);
      if (row) row.dependencyState = state ? structuredClone(state) : null;
    },
    claim: async (id, at, state) => {
      const row = rows.get(id);
      if (!row || row.dependencyStartedAt != null || row.column !== "backlog" || row.archivedAt != null) return false;
      row.dependencyStartedAt = at;
      row.dependencyState = structuredClone(state);
      return true;
    },
    release: async (id, state) => {
      const row = rows.get(id);
      if (!row) return;
      row.dependencyStartedAt = null;
      row.dependencyState = state ? structuredClone(state) : null;
    },
    startTask: async (id) => {
      starts.push(id);
      return startResult(id);
    },
    recordAutoStart: async (taskId, runId, text) => {
      events.push({ taskId, runId, text });
    },
    now: () => ++clock,
    log: () => {},
  };
  return {
    rows,
    starts,
    events,
    deps,
    setStartResult: (fn: typeof startResult) => { startResult = fn; },
    scheduler: createDependencyScheduler(deps),
  };
}

describe("dependency scheduler", () => {
  test("waits while a dependency is pending, then auto-starts exactly once with a recorded event", async () => {
    const h = harness([{ id: "a", column: "running", lastRunStatus: "running" }, { id: "b", dependsOn: ["a"] }]);
    await h.scheduler.evaluate();
    expect(h.starts).toEqual([]);
    expect(h.rows.get("b")!.dependencyState?.status).toBe("waiting");

    h.rows.get("a")!.column = "review";
    await h.scheduler.evaluate();
    expect(h.starts).toEqual(["b"]);
    const state = h.rows.get("b")!.dependencyState!;
    expect(state.status).toBe("started");
    expect(state.runId).toBe("run-b");
    expect(h.events).toHaveLength(1);
    expect(h.events[0]!.text).toContain("dependencies");

    // Later passes (and the task moving back to backlog) never start it again.
    h.rows.get("b")!.column = "backlog";
    await h.scheduler.evaluate();
    await h.scheduler.evaluate();
    expect(h.starts).toEqual(["b"]);
  });

  test("multi-dependency: starts only when all are in review or done", async () => {
    const h = harness([
      { id: "a", column: "done" },
      { id: "b", column: "running" },
      { id: "c", column: "review" },
      { id: "w", dependsOn: ["a", "b", "c"] },
    ]);
    await h.scheduler.evaluate();
    expect(h.starts).toEqual([]);
    h.rows.get("b")!.column = "done";
    await h.scheduler.evaluate();
    expect(h.starts).toEqual(["w"]);
  });

  test("a failed dependency blocks and flags the waiting task; no start", async () => {
    const h = harness([
      { id: "a", column: "ready", lastRunStatus: "failed" },
      { id: "b", column: "done" },
      { id: "w", dependsOn: ["a", "b"] },
    ]);
    await h.scheduler.evaluate();
    expect(h.starts).toEqual([]);
    const st = h.rows.get("w")!.dependencyState!;
    expect(st.status).toBe("blocked");
    expect(st.deps.find((d) => d.id === "a")?.state).toBe("failed");
  });

  test("an archived or deleted dependency blocks; no start", async () => {
    const h = harness([
      { id: "a", column: "done", archivedAt: 9 },
      { id: "w1", dependsOn: ["a"] },
      { id: "w2", dependsOn: ["deleted-id"] },
    ]);
    await h.scheduler.evaluate();
    expect(h.starts).toEqual([]);
    expect(h.rows.get("w1")!.dependencyState?.deps[0]?.state).toBe("archived");
    expect(h.rows.get("w2")!.dependencyState?.deps[0]?.state).toBe("missing");
    expect(h.rows.get("w2")!.dependencyState?.status).toBe("blocked");
  });

  test("a waiting task outside backlog is never auto-started", async () => {
    const h = harness([{ id: "a", column: "done" }, { id: "w", column: "ready", dependsOn: ["a"] }]);
    await h.scheduler.evaluate();
    expect(h.starts).toEqual([]);
    expect(h.rows.get("w")!.dependencyState?.status).toBe("satisfied");
  });

  test("a refused start is recorded as start-failed and not retried", async () => {
    const h = harness([{ id: "a", column: "done" }, { id: "w", dependsOn: ["a"] }]);
    h.setStartResult(() => ({ error: "harness is logged out" }));
    await h.scheduler.evaluate();
    await h.scheduler.evaluate();
    expect(h.starts).toEqual(["w"]);
    const st = h.rows.get("w")!.dependencyState!;
    expect(st.status).toBe("start-failed");
    expect(st.error).toBe("harness is logged out");
  });

  test("a start that throws is recorded as start-failed", async () => {
    const h = harness([{ id: "a", column: "done" }, { id: "w", dependsOn: ["a"] }]);
    h.setStartResult(() => { throw new Error("boom"); });
    await h.scheduler.evaluate();
    expect(h.rows.get("w")!.dependencyState).toMatchObject({ status: "start-failed", error: "boom" });
  });

  test("a core that is quitting gives the claim back and stops evaluating", async () => {
    const h = harness([{ id: "a", column: "done" }, { id: "w", dependsOn: ["a"] }]);
    h.setStartResult(() => ({ error: "quitting", code: "launches-frozen" }));
    await h.scheduler.evaluate();
    expect(h.rows.get("w")!.dependencyStartedAt).toBeNull();
    expect(h.scheduler.stopped()).toBe(true);
    await h.scheduler.evaluate();
    expect(h.starts).toEqual(["w"]);
  });

  describe("restart", () => {
    test("a new scheduler (fresh process) never re-starts an already-started task", async () => {
      const h = harness([{ id: "a", column: "done" }, { id: "w", dependsOn: ["a"] }]);
      await h.scheduler.evaluate({ boot: true });
      expect(h.starts).toEqual(["w"]);
      h.rows.get("w")!.column = "backlog"; // e.g. the run was orphaned and moved back
      const restarted = createDependencyScheduler(h.deps);
      await restarted.evaluate({ boot: true });
      expect(h.starts).toEqual(["w"]);
    });

    test("a pending dependency that finished while the core was down is picked up by the boot pass", async () => {
      const h = harness([{ id: "a", column: "running" }, { id: "w", dependsOn: ["a"] }]);
      await h.scheduler.evaluate();
      h.rows.get("a")!.column = "review"; // changed while no core ran
      const restarted = createDependencyScheduler(h.deps);
      await restarted.evaluate({ boot: true });
      expect(h.starts).toEqual(["w"]);
    });

    test("a claim interrupted before the spawn (still in backlog) is released at boot and started once", async () => {
      const h = harness([
        { id: "a", column: "done" },
        {
          id: "w",
          dependsOn: ["a"],
          dependencyStartedAt: 5,
          dependencyState: { status: "starting", deps: [], startedAt: 5 },
        },
      ]);
      // A normal pass never touches an in-flight claim.
      await h.scheduler.evaluate();
      expect(h.starts).toEqual([]);
      await createDependencyScheduler(h.deps).evaluate({ boot: true });
      expect(h.starts).toEqual(["w"]);
      expect(h.rows.get("w")!.dependencyState?.status).toBe("started");
    });

    test("a claim interrupted after the spawn (task left backlog) is marked started, not re-run", async () => {
      const h = harness([
        { id: "a", column: "done" },
        {
          id: "w",
          column: "ready",
          dependsOn: ["a"],
          dependencyStartedAt: 5,
          dependencyState: { status: "starting", deps: [], startedAt: 5 },
        },
      ]);
      await createDependencyScheduler(h.deps).evaluate({ boot: true });
      expect(h.starts).toEqual([]);
      expect(h.rows.get("w")!.dependencyState?.status).toBe("started");
    });
  });

  test("overlapping evaluations are serialized: one start even when evaluate is called concurrently", async () => {
    const h = harness([{ id: "a", column: "done" }, { id: "w", dependsOn: ["a"] }]);
    await Promise.all([h.scheduler.evaluate(), h.scheduler.evaluate(), h.scheduler.evaluate()]);
    expect(h.starts).toEqual(["w"]);
  });

  test("schedule() debounces a burst into one pass", async () => {
    const h = harness([{ id: "a", column: "running" }, { id: "w", dependsOn: ["a"] }]);
    let snapshots = 0;
    const timers: Array<() => void> = [];
    const s = createDependencyScheduler(
      { ...h.deps, snapshot: async () => { snapshots++; return h.deps.snapshot(); } },
      { debounceMs: 10, setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: () => {} },
    );
    s.schedule();
    s.schedule();
    s.schedule();
    expect(timers).toHaveLength(1);
    timers[0]!();
    await s.idle();
    expect(snapshots).toBe(1);
  });

  test("an unchanged state is not rewritten (no write loop through the change bus)", async () => {
    const h = harness([{ id: "a", column: "running" }, { id: "w", dependsOn: ["a"] }]);
    let writes = 0;
    const s = createDependencyScheduler({ ...h.deps, setState: async (id, st) => { writes++; await h.deps.setState(id, st); } });
    await s.evaluate();
    await s.evaluate();
    expect(writes).toBe(1);
  });
});
