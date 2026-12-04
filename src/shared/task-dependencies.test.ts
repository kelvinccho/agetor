import { describe, expect, test } from "bun:test";
import {
  MAX_TASK_DEPENDENCIES,
  applyDependencyEdit,
  classifyDependency,
  dependencyBlockers,
  evaluateTaskDependencies,
  findDependencyCycle,
  isDependencyWaitVisible,
  parseDependsOn,
  parseTaskDependencyState,
  sameDependencyState,
  validateDependencyIds,
  type DependencyNode,
  type TaskDependencyState,
} from "./task-dependencies.ts";

const node = (over: Partial<DependencyNode> & { id: string }): DependencyNode => ({
  title: `task ${over.id}`,
  column: "backlog",
  archivedAt: null,
  lastRunStatus: null,
  dependsOn: [],
  hidden: false,
  ...over,
});

const lookupOf = (nodes: DependencyNode[]) => {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return (id: string) => byId.get(id);
};

describe("parseDependsOn", () => {
  test("reads a stored JSON array, dedupes, drops non-strings and blanks", () => {
    expect(parseDependsOn(JSON.stringify(["a", "b", "a", 3, "", "  "]))).toEqual(["a", "b"]);
  });
  test("null, malformed JSON and non-arrays read as no dependencies", () => {
    expect(parseDependsOn(null)).toEqual([]);
    expect(parseDependsOn("{oops")).toEqual([]);
    expect(parseDependsOn(JSON.stringify({ a: 1 }))).toEqual([]);
  });
  test("accepts an array directly (wire input)", () => {
    expect(parseDependsOn(["x", " y "])).toEqual(["x", "y"]);
  });
});

describe("classifyDependency", () => {
  test("missing when the task no longer exists", () => {
    expect(classifyDependency(undefined)).toBe("missing");
  });
  test("review and done satisfy", () => {
    expect(classifyDependency(node({ id: "a", column: "review" }))).toBe("satisfied");
    expect(classifyDependency(node({ id: "a", column: "done" }))).toBe("satisfied");
  });
  test("archived blocks, even when it had reached done", () => {
    expect(classifyDependency(node({ id: "a", column: "done", archivedAt: 5 }))).toBe("archived");
  });
  test("the blocked column is a failure", () => {
    expect(classifyDependency(node({ id: "a", column: "blocked" }))).toBe("failed");
  });
  test("a failed, cancelled or orphaned last run sent back to ready/backlog is a failure", () => {
    for (const status of ["failed", "cancelled", "orphaned"] as const) {
      expect(classifyDependency(node({ id: "a", column: "ready", lastRunStatus: status }))).toBe("failed");
      expect(classifyDependency(node({ id: "a", column: "backlog", lastRunStatus: status }))).toBe("failed");
    }
  });
  test("running, never run, or re-run after a failure is pending", () => {
    expect(classifyDependency(node({ id: "a", column: "running", lastRunStatus: "running" }))).toBe("pending");
    expect(classifyDependency(node({ id: "a", column: "backlog" }))).toBe("pending");
    expect(classifyDependency(node({ id: "a", column: "ready", lastRunStatus: "succeeded" }))).toBe("pending");
  });
});

describe("evaluateTaskDependencies", () => {
  test("multi-dependency: waits until every dependency is satisfied", () => {
    const nodes = [node({ id: "a", column: "review" }), node({ id: "b", column: "running", lastRunStatus: "running" })];
    const r1 = evaluateTaskDependencies(["a", "b"], lookupOf(nodes));
    expect(r1.status).toBe("waiting");
    expect(r1.deps.map((d) => [d.id, d.state])).toEqual([["a", "satisfied"], ["b", "pending"]]);
    nodes[1] = node({ id: "b", column: "done" });
    expect(evaluateTaskDependencies(["a", "b"], lookupOf(nodes)).status).toBe("satisfied");
  });
  test("one failed dependency blocks the whole task", () => {
    const r = evaluateTaskDependencies(
      ["a", "b"],
      lookupOf([node({ id: "a", column: "review" }), node({ id: "b", column: "blocked" })]),
    );
    expect(r.status).toBe("blocked");
  });
  test("a deleted dependency blocks with a null title", () => {
    const r = evaluateTaskDependencies(["gone"], lookupOf([]));
    expect(r).toEqual({ status: "blocked", deps: [{ id: "gone", title: null, column: null, state: "missing" }] });
  });
  test("an archived dependency blocks", () => {
    expect(evaluateTaskDependencies(["a"], lookupOf([node({ id: "a", column: "review", archivedAt: 1 })])).status).toBe("blocked");
  });
  test("a failed dependency that is re-run and reaches review satisfies again", () => {
    const failed = evaluateTaskDependencies(["a"], lookupOf([node({ id: "a", column: "ready", lastRunStatus: "failed" })]));
    expect(failed.status).toBe("blocked");
    const fixed = evaluateTaskDependencies(["a"], lookupOf([node({ id: "a", column: "review", lastRunStatus: "succeeded" })]));
    expect(fixed.status).toBe("satisfied");
  });
});

describe("findDependencyCycle", () => {
  const edgesOf = (m: Record<string, string[]>) => (id: string) => m[id] ?? [];
  test("self-dependency is a cycle", () => {
    expect(findDependencyCycle("a", ["a"], edgesOf({}))).toEqual(["a", "a"]);
  });
  test("direct cycle: b already waits on a, a may not wait on b", () => {
    expect(findDependencyCycle("a", ["b"], edgesOf({ b: ["a"] }))).toEqual(["a", "b", "a"]);
  });
  test("transitive cycle through several tasks", () => {
    expect(findDependencyCycle("a", ["b"], edgesOf({ b: ["c"], c: ["d"], d: ["a"] }))).toEqual(["a", "b", "c", "d", "a"]);
  });
  test("a diamond is not a cycle", () => {
    expect(findDependencyCycle("d", ["b", "c"], edgesOf({ b: ["a"], c: ["a"] }))).toBeNull();
  });
  test("the task's own current edges are replaced, not added to", () => {
    // a used to wait on c, and c waits on b; replacing a's deps with [b] is fine.
    expect(findDependencyCycle("a", ["b"], edgesOf({ a: ["c"], c: ["b"] }))).toBeNull();
  });
  test("an existing unrelated cycle elsewhere does not loop forever", () => {
    expect(findDependencyCycle("a", ["x"], edgesOf({ x: ["y"], y: ["x"] }))).toBeNull();
  });
});

describe("validateDependencyIds", () => {
  const nodes = [node({ id: "a" }), node({ id: "b", dependsOn: ["c"] }), node({ id: "c" }), node({ id: "step", hidden: true })];
  const ctx = { lookup: lookupOf(nodes), edges: (id: string) => lookupOf(nodes)(id)?.dependsOn ?? [] };
  test("accepts existing visible tasks, deduped", () => {
    expect(validateDependencyIds(null, ["a", "b", "a"], ctx)).toEqual({ ok: true, dependsOn: ["a", "b"] });
  });
  test("rejects self-dependency", () => {
    const r = validateDependencyIds("a", ["a"], ctx);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.code).toBe("self");
  });
  test("rejects an unknown task id", () => {
    const r = validateDependencyIds(null, ["nope"], ctx);
    expect(!r.ok && r.code).toBe("unknown");
    expect(!r.ok && r.error).toContain("nope");
  });
  test("rejects a hidden pipeline step or helper", () => {
    expect(validateDependencyIds(null, ["step"], ctx)).toMatchObject({ ok: false, code: "hidden" });
  });
  test("rejects a cycle and names the path", () => {
    const r = validateDependencyIds("c", ["b"], ctx);
    expect(r).toMatchObject({ ok: false, code: "cycle" });
    expect(!r.ok && r.error).toContain("c → b → c");
  });
  test("rejects more than the cap", () => {
    const many = Array.from({ length: MAX_TASK_DEPENDENCIES + 1 }, (_, i) => `t${i}`);
    const all = many.map((id) => node({ id }));
    const r = validateDependencyIds(null, many, { lookup: lookupOf(all), edges: () => [] });
    expect(r).toMatchObject({ ok: false, code: "too-many" });
  });
  test("an empty list is valid (clears)", () => {
    expect(validateDependencyIds("a", [], ctx)).toEqual({ ok: true, dependsOn: [] });
  });
});

describe("applyDependencyEdit", () => {
  test("adds and removes, keeping order and deduping", () => {
    expect(applyDependencyEdit(["a", "b"], { add: ["c", "a"], remove: ["b"] })).toEqual(["a", "c"]);
  });
  test("clear empties before adding", () => {
    expect(applyDependencyEdit(["a", "b"], { clear: true, add: ["z"] })).toEqual(["z"]);
  });
});

describe("state helpers", () => {
  const waiting: TaskDependencyState = {
    status: "waiting",
    deps: [{ id: "a", title: "A", column: "running", state: "pending" }, { id: "b", title: "B", column: "done", state: "satisfied" }],
  };
  test("parseTaskDependencyState round-trips and rejects junk", () => {
    expect(parseTaskDependencyState(JSON.stringify(waiting))).toEqual(waiting);
    expect(parseTaskDependencyState("nope")).toBeNull();
    expect(parseTaskDependencyState(JSON.stringify({ status: "bogus", deps: [] }))).toBeNull();
    expect(parseTaskDependencyState(null)).toBeNull();
  });
  test("sameDependencyState compares content", () => {
    expect(sameDependencyState(waiting, structuredClone(waiting))).toBe(true);
    expect(sameDependencyState(waiting, { ...waiting, status: "blocked" })).toBe(false);
    expect(sameDependencyState(null, null)).toBe(true);
    expect(sameDependencyState(waiting, null)).toBe(false);
  });
  test("dependencyBlockers lists only the unsatisfied ones", () => {
    expect(dependencyBlockers(waiting).map((d) => d.id)).toEqual(["a"]);
  });
  test("isDependencyWaitVisible: only a backlog task that is waiting, blocked or failed to start", () => {
    expect(isDependencyWaitVisible({ column: "backlog", archivedAt: null, dependencyState: waiting })).toBe(true);
    expect(isDependencyWaitVisible({ column: "ready", archivedAt: null, dependencyState: waiting })).toBe(false);
    expect(isDependencyWaitVisible({ column: "backlog", archivedAt: null, dependencyState: { ...waiting, status: "started", startedAt: 1 } })).toBe(false);
    expect(isDependencyWaitVisible({ column: "backlog", archivedAt: null, dependencyState: { ...waiting, status: "start-failed", startedAt: 1, error: "x" } })).toBe(true);
    expect(isDependencyWaitVisible({ column: "backlog", archivedAt: null, dependencyState: null })).toBe(false);
  });
});
