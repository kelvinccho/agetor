import { describe, expect, test } from "bun:test";
import { isSchedulableTask, isTimeOfDay, normalizeDays, validateScheduleBlockInput, type ScheduleBlockInput } from "./schedule.ts";

const valid: ScheduleBlockInput = { name: "Nightly", days: [1, 2, 3, 4, 5], start: "22:00", end: "06:00", concurrency: 2 };

describe("isTimeOfDay", () => {
  test("accepts 24-hour HH:MM", () => {
    for (const s of ["00:00", "09:30", "23:59"]) expect(isTimeOfDay(s)).toBe(true);
  });
  test("rejects anything else", () => {
    for (const s of ["24:00", "9:30", "12:60", "12:5", "", "noon", "12:00:00"]) expect(isTimeOfDay(s)).toBe(false);
  });
});

describe("normalizeDays", () => {
  test("sorts, dedupes and drops non-weekdays", () => {
    expect(normalizeDays([5, 1, 1, 7, -1, 3.5, 0])).toEqual([0, 1, 5]);
  });
});

describe("validateScheduleBlockInput", () => {
  test("a valid block passes, trimmed and with sorted days", () => {
    const r = validateScheduleBlockInput({ ...valid, name: "  Nightly  ", days: [5, 1, 3] });
    expect(r).toEqual({ ok: true, value: { ...valid, days: [1, 3, 5] } });
  });

  test("an end before the start is allowed: the window crosses midnight", () => {
    expect(validateScheduleBlockInput({ ...valid, start: "22:00", end: "02:00" }).ok).toBe(true);
  });

  test("each bad field gets its own message", () => {
    const r = validateScheduleBlockInput({ name: " ", days: [], start: "25:00", end: "x", concurrency: 0 });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(Object.keys(r.errors).sort()).toEqual(["concurrency", "days", "end", "name", "start"]);
  });

  test("an empty window (start equals end) is refused", () => {
    const r = validateScheduleBlockInput({ ...valid, start: "10:00", end: "10:00" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.end).toContain("differ");
  });

  test("concurrency must be a whole number in range", () => {
    for (const concurrency of [1.5, 0, 99, Number.NaN]) {
      expect(validateScheduleBlockInput({ ...valid, concurrency }).ok).toBe(false);
    }
    expect(validateScheduleBlockInput({ ...valid, concurrency: 8 }).ok).toBe(true);
  });

  test("a long name is refused", () => {
    expect(validateScheduleBlockInput({ ...valid, name: "x".repeat(61) }).ok).toBe(false);
  });
});

describe("isSchedulableTask", () => {
  const base = { column: "backlog" as const, priority: "low" as const, archivedAt: null, pipelineId: null };
  test("a low-priority backlog task can be scheduled", () => {
    expect(isSchedulableTask(base)).toBe(true);
  });
  test("any other priority, column, an archived task or a pipeline task cannot", () => {
    expect(isSchedulableTask({ ...base, priority: "normal" })).toBe(false);
    expect(isSchedulableTask({ ...base, priority: undefined })).toBe(false);
    expect(isSchedulableTask({ ...base, column: "ready" })).toBe(false);
    expect(isSchedulableTask({ ...base, archivedAt: 1 })).toBe(false);
    expect(isSchedulableTask({ ...base, pipelineId: "p1" })).toBe(false);
  });
});
