import { test, expect, afterAll } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { rmTestDataDir } from "./test-data-dir.ts";

// End to end through the real orchestrator (fake claude driver, no tmux, no
// CLI), the real db and the production scheduler wiring: B waits on A; A
// runs to review; B starts on its own, once, with the auto-start in its
// history. Same bootstrap as orchestrator.test.ts.
const DATA_DIR = mkdtempSync(path.join(tmpdir(), "agetor-deps-autostart-"));
process.env.AGETOR_DATA_DIR = DATA_DIR;
const saved = {
  driver: process.env.AGETOR_CLAUDE_DRIVER,
  bin: process.env.AGETOR_CLAUDE_BIN,
  tmux: process.env.AGETOR_TMUX_BIN,
  args: process.env.AGETOR_CLAUDE_ARGS,
};
process.env.AGETOR_CLAUDE_DRIVER = "fake";
process.env.AGETOR_CLAUDE_BIN = "/bin/echo";
process.env.AGETOR_TMUX_BIN = "/bin/echo";
process.env.AGETOR_CLAUDE_ARGS = "";

const restore = (key: string, value: string | undefined) => {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
};

afterAll(async () => {
  const { stopDependencyScheduler } = await import("./task-dependency-boot.ts");
  stopDependencyScheduler();
  restore("AGETOR_CLAUDE_DRIVER", saved.driver);
  restore("AGETOR_CLAUDE_BIN", saved.bin);
  restore("AGETOR_TMUX_BIN", saved.tmux);
  restore("AGETOR_CLAUDE_ARGS", saved.args);
  rmTestDataDir(DATA_DIR);
});

async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor: timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

test("a waiting backlog task auto-starts once when its dependency reaches review, and records it", async () => {
  const { createTask, startTask } = await import("./orchestrator.ts");
  const { tasks, runs } = await import("./db.ts");
  const { startDependencyScheduler } = await import("./task-dependency-boot.ts");

  const base = { agent: "claude-code", workdir: process.cwd(), isolation: "none" as const };
  const a = await createTask({ ...base, title: "dependency A", prompt: "do A" });
  if ("error" in a) throw new Error(a.error);
  const b = await createTask({ ...base, title: "waiter B", prompt: "do B", dependsOn: [a.task.id] });
  if ("error" in b) throw new Error(b.error);

  startDependencyScheduler();
  await waitFor(() => tasks.get(b.task.id)?.dependencyState?.status === "waiting");
  expect(tasks.get(b.task.id)?.column).toBe("backlog");
  expect(runs.listForTask(b.task.id)).toHaveLength(0);

  const started = await startTask(a.task.id);
  expect("runId" in started).toBe(true);
  await waitFor(() => tasks.get(a.task.id)?.column === "review");

  await waitFor(() => tasks.get(b.task.id)?.dependencyState?.status === "started");
  await waitFor(() => runs.listForTask(b.task.id).length === 1);
  const runId = tasks.get(b.task.id)!.dependencyState!.runId!;
  expect(runs.listForTask(b.task.id)[0]!.id).toBe(runId);
  await waitFor(() => runs.events(runId).some((e) => e.data.startsWith("started automatically")));

  // Later changes never start it a second time.
  tasks.update(a.task.id, { column: "done" });
  await new Promise((r) => setTimeout(r, 500));
  expect(runs.listForTask(b.task.id)).toHaveLength(1);
});
