import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TaskCardSchedule } from "./TaskCardSchedule.tsx";

const now = new Date(2026, 11, 4, 10, 0).getTime();
const at22 = new Date(2026, 11, 4, 22, 0).getTime();

describe("TaskCardSchedule", () => {
  test("names the block and the next run in an info chip", () => {
    const m = renderToStaticMarkup(
      <TaskCardSchedule schedule={{ blockId: "b", blockName: "Nightly", position: 0, nextRunAt: at22, blockedBy: [] }} now={now} />,
    );
    expect(m).toContain('data-testid="task-card-schedule"');
    expect(m).toContain("border-info/40");
    expect(m).toContain(">Nightly</span>");
    // The run time never truncates away: only the block name gives way.
    expect(m).toMatch(/<span class="shrink-0[^"]*">· Today 22:00<\/span>/);
    expect(m).toContain('title="Scheduled in Nightly. Next run: Today 22:00."');
    // The text truncates inside the chip instead of widening the card.
    expect(m).toContain("min-w-0 truncate");
    expect(m).not.toContain("task-card-blocked");
  });

  test("a blocked task adds a warning chip with the count", () => {
    const m = renderToStaticMarkup(
      <TaskCardSchedule schedule={{ blockId: "b", blockName: "Nightly", position: 1, nextRunAt: null, blockedBy: ["x", "y"] }} now={now} />,
    );
    expect(m).toContain('data-testid="task-card-blocked"');
    expect(m).toContain("border-warning/40");
    expect(m).toContain("Blocked by 2 tasks");
    expect(m).toContain("· Not planned yet<");
  });

  test("one blocker reads in the singular", () => {
    const m = renderToStaticMarkup(
      <TaskCardSchedule schedule={{ blockId: "b", blockName: "N", position: 0, nextRunAt: null, blockedBy: ["x"] }} now={now} />,
    );
    expect(m).toContain("Blocked by 1 task<");
  });
});
