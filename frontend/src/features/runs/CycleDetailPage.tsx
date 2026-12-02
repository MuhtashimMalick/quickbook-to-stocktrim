import { ListChecks } from "lucide-react";
import { useParams } from "react-router";
import { ButtonLink } from "../../components/Button";
import { Fact, Facts } from "../../components/DefList";
import { Disclosure } from "../../components/Disclosure";
import { ErrorState } from "../../components/ErrorState";
import { FreshnessNote } from "../../components/FreshnessNote";
import { LiveRegion, useRunAnnouncement } from "../../components/LiveRegion";
import { Loading } from "../../components/Loading";
import { Page } from "../../components/Page";
import { Panel } from "../../components/Panel";
import { StatusStamp } from "../../components/StatusStamp";
import { TextLink } from "../../components/TextLink";
import { Time } from "../../components/Time";
import { ICON_SIZE } from "../../lib/icons";
import { triggerLabel } from "../../lib/labels";
import { useConsecutiveFailures, useNow } from "../../lib/live";
import { stampFor } from "../../lib/status";
import { durationBetween } from "../../lib/time";
import { isUuid } from "../../lib/uuid";
import { useCycle, useEvents, useReasonTitle } from "./api";
import { EventLog } from "./EventLog";
import { EventsStatus } from "./EventsStatus";
import { cycleLedger, phaseTitle } from "./ledger";
import { OutcomePanel } from "./OutcomePanel";
import { PhaseLedger } from "./PhaseLedger";
import { RunNotFound, isNotFound } from "./RunNotFound";
import { RunProgress } from "./RunProgress";
import { WrittenLine } from "./WrittenLine";

export default function CycleDetailPage() {
  const { cycleId = "" } = useParams();
  const q = useCycle(cycleId);
  const cycle = q.data;
  const running = cycle?.status === "running";
  const cycleEvents = useEvents({ cycle_id: cycle ? cycleId : undefined }, running);
  const runEvents = useEvents({ run_id: cycle?.push_run_id ?? undefined }, running);
  const failures = useConsecutiveFailures(q);
  const reasonTitle = useReasonTitle();
  const now = useNow();

  const events = [...(cycleEvents.data?.items ?? []), ...(runEvents.data?.items ?? [])].sort((a, b) => a.id - b.id);
  const newest = events.at(-1);
  const phase = running ? phaseTitle(newest?.code) : null;
  const announcement = useRunAnnouncement(phase, "Sync finished");

  if (!isUuid(cycleId) || (q.isError && isNotFound(q.error))) return <RunNotFound what="Sync" />;
  return (
    <Page title="Sync details" back={{ to: "/runs", label: "Back to history" }}>
      {q.isPending && <Loading />}
      {q.isError && !cycle && <ErrorState message="Couldn't load this sync." onRetry={() => void q.refetch()} />}
      {cycle && (
        <>
          {running && <FreshnessNote updatedAt={q.dataUpdatedAt} failures={failures} onRetry={() => void q.refetch()} />}
          <Panel>
            <div className="space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 flex-1 basis-64 space-y-2">
                  <StatusStamp status={stampFor(cycle.status)} />
                  {!running && <WrittenLine cycle={cycle} />}
                  {cycle.status === "done" && !cycle.reason && <p className="text-ink-muted">Every step completed.</p>}
                </div>
                {cycle.push_run_id && (
                  <div className="flex flex-wrap items-center gap-3">
                    <TextLink to={`/runs/push/${cycle.push_run_id}`}>View StockTrim update</TextLink>
                    <ButtonLink to={`/entries?run=${cycle.push_run_id}`}>
                      <ListChecks size={ICON_SIZE} aria-hidden="true" />
                      View issues
                    </ButtonLink>
                  </div>
                )}
              </div>
              <Facts>
                <Fact term="Started">
                  <Time at={cycle.started_at} />
                </Fact>
                <Fact term="Finished">{cycle.finished_at ? <Time at={cycle.finished_at} /> : "In progress"}</Fact>
                <Fact term="Took">{durationBetween(cycle.started_at, cycle.finished_at, now)}</Fact>
                <Fact term="Started by">{triggerLabel(cycle.trigger)}</Fact>
              </Facts>
            </div>
          </Panel>

          <OutcomePanel cycle={cycle} />

          <div className="grid items-start gap-6 lg:grid-cols-5">
            <Panel title="Steps" className={cycle.push_run ? "lg:col-span-3" : "lg:col-span-5"}>
              <PhaseLedger label="Steps of this sync" steps={cycleLedger(events, cycle.status, cycle.reason ? reasonTitle(cycle.reason) : undefined)} />
            </Panel>
            {cycle.push_run && (
              <Panel title="Progress" className="lg:col-span-2">
                <RunProgress run={cycle.push_run} />
              </Panel>
            )}
          </div>

          <EventsStatus queries={[cycleEvents, runEvents]} />
          <Disclosure summary="Activity log">
            <EventLog events={events} />
          </Disclosure>
        </>
      )}
      <LiveRegion message={announcement} />
    </Page>
  );
}
