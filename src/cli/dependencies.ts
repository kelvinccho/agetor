// CLI side of task dependencies (docs/architecture/task-dependencies.md):
// resolving the ids `add --depends-on` / `edit --depends-on|--remove-dep`
// take, and the text `ls` and `show` print. All text goes through the
// terminal escapers: titles and ids are stored data.

import type { AgetorClient } from "./api-client.ts";
import type { Task } from "../shared/types.ts";
import { dependencyBlockers, dependencyEntryLabel, isDependencyWaitVisible, shortId } from "../shared/task-dependencies.ts";
import { escapeControlChars, escapeFreeText } from "../shared/terminal-text.ts";
import { resolveTask } from "./resolve.ts";

/** Resolve `--depends-on` refs (full ids or unique prefixes) to full task ids. */
export async function resolveDependencyRefs(client: AgetorClient, refs: readonly string[]): Promise<string[]> {
  if (refs.length === 0) return [];
  const ids: string[] = [];
  for (const ref of refs) {
    const id = (await resolveTask(client, ref)).id;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Match `--remove-dep` refs against the task's own dependency ids (a deleted dependency included). */
export function matchCurrentDependencies(current: readonly string[], refs: readonly string[]): string[] {
  return refs.map((ref) => {
    if (current.includes(ref)) return ref;
    const matches = current.filter((id) => id.startsWith(ref));
    if (matches.length === 1) return matches[0]!;
    if (matches.length === 0) throw new Error(`"${escapeControlChars(ref)}" is not a dependency of this task`);
    throw new Error(`"${escapeControlChars(ref)}" is ambiguous — ${matches.length} dependencies share that prefix`);
  });
}

/** The `ls` needs-column hint for a backlog task waiting on its dependencies, or "". */
export function dependencyNeedsText(t: Task): string {
  const state = t.dependencyState;
  if (!state || !isDependencyWaitVisible(t)) return "";
  if (state.status === "start-failed") return "✗ auto-start failed";
  const blockers = dependencyBlockers(state);
  if (state.status === "blocked") {
    const bad = blockers.filter((d) => d.state !== "pending");
    return `✗ blocked: ${bad.map((d) => `${escapeControlChars(shortId(d.id))} ${dependencyEntryLabel(d.state)}`).join(", ")}`;
  }
  return `⧗ waits on ${blockers.map((d) => escapeControlChars(shortId(d.id))).join(", ")}`;
}

/** One line per dependency for `show`, then the auto-start record, if any. */
export function dependencyShowLines(t: Task): string[] {
  const ids = t.dependsOn ?? [];
  if (ids.length === 0) return [];
  const state = t.dependencyState;
  if (!state) return ids.map((id) => escapeControlChars(shortId(id)));
  const lines = state.deps.map((d) => {
    const title = d.title != null ? ` ${escapeFreeText(d.title)}` : "";
    return `${escapeControlChars(shortId(d.id))}${title} — ${dependencyEntryLabel(d.state)}`;
  });
  if (state.status === "started" && state.startedAt != null) {
    lines.push(`auto-started ${new Date(state.startedAt).toLocaleString()}`);
  } else if (state.status === "start-failed") {
    lines.push(`auto-start failed: ${escapeFreeText(state.error ?? "unknown error")}`);
  }
  return lines;
}
