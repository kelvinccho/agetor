# Task dependencies

> A task can wait on other tasks and starts on its own once they finish. Index of all subsystem docs: the [Topic map in CLAUDE.md](../../CLAUDE.md#topic-map).

## The model

- `Task.dependsOn: string[]` lists the ids of the tasks this one waits on (`tasks.depends_on`, JSON, NULL when none; migration 100, [persistence.md](persistence.md#task-dependencies-migration-100)). At most `MAX_TASK_DEPENDENCIES` (20).
- `Task.dependencyState` is the waiting task's status, written **only** by the core's scheduler: `{ status, deps: [{ id, title, column, state }], startedAt?, runId?, error? }`.
- `tasks.dependency_started_at` is the auto-start claim. It is not on `Task`; `dependencyState.startedAt` carries the time.
- All three columns are server-managed: skipped by the generic `tasks.update`, not in `ALLOWED_PATCH_FIELDS`, written by their own targeted UPDATEs, never bumping `updated_at`. 093's revision triggers fire on any column, so the board sees every write.
- A hidden pipeline step or helper task can neither have dependencies nor be one.

The resolver is `src/shared/task-dependencies.ts`, shared by the core, the CLI and the webview.

## When a dependency counts as done or failed

| A dependency that is… | is |
|---|---|
| in `review` or `done`, not archived | **satisfied** |
| in the `blocked` column | **failed** |
| in `backlog` or `ready` with its newest run `failed`, `cancelled` or `orphaned` | **failed** |
| archived (even in `done`) | **archived** |
| deleted | **missing** (shown as "deleted") |
| anything else (running, never run) | **pending** |

The task's status follows: any failed, archived or missing dependency makes it `blocked`; otherwise all satisfied makes it `satisfied`; otherwise `waiting`. Everything is re-derived from the dependencies' current rows on every pass, so re-running a failed dependency until it reaches `review` un-blocks the waiter, and removing a deleted dependency (`agetor edit <id> --remove-dep <dep>`) does too.

## Auto-start

A task auto-starts when **every dependency is satisfied, the task is in `backlog` and not archived, and it never auto-started before**. A task elsewhere (moved to `ready` by hand, say) is shown as `satisfied` and never auto-started; Run by hand always works, dependencies or not.

`src/bun/task-dependencies.ts` holds `createDependencyScheduler`. Each pass reads `tasks.dependencySnapshot()` (every task with dependencies, plus a node for each of them and every task they name, with the newest run's status), then for each waiting task:

1. Satisfied and in backlog: claim with `tasks.claimDependencyAutoStart`, one compare-and-set `UPDATE … WHERE dependency_started_at IS NULL AND "column" = 'backlog' AND archived_at IS NULL AND depends_on IS NOT NULL`. Only the winner goes on. The claim writes status `starting`.
2. Call `orchestrator.startTask`, the same path as Run, so the task's own agent, profile or pipeline is used.
3. On success write `started` with the `runId`, and record `started automatically: all dependencies reached review or done — <titles>` as a status line in that run's history (`recordTaskStatusLine`; skipped when the returned run belongs to another task, as a pipeline start's step run does).
4. A refused or throwing start writes `start-failed` with the error. It is not retried: the user starts the task by hand.
5. `launches-frozen` (the core is quitting) gives the claim back (`releaseDependencyAutoStart`) and stops the scheduler, so the next owner's boot pass starts it.

Otherwise the pass writes the derived state, only when it changed (`setDependencyState` is a no-op UPDATE on an equal value), so a pass never feeds itself through the change bus. A claimed task (`started`, `start-failed`) is not looked at again until its dependencies are edited: **editing a task's dependencies clears the state and the claim**, which re-arms the one-time auto-start.

Passes never overlap (one promise chain), and `schedule()` debounces a burst of changes into one pass (`DEPENDENCY_EVAL_DEBOUNCE_MS`, 200 ms).

## Wiring and restarts

`src/bun/task-dependency-boot.ts` (`startDependencyScheduler`) is called by `index.ts` and `headless.ts` right after `markBootReady()` and `startTasksChangedPush()`. It runs one **boot pass**, then subscribes `schedule()` to `task-change-bus.ts`, which fires on every task revision (a column move, a run's status change, an archive, a delete) and every decoration change.

The boot pass re-evaluates every waiting task, so a dependency that finished while no core ran is picked up. It also recovers a claim left in `starting` by a process that died between the claim and the spawn: if the task is still in backlog the start never reached its run, so the claim is released and the task evaluated afresh; if it left backlog the start happened, so the state becomes `started`. A `started` or `start-failed` task is never started again, which is what makes restarts free of double starts.

## Editing and validation

- `POST /tasks` accepts `dependsOn: string[]`; `createTask` validates it (`validateNewTaskDependencies`) before any side effect: every id must name an existing, visible task. A new task cannot be in a cycle, since nothing waits on it yet.
- `POST /tasks/:id/dependencies` with `{ add?: string[], remove?: string[], clear?: boolean }` (`app+cli`, ids only, so no `pathParams`). `editTaskDependencies` refuses a self-dependency (`code: "self"`), an unknown id (`unknown`), a step or helper task (`hidden`), more than the cap (`too-many`) and a cycle (`cycle`, with the path in the message) with 400; a step task as the waiter is 409 `pipeline-step`; an unknown task 404. Edits run one at a time, so two concurrent edits cannot each pass the cycle check and together close a cycle.
- PATCH cannot touch `dependsOn`.

## Surfaces

- **CLI.** `agetor add --depends-on <id>` (repeatable, full id or unique prefix, resolved before the wizard; refused with `--start`). `agetor edit <id> --depends-on <id> | --remove-dep <id> | --clear-deps` (`--remove-dep` matches the task's own list, so a deleted dependency can be removed). `agetor show` prints a `depends on` block: every dependency with its state, then the auto-start record. `agetor ls`'s `needs` column says `⧗ waits on <ids>`, `✗ blocked: <id> failed|archived|deleted` or `✗ auto-start failed` for a backlog task. Helpers: `src/cli/dependencies.ts`, all text through `terminal-text.ts`.
- **Board.** A backlog card shows a warning `CardChip` (`task-card-dependencies`, `data-status` = `waiting` | `blocked` | `start-failed`) in the status row: "Blocked by <titles>", "Blocked: <title> failed +N" or "Auto-start failed"; its tooltip lists every dependency and its state (`lib/dependency-badge.ts`). The bounds spec has a worst-case waiting state and a failed state ([task-card.md](task-card.md)).
- The TUI dashboard does not show dependencies yet.

## Tests

`src/shared/task-dependencies.test.ts` (classification, multi-dependency, cycles, validation), `src/bun/db-task-dependencies.test.ts` (columns, the claim, the snapshot), `src/bun/task-dependency-scheduler.test.ts` (auto-start once, failure, archive/delete, restart recovery, debounce, no write loop), `src/bun/task-dependencies-edit.test.ts` (cycle, self, concurrent edits), `src/bun/task-dependencies-endpoint.test.ts` (the routes), `src/bun/task-dependencies-autostart.test.ts` (end to end through the orchestrator and the fake claude driver), `src/cli/dependencies.test.ts` and the `add`/`edit`/`ls` command tests, `src/mainview/lib/dependency-badge.test.ts`.
