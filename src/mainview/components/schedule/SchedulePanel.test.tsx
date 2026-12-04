import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ScheduleBlock } from "../../../shared/schedule.ts";
import { SchedulePanel, type SchedulePanelProps } from "./SchedulePanel.tsx";

const now = new Date(2026, 11, 4, 10, 0).getTime();
const noop = () => {};

function block(extra: Partial<ScheduleBlock> = {}): ScheduleBlock {
  return {
    id: "b1",
    name: "Nightly",
    days: [1, 2, 3, 4, 5],
    start: "22:00",
    end: "06:00",
    concurrency: 2,
    nextRunAt: new Date(2026, 11, 4, 22, 0).getTime(),
    queue: [
      { taskId: "t1", nextRunAt: new Date(2026, 11, 4, 22, 0).getTime(), blockedBy: [] },
      { taskId: "t2", nextRunAt: null, blockedBy: ["t9"] },
    ],
    ...extra,
  };
}

const titles = new Map([
  ["t1", { id: "t1", title: "Bump deps" }],
  ["t2", { id: "t2", title: "Tidy docs" }],
  ["t9", { id: "t9", title: "Upgrade Bun" }],
]);

function html(over: Partial<SchedulePanelProps> = {}): string {
  return renderToStaticMarkup(
    <SchedulePanel
      blocks={[block()]}
      tasksById={titles}
      schedulable={[{ id: "t3", title: "Rename flags" }]}
      now={now}
      onNewBlock={noop}
      onEditBlock={noop}
      onDeleteBlock={noop}
      onAssign={noop}
      {...over}
    />,
  );
}

describe("SchedulePanel", () => {
  test("is a labelled region with a New block button", () => {
    const m = html();
    expect(m).toContain('data-testid="schedule-panel"');
    expect(m).toContain('aria-labelledby="schedule-panel-heading"');
    expect(m).toContain(">Schedule<");
    expect(m).toContain('data-testid="schedule-new-block"');
  });

  test("an empty panel says how to start", () => {
    const m = html({ blocks: [] });
    expect(m).toContain("No schedule blocks yet");
    expect(m).not.toContain('data-testid="schedule-block"');
  });

  test("a block shows its days, window, concurrency and next run", () => {
    const m = html();
    expect(m).toContain('data-testid="schedule-block"');
    expect(m).toContain('aria-label="Schedule block Nightly"');
    expect(m).toContain("Weekdays");
    expect(m).toContain("22:00–06:00 (next day)");
    expect(m).toContain("Up to 2 at a time");
    expect(m).toContain("Next run Today 22:00");
  });

  test("edit and delete are named buttons", () => {
    const m = html();
    expect(m).toContain('aria-label="Edit Nightly"');
    expect(m).toContain('aria-label="Delete Nightly"');
  });

  test("the queue lists tasks in order with their next run", () => {
    const m = html();
    expect(m).toContain('aria-label="Queue for Nightly"');
    expect(m.indexOf("Bump deps")).toBeLessThan(m.indexOf("Tidy docs"));
    expect(m).toContain('data-queue-task-id="t1"');
    expect(m).toContain("Not planned yet");
  });

  test("a blocked task names what it waits on", () => {
    const m = html();
    expect(m).toContain('data-testid="schedule-queue-blocked"');
    expect(m).toContain("Waiting on Upgrade Bun");
  });

  test("reorder and unschedule are keyboard-reachable buttons; the ends are disabled", () => {
    const m = html();
    expect(m).toContain('aria-label="Move Bump deps up"');
    expect(m).toContain('aria-label="Move Tidy docs down"');
    expect(m).toContain('aria-label="Unschedule Bump deps"');
    // First item can't move up, last can't move down.
    expect(m).toMatch(/aria-label="Move Bump deps up"[^>]*disabled|disabled[^>]*aria-label="Move Bump deps up"/);
    expect(m).toMatch(/aria-label="Move Tidy docs down"[^>]*disabled|disabled[^>]*aria-label="Move Tidy docs down"/);
  });

  test("the drag handle is pointer-only: out of the tab order and hidden from screen readers", () => {
    const m = html();
    const handle = m.match(/<button[^>]*data-testid="schedule-queue-handle"[^>]*>/)?.[0] ?? "";
    expect(handle).toContain('tabindex="-1"');
    expect(handle).toContain('aria-hidden="true"');
  });

  test("an Add task picker lists schedulable tasks, and is absent when there are none", () => {
    expect(html()).toContain('aria-label="Add a task to Nightly"');
    expect(html()).toContain(">Rename flags<");
    expect(html({ schedulable: [] })).not.toContain("Add a task to Nightly");
  });

  test("an empty queue invites a drop", () => {
    expect(html({ blocks: [block({ queue: [] })] })).toContain("Drop low-priority backlog tasks here");
  });

  test("uses semantic tokens only, never a literal palette class", () => {
    expect(html()).not.toMatch(/\b(text|bg|border)-(amber|rose|emerald|red|green|blue|yellow|zinc)-\d/);
  });
});
