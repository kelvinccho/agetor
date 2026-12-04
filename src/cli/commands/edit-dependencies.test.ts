// `agetor edit <task> --depends-on <id> | --remove-dep <id> | --clear-deps`
// (docs/architecture/task-dependencies.md): one `POST /tasks/:id/dependencies`
// with full ids — adds resolved against every task, removals against the
// task's own dependency list — and the core's refusal (cycle, self) surfaces.
import { test, expect, mock, afterAll, beforeEach } from "bun:test";
import { ApiError, type AgetorClient } from "../api-client.ts";
import type { Task } from "../../shared/types.ts";
import { makeTask } from "../test-fixtures.ts";

import * as realContext from "../context.ts";
import * as realOutput from "../output.ts";

const realContextSnapshot = { ...realContext };
const realOutputSnapshot = { ...realOutput };

let currentClient: AgetorClient | null = null;
const outputs: string[] = [];
const json: unknown[] = [];

void mock.module("../context.ts", () => ({
  ...realContextSnapshot,
  getClient: async () => {
    if (!currentClient) throw new Error("no fake client set for this test");
    return currentClient;
  },
}));

void mock.module("../output.ts", () => ({
  ...realOutputSnapshot,
  isTTY: false,
  c: {
    dim: (s: string) => s,
    bold: (s: string) => s,
    red: (s: string) => s,
    green: (s: string) => s,
    yellow: (s: string) => s,
    cyan: (s: string) => s,
    gray: (s: string) => s,
    magenta: (s: string) => s,
    blue: (s: string) => s,
  },
  out: (msg = "") => {
    outputs.push(msg);
  },
  errln: () => {},
  printJson: (v: unknown) => {
    json.push(v);
  },
}));

afterAll(() => {
  void mock.module("../context.ts", () => realContextSnapshot);
  void mock.module("../output.ts", () => realOutputSnapshot);
});

const { cmdEdit } = await import("./manage.ts");

const flags = { json: false, plain: true, noDaemon: true } as unknown as Parameters<typeof cmdEdit>[1];

const W = "wwwwwwww-0000-waiter";
const A = "aaaaaaaa-1111-dep";
const B = "bbbbbbbb-2222-dep";

beforeEach(() => {
  outputs.length = 0;
  json.length = 0;
});

function clientWith(task: Task, edits: unknown[], reply?: (edit: Record<string, unknown>) => Task) {
  return {
    listTasks: async () => [task, makeTask({ id: A }), makeTask({ id: B })],
    editTaskDependencies: async (id: string, edit: Record<string, unknown>) => {
      edits.push([id, edit]);
      return reply ? reply(edit) : task;
    },
    patchTask: async () => {
      throw new Error("no patch expected");
    },
  } as unknown as AgetorClient;
}

test("--depends-on resolves a prefix and adds it", async () => {
  const edits: unknown[] = [];
  const task = makeTask({ id: W, dependsOn: [] });
  currentClient = clientWith(task, edits, () => ({ ...task, dependsOn: [A] }));
  await cmdEdit(["wwww", "--depends-on", "aaaa"], flags);
  expect(edits).toEqual([[W, { add: [A] }]]);
  expect(outputs[0]).toContain("dependencies");
});

test("--remove-dep matches the task's own dependencies (even a deleted one) and --clear-deps clears", async () => {
  const edits: unknown[] = [];
  const gone = "dddddddd-9999-deleted";
  const task = makeTask({ id: W, dependsOn: [A, gone] });
  currentClient = clientWith(task, edits);
  await cmdEdit(["wwww", "--remove-dep", "dddd"], flags);
  await cmdEdit(["wwww", "--clear-deps"], flags);
  expect(edits).toEqual([[W, { remove: [gone] }], [W, { clear: true }]]);
});

test("--remove-dep of something that is not a dependency fails before any request", async () => {
  const edits: unknown[] = [];
  currentClient = clientWith(makeTask({ id: W, dependsOn: [A] }), edits);
  await expect(cmdEdit(["wwww", "--remove-dep", "bbbb"], flags)).rejects.toThrow(/not a dependency/);
  expect(edits).toEqual([]);
});

test("a cycle refused by the core surfaces its message", async () => {
  const task = makeTask({ id: W });
  currentClient = {
    listTasks: async () => [task, makeTask({ id: A })],
    editTaskDependencies: async () => {
      throw new ApiError(400, { error: "dependency cycle: wwwwwwww → aaaaaaaa → wwwwwwww", code: "cycle" }, "dependency cycle: wwwwwwww → aaaaaaaa → wwwwwwww");
    },
  } as unknown as AgetorClient;
  await expect(cmdEdit(["wwww", "--depends-on", A], flags)).rejects.toThrow(/dependency cycle/);
});
