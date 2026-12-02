import { Play } from "lucide-react";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ApiError } from "../../api/client";
import type { Overview } from "../../api/types";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { ErrorState } from "../../components/ErrorState";
import { ICON_SIZE } from "../../lib/icons";
import { useRunNow } from "../operations/api";
import { useSettings } from "../settings/useSettings";
import { agoText } from "./status";
import { writesSentence } from "./writesSentence";

const contactSentence = (age: number | null) => (age === null ? "QuickBooks hasn't connected yet." : `QuickBooks last connected ${agoText(age)}.`);

interface Props {
  overview: Overview;
  /** Syncing is switched off, up front or because the request was refused (403). */
  switchedOff: boolean;
  onRefused: () => void;
}

/** "Sync now" with its confirmation, which says plainly whether StockTrim will change, and which account. */
export function SyncNowButton({ overview: o, switchedOff, onRefused }: Props) {
  const settings = useSettings();
  const run = useRunNow();
  const navigate = useNavigate();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  const s = settings.data;
  const running = Boolean(o.running_cycle ?? o.running_push);

  const start = () =>
    run.mutate(undefined, {
      onSuccess: (out) => void navigate(`/runs/${out.cycle_id}`),
      onError: (error) => {
        if (!(error instanceof ApiError)) return; // network error: the dialog shows it with a retry
        // a 409 needs no refetch here: useRunNow refreshes the overview whatever the answer is
        if (error.status === 403) onRefused();
        if (error.status === 409 || error.status === 403) setOpen(false);
      },
    });

  const failed = run.isError && !(run.error instanceof ApiError && [403, 409].includes(run.error.status));

  return (
    <>
      <Button
        ref={trigger}
        onClick={() => {
          run.reset();
          setOpen(true);
        }}
        disabled={running || switchedOff || !s}
      >
        <Play size={ICON_SIZE} aria-hidden="true" />
        Sync now
      </Button>
      <Dialog open={open} onOpenChange={(next) => !run.isPending && setOpen(next)} returnFocus={() => trigger.current} title="Start a sync now?">
        {s && (
          <div className="space-y-3">
            <p>The sync starts the next time QuickBooks Web Connector connects, which can take a while. {contactSentence(o.last_qbwc_contact_age_seconds)}</p>
            <p className="rounded-md bg-subtle px-4 py-3 font-semibold">{writesSentence(s.stocktrim_writes_enabled, s.environment, s.scheduler_allow_production, s.stocktrim_host)}</p>
            <p className="text-ink-muted">If a safety check fails, nothing is sent.</p>
          </div>
        )}
        {failed && <ErrorState title="Couldn't start the sync" message={run.error instanceof ApiError ? "Try again in a moment." : "Check your internet connection and try again."} />}
        <div role="status" aria-live="polite" className="sr-only">
          {run.isPending ? "Starting…" : ""}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={() => setOpen(false)} disabled={run.isPending}>
            Cancel
          </Button>
          <Button onClick={start} disabled={run.isPending}>
            {run.isPending ? "Starting…" : failed ? "Try again" : "Start sync"}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
