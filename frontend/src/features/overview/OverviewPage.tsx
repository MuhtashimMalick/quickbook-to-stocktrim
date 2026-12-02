import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { FreshnessNote } from "../../components/FreshnessNote";
import { LiveRegion, useRunAnnouncement } from "../../components/LiveRegion";
import { Loading } from "../../components/Loading";
import { Page } from "../../components/Page";
import { Panel } from "../../components/Panel";
import { TextLink } from "../../components/TextLink";
import { useConsecutiveFailures } from "../../lib/live";
import { useRecentCycles } from "../runs/api";
import { CycleTable } from "../runs/CycleTable";
import { isLive, useOverview } from "./api";
import { ConnectionCard, DataDetails } from "./panels";
import { runningPhaseTitle } from "./status";
import { StatusCard } from "./StatusCard";

export default function OverviewPage() {
  const q = useOverview();
  const o = q.data;
  const cycles = useRecentCycles(5, isLive(o));
  const failures = useConsecutiveFailures(q);
  const running = o?.running_cycle ?? o?.running_push;
  const announcement = useRunAnnouncement(running ? runningPhaseTitle(running) || "Starting" : null, "Sync finished");

  return (
    <Page title="Overview">
      {q.isPending && <Loading label="Loading the overview" />}
      {q.isError && !o && <ErrorState message="Couldn't load this page." onRetry={() => void q.refetch()} />}
      {o && (
        <>
          <FreshnessNote updatedAt={q.dataUpdatedAt} failures={failures} onRetry={() => void q.refetch()} />
          <StatusCard overview={o} />
          <div className="grid items-start gap-6 lg:grid-cols-3">
            <ConnectionCard overview={o} />
            <Panel title="Recent syncs" actions={<TextLink to="/runs">View all</TextLink>} className="lg:col-span-2">
              {cycles.isPending && <Loading label="Loading recent syncs" />}
              {cycles.isError && !cycles.data && <ErrorState message="Couldn't load recent syncs." onRetry={() => void cycles.refetch()} />}
              {cycles.data &&
                (cycles.data.length === 0 ? (
                  <EmptyState title="Nothing here yet" hint="Each sync is listed here once it starts." />
                ) : (
                  <CycleTable cycles={cycles.data} compact caption="Recent syncs" />
                ))}
            </Panel>
          </div>
          <DataDetails overview={o} />
        </>
      )}
      <LiveRegion message={announcement} />
    </Page>
  );
}
