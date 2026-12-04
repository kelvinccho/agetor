import { memo, useEffect, useState } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowUp, CalendarClock, GripVertical, Pencil, Plus, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { CardChip } from "@/components/kanban/CardChip";
import { cn } from "@/lib/utils";
import { blockDropId, formatDays, formatNextRun, formatWindow, queueItemDragId } from "@/lib/schedule";
import type { ScheduleAssignInput, ScheduleBlock, ScheduleQueueEntry } from "../../../shared/schedule.ts";

/** What the panel needs to know about a task: its title. */
export interface ScheduleTaskRef {
  id: string;
  title: string;
}

export interface SchedulePanelProps {
  blocks: ScheduleBlock[];
  /** Titles for queued tasks and their blockers. */
  tasksById: ReadonlyMap<string, ScheduleTaskRef>;
  /** Unscheduled tasks that may be added (low-priority backlog), for the
   *  keyboard path: each block's Add task picker. */
  schedulable: ScheduleTaskRef[];
  /** The clock "Today 22:00" is read against. Omitted, the panel keeps its
   *  own, ticking each minute; tests pass a fixed one. */
  now?: number;
  onNewBlock: () => void;
  onEditBlock: (b: ScheduleBlock) => void;
  onDeleteBlock: (b: ScheduleBlock) => void;
  onAssign: (input: ScheduleAssignInput) => void;
}

/**
 * The home page's schedule panel. It sits at the end of the board, inside the
 * board's `DndContext`: a block is a drop target for backlog cards, and each
 * queued task can be dragged to another place, another block, or back onto
 * Backlog. App's `onDragEnd` turns a drop into a `POST /schedule/assign`
 * (`resolveScheduleDrop`, lib/schedule.ts).
 *
 * Dragging is pointer-only here: the keyboard drag of a board card steps
 * between columns. Everything a drag does has a button too (Add task, Move
 * up / down, Unschedule), so the panel is fully usable from the keyboard.
 */
/** Wall-clock time, updated once a minute: enough for "Today 22:00". */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function SchedulePanelImpl({ blocks, tasksById, schedulable, now: fixedNow, onNewBlock, onEditBlock, onDeleteBlock, onAssign }: SchedulePanelProps) {
  const clock = useMinuteClock();
  const now = fixedNow ?? clock;
  return (
    <section
      aria-labelledby="schedule-panel-heading"
      data-testid="schedule-panel"
      className="flex w-72 shrink-0 flex-col gap-3 rounded-lg border border-border/40 bg-muted/30 p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id="schedule-panel-heading" className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          <CalendarClock className="size-3.5" aria-hidden />
          Schedule
        </h2>
        <Button size="sm" variant="ghost" className="h-7 px-2" onClick={onNewBlock} data-testid="schedule-new-block">
          <Plus className="size-3.5" aria-hidden />
          New block
        </Button>
      </div>
      {blocks.length === 0 ? (
        <p className="px-1 text-xs text-muted-foreground">
          No schedule blocks yet. Create one, then drag low-priority backlog tasks into it to run them automatically.
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {blocks.map((b) => (
            <ScheduleBlockCard
              key={b.id}
              block={b}
              tasksById={tasksById}
              schedulable={schedulable}
              now={now}
              onEdit={onEditBlock}
              onDelete={onDeleteBlock}
              onAssign={onAssign}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export const SchedulePanel = memo(SchedulePanelImpl);

interface BlockProps {
  block: ScheduleBlock;
  tasksById: ReadonlyMap<string, ScheduleTaskRef>;
  schedulable: ScheduleTaskRef[];
  now: number;
  onEdit: (b: ScheduleBlock) => void;
  onDelete: (b: ScheduleBlock) => void;
  onAssign: (input: ScheduleAssignInput) => void;
}

function ScheduleBlockCard({ block, tasksById, schedulable, now, onEdit, onDelete, onAssign }: BlockProps) {
  const { setNodeRef, isOver } = useDroppable({ id: blockDropId(block.id) });
  const addId = `schedule-add-${block.id}`;
  return (
    <div
      ref={setNodeRef}
      role="group"
      aria-label={`Schedule block ${block.name}`}
      data-testid="schedule-block"
      data-block-id={block.id}
      className={cn(
        "flex flex-col gap-2 rounded-md border border-border bg-card p-2.5 text-card-foreground transition-colors",
        isOver && "border-primary/60 bg-muted/60",
      )}
    >
      <div className="flex min-w-0 items-start justify-between gap-1">
        <h3 className="min-w-0 text-sm font-semibold leading-snug [overflow-wrap:anywhere]">{block.name}</h3>
        <div className="flex shrink-0 items-center">
          <Badge variant="outline" className="mr-1" title={`${block.queue.length} queued`}>{block.queue.length}</Badge>
          <Button size="icon" variant="ghost" className="size-7" aria-label={`Edit ${block.name}`} onClick={() => onEdit(block)}>
            <Pencil className="size-3.5" aria-hidden />
          </Button>
          <Button size="icon" variant="ghost" className="size-7" aria-label={`Delete ${block.name}`} onClick={() => onDelete(block)}>
            <Trash2 className="size-3.5" aria-hidden />
          </Button>
        </div>
      </div>
      <dl className="grid gap-0.5 text-2xs text-muted-foreground">
        <div><dt className="sr-only">When</dt><dd>{formatDays(block.days)} · {formatWindow(block.start, block.end)}</dd></div>
        <div><dt className="sr-only">Concurrency</dt><dd>Up to {block.concurrency} at a time</dd></div>
        <div><dt className="sr-only">Next run</dt><dd data-testid="schedule-block-next-run">Next run {formatNextRun(block.nextRunAt, now)}</dd></div>
      </dl>
      {block.queue.length === 0 ? (
        <p className="rounded border border-dashed border-border px-2 py-3 text-center text-2xs text-muted-foreground">
          Drop low-priority backlog tasks here.
        </p>
      ) : (
        <ol aria-label={`Queue for ${block.name}`} className="flex flex-col gap-1">
          {block.queue.map((entry, i) => (
            <QueueItem
              key={entry.taskId}
              entry={entry}
              index={i}
              last={i === block.queue.length - 1}
              blockId={block.id}
              tasksById={tasksById}
              now={now}
              onAssign={onAssign}
            />
          ))}
        </ol>
      )}
      {schedulable.length > 0 && (
        <Select
          id={addId}
          aria-label={`Add a task to ${block.name}`}
          value=""
          className="h-8 text-xs"
          onChange={(e) => {
            if (e.target.value) onAssign({ taskId: e.target.value, blockId: block.id });
          }}
        >
          <option value="">Add a task…</option>
          {schedulable.map((t) => (
            <option key={t.id} value={t.id}>{t.title}</option>
          ))}
        </Select>
      )}
    </div>
  );
}

interface QueueItemProps {
  entry: ScheduleQueueEntry;
  index: number;
  last: boolean;
  blockId: string;
  tasksById: ReadonlyMap<string, ScheduleTaskRef>;
  now: number;
  onAssign: (input: ScheduleAssignInput) => void;
}

function QueueItem({ entry, index, last, blockId, tasksById, now, onAssign }: QueueItemProps) {
  const dndId = queueItemDragId(entry.taskId);
  const drag = useDraggable({ id: dndId });
  const drop = useDroppable({ id: dndId });
  const title = tasksById.get(entry.taskId)?.title ?? "Unknown task";
  const blockers = entry.blockedBy.map((id) => tasksById.get(id)?.title ?? "another task");
  return (
    <li
      ref={drop.setNodeRef}
      data-testid="schedule-queue-item"
      data-queue-task-id={entry.taskId}
      style={{ transform: CSS.Translate.toString(drag.transform) }}
      className={cn(
        "flex min-w-0 items-start gap-1 rounded border border-border/60 bg-background px-1.5 py-1",
        drop.isOver && !drag.isDragging && "border-primary/60",
        drag.isDragging && "relative z-20 opacity-80 shadow-lg",
      )}
    >
      <button
        type="button"
        ref={drag.setNodeRef}
        {...drag.listeners}
        {...drag.attributes}
        // Pointer-only: the buttons beside it are the keyboard path, so the
        // handle stays out of the tab order and the accessibility tree.
        tabIndex={-1}
        aria-hidden="true"
        data-testid="schedule-queue-handle"
        className="mt-0.5 shrink-0 cursor-grab touch-none text-muted-foreground active:cursor-grabbing"
      >
        <GripVertical className="size-3.5" />
      </button>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-xs font-medium" title={title}>
          <span className="tabular-nums text-muted-foreground">{index + 1}. </span>
          {title}
        </span>
        <span className="text-3xs text-muted-foreground">{formatNextRun(entry.nextRunAt, now)}</span>
        {blockers.length > 0 && (
          <CardChip tone="warning" data-testid="schedule-queue-blocked" title={`Waiting on ${blockers.join(", ")}`}>
            <span className="min-w-0 truncate">Waiting on {blockers.join(", ")}</span>
          </CardChip>
        )}
      </div>
      <div className="flex shrink-0 items-center">
        <Button
          size="icon"
          variant="ghost"
          className="size-6"
          aria-label={`Move ${title} up`}
          disabled={index === 0}
          onClick={() => onAssign({ taskId: entry.taskId, blockId, index: index - 1 })}
        >
          <ArrowUp className="size-3" aria-hidden />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className="size-6"
          aria-label={`Move ${title} down`}
          disabled={last}
          onClick={() => onAssign({ taskId: entry.taskId, blockId, index: index + 1 })}
        >
          <ArrowDown className="size-3" aria-hidden />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className="size-6"
          aria-label={`Unschedule ${title}`}
          onClick={() => onAssign({ taskId: entry.taskId, blockId: null })}
        >
          <X className="size-3" aria-hidden />
        </Button>
      </div>
    </li>
  );
}
