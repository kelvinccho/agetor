import { useCallback, useEffect, useRef, useState } from "react";
import type { ScheduleAssignInput, ScheduleBlock, ScheduleBlockInput } from "../../shared/schedule.ts";
import { api, ApiError } from "./api.ts";
import { applyAssign } from "./schedule.ts";

/** Next-run times move with the clock and the scheduler drains queues, so the
 *  panel re-reads the blocks this often. The board's own safety poll is 15 s
 *  as well. A tick is skipped while the previous read is still in flight. */
export const SCHEDULE_POLL_MS = 15_000;

/** A core without the scheduler answers its routes with 404 (no route) or
 *  501. The panel then stays hidden, and polling stops until the next mount. */
export function isScheduleUnavailable(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 404 || e.status === 501);
}

/** Same blocks, so the state keeps its identity and the board's memoized
 *  columns and cards skip the re-render a poll would otherwise cause. */
export function sameBlocks(a: readonly ScheduleBlock[], b: readonly ScheduleBlock[]): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

export interface ScheduleState {
  /** Null until the first answer; false on a core without the scheduler. */
  available: boolean | null;
  blocks: ScheduleBlock[];
  /** The latest blocks, for callbacks that must stay referentially stable. */
  getBlocks: () => ScheduleBlock[];
  refresh: () => Promise<void>;
  assign: (input: ScheduleAssignInput) => Promise<void>;
  createBlock: (input: ScheduleBlockInput) => Promise<void>;
  updateBlock: (id: string, input: ScheduleBlockInput) => Promise<void>;
  deleteBlock: (id: string) => Promise<void>;
}

/** Schedule blocks for the home page. Every write re-reads or replaces the
 *  whole list; `assign` shows its result at once and rolls back by re-reading
 *  if the core refuses. Failures go to `onError`; create and update rethrow
 *  too, so the dialog stays open on a refusal. */
export function useSchedule(onError: (e: unknown) => void): ScheduleState {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [blocks, setBlocksState] = useState<ScheduleBlock[]>([]);
  const blocksRef = useRef(blocks);
  const inFlight = useRef(false);
  const stopped = useRef(false);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const setBlocks = useCallback((next: ScheduleBlock[]) => {
    if (sameBlocks(blocksRef.current, next)) return;
    blocksRef.current = next;
    setBlocksState(next);
  }, []);

  const refresh = useCallback(async () => {
    if (inFlight.current || stopped.current) return;
    inFlight.current = true;
    try {
      const r = await api.listScheduleBlocks();
      setBlocks(r.blocks);
      setAvailable(true);
    } catch (e) {
      // Anything but "no scheduler" is transient: keep the last blocks.
      if (isScheduleUnavailable(e)) {
        stopped.current = true;
        setAvailable(false);
      }
    } finally {
      inFlight.current = false;
    }
  }, [setBlocks]);

  useEffect(() => {
    stopped.current = false;
    void refresh();
    const timer = setInterval(() => {
      if (stopped.current) clearInterval(timer);
      else void refresh();
    }, SCHEDULE_POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const assign = useCallback(async (input: ScheduleAssignInput) => {
    setBlocks(applyAssign(blocksRef.current, input));
    try {
      setBlocks((await api.assignSchedule(input)).blocks);
    } catch (e) {
      onErrorRef.current(e);
      await refresh();
    }
  }, [refresh, setBlocks]);

  const write = useCallback(async (call: () => Promise<unknown>, rethrow: boolean) => {
    try {
      await call();
    } catch (e) {
      onErrorRef.current(e);
      if (rethrow) throw e;
    } finally {
      await refresh();
    }
  }, [refresh]);

  const createBlock = useCallback((input: ScheduleBlockInput) => write(() => api.createScheduleBlock(input), true), [write]);
  const updateBlock = useCallback((id: string, input: ScheduleBlockInput) => write(() => api.updateScheduleBlock(id, input), true), [write]);
  const deleteBlock = useCallback((id: string) => write(() => api.deleteScheduleBlock(id), false), [write]);
  const getBlocks = useCallback(() => blocksRef.current, []);

  return { available, blocks, getBlocks, refresh, assign, createBlock, updateBlock, deleteBlock };
}
