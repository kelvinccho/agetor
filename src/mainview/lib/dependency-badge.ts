// The board card's dependency chip (docs/architecture/task-dependencies.md):
// shown on a backlog task that waits on other tasks. Rendering only; the state
// itself is written by the core's scheduler.

import type { ColumnId } from "../../shared/types.ts";
import {
  dependencyBlockers,
  dependencyEntryLabel,
  isDependencyWaitVisible,
  shortId,
  type TaskDependencyEntry,
  type TaskDependencyState,
} from "../../shared/task-dependencies.ts";

export interface DependencyBadge {
  kind: "waiting" | "blocked" | "start-failed";
  /** Short chip text; the chip truncates it. */
  text: string;
  /** Tooltip: every dependency and its state. */
  title: string;
}

const nameOf = (d: TaskDependencyEntry): string => d.title ?? shortId(d.id);

const lineOf = (d: TaskDependencyEntry): string =>
  `${d.title != null ? `${d.title} (${shortId(d.id)})` : shortId(d.id)} — ${dependencyEntryLabel(d.state)}`;

export function dependencyBadge(t: {
  column: ColumnId;
  archivedAt: number | null;
  dependencyState?: TaskDependencyState | null;
}): DependencyBadge | null {
  const state = t.dependencyState;
  if (!state || !isDependencyWaitVisible(t)) return null;
  const list = state.deps.map(lineOf).join("\n");
  if (state.status === "start-failed") {
    return {
      kind: "start-failed",
      text: "Auto-start failed",
      title: `Every dependency finished, but the task could not start: ${state.error ?? "unknown error"}. Run it by hand.${list ? `\n${list}` : ""}`,
    };
  }
  const blockers = dependencyBlockers(state);
  if (state.status === "blocked") {
    const bad = blockers.filter((d) => d.state !== "pending");
    const first = bad[0]!;
    const more = bad.length > 1 ? ` +${bad.length - 1}` : "";
    return {
      kind: "blocked",
      text: `Blocked: ${nameOf(first)} ${dependencyEntryLabel(first.state)}${more}`,
      title: `A dependency failed, was archived or was deleted, so this task won't start on its own.\n${list}`,
    };
  }
  return {
    kind: "waiting",
    text: `Blocked by ${blockers.map(nameOf).join(", ")}`,
    title: `Starts on its own once every dependency reaches review or done.\n${list}`,
  };
}
