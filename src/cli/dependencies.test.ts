import { describe, expect, test } from "bun:test";
import type { AgetorClient } from "./api-client.ts";
import type { TaskDependencyState } from "../shared/task-dependencies.ts";
import { makeTask } from "./test-fixtures.ts";
import { dependencyNeedsText, dependencyShowLines, matchCurrentDependencies, resolveDependencyRefs } from "./dependencies.ts";

const A = "aaaaaaaa11111111";
const B = "bbbbbbbb22222222";

describe("resolveDependencyRefs", () => {
  const client = {
    listTasks: async () => [makeTask({ id: A }), makeTask({ id: B }), makeTask({ id: "aaaaaaaa99999999" })],
  } as unknown as AgetorClient;
  test("resolves full ids and unique prefixes, deduped", async () => {
    expect(await resolveDependencyRefs(client, [B, "bbbb", B])).toEqual([B]);
  });
  test("an ambiguous or unknown prefix throws", async () => {
    await expect(resolveDependencyRefs(client, ["aaaa"])).rejects.toThrow(/ambiguous/);
    await expect(resolveDependencyRefs(client, ["zzzz"])).rejects.toThrow(/no task matches/);
  });
  test("no refs makes no request", async () => {
    const strict = { listTasks: async () => { throw new Error("should not list"); } } as unknown as AgetorClient;
    expect(await resolveDependencyRefs(strict, [])).toEqual([]);
  });
});

describe("matchCurrentDependencies", () => {
  test("matches full ids and unique prefixes among the task's own dependencies (a deleted one included)", () => {
    expect(matchCurrentDependencies([A, B], ["bbbb", A])).toEqual([B, A]);
  });
  test("a ref that is not a current dependency throws", () => {
    expect(() => matchCurrentDependencies([A], ["bbbb"])).toThrow(/not a dependency/);
  });
  test("an ambiguous prefix throws", () => {
    expect(() => matchCurrentDependencies([A, "aaaaaaaa99999999"], ["aaaa"])).toThrow(/ambiguous/);
  });
});

const waiting: TaskDependencyState = {
  status: "waiting",
  deps: [
    { id: A, title: "Build API", column: "running", state: "pending" },
    { id: B, title: "Schema", column: "done", state: "satisfied" },
  ],
};

describe("dependencyNeedsText", () => {
  test("a waiting backlog task names the blockers", () => {
    expect(dependencyNeedsText(makeTask({ column: "backlog", dependsOn: [A, B], dependencyState: waiting }))).toBe("⧗ waits on aaaaaaaa");
  });
  test("a blocked one says why", () => {
    const st: TaskDependencyState = { status: "blocked", deps: [{ id: A, title: "X", column: "blocked", state: "failed" }, { id: B, title: null, column: null, state: "missing" }] };
    expect(dependencyNeedsText(makeTask({ column: "backlog", dependsOn: [A, B], dependencyState: st }))).toBe("✗ blocked: aaaaaaaa failed, bbbbbbbb deleted");
  });
  test("a failed auto-start says so", () => {
    const st: TaskDependencyState = { ...waiting, status: "start-failed", startedAt: 1, error: "logged out" };
    expect(dependencyNeedsText(makeTask({ column: "backlog", dependsOn: [A], dependencyState: st }))).toBe("✗ auto-start failed");
  });
  test("nothing outside backlog, or once started", () => {
    expect(dependencyNeedsText(makeTask({ column: "ready", dependsOn: [A], dependencyState: waiting }))).toBe("");
    expect(dependencyNeedsText(makeTask({ column: "backlog", dependsOn: [A], dependencyState: { ...waiting, status: "started", startedAt: 1 } }))).toBe("");
  });
  test("titles with control characters are never printed raw", () => {
    const st: TaskDependencyState = { status: "blocked", deps: [{ id: "\u001b[2Jxxxxxx", title: "t", column: "blocked", state: "failed" }] };
    expect(dependencyNeedsText(makeTask({ column: "backlog", dependsOn: ["x"], dependencyState: st }))).not.toContain("\u001b");
  });
});

describe("dependencyShowLines", () => {
  test("lists every dependency with its state, and the auto-start record", () => {
    const st: TaskDependencyState = { ...waiting, status: "started", startedAt: 0, runId: "run-1" };
    const lines = dependencyShowLines(makeTask({ dependsOn: [A, B], dependencyState: st }));
    expect(lines[0]).toContain("aaaaaaaa");
    expect(lines[0]).toContain("Build API");
    expect(lines[0]).toContain("pending");
    expect(lines[1]).toContain("done");
    expect(lines.at(-1)).toContain("auto-started");
  });
  test("falls back to bare ids before the first evaluation", () => {
    expect(dependencyShowLines(makeTask({ dependsOn: [A], dependencyState: null }))).toEqual(["aaaaaaaa"]);
  });
  test("no dependencies, no lines", () => {
    expect(dependencyShowLines(makeTask({ dependsOn: [] }))).toEqual([]);
  });
  test("escapes a title", () => {
    const st: TaskDependencyState = { status: "waiting", deps: [{ id: A, title: "evil\u0007", column: "running", state: "pending" }] };
    expect(dependencyShowLines(makeTask({ dependsOn: [A], dependencyState: st })).join("")).not.toContain("\u0007");
  });
});
