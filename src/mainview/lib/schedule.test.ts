import { describe, expect, test } from "bun:test";
import type { ScheduleBlock } from "../../shared/schedule.ts";
import {
  applyAssign,
  blockDropId,
  formatDays,
  formatNextRun,
  formatWindow,
  isScheduleDndId,
  queueItemDragId,
  resolveScheduleDrop,
  scheduleDndLabel,
  scheduleTaskIdOf,
  scheduleIndex,
  type ScheduleTaskLike,
} from "./schedule.ts";

function block(id: string, taskIds: string[], extra: Partial<ScheduleBlock> = {}): ScheduleBlock {
  return {
    id,
    name: `Block ${id}`,
    days: [1, 2, 3, 4, 5],
    start: "22:00",
    end: "06:00",
    concurrency: 1,
    nextRunAt: null,
    queue: taskIds.map((taskId) => ({ taskId, nextRunAt: null, blockedBy: [] })),
    ...extra,
  };
}

const low = (id: string, extra: Partial<ScheduleTaskLike> = {}): ScheduleTaskLike => ({
  id,
  column: "backlog",
  priority: "low",
  archivedAt: null,
  pipelineId: null,
  ...extra,
});

describe("dnd ids", () => {
  test("block and queue-item ids carry a prefix a task id never has", () => {
    expect(blockDropId("b1")).toBe("sched-block:b1");
    expect(queueItemDragId("t1")).toBe("sched-item:t1");
    expect(isScheduleDndId("sched-item:t1")).toBe(true);
    expect(isScheduleDndId("backlog")).toBe(false);
  });
});

describe("scheduleIndex", () => {
  test("maps each queued task to its block, position, next run and blockers", () => {
    const blocks = [
      block("a", ["t1", "t2"]),
      block("b", ["t3"], { name: "Weekend" }),
    ];
    blocks[0]!.queue[1] = { taskId: "t2", nextRunAt: 123, blockedBy: ["t9"] };
    const idx = scheduleIndex(blocks);
    expect(idx.get("t1")).toEqual({ blockId: "a", blockName: "Block a", position: 0, nextRunAt: null, blockedBy: [] });
    expect(idx.get("t2")).toEqual({ blockId: "a", blockName: "Block a", position: 1, nextRunAt: 123, blockedBy: ["t9"] });
    expect(idx.get("t3")?.blockName).toBe("Weekend");
    expect(idx.has("t4")).toBe(false);
  });
});

describe("resolveScheduleDrop", () => {
  const blocks = [block("a", ["t1", "t2"]), block("b", [])];
  const tasks = [low("t1"), low("t2"), low("t3"), low("t4", { priority: "normal" }), low("t5", { column: "ready" })];

  test("a backlog card dropped on a block goes to the end of its queue", () => {
    expect(resolveScheduleDrop("t3", blockDropId("a"), blocks, tasks)).toEqual({ kind: "assign", input: { taskId: "t3", blockId: "a", index: 2 } });
  });

  test("a card dropped on a queued task goes in at that task's place", () => {
    expect(resolveScheduleDrop("t3", queueItemDragId("t1"), blocks, tasks)).toEqual({ kind: "assign", input: { taskId: "t3", blockId: "a", index: 0 } });
  });

  test("a queue item dropped on another block moves there", () => {
    expect(resolveScheduleDrop(queueItemDragId("t1"), blockDropId("b"), blocks, tasks)).toEqual({ kind: "assign", input: { taskId: "t1", blockId: "b", index: 0 } });
  });

  test("a queue item dropped on a later item of its own queue is reordered", () => {
    expect(resolveScheduleDrop(queueItemDragId("t1"), queueItemDragId("t2"), blocks, tasks)).toEqual({ kind: "assign", input: { taskId: "t1", blockId: "a", index: 1 } });
  });

  test("dropping onto its own place or its own block changes nothing", () => {
    expect(resolveScheduleDrop(queueItemDragId("t1"), queueItemDragId("t1"), blocks, tasks)).toEqual({ kind: "none" });
    expect(resolveScheduleDrop("t2", blockDropId("a"), blocks, tasks)).toEqual({ kind: "none" });
  });

  test("a scheduled task dropped on the Backlog column is unscheduled", () => {
    expect(resolveScheduleDrop(queueItemDragId("t1"), "backlog", blocks, tasks)).toEqual({ kind: "assign", input: { taskId: "t1", blockId: null } });
    expect(resolveScheduleDrop("t1", "backlog", blocks, tasks)).toEqual({ kind: "assign", input: { taskId: "t1", blockId: null } });
  });

  test("a queue item dropped on any other column or on nothing does nothing", () => {
    expect(resolveScheduleDrop(queueItemDragId("t1"), "ready", blocks, tasks)).toEqual({ kind: "none" });
    expect(resolveScheduleDrop(queueItemDragId("t1"), null, blocks, tasks)).toEqual({ kind: "none" });
  });

  test("a task that cannot be scheduled is refused with a reason", () => {
    expect(resolveScheduleDrop("t4", blockDropId("a"), blocks, tasks)).toEqual({ kind: "refuse", reason: "Only low-priority backlog tasks can be scheduled." });
    expect(resolveScheduleDrop("t5", blockDropId("a"), blocks, tasks)?.kind).toBe("refuse");
  });

  test("board drops that touch no block are not the schedule's business", () => {
    expect(resolveScheduleDrop("t3", "ready", blocks, tasks)).toBeNull();
    expect(resolveScheduleDrop("t3", "backlog", blocks, tasks)).toBeNull();
    expect(resolveScheduleDrop("t3", null, blocks, tasks)).toBeNull();
  });

  test("an unknown block or task id does nothing", () => {
    expect(resolveScheduleDrop("t3", blockDropId("gone"), blocks, tasks)).toEqual({ kind: "none" });
    expect(resolveScheduleDrop("nope", blockDropId("a"), blocks, tasks)).toEqual({ kind: "none" });
  });
});

describe("applyAssign", () => {
  test("moves a task between blocks, keeping its entry", () => {
    const blocks = [block("a", ["t1", "t2"]), block("b", ["t3"])];
    blocks[0]!.queue[0]!.blockedBy = ["x"];
    const next = applyAssign(blocks, { taskId: "t1", blockId: "b", index: 0 });
    expect(next[0]!.queue.map((e) => e.taskId)).toEqual(["t2"]);
    expect(next[1]!.queue.map((e) => e.taskId)).toEqual(["t1", "t3"]);
    expect(next[1]!.queue[0]!.blockedBy).toEqual(["x"]);
    // The input is not mutated.
    expect(blocks[0]!.queue.map((e) => e.taskId)).toEqual(["t1", "t2"]);
  });

  test("reorders within a block and clamps the index", () => {
    const next = applyAssign([block("a", ["t1", "t2", "t3"])], { taskId: "t1", blockId: "a", index: 99 });
    expect(next[0]!.queue.map((e) => e.taskId)).toEqual(["t2", "t3", "t1"]);
  });

  test("adds a new task with no next run yet, and appends when index is omitted", () => {
    const next = applyAssign([block("a", ["t1"])], { taskId: "t9", blockId: "a" });
    expect(next[0]!.queue).toEqual([
      { taskId: "t1", nextRunAt: null, blockedBy: [] },
      { taskId: "t9", nextRunAt: null, blockedBy: [] },
    ]);
  });

  test("blockId null takes the task out", () => {
    const next = applyAssign([block("a", ["t1", "t2"])], { taskId: "t1", blockId: null });
    expect(next[0]!.queue.map((e) => e.taskId)).toEqual(["t2"]);
  });

  test("unaffected blocks keep their identity", () => {
    const blocks = [block("a", ["t1"]), block("b", []), block("c", ["t5"])];
    const next = applyAssign(blocks, { taskId: "t1", blockId: "b" });
    expect(next[2]).toBe(blocks[2]!);
  });
});

describe("formatDays", () => {
  test("names the common sets and lists the rest in week order", () => {
    expect(formatDays([0, 1, 2, 3, 4, 5, 6])).toBe("Every day");
    expect(formatDays([1, 2, 3, 4, 5])).toBe("Weekdays");
    expect(formatDays([0, 6])).toBe("Weekends");
    expect(formatDays([5, 1, 3])).toBe("Mon, Wed, Fri");
    expect(formatDays([0, 1])).toBe("Mon, Sun");
    expect(formatDays([])).toBe("No days");
  });
});

describe("formatWindow", () => {
  test("a same-day window and one that crosses midnight", () => {
    expect(formatWindow("09:00", "17:00")).toBe("09:00–17:00");
    expect(formatWindow("22:00", "06:00")).toBe("22:00–06:00 (next day)");
  });
});

describe("formatNextRun", () => {
  // Local-time dates, so the test holds in any time zone.
  const now = new Date(2026, 11, 4, 10, 0).getTime(); // Fri 4 Dec 2026, 10:00
  test("null says it is not planned yet", () => {
    expect(formatNextRun(null, now)).toBe("Not planned yet");
  });
  test("a time already passed reads as now", () => {
    expect(formatNextRun(now - 1000, now)).toBe("Now");
  });
  test("today, tomorrow, this week, later", () => {
    expect(formatNextRun(new Date(2026, 11, 4, 22, 0).getTime(), now)).toBe("Today 22:00");
    expect(formatNextRun(new Date(2026, 11, 5, 6, 5).getTime(), now)).toBe("Tomorrow 06:05");
    expect(formatNextRun(new Date(2026, 11, 8, 22, 0).getTime(), now)).toBe("Tue 22:00");
    expect(formatNextRun(new Date(2026, 11, 20, 9, 0).getTime(), now)).toBe("20 Dec 09:00");
  });
});

describe("drag announcements", () => {
  const blocks = [block("a", ["t1"], { name: "Nightly" })];
  const title = (id: string) => (id === "t1" ? "Bump deps" : "");
  test("scheduleTaskIdOf strips a queue item's prefix and leaves a card id alone", () => {
    expect(scheduleTaskIdOf(queueItemDragId("t1"))).toBe("t1");
    expect(scheduleTaskIdOf("t1")).toBe("t1");
  });
  test("a block reads as its name, a queue item as its block's queue", () => {
    expect(scheduleDndLabel(blockDropId("a"), blocks, title)).toBe("schedule block Nightly");
    expect(scheduleDndLabel(queueItemDragId("t1"), blocks, title)).toBe("Bump deps in schedule block Nightly");
    expect(scheduleDndLabel("ready", blocks, title)).toBe("");
    expect(scheduleDndLabel(blockDropId("gone"), blocks, title)).toBe("");
  });
});
