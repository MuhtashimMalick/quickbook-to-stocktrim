import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import type { EntryOut, ReasonOut } from "../../api/types";
import { Button } from "../../components/Button";
import { CopyButton } from "../../components/CopyButton";
import { Drawer } from "../../components/Drawer";
import { ErrorState } from "../../components/ErrorState";
import { Loading } from "../../components/Loading";
import { Mono } from "../../components/Mono";
import { StatusStamp } from "../../components/StatusStamp";
import { TechnicalDetails } from "../../components/TechnicalDetails";
import { TextLink } from "../../components/TextLink";
import { Time } from "../../components/Time";
import { ICON_SIZE } from "../../lib/icons";
import { humanize, typeLabel } from "../../lib/labels";
import { reasonOf } from "./EntriesTable";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="flex min-h-control items-center text-ink-muted">{label}</dt>
      <dd className="flex min-h-control min-w-0 flex-wrap items-center gap-2">{children}</dd>
    </>
  );
}

function Detail({ entry, catalog }: { entry: EntryOut; catalog: Record<string, ReasonOut> | undefined }) {
  const reason = reasonOf(entry, catalog);
  return (
    <div className="space-y-5">
      <StatusStamp status={entry.outcome} />
      <section aria-label="What happened" className="space-y-1">
        <h3 className="font-semibold">What happened</h3>
        <p>{reason.explanation}</p>
      </section>
      <section aria-label="What to do" className="space-y-1 rounded-md bg-accent-soft px-4 py-3">
        <h3 className="font-semibold">What to do</h3>
        <p>{reason.next_step}</p>
      </section>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-6 border-t border-line pt-3">
        <Row label="Item">
          <Mono className="break-all">
            <bdi>{entry.key}</bdi>
          </Mono>
          <CopyButton value={entry.key} label="Copy item" />
        </Row>
        {entry.ref && (
          <Row label="QuickBooks ID">
            <Mono className="break-all">{entry.ref}</Mono>
            <CopyButton value={entry.ref} label="Copy QuickBooks ID" />
          </Row>
        )}
        {entry.ref && <Row label="QuickBooks name">{entry.qb_label ? <bdi className="break-words">{entry.qb_label}</bdi> : <span className="text-ink-muted">Not found in the latest QuickBooks data</span>}</Row>}
        <Row label="Type">{typeLabel(entry.entity)}</Row>
        {entry.fields.length > 0 && <Row label="Fields StockTrim rejected">{entry.fields.map(humanize).join(", ")}</Row>}
        {entry.attempts !== null && <Row label="Tries">{entry.attempts}</Row>}
        <Row label="First seen">
          <Time at={entry.created_at} />
        </Row>
        <Row label="Last tried">
          <Time at={entry.updated_at} />
        </Row>
        <Row label="Update">
          <TextLink to={`/runs/push/${entry.run_id}`}>View update</TextLink>
        </Row>
      </dl>
      {(entry.code || entry.http_status !== null) && (
        <TechnicalDetails>
          {entry.code && (
            <p className="text-sm">
              Reason code: <Mono>{entry.code}</Mono>
            </p>
          )}
          {entry.http_status !== null && (
            <p className="text-sm">
              HTTP status: <Mono>{entry.http_status}</Mono>
            </p>
          )}
        </TechnicalDetails>
      )}
    </div>
  );
}

interface Props {
  open: boolean;
  entry: EntryOut | undefined;
  loading: boolean;
  /** The list or the lookup of this record failed (not the same as not found). */
  failed: boolean;
  catalog: Record<string, ReasonOut> | undefined;
  /** Position inside the loaded page, for previous / next. */
  position: { index: number; count: number } | null;
  onStep: (delta: -1 | 1) => void;
  onClose: () => void;
  returnFocus: () => HTMLElement | null;
}

/** Right-side detail of one record, with previous / next through the loaded page. */
export function EntryDrawer({ open, entry, loading, failed, catalog, position, onStep, onClose, returnFocus }: Props) {
  const title = entry ? reasonOf(entry, catalog).title : loading ? "Loading" : failed ? "Couldn't load this record" : "Record not found";
  const description = entry ? `${typeLabel(entry.entity)}: ${entry.key}` : "A record from this update";
  return (
    <Drawer open={open} onClose={onClose} title={title} description={description} returnFocus={returnFocus}>
      {entry ? (
        // keyed: "Technical details" closes again on the next record
        <div key={`${entry.source}|${entry.key}|${entry.code}`}>
          <Detail entry={entry} catalog={catalog} />
        </div>
      ) : loading ? (
        <Loading />
      ) : failed ? (
        <ErrorState message="Close this panel and try again." />
      ) : (
        <p>This record isn't in this update any more, or the link is wrong.</p>
      )}
      {entry && position && (
        <nav aria-label="Records on this page" className="mt-6 flex items-center justify-between gap-3 border-t border-line pt-4">
          <Button variant="secondary" disabled={position.index === 0} onClick={() => onStep(-1)}>
            <ChevronLeft size={ICON_SIZE} aria-hidden="true" />
            Previous
          </Button>
          <span className="text-sm tabular-nums text-ink-muted">
            {position.index + 1} of {position.count}
          </span>
          <Button variant="secondary" disabled={position.index === position.count - 1} onClick={() => onStep(1)}>
            Next
            <ChevronRight size={ICON_SIZE} aria-hidden="true" />
          </Button>
        </nav>
      )}
    </Drawer>
  );
}
