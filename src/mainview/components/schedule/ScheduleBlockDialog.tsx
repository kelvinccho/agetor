import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle, DialogClose } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { WEEK_ORDER, dayShortName } from "@/lib/schedule";
import {
  SCHEDULE_CONCURRENCY_MAX,
  SCHEDULE_NAME_MAX,
  validateScheduleBlockInput,
  type ScheduleBlock,
  type ScheduleBlockErrors,
  type ScheduleBlockInput,
  type Weekday,
} from "../../../shared/schedule.ts";

export const DEFAULT_BLOCK_INPUT: ScheduleBlockInput = { name: "", days: [1, 2, 3, 4, 5], start: "22:00", end: "06:00", concurrency: 1 };

const DAY_LONG: Record<Weekday, string> = {
  0: "Sunday", 1: "Monday", 2: "Tuesday", 3: "Wednesday", 4: "Thursday", 5: "Friday", 6: "Saturday",
};

const TITLE_ID = "schedule-block-dialog-title";

interface Props {
  open: boolean;
  /** The block to edit, or null to create one. Mount with a `key` per block
   *  so the form starts from the right values. */
  block: ScheduleBlock | null;
  onClose: () => void;
  /** Resolves on success (the dialog closes); a rejection keeps it open with
   *  the user's input (the caller has already said why). */
  onSave: (input: ScheduleBlockInput) => Promise<void>;
}

/** Create or edit a schedule block: name, days, window and concurrency. */
export function ScheduleBlockDialog({ open, block, onClose, onSave }: Props) {
  const [draft, setDraft] = useState<ScheduleBlockInput>(() =>
    block ? { name: block.name, days: block.days, start: block.start, end: block.end, concurrency: block.concurrency } : DEFAULT_BLOCK_INPUT,
  );
  const [errors, setErrors] = useState<ScheduleBlockErrors>({});
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  if (!open) return null;

  const set = <K extends keyof ScheduleBlockInput>(k: K, v: ScheduleBlockInput[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const toggleDay = (d: Weekday) =>
    set("days", draft.days.includes(d) ? draft.days.filter((x) => x !== d) : [...draft.days, d]);

  const submit = async () => {
    const r = validateScheduleBlockInput(draft);
    if (!r.ok) {
      setErrors(r.errors);
      return;
    }
    setErrors({});
    setSaving(true);
    try {
      await onSave(r.value);
      onClose();
    } catch {
      // The caller surfaced the error; keep the dialog and the draft.
    } finally {
      setSaving(false);
    }
  };

  const err = (k: keyof ScheduleBlockInput) =>
    errors[k] ? <p role="alert" className="text-2xs text-danger" data-testid={`schedule-error-${k}`}>{errors[k]}</p> : null;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      labelledBy={TITLE_ID}
      initialFocusRef={nameRef}
      closeOnBackdrop={false}
      className="flex max-h-[calc(100vh-2rem)] max-w-md flex-col p-0"
    >
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        data-testid="schedule-block-form"
      >
        <DialogHeader>
          <DialogTitle id={TITLE_ID}>{block ? "Edit schedule block" : "New schedule block"}</DialogTitle>
          <DialogClose onClick={onClose} />
        </DialogHeader>
        <DialogBody className="space-y-4">
          <Field controlId="schedule-block-name">
            <FieldLabel>Name</FieldLabel>
            <Input
              id="schedule-block-name"
              ref={nameRef}
              value={draft.name}
              maxLength={SCHEDULE_NAME_MAX}
              placeholder="e.g. Nightly"
              aria-invalid={errors.name ? true : undefined}
              onChange={(e) => set("name", e.target.value)}
            />
            {err("name")}
          </Field>
          <div className="space-y-1.5">
            <span id="schedule-block-days-label" className="text-xs font-medium text-muted-foreground">Days</span>
            <div role="group" aria-label="Days" className="flex flex-wrap gap-1">
              {WEEK_ORDER.map((d) => {
                const on = draft.days.includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-label={DAY_LONG[d]}
                    aria-pressed={on}
                    onClick={() => toggleDay(d)}
                    className={cn(
                      "h-8 min-w-11 rounded-md border px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      on ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background text-muted-foreground hover:bg-accent",
                    )}
                  >
                    {dayShortName(d)}
                  </button>
                );
              })}
            </div>
            {err("days")}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field controlId="schedule-block-start">
              <FieldLabel>Start</FieldLabel>
              <Input id="schedule-block-start" type="time" value={draft.start} onChange={(e) => set("start", e.target.value)} aria-invalid={errors.start ? true : undefined} />
              {err("start")}
            </Field>
            <Field controlId="schedule-block-end">
              <FieldLabel>End</FieldLabel>
              <Input id="schedule-block-end" type="time" value={draft.end} onChange={(e) => set("end", e.target.value)} aria-invalid={errors.end ? true : undefined} />
              {err("end")}
            </Field>
          </div>
          <Field controlId="schedule-block-concurrency">
            <FieldLabel>Tasks at a time</FieldLabel>
            <Input
              id="schedule-block-concurrency"
              type="number"
              inputMode="numeric"
              min={1}
              max={SCHEDULE_CONCURRENCY_MAX}
              step={1}
              value={String(draft.concurrency)}
              aria-describedby="schedule-block-concurrency-description"
              aria-invalid={errors.concurrency ? true : undefined}
              onChange={(e) => set("concurrency", e.target.value === "" ? Number.NaN : Number(e.target.value))}
            />
            <FieldDescription>How many of this block&apos;s tasks may run at once. An end before the start closes the next day.</FieldDescription>
            {err("concurrency")}
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving} data-testid="schedule-block-save">{block ? "Save" : "Create block"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
