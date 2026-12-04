import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ScheduleBlock } from "../../../shared/schedule.ts";
import { DEFAULT_BLOCK_INPUT, ScheduleBlockDialog } from "./ScheduleBlockDialog.tsx";

const noop = () => {};
const save = () => Promise.resolve();

describe("ScheduleBlockDialog", () => {
  test("renders nothing while closed", () => {
    expect(renderToStaticMarkup(<ScheduleBlockDialog open={false} block={null} onClose={noop} onSave={save} />)).toBe("");
  });

  test("a new block: titled, labelled fields, defaults filled in", () => {
    const m = renderToStaticMarkup(<ScheduleBlockDialog open block={null} onClose={noop} onSave={save} />);
    expect(m).toContain('role="dialog"');
    expect(m).toContain(">New schedule block<");
    for (const label of ["Name", "Start", "End", "Tasks at a time"]) expect(m).toContain(`>${label}</label>`);
    expect(m).toContain(`value="${DEFAULT_BLOCK_INPUT.start}"`);
    expect(m).toContain(`value="${DEFAULT_BLOCK_INPUT.end}"`);
    expect(m).toContain(">Create block<");
  });

  test("days are a labelled group of toggle buttons", () => {
    const m = renderToStaticMarkup(<ScheduleBlockDialog open block={null} onClose={noop} onSave={save} />);
    expect(m).toContain('role="group"');
    expect(m).toContain('aria-label="Days"');
    expect(m).toContain('aria-label="Monday" aria-pressed="true"');
    expect(m).toContain('aria-label="Sunday" aria-pressed="false"');
  });

  test("editing a block shows its values and a Save button", () => {
    const block: ScheduleBlock = { id: "b", name: "Weekend", days: [0, 6], start: "08:00", end: "20:00", concurrency: 3, nextRunAt: null, queue: [] };
    const m = renderToStaticMarkup(<ScheduleBlockDialog open block={block} onClose={noop} onSave={save} />);
    expect(m).toContain(">Edit schedule block<");
    expect(m).toContain('value="Weekend"');
    expect(m).toContain('value="08:00"');
    expect(m).toContain('value="3"');
    expect(m).toContain('aria-label="Saturday" aria-pressed="true"');
    expect(m).toContain('aria-label="Monday" aria-pressed="false"');
    expect(m).toContain(">Save<");
  });
});
