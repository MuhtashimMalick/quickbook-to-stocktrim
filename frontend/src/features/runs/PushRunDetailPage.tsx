import { CirclePause, Eye, ListChecks, TriangleAlert } from "lucide-react";
import { useParams } from "react-router";
import { ButtonLink } from "../../components/Button";
import { Fact, Facts } from "../../components/DefList";
import { Disclosure } from "../../components/Disclosure";
import { ErrorState } from "../../components/ErrorState";
import { FreshnessNote } from "../../components/FreshnessNote";
import { LiveRegion, useRunAnnouncement } from "../../components/LiveRegion";
import { Loading } from "../../components/Loading";
import { Mono } from "../../components/Mono";
import { Notice } from "../../components/Notice";
import { Page } from "../../components/Page";
import { Panel } from "../../components/Panel";
import { Time } from "../../components/Time";
import { ICON_SIZE } from "../../lib/icons";
import { accountLabel, modeLabel, requesterLabel, typeList } from "../../lib/labels";
import { useConsecutiveFailures, useNow } from "../../lib/live";
import { RESUMABLE, statusWord } from "../../lib/status";
import { durationBetween } from "../../lib/time";
import { isUuid } from "../../lib/uuid";
import { useEvents, usePushRun } from "./api";
import { EventLog } from "./EventLog";
import { EventsStatus } from "./EventsStatus";
import { phaseTitle, runLedger } from "./ledger";
import { PhaseLedger } from "./PhaseLedger";
import { RunNotFound, isNotFound } from "./RunNotFound";
import { RunProgress } from "./RunProgress";
import { RunResult } from "./RunResult";
import { SupportCommand } from "./SupportCommand";

/** One StockTrim update on its own (for example one started by support). Reuses the steps, progress and activity of the sync page. */
export default function PushRunDetailPage() {
  const { runId = "" } = useParams();
  const q = usePushRun(runId);
  const run = q.data;
  const running = run?.status === "running";
  const ev = useEvents({ run_id: run ? runId : undefined }, running);
  const failures = useConsecutiveFailures(q);
  const now = useNow();
  const events = ev.data?.items ?? [];
  const phase = running ? phaseTitle(events.at(-1)?.code) : null;
  const announcement = useRunAnnouncement(phase, "Update finished");

  if (!isUuid(runId) || (q.isError && isNotFound(q.error))) return <RunNotFound what="StockTrim update" />;
  const resumable = run && !run.dry_run && RESUMABLE.includes(run.status);
  const interrupted = run?.status === "interrupted";
  return (
    <Page title="StockTrim update" back={{ to: "/runs?view=push", label: "Back to history" }}>
      {q.isPending && <Loading />}
      {q.isError && !run && <ErrorState message="Couldn't load this update." onRetry={() => void q.refetch()} />}
      {run && (
        <>
          {running && <FreshnessNote updatedAt={q.dataUpdatedAt} failures={failures} onRetry={() => void q.refetch()} />}
          <Panel>
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <RunResult dryRun={run.dry_run} status={run.status} />
                <ButtonLink to={`/entries?run=${run.run_id}`}>
                  <ListChecks size={ICON_SIZE} aria-hidden="true" />
                  View issues
                </ButtonLink>
              </div>
              <Facts>
                <Fact term="Started">
                  <Time at={run.started_at} />
                </Fact>
                <Fact term="Finished">{run.finished_at ? <Time at={run.finished_at} /> : "In progress"}</Fact>
                <Fact term="Took">{durationBetween(run.started_at, run.finished_at, now)}</Fact>
                <Fact term="Started by">{run.requested_by ? requesterLabel(run.requested_by) : null}</Fact>
              </Facts>
              <div className="border-t border-line pt-3">
                <Disclosure variant="plain" summary="More details">
                  <Facts>
                    <Fact term="Type">{run.mode ? modeLabel(run.mode) : null}</Fact>
                    <Fact term="Includes">{typeList(run.steps)}</Fact>
                    <Fact term="StockTrim account">{run.target ? accountLabel(run.target) : null}</Fact>
                    <Fact term="Update ID">
                      <Mono className="break-all text-xs">{run.run_id}</Mono>
                    </Fact>
                  </Facts>
                </Disclosure>
                {running && <SupportCommand action="cancel" runId={run.run_id} />}
              </div>
            </div>
          </Panel>

          {run.dry_run && (
            <Notice tone="neutral" icon={Eye} title="Preview: nothing sent">
              <p>This update checked what would change. Nothing was sent to StockTrim.</p>
            </Notice>
          )}
          {!run.dry_run && interrupted && (
            <Notice tone="warn" icon={CirclePause} title="This update was interrupted">
              <p>Records already sent are safe. Contact support to send the rest.</p>
              <SupportCommand action="resume" runId={run.run_id} />
            </Notice>
          )}
          {resumable && !interrupted && (
            <Notice tone="warn" icon={TriangleAlert} title={`${statusWord(run.status)}. The rest can still be sent`}>
              <p>Contact support to send the remaining records.</p>
              <SupportCommand action="resume" runId={run.run_id} />
            </Notice>
          )}

          <div className="grid items-start gap-6 lg:grid-cols-5">
            <Panel title="Steps" className="lg:col-span-3">
              <PhaseLedger label="Steps of this update" steps={runLedger(events, run.status)} />
            </Panel>
            <Panel title="Progress" className="lg:col-span-2">
              <RunProgress run={run} />
            </Panel>
          </div>

          <EventsStatus queries={[ev]} />
          <Disclosure summary="Activity log">
            <EventLog events={events} />
          </Disclosure>
        </>
      )}
      <LiveRegion message={announcement} />
    </Page>
  );
}
