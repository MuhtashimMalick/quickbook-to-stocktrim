import { Scissors } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";
import type { PushRunOut, RunListItem } from "../../api/types";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { Loading } from "../../components/Loading";
import { Notice } from "../../components/Notice";
import { Page } from "../../components/Page";
import { Panel } from "../../components/Panel";
import { Select } from "../../components/Select";
import { TextLink } from "../../components/TextLink";
import { modeLabel, plural } from "../../lib/labels";
import { statusWord } from "../../lib/status";
import { useFormatters } from "../../lib/useFormatters";
import { isUuid } from "../../lib/uuid";
import { PoFailureNote } from "../purchaseOrders/PoFailureNote";
import { useReasonCodes } from "../runs/api";
import { isNotFound, RunNotFound } from "../runs/RunNotFound";
import { RunResult } from "../runs/RunResult";
import { defaultRun, useEntries, useEntry, useRecentRuns, useRunMeta } from "./api";
import { EntriesTable, TableSkeleton } from "./EntriesTable";
import { EntryDrawer } from "./EntryDrawer";
import { FilterBar } from "./FilterBar";
import { DEFAULT_OUTCOMES, entryId, hasNarrowing, PAGE_SIZE, useEntryParams } from "./params";
import { reasonCodesOf } from "./reasonCodes";
import { CSV_CAP, useCsvExport } from "./useCsvExport";

const TITLE = "Issues";
const PURPOSE = "Records that weren't sent to StockTrim, and why.";
const n = (v: number) => v.toLocaleString("en-GB");

type RunChoice = Pick<RunListItem, "id" | "started_at" | "dry_run" | "status" | "mode">;

function RunPicker({ runId, runs, current, onPick }: { runId: string; runs: RunListItem[]; current: PushRunOut | undefined; onPick: (id: string) => void }) {
  const f = useFormatters();
  const choices: RunChoice[] = runs.some((r) => r.id === runId)
    ? runs
    : [...(current ? [{ id: runId, started_at: current.started_at, dry_run: current.dry_run, status: current.status, mode: current.mode }] : [{ id: runId, started_at: "", dry_run: false, status: "", mode: null }]), ...runs];
  const label = (r: RunChoice) =>
    r.started_at ? [f.dateTime(r.started_at), r.mode ? modeLabel(r.mode) : null, r.dry_run ? "Preview" : null, statusWord(r.status)].filter(Boolean).join(" · ") : "Selected update";
  return (
    <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
      <Select className="w-full max-w-md" label="Update" value={runId} onChange={(e) => onPick(e.target.value)}>
        {choices.map((r) => (
          <option key={r.id} value={r.id}>
            {label(r)}
          </option>
        ))}
      </Select>
      <div className="flex min-h-control flex-wrap items-center gap-4">
        {current && <RunResult dryRun={current.dry_run} status={current.status} />}
        <TextLink to={`/runs/push/${runId}`}>View update</TextLink>
      </div>
    </div>
  );
}

function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (p: number) => void }) {
  if (pages <= 1) return null;
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-3 pt-4">
      <Button variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </Button>
      <span className="text-sm tabular-nums text-ink-muted">
        Page {n(page)} of {n(pages)}
      </span>
      <Button variant="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Next
      </Button>
    </nav>
  );
}

function RunEntries({ runId, runs }: { runId: string; runs: RunListItem[] }) {
  const { params, update, setFilters } = useEntryParams();
  const meta = useRunMeta(runId);
  const entries = useEntries(runId, params, meta.data?.status === "running");
  const catalog = useReasonCodes().data;
  const csv = useCsvExport(runId, params);
  const data = entries.data;
  const items = data?.items ?? [];
  const { entry, loading, failed } = useEntry(runId, params.entry, data?.items, entries.isError);
  const index = items.findIndex((e) => entryId(e) === params.entry);
  const lastOpened = useRef<string | null>(null);
  useEffect(() => {
    if (params.entry) lastOpened.current = params.entry;
  });
  const returnFocus = useCallback(
    () =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-entry-id]")).find((el) => el.dataset.entryId === lastOpened.current) ??
      document.querySelector<HTMLElement>("main h1"), // the record was not on this page: land on the page heading
    [],
  );

  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;
  useEffect(() => {
    // filters can shrink the result below the current page: step back to the last page that exists
    if (data && !entries.isPlaceholderData && data.total > 0 && items.length === 0 && params.page > pages) update({ page: pages });
  }, [data, entries.isPlaceholderData, items.length, params.page, pages, update]);

  if ((entries.isError && isNotFound(entries.error)) || (meta.isError && isNotFound(meta.error))) return <RunNotFound what="Update" />;

  const from = (params.page - 1) * PAGE_SIZE + 1;
  const showExcluded = () => setFilters({ outcomes: [...DEFAULT_OUTCOMES, "excluded"] });

  let body;
  if (entries.isPending) {
    body = <TableSkeleton />;
  } else if (entries.isError && !data) {
    body = <ErrorState message="Couldn't load issues." onRetry={() => void entries.refetch()} />;
  } else if (data && data.total === 0) {
    const none = Object.values(data.counts).every((c) => c === 0);
    if (!hasNarrowing(params) && none) {
      body = <EmptyState title="No issues" hint={meta.data?.dry_run ? "Every record in this preview passed." : "Every record was sent."} />;
    } else if (!hasNarrowing(params) && !params.outcomes.includes("excluded") && data.counts.excluded) {
      body = (
        <EmptyState title="No failed or skipped records" hint={`${plural(data.counts.excluded, "record was", "records were")} left out on purpose.`}>
          <Button variant="secondary" onClick={showExcluded}>
            Show left-out records
          </Button>
        </EmptyState>
      );
    } else {
      body = (
        <EmptyState title="No matches" hint="Try different filters.">
          <Button variant="secondary" onClick={() => setFilters({ outcomes: DEFAULT_OUTCOMES, entity: "", code: "", q: "" })}>
            Clear filters
          </Button>
        </EmptyState>
      );
    }
  } else {
    body = (
      <>
        <EntriesTable items={items} catalog={catalog} onOpen={(id) => update({ entry: id }, false)} />
        <Pager page={params.page} pages={pages} onPage={(page) => update({ page, entry: null })} />
      </>
    );
  }

  return (
    <Page title={TITLE} purpose={PURPOSE}>
      <PoFailureNote />
      <RunPicker runId={runId} runs={runs} current={meta.data} onPick={(run) => setFilters({ run, entity: "", code: "", q: "" })} />
      <div className="space-y-3">
        {csv.truncated && (
          <Notice tone="warn" icon={Scissors} title={`Export limited to ${n(CSV_CAP)} rows`}>
            <p>Narrow the filters to export the rest.</p>
          </Notice>
        )}
        {csv.status === "error" && <ErrorState title="Export failed" message="Nothing was downloaded. Try again." onRetry={() => void csv.run()} />}
        {/* not a Panel: the filter bar spans the card edge to edge and sticks to the top while the table scrolls */}
        <section className="rounded-lg border border-line bg-surface shadow-card">
          <FilterBar
            params={params}
            counts={data?.counts}
            total={data?.total}
            entities={data?.entities ?? []}
            reasons={catalog}
            codes={reasonCodesOf(params, meta.data, items)}
            csv={csv}
            onChange={setFilters}
          />
          <div className="p-4 sm:px-5">
            <div aria-busy={entries.isFetching}>{body}</div>
            <p role="status" aria-live="polite" className="text-sm tabular-nums text-ink-muted not-empty:pt-3">
              {data && data.total > 0 ? `Showing ${n(from)}-${n(Math.min(from + PAGE_SIZE - 1, data.total))} of ${n(data.total)}` : ""}
            </p>
          </div>
        </section>
      </div>
      <EntryDrawer
        open={params.entry !== null}
        entry={entry}
        loading={loading}
        failed={failed}
        catalog={catalog}
        position={index >= 0 ? { index, count: items.length } : null}
        onStep={(delta) => {
          const next = items[index + delta];
          if (next) update({ entry: entryId(next) });
        }}
        onClose={() => update({ entry: null })}
        returnFocus={returnFocus}
      />
    </Page>
  );
}

/** The issues of one update. It is chosen in the URL (`?run=`); without one it defaults to the latest real (not preview) update. */
export default function EntriesPage() {
  const { params, update } = useEntryParams();
  const runs = useRecentRuns();
  const fallback = defaultRun(runs.data)?.id;

  useEffect(() => {
    if (!params.run && fallback) update({ run: fallback }); // pin it, so the shared link means the same update
  }, [params.run, fallback, update]);

  const runId = params.run ?? fallback;
  if (params.run && !isUuid(params.run)) return <RunNotFound what="Update" />;
  if (!runId) {
    return (
      <Page title={TITLE} purpose={PURPOSE}>
        <PoFailureNote />
        {runs.isPending && <Loading />}
        {runs.isError && <ErrorState message="Couldn't load updates." onRetry={() => void runs.refetch()} />}
        {runs.data && (
          <Panel>
            <EmptyState title="No issues yet" hint="Issues from your syncs show up here.">
              <TextLink to="/runs">Go to history</TextLink>
            </EmptyState>
          </Panel>
        )}
      </Page>
    );
  }
  return <RunEntries runId={runId} runs={runs.data ?? []} />;
}
