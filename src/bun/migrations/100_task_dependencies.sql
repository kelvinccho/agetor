-- Task dependencies (docs/architecture/task-dependencies.md, persistence.md
-- "Migration 100"). All three columns are server-managed: skipped by the
-- generic `tasks.update` SET clause, written by their own targeted UPDATEs,
-- and never bump `updated_at`. 093's `tasks` triggers already fire on any
-- column, so the board sees every write.
--   depends_on             JSON string[] of the task ids this task waits on;
--                          NULL = none. Written at insert and by
--                          `tasks.setDependsOn` (after the cycle check).
--   dependency_state       JSON `TaskDependencyState`, written only by the
--                          core's dependency scheduler.
--   dependency_started_at  the auto-start claim: set by one compare-and-set
--                          UPDATE (`tasks.claimDependencyAutoStart`), so a task
--                          auto-starts at most once; cleared when its
--                          dependencies are edited.
-- Additive, no backfill: every existing task has no dependencies.
ALTER TABLE tasks ADD COLUMN depends_on TEXT;
ALTER TABLE tasks ADD COLUMN dependency_state TEXT;
ALTER TABLE tasks ADD COLUMN dependency_started_at INTEGER;
CREATE INDEX idx_tasks_depends_on ON tasks(id) WHERE depends_on IS NOT NULL;
