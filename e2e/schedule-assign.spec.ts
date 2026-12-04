import { tmpdir } from "node:os";
import type { Route } from "@playwright/test";
import { test, expect, type APIRequestContext, type E2EBackend, type Page } from "./fixtures";
import { gotoApp } from "./helpers";
import { applyAssign } from "../src/mainview/lib/schedule.ts";
import type { ScheduleAssignInput, ScheduleBlock, ScheduleBlockInput } from "../src/shared/schedule.ts";

/**
 * Assigning a low-priority backlog task to a schedule block from the home
 * page: the panel, the New block dialog, a pointer drag of a card into a
 * block, the keyboard path (the block's Add task picker), and the card's
 * schedule chip.
 *
 * The board, its cards and the core are real. The scheduler backend had not
 * landed when this was written, so its routes (`/schedule/*`, contract in
 * src/shared/schedule.ts) are answered by an in-test fake, and the core's task
 * list is given `priority: "low"` for the tasks the test marks. Once the
 * backend lands, drop `installFakeScheduler` and `markLowPriority` and create
 * the task with `priority: "low"` instead.
 */

// Wide enough that the schedule panel, after the six columns, is on screen.
test.use({ viewport: { width: 2600, height: 1000 } });

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, *",
  "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
};

interface FakeScheduler {
  blocks: ScheduleBlock[];
  assigns: ScheduleAssignInput[];
}

async function installFakeScheduler(page: Page): Promise<FakeScheduler> {
  const state: FakeScheduler = { blocks: [], assigns: [] };
  let nextId = 1;
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, headers: CORS, contentType: "application/json", body: JSON.stringify(body) });
  await page.route((url) => url.pathname.startsWith("/schedule/"), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    if (path === "/schedule/blocks" && req.method() === "GET") return json(route, { blocks: state.blocks });
    if (path === "/schedule/blocks" && req.method() === "POST") {
      const input = req.postDataJSON() as ScheduleBlockInput;
      const block: ScheduleBlock = { ...input, id: `b${nextId++}`, nextRunAt: Date.now() + 3_600_000, queue: [] };
      state.blocks = [...state.blocks, block];
      return json(route, block);
    }
    if (path === "/schedule/assign" && req.method() === "POST") {
      const input = req.postDataJSON() as ScheduleAssignInput;
      state.assigns.push(input);
      state.blocks = applyAssign(state.blocks, input).map((b) => ({
        ...b,
        queue: b.queue.map((e) => ({ ...e, nextRunAt: b.nextRunAt })),
      }));
      return json(route, { blocks: state.blocks });
    }
    return json(route, { error: "not in the fake" }, 404);
  });
  return state;
}

/** Report `priority: "low"` for these tasks in the board's task list. */
async function markLowPriority(page: Page, ids: Set<string>): Promise<void> {
  await page.route((url) => url.pathname === "/tasks" && url.searchParams.get("delta") === "1", async (route) => {
    const real = await route.fetch();
    const body = (await real.json()) as { tasks?: { id: string; priority?: string }[] } | { id: string; priority?: string }[];
    const list = Array.isArray(body) ? body : (body.tasks ?? []);
    for (const t of list) if (ids.has(t.id)) t.priority = "low";
    await route.fulfill({ response: real, json: body });
  });
}

async function createTask(request: APIRequestContext, backend: E2EBackend, title: string): Promise<string> {
  const res = await request.post(`${backend.apiBase}/tasks`, {
    headers: { authorization: `Bearer ${backend.apiToken}`, "content-type": "application/json" },
    data: { title, prompt: title, isolation: "none", workdir: tmpdir() },
  });
  expect(res.ok(), `POST /tasks -> ${res.status()}: ${await res.text()}`).toBeTruthy();
  return ((await res.json()) as { id: string }).id;
}

async function createBlock(page: Page, name: string): Promise<void> {
  await page.getByTestId("schedule-new-block").click();
  const dialog = page.getByRole("dialog", { name: "New schedule block" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("button", { name: "Create block" }).click();
  await expect(dialog).toBeHidden();
}

test.describe("schedule panel: assign a task to a block", () => {
  test("drag a low-priority backlog card into a block", async ({ page, backend, request }) => {
    const taskId = await createTask(request, backend, "Bump dependencies");
    const fake = await installFakeScheduler(page);
    await markLowPriority(page, new Set([taskId]));
    await gotoApp(page, backend.bootBase);

    const panel = page.getByTestId("schedule-panel");
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("No schedule blocks yet");

    await createBlock(page, "Nightly");
    const block = panel.getByRole("group", { name: "Schedule block Nightly" });
    await expect(block).toBeVisible();
    await expect(block).toContainText("Weekdays");
    await expect(block).toContainText("Up to 1 at a time");

    // dnd-kit's pointer sensor needs a 6 px move before a drag starts, then a
    // few intermediate moves so it sees the card over the block.
    const card = page.locator(`[data-task-id="${taskId}"]`);
    await card.scrollIntoViewIfNeeded();
    const from = (await card.locator('[data-part="title"]').boundingBox())!;
    const to = (await block.boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 3 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 15 });
    await page.mouse.up();

    await expect.poll(() => fake.assigns).toEqual([{ taskId, blockId: "b1", index: 0 }]);
    const item = block.getByTestId("schedule-queue-item");
    await expect(item).toHaveCount(1);
    await expect(item).toContainText("Bump dependencies");
    // The card stays in Backlog and now says where it is scheduled.
    await expect(card.getByTestId("task-card-schedule")).toContainText("Nightly");
  });

  test("keyboard: add a task from the block's picker, then unschedule it", async ({ page, backend, request }) => {
    const taskId = await createTask(request, backend, "Tidy the docs");
    const fake = await installFakeScheduler(page);
    await markLowPriority(page, new Set([taskId]));
    await gotoApp(page, backend.bootBase);
    await createBlock(page, "Weekend");

    const picker = page.getByLabel("Add a task to Weekend");
    await picker.focus();
    await picker.selectOption({ label: "Tidy the docs" });
    await expect.poll(() => fake.assigns).toEqual([{ taskId, blockId: "b1" }]);
    const card = page.locator(`[data-task-id="${taskId}"]`);
    await expect(card.getByTestId("task-card-schedule")).toContainText("Weekend");

    await page.getByRole("button", { name: "Unschedule Tidy the docs" }).press("Enter");
    await expect.poll(() => fake.assigns.at(-1)).toEqual({ taskId, blockId: null });
    await expect(card.getByTestId("task-card-schedule")).toHaveCount(0);
  });

  test("the panel is hidden on a core without the scheduler", async ({ page, backend }) => {
    // No fake: the real core has no /schedule routes yet and answers 404.
    const answered = page.waitForResponse((r) => new URL(r.url()).pathname === "/schedule/blocks" && r.request().method() === "GET");
    await gotoApp(page, backend.bootBase);
    expect((await answered).status()).toBe(404);
    await expect(page.getByRole("heading", { name: "Backlog" })).toBeVisible();
    await expect(page.getByTestId("schedule-panel")).toHaveCount(0);
  });
});
