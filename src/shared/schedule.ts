/**
 * Scheduling: run low-priority backlog tasks automatically inside weekly time
 * blocks. This file is the wire contract the webview is built against and the
 * one validator both sides share. It has no runtime imports, like everything
 * in `src/shared/`.
 *
 * PROPOSED CONTRACT. The scheduler backend ("Scheduling: auto-run
 * low-priority tasks in time blocks") had not landed when the home-page UI was
 * written, so the routes below are what the UI calls. A backend that differs
 * changes this file and `lib/api.ts`, not the components.
 *
 *   GET    /schedule/blocks            → ScheduleBlocksResponse
 *   POST   /schedule/blocks            ScheduleBlockInput → ScheduleBlock
 *   PATCH  /schedule/blocks/:id        Partial<ScheduleBlockInput> → ScheduleBlock
 *   DELETE /schedule/blocks/:id        → 204 (its queued tasks go back to unscheduled)
 *   POST   /schedule/assign            ScheduleAssignInput → ScheduleBlocksResponse
 *
 * `POST /schedule/assign` is the one write for a task's place: into a block
 * (`blockId`, at `index`, end of the queue when omitted), between blocks (the
 * server takes it out of the old one), within a block (a reorder) and out
 * again (`blockId: null`). It answers with every block, so the UI replaces its
 * state in one step. Only a task `isSchedulableTask` accepts may be assigned;
 * the server refuses anything else with 409.
 */

export type TaskPriority = "low" | "normal" | "high";

/** 0 = Sunday … 6 = Saturday, as `Date.getDay()`. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface ScheduleQueueEntry {
  taskId: string;
  /** When this task is expected to start (epoch ms), computed by the server
   *  from the block's window, its concurrency and the tasks ahead of it.
   *  Null when the server cannot say (for example, while it is blocked). */
  nextRunAt: number | null;
  /** Ids of unfinished tasks this one waits on. Empty when it is not blocked. */
  blockedBy: string[];
}

export interface ScheduleBlock {
  id: string;
  name: string;
  /** The days the window opens on, sorted and unique. */
  days: Weekday[];
  /** Local wall-clock "HH:MM". An `end` at or before `start` closes the next day. */
  start: string;
  end: string;
  /** How many of this block's tasks may run at once. */
  concurrency: number;
  /** The next time the window opens (or now, if it is open), epoch ms. */
  nextRunAt: number | null;
  /** Ordered: the first entry runs first. */
  queue: ScheduleQueueEntry[];
}

export type ScheduleBlockInput = Pick<ScheduleBlock, "name" | "days" | "start" | "end" | "concurrency">;

export interface ScheduleAssignInput {
  taskId: string;
  /** Null takes the task out of whatever block holds it. */
  blockId: string | null;
  /** Position in the target queue; the end when omitted. */
  index?: number;
}

export interface ScheduleBlocksResponse {
  blocks: ScheduleBlock[];
}

export const SCHEDULE_NAME_MAX = 60;
export const SCHEDULE_CONCURRENCY_MAX = 8;

const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isTimeOfDay(s: string): boolean {
  return TIME_OF_DAY.test(s);
}

export function normalizeDays(days: readonly number[]): Weekday[] {
  const set = new Set<Weekday>();
  for (const d of days) if (Number.isInteger(d) && d >= 0 && d <= 6) set.add(d as Weekday);
  return [...set].sort((a, b) => a - b);
}

export type ScheduleBlockErrors = Partial<Record<keyof ScheduleBlockInput, string>>;

export function validateScheduleBlockInput(
  input: ScheduleBlockInput,
): { ok: true; value: ScheduleBlockInput } | { ok: false; errors: ScheduleBlockErrors } {
  const errors: ScheduleBlockErrors = {};
  const name = input.name.trim();
  if (!name) errors.name = "Give the block a name.";
  else if (name.length > SCHEDULE_NAME_MAX) errors.name = `Use at most ${SCHEDULE_NAME_MAX} characters.`;
  const days = normalizeDays(input.days);
  if (days.length === 0) errors.days = "Pick at least one day.";
  if (!isTimeOfDay(input.start)) errors.start = "Use a 24-hour time, like 22:00.";
  if (!isTimeOfDay(input.end)) errors.end = "Use a 24-hour time, like 06:00.";
  else if (input.start === input.end) errors.end = "Start and end must differ.";
  const c = input.concurrency;
  if (!Number.isInteger(c) || c < 1 || c > SCHEDULE_CONCURRENCY_MAX) {
    errors.concurrency = `Use a whole number from 1 to ${SCHEDULE_CONCURRENCY_MAX}.`;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { name, days, start: input.start, end: input.end, concurrency: c } };
}

/** The fields of a task that decide whether it may go in a block. */
export interface SchedulableTaskFields {
  column: string;
  priority?: TaskPriority | null;
  archivedAt: number | null;
  pipelineId?: string | null;
}

/** Only a low-priority, unarchived backlog task that is not a pipeline task
 *  can be scheduled. A pipeline's column is managed by its run. */
export function isSchedulableTask(t: SchedulableTaskFields): boolean {
  return t.column === "backlog" && t.priority === "low" && t.archivedAt == null && t.pipelineId == null;
}
