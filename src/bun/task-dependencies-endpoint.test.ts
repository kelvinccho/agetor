import { test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Task } from "../shared/types.ts";
import { rmTestDataDir } from "./test-data-dir.ts";

const DATA_DIR = mkdtempSync(path.join(tmpdir(), "agetor-task-deps-endpoint-"));
process.env.AGETOR_DATA_DIR = DATA_DIR;
process.env.AGETOR_API_PORT = "4611";

const BASE = "http://127.0.0.1:4611";

let server: { stop: () => void };
let token: string;

beforeAll(async () => {
  const { startApiServer, API_TOKEN } = await import("./server.ts");
  server = startApiServer() as unknown as { stop: () => void };
  token = API_TOKEN;
});

afterAll(() => {
  server?.stop?.();
  rmTestDataDir(DATA_DIR);
});

const call = (p: string, init: RequestInit = {}) =>
  fetch(`${BASE}${p}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers ?? {}) },
  });

async function create(extra: Record<string, unknown> = {}): Promise<Response> {
  return call("/tasks", {
    method: "POST",
    body: JSON.stringify({ title: "deps", prompt: "noop", agent: "claude-code", workdir: process.cwd(), isolation: "none", ...extra }),
  });
}

test("POST /tasks stores dependsOn and rejects unknown ids", async () => {
  const a = (await (await create()).json()) as Task;
  const res = await create({ dependsOn: [a.id] });
  expect(res.status).toBe(200);
  const b = (await res.json()) as Task;
  expect(b.dependsOn).toEqual([a.id]);
  expect(b.column).toBe("backlog");

  const bad = await create({ dependsOn: ["no-such-task"] });
  expect(bad.status).toBe(400);
  expect(((await bad.json()) as { error: string }).error).toContain("no-such-task");

  const shape = await create({ dependsOn: "nope" });
  expect(shape.status).toBe(400);
});

test("POST /tasks/:id/dependencies adds, removes, and refuses self and cycles", async () => {
  const a = (await (await create()).json()) as Task;
  const b = (await (await create()).json()) as Task;

  let res = await call(`/tasks/${b.id}/dependencies`, { method: "POST", body: JSON.stringify({ add: [a.id] }) });
  expect(res.status).toBe(200);
  expect(((await res.json()) as { task: Task }).task.dependsOn).toEqual([a.id]);

  res = await call(`/tasks/${a.id}/dependencies`, { method: "POST", body: JSON.stringify({ add: [b.id] }) });
  expect(res.status).toBe(400);
  expect(await res.json()).toMatchObject({ code: "cycle" });

  res = await call(`/tasks/${a.id}/dependencies`, { method: "POST", body: JSON.stringify({ add: [a.id] }) });
  expect(res.status).toBe(400);
  expect(await res.json()).toMatchObject({ code: "self" });

  res = await call(`/tasks/${b.id}/dependencies`, { method: "POST", body: JSON.stringify({ remove: [a.id] }) });
  expect(((await res.json()) as { task: Task }).task.dependsOn).toEqual([]);
});

test("POST /tasks/:id/dependencies validates the body and 404s an unknown task", async () => {
  const a = (await (await create()).json()) as Task;
  expect((await call(`/tasks/${a.id}/dependencies`, { method: "POST", body: JSON.stringify({}) })).status).toBe(400);
  expect((await call(`/tasks/${a.id}/dependencies`, { method: "POST", body: JSON.stringify({ add: "x" }) })).status).toBe(400);
  expect((await call(`/tasks/missing/dependencies`, { method: "POST", body: JSON.stringify({ clear: true }) })).status).toBe(404);
});

test("PATCH /tasks/:id cannot set dependsOn", async () => {
  const a = (await (await create()).json()) as Task;
  const b = (await (await create()).json()) as Task;
  await call(`/tasks/${b.id}`, { method: "PATCH", body: JSON.stringify({ dependsOn: [a.id] }) });
  const after = (await (await call(`/tasks/${b.id}`)).json()) as Task;
  expect(after.dependsOn).toEqual([]);
});
