import { Link, useSearchParams } from "react-router";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { FreshnessNote } from "../../components/FreshnessNote";
import { Loading } from "../../components/Loading";
import { Page } from "../../components/Page";
import { Panel } from "../../components/Panel";
import { SEGMENT_TRACK, segmentClass } from "../../components/segment";
import { useConsecutiveFailures } from "../../lib/live";
import { useCycleList, useRunList } from "./api";
import { CycleTable } from "./CycleTable";
import { PushRunTable } from "./PushRunTable";

const TABS = [
  { view: "cycles", label: "Syncs", to: "/runs" },
  { view: "push", label: "StockTrim updates", to: "/runs?view=push" },
] as const;

function MoreButton({ q }: { q: { hasNextPage: boolean; isFetchingNextPage: boolean; isFetchNextPageError: boolean; fetchNextPage: () => Promise<unknown> } }) {
  return (
    <>
      {q.isFetchNextPageError && <ErrorState message="Couldn't load more." onRetry={() => void q.fetchNextPage()} />}
      {q.hasNextPage && (
        <div className="flex justify-center">
          <Button variant="secondary" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {q.isFetchingNextPage ? "Loading…" : "Show more"}
          </Button>
        </div>
      )}
    </>
  );
}

function CyclesSection() {
  const q = useCycleList();
  const failures = useConsecutiveFailures(q);
  const cycles = q.data?.pages.flat() ?? [];
  return (
    <Panel>
      {q.isPending && <Loading label="Loading syncs" />}
      {q.isError && !q.data && <ErrorState message="Couldn't load syncs." onRetry={() => void q.refetch()} />}
      {q.data && (
        <div className="space-y-4">
          <FreshnessNote updatedAt={q.dataUpdatedAt} failures={failures} onRetry={() => void q.refetch()} />
          {cycles.length === 0 ? <EmptyState title="No syncs yet" hint="Syncs appear here once they start." /> : <CycleTable cycles={cycles} />}
          <MoreButton q={q} />
        </div>
      )}
    </Panel>
  );
}

function PushRunsSection() {
  const q = useRunList();
  const failures = useConsecutiveFailures(q);
  const runs = q.data?.pages.flat() ?? [];
  return (
    <Panel>
      <p className="mb-4 text-ink-muted">Every update sent to StockTrim, including previews and updates started on the server.</p>
      {q.isPending && <Loading label="Loading updates" />}
      {q.isError && !q.data && <ErrorState message="Couldn't load updates." onRetry={() => void q.refetch()} />}
      {q.data && (
        <div className="space-y-4">
          <FreshnessNote updatedAt={q.dataUpdatedAt} failures={failures} onRetry={() => void q.refetch()} />
          {runs.length === 0 ? <EmptyState title="No updates yet" /> : <PushRunTable runs={runs} />}
          <MoreButton q={q} />
        </div>
      )}
    </Panel>
  );
}

export default function RunsPage() {
  const [params] = useSearchParams();
  const view = params.get("view") === "push" ? "push" : "cycles";
  const switcher = (
    <nav aria-label="History views" className={SEGMENT_TRACK}>
      {TABS.map((t) => (
        <Link key={t.view} to={t.to} aria-current={view === t.view ? "page" : undefined} className={segmentClass(view === t.view)}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
  return (
    <Page title="History" actions={switcher}>
      {view === "push" ? <PushRunsSection /> : <CyclesSection />}
    </Page>
  );
}
