import { CirclePause, TriangleAlert } from "lucide-react";
import type { CycleDetail } from "../../api/types";
import { CopyCommand } from "../../components/CopyCommand";
import { Mono } from "../../components/Mono";
import { Notice } from "../../components/Notice";
import { Panel } from "../../components/Panel";
import { SupportDetails } from "../../components/SupportDetails";
import { humanize } from "../../lib/labels";
import { RESUMABLE } from "../../lib/status";
import { resumeCommand } from "./cli";

/** Why a finished sync ended the way it did and what to do about it. Nothing to say when it simply worked. */
export function OutcomePanel({ cycle }: { cycle: CycleDetail }) {
  const run = cycle.push_run;
  const resumable = Boolean(cycle.push_run_id && run && !run.dry_run && RESUMABLE.includes(run.status));
  const interrupted = cycle.status === "interrupted";
  if (cycle.status === "running" || (!cycle.reason && !interrupted && !resumable)) return null;
  const info = cycle.reason_info;
  return (
    <Panel title="What happened">
      <div className="space-y-4">
        {cycle.reason && (
          <div className="space-y-1">
            <p className="font-semibold">{info?.title ?? humanize(cycle.reason)}</p>
            {info && (
              <>
                <p>{info.explanation}</p>
                <p>
                  <span className="font-semibold">What to do: </span>
                  {info.next_step}
                </p>
              </>
            )}
          </div>
        )}
        {interrupted && (
          <Notice tone="warn" icon={CirclePause} title="This sync was interrupted">
            <p>The next sync starts fresh.</p>
            {resumable && <p>Contact support if you want the remaining records sent now.</p>}
          </Notice>
        )}
        {!interrupted && resumable && (
          <Notice tone="warn" icon={TriangleAlert} title="The rest can still be sent">
            <p>Contact support to send the remaining records.</p>
          </Notice>
        )}
        {(cycle.reason || resumable) && (
          <SupportDetails>
            {resumable && <CopyCommand command={resumeCommand(cycle.push_run_id as string)} label="Send the remaining records" />}
            {cycle.reason && (
              <p className="text-sm">
                Reason code: <Mono>{cycle.reason}</Mono>
              </p>
            )}
          </SupportDetails>
        )}
      </div>
    </Panel>
  );
}
