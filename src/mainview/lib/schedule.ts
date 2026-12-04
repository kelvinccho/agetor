/**
 * The home page's schedule panel, minus React: drag-and-drop ids, how a drop
 * maps to a `POST /schedule/assign`, the optimistic update that call implies,
 * and the wording of days, windows and run times. The wire contract is
 * `src/shared/schedule.ts`.
 */
import {
  isSchedulableTask,
  type ScheduleAssignInput,
  type ScheduleBlock,
  type ScheduleQueueEntry,
  type SchedulableTaskFields,
  type Weekday,
} from "../../shared/schedule.ts";

/** Board cards drag under their bare task id, and columns drop under their
 *  column id. Everything the schedule panel registers with the board's
 *  `DndContext` carries one of these prefixes instead, so the two never meet. */
const BLOCK_PREFIX = "sched-block:";
const ITEM_PREFIX = "sched-item:";

export const blockDropId = (blockId: string): string => `${BLOCK_PREFIX}${blockId}`;
export const queueItemDragId = (taskId: string): string => `${ITEM_PREFIX}${taskId}`;
export const isScheduleDndId = (id: string): boolean => id.startsWith(BLOCK_PREFIX) || id.startsWith(ITEM_PREFIX);

/** The task a drag is about: a queue item's id carries a prefix, a board
 *  card's is the bare task id. */
export const scheduleTaskIdOf = (id: string): string => (id.startsWith(ITEM_PREFIX) ? id.slice(ITEM_PREFIX.length) : id);

/** Live-region wording for a schedule drop target ("" when `id` is none),
 *  so a screen reader hears a block's name, never its id. */
export function scheduleDndLabel(id: string, blocks: readonly { id: string; name: string; queue: readonly { taskId: string }[] }[], titleOf: (taskId: string) => string): string {
  if (id.startsWith(BLOCK_PREFIX)) {
    const b = blocks.find((x) => x.id === id.slice(BLOCK_PREFIX.length));
    return b ? `schedule block ${b.name}` : "";
  }
  if (id.startsWith(ITEM_PREFIX)) {
    const taskId = id.slice(ITEM_PREFIX.length);
    const b = blocks.find((x) => x.queue.some((e) => e.taskId === taskId));
    return b ? `${titleOf(taskId) || "a task"} in schedule block ${b.name}` : "";
  }
  return "";
}

/** Where a task sits in the schedule, for its card. */
export interface TaskScheduleInfo {
  blockId: string;
  blockName: string;
  position: number;
  nextRunAt: number | null;
  blockedBy: string[];
}

export function scheduleIndex(blocks: readonly ScheduleBlock[]): Map<string, TaskScheduleInfo> {
  const out = new Map<string, TaskScheduleInfo>();
  for (const b of blocks) {
    b.queue.forEach((e, position) => {
      out.set(e.taskId, { blockId: b.id, blockName: b.name, position, nextRunAt: e.nextRunAt, blockedBy: e.blockedBy });
    });
  }
  return out;
}

export type ScheduleTaskLike = SchedulableTaskFields & { id: string };

export type ScheduleDrop =
  | { kind: "assign"; input: ScheduleAssignInput }
  | { kind: "refuse"; reason: string }
  | { kind: "none" };

export const NOT_SCHEDULABLE_REASON = "Only low-priority backlog tasks can be scheduled.";

/**
 * What a drag that ended on `overId` means for the schedule. `null` means the
 * schedule has no part in it (a card moved between columns) and the board's
 * own handling applies. A queue item is never moved between columns: dropped
 * on Backlog it leaves its block, anywhere else it stays put.
 */
export function resolveScheduleDrop(
  activeId: string,
  overId: string | null,
  blocks: readonly ScheduleBlock[],
  tasks: readonly ScheduleTaskLike[],
): ScheduleDrop | null {
  const fromQueue = activeId.startsWith(ITEM_PREFIX);
  const taskId = fromQueue ? activeId.slice(ITEM_PREFIX.length) : activeId;
  const current = scheduleIndex(blocks).get(taskId);

  if (overId == null || !isScheduleDndId(overId)) {
    if (overId === "backlog" && current) return { kind: "assign", input: { taskId, blockId: null } };
    return fromQueue ? { kind: "none" } : null;
  }

  let target: ScheduleBlock | undefined;
  let index: number | null = null;
  if (overId.startsWith(BLOCK_PREFIX)) {
    target = blocks.find((b) => b.id === overId.slice(BLOCK_PREFIX.length));
  } else {
    const overTask = overId.slice(ITEM_PREFIX.length);
    target = blocks.find((b) => b.queue.some((e) => e.taskId === overTask));
    index = target ? target.queue.findIndex((e) => e.taskId === overTask) : null;
  }
  const task = tasks.find((t) => t.id === taskId);
  if (!target || !task) return { kind: "none" };
  if (!isSchedulableTask(task)) return { kind: "refuse", reason: NOT_SCHEDULABLE_REASON };

  if (current?.blockId === target.id) {
    if (index == null || index === current.position) return { kind: "none" };
    return { kind: "assign", input: { taskId, blockId: target.id, index } };
  }
  return { kind: "assign", input: { taskId, blockId: target.id, index: index ?? target.queue.length } };
}

/** The blocks as they will be once `input` is applied: the optimistic state
 *  shown until the server answers. Removing first, then inserting at `index`,
 *  is the same move the server makes. Blocks the move does not touch keep
 *  their identity. */
export function applyAssign(blocks: readonly ScheduleBlock[], input: ScheduleAssignInput): ScheduleBlock[] {
  let entry: ScheduleQueueEntry = { taskId: input.taskId, nextRunAt: null, blockedBy: [] };
  const removed = blocks.map((b) => {
    const at = b.queue.findIndex((e) => e.taskId === input.taskId);
    if (at === -1) return b;
    entry = b.queue[at]!;
    return { ...b, queue: b.queue.filter((_, i) => i !== at) };
  });
  if (input.blockId == null) return removed;
  return removed.map((b) => {
    if (b.id !== input.blockId) return b;
    const index = Math.max(0, Math.min(input.index ?? b.queue.length, b.queue.length));
    const queue = [...b.queue];
    queue.splice(index, 0, entry);
    return { ...b, queue };
  });
}

const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
/** Monday first, the order people read a week in. */
export const WEEK_ORDER: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 0];

export const dayShortName = (d: Weekday): string => DAY_SHORT[d];

export function formatDays(days: readonly Weekday[]): string {
  const set = new Set(days);
  if (set.size === 7) return "Every day";
  if (set.size === 0) return "No days";
  if (set.size === 5 && [1, 2, 3, 4, 5].every((d) => set.has(d as Weekday))) return "Weekdays";
  if (set.size === 2 && set.has(0) && set.has(6)) return "Weekends";
  return WEEK_ORDER.filter((d) => set.has(d)).map(dayShortName).join(", ");
}

export function formatWindow(start: string, end: string): string {
  return `${start}–${end}${end <= start ? " (next day)" : ""}`;
}

const pad = (n: number): string => String(n).padStart(2, "0");
const startOfDay = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "Today 22:00", "Tomorrow 06:00", "Tue 22:00" within a week, then "20 Dec
 *  09:00". Local time, fixed English words: the rest of the board is English. */
export function formatNextRun(at: number | null, now: number = Date.now()): string {
  if (at == null) return "Not planned yet";
  if (at <= now) return "Now";
  const d = new Date(at);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const days = Math.round((startOfDay(d) - startOfDay(new Date(now))) / 86_400_000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  if (days < 7) return `${DAY_SHORT[d.getDay()]} ${time}`;
  return `${d.getDate()} ${MONTH_SHORT[d.getMonth()]} ${time}`;
}
