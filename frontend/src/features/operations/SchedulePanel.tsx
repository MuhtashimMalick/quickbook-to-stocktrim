import { Power, ShieldAlert } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { ScheduleOut } from "../../api/types";
import { Button } from "../../components/Button";
import { ErrorState } from "../../components/ErrorState";
import { Field } from "../../components/Field";
import { Loading } from "../../components/Loading";
import { Notice } from "../../components/Notice";
import { Panel } from "../../components/Panel";
import { RadioGroup } from "../../components/RadioGroup";
import { Select } from "../../components/Select";
import { Switch } from "../../components/Switch";
import { Time } from "../../components/Time";
import { formatDateTime, formatUtc } from "../../lib/time";
import { useEnvironment } from "../settings/useEnvironment";
import { useSaveSchedule, useSchedule } from "./api";
import { FREQUENCIES, isDirty, saveErrors, timeZones, toBody, toForm, validate, type FieldErrors, type ScheduleForm } from "./scheduleForm";

function NextRuns({ schedule }: { schedule: ScheduleOut }) {
  if (!schedule.enabled) return <span className="font-medium">Paused</span>;
  if (schedule.next_runs.length === 0) return <span>None scheduled</span>;
  return (
    <>
      {schedule.next_runs.map((r, i) => (
        <span key={r.utc}>
          {i > 0 && ",\u00a0"}
          <time dateTime={r.utc} title={formatUtc(r.utc)} className="font-medium tabular-nums">
            {formatDateTime(r.utc, schedule.tz)}
          </time>
        </span>
      ))}
      <span className="text-ink-muted"> ({schedule.tz})</span>
    </>
  );
}

function CeilingNotices({ schedule }: { schedule: ScheduleOut }) {
  const production = useEnvironment() === "production";
  return (
    <>
      {!schedule.ceiling_enabled && (
        <Notice tone="neutral" icon={Power} title="Automatic syncs are turned off on the server">
          <p>You can still save a schedule. It takes effect once automatic syncs are switched on in the server settings.</p>
        </Notice>
      )}
      {production && !schedule.allow_production && (
        <Notice tone="warn" icon={ShieldAlert} title="Scheduled syncs only check for now">
          <p>Scheduled syncs check your data but won't change StockTrim until automatic sending is switched on in the server settings.</p>
        </Notice>
      )}
    </>
  );
}

function ScheduleEditor({ schedule }: { schedule: ScheduleOut }) {
  const save = useSaveSchedule();
  const [draft, setDraft] = useState<ScheduleForm | null>(null);
  const [saved, setSaved] = useState<ScheduleOut | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const stored = toForm(schedule);
  const form = draft ?? stored;
  const invalid = validate(form);
  const dirty = draft !== null && isDirty(draft, stored);

  const edit = (patch: Partial<ScheduleForm>) => {
    setDraft({ ...form, ...patch });
    setSaved(null);
    setErrors({});
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate(toBody(form), {
      onSuccess: (out) => {
        setDraft(null);
        setSaved(out);
        setErrors({});
      },
      onError: (error) => setErrors(saveErrors(error)),
    });
  };

  const shown = saved ?? schedule;
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      <CeilingNotices schedule={schedule} />
      <Switch label="Sync automatically" checked={form.enabled} onChange={(e) => edit({ enabled: e.target.checked })} hint="When off, syncs only run when you click Sync now." />
      <RadioGroup legend="How often" options={FREQUENCIES} value={form.every_days} onChange={(every_days) => edit({ every_days })} />
      <div className="grid items-start gap-4 sm:grid-cols-[1fr_2fr]">
        <Field
          label="Time"
          value={form.time}
          onChange={(e) => edit({ time: e.target.value.trim() })}
          inputMode="numeric"
          autoComplete="off"
          maxLength={5}
          className="tabular-nums"
          error={invalid.time ?? errors.time}
          hint="24-hour, for example 02:00"
        />
        <Select label="Time zone" value={form.tz} onChange={(e) => edit({ tz: e.target.value })} error={errors.tz}>
          {timeZones(schedule.tz).map((z) => (
            <option key={z} value={z}>
              {z}
            </option>
          ))}
        </Select>
      </div>
      {form.every_days !== 1 && (
        <Field
          label="Starting from (optional)"
          type="date"
          value={form.start_date}
          onChange={(e) => edit({ start_date: e.target.value })}
          className="sm:max-w-60"
          error={errors.start_date}
          hint="The first sync runs on or after this date."
        />
      )}
      {errors.form && <ErrorState title="Not saved" message={errors.form} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={!dirty || Object.keys(invalid).length > 0 || save.isPending}>
          {save.isPending ? "Saving…" : "Save"}
        </Button>
        {dirty && (
          <Button
            variant="ghost"
            onClick={() => {
              setDraft(null);
              setErrors({});
            }}
          >
            Discard
          </Button>
        )}
      </div>
      <div className="space-y-1 border-t border-line pt-4">
        <p role="status" aria-live="polite">
          {saved && <span className="font-semibold text-success">Saved. </span>}
          Next syncs{dirty ? " (current schedule)" : ""}: <NextRuns schedule={shown} />
        </p>
        {schedule.updated_at && (
          <p className="text-sm text-ink-muted">
            Last changed <Time at={schedule.updated_at} />
            {schedule.updated_by && ` by ${schedule.updated_by}`}.
          </p>
        )}
      </div>
    </form>
  );
}

export function SchedulePanel() {
  const q = useSchedule();
  return (
    <Panel title="Schedule">
      {q.isPending && <Loading label="Loading the schedule" />}
      {q.isError && !q.data && <ErrorState message="Couldn't load the schedule." onRetry={() => void q.refetch()} />}
      {q.data && <ScheduleEditor schedule={q.data} />}
    </Panel>
  );
}
