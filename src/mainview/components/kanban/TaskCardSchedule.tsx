import { CalendarClock, Link2 } from "lucide-react";
import { formatNextRun, type TaskScheduleInfo } from "@/lib/schedule";
import { CardChip } from "./CardChip";

/**
 * The card's schedule row: which block the task is queued in and when it will
 * next run (info), plus a warning chip while a dependency holds it back. The
 * block name sits in an inner `truncate` span, so a long one shortens instead
 * of pushing anything out of the card (docs/architecture/task-card.md); the
 * run time is short and bounded, so it stays whole.
 */
export function TaskCardSchedule({ schedule, now }: { schedule: TaskScheduleInfo; now?: number }) {
  const next = formatNextRun(schedule.nextRunAt, now);
  const blockers = schedule.blockedBy.length;
  return (
    <div data-part="schedule" className="flex min-w-0 flex-wrap items-center gap-1">
      <CardChip tone="info" data-testid="task-card-schedule" title={`Scheduled in ${schedule.blockName}. Next run: ${next}.`}>
        <CalendarClock className="size-3 shrink-0" aria-hidden />
        <span className="min-w-0 truncate">{schedule.blockName}</span>
        {/* Short, bounded text ("Tomorrow 06:00"), so it may hold its width:
            the block name is what gives way. */}
        <span className="shrink-0">· {next}</span>
      </CardChip>
      {blockers > 0 && (
        <CardChip tone="warning" data-testid="task-card-blocked">
          <Link2 className="size-3 shrink-0" aria-hidden />
          <span className="min-w-0 truncate">Blocked by {blockers} {blockers === 1 ? "task" : "tasks"}</span>
        </CardChip>
      )}
    </div>
  );
}
