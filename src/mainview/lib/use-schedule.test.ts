import { describe, expect, test } from "bun:test";
import { ApiError } from "./api.ts";
import { isScheduleUnavailable, sameBlocks } from "./use-schedule.ts";
import type { ScheduleBlock } from "../../shared/schedule.ts";

const b: ScheduleBlock = { id: "a", name: "A", days: [1], start: "22:00", end: "06:00", concurrency: 1, nextRunAt: 1, queue: [] };

describe("isScheduleUnavailable", () => {
  test("404 and 501 mean the core has no scheduler", () => {
    expect(isScheduleUnavailable(new ApiError("x", 404, null))).toBe(true);
    expect(isScheduleUnavailable(new ApiError("x", 501, null))).toBe(true);
  });
  test("any other failure is transient", () => {
    expect(isScheduleUnavailable(new ApiError("x", 503, null))).toBe(false);
    expect(isScheduleUnavailable(new Error("Load failed"))).toBe(false);
  });
});

describe("sameBlocks", () => {
  test("equal content is the same, a changed next run is not", () => {
    expect(sameBlocks([b], [{ ...b }])).toBe(true);
    expect(sameBlocks([b], [{ ...b, nextRunAt: 2 }])).toBe(false);
  });
});
