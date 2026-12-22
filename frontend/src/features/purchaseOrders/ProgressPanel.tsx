import { Check, Circle, CircleX, Clock, type LucideIcon } from "lucide-react";
import { useRef, useState } from "react";
import type { Overview, PoLink, PoOrder } from "../../api/types";
import { Button } from "../../components/Button";
import { Mono } from "../../components/Mono";
import { Panel } from "../../components/Panel";
import { Relative } from "../../components/Time";
import { ICON_SIZE } from "../../lib/icons";
import { humanize } from "../../lib/labels";
import { useChangeMotion } from "../../lib/motion";
import { agoText, classifyContact } from "../overview/status";
import { useReasonCodes } from "../runs/api";
import { useLinkAction, type LinkAction } from "./api";
import { refusalText } from "./messages";
import { isWaiting, linkKey, supplierName } from "./orderState";

const SHOWN = 8;
/** No "Try again" for these: the order was removed on purpose, or sending is blocked until the block is cleared on the server. */
const NO_RETRY = ["po_deleted", "qb_marker_mismatch"];

type StepKind = "done" | "now" | "todo" | "failed";
const STEP: Record<StepKind, { icon: LucideIcon; classes: string; spoken: string }> = {
  done: { icon: Check, classes: "text-success", spoken: "Done" },
  now: { icon: Clock, classes: "text-info", spoken: "Now" },
  todo: { icon: Circle, classes: "text-ink-muted", spoken: "Still to come" },
  failed: { icon: CircleX, classes: "text-danger", spoken: "Problem" },
};

interface StepData {
  kind: StepKind;
  text: string;
}

function steps(link: PoLink, failedTitle: string): StepData[] {
  const created = link.qb_ref_number ? `Created in QuickBooks as P.O. ${link.qb_ref_number}` : "Created in QuickBooks";
  const toCome: StepData = { kind: "todo", text: "Created in QuickBooks" };
  switch (link.status) {
    case "pending":
      return [{ kind: "now", text: "Waiting for QuickBooks to connect" }, toCome];
    case "sent_to_qb":
      return [{ kind: "now", text: "Sent to QuickBooks, waiting for its answer" }, toCome];
    case "created":
      if (!link.st_error_code) return [{ kind: "done", text: created }];
      return [{ kind: "done", text: created }, { kind: "failed", text: link.st_next_attempt_at ? "StockTrim not updated yet, trying again" : "StockTrim not updated" }];
    case "stocktrim_sent":
      return [{ kind: "done", text: created }, { kind: "done", text: "Marked as Sent in StockTrim" }];
    case "failed":
      return [{ kind: "failed", text: link.error_code === "po_cancelled" ? "Cancelled" : `Failed: ${failedTitle}` }];
    default:
      return [{ kind: "todo", text: humanize(link.status) }];
  }
}

function contactText(overview: Overview): string {
  const age = overview.last_qbwc_contact_age_seconds;
  if (age === null) return "QuickBooks hasn't connected yet.";
  const last = `QuickBooks last connected ${agoText(age)}.`;
  return classifyContact(age) === "silent" ? `${last} Check that your QuickBooks computer is on, QuickBooks is open, and Auto-Run is ticked in Web Connector.` : last;
}

interface ItemProps {
  link: PoLink;
  order: PoOrder | undefined;
  overview: Overview | undefined;
  /** Why "Try again" can't be used right now. */
  blocked: string | null;
}

function ProgressItem({ link, order, overview, blocked }: ItemProps) {
  const catalog = useReasonCodes().data;
  const action = useLinkAction(link.id);
  const busy = useRef(false);
  const track = useRef<HTMLOListElement>(null);
  useChangeMotion(track, link.status);

  const cancelled = link.error_code === "po_cancelled";
  const reason = link.error_code ? catalog?.[link.error_code] : undefined;
  const stockTrimReason = link.st_error_code ? catalog?.[link.st_error_code] : undefined;
  const failedTitle = reason?.title ?? (link.error_code ? humanize(link.error_code) : "Something went wrong");
  const canRetry = link.status === "failed" && !NO_RETRY.includes(link.error_code ?? "");
  const canCancel = link.status === "pending";

  const run = (what: LinkAction) => {
    if (busy.current) return;
    busy.current = true;
    action.mutate(what, {
      onSettled: () => {
        busy.current = false;
      },
    });
  };

  return (
    <li aria-label={`Progress of order ${link.client_ref}`} className="space-y-2 py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="min-w-0 break-words font-semibold">
          {order && `${supplierName(order)} · `}
          <Mono className="break-all">{link.client_ref}</Mono>
        </h3>
        <span className="text-sm text-ink-muted">
          <Relative at={link.updated_at} />
        </span>
      </div>
      <ol ref={track} aria-live="polite" className="space-y-1">
        {steps(link, failedTitle).map(({ kind, text }) => {
          const { icon: Icon, classes, spoken } = STEP[kind];
          return (
            <li key={text} aria-current={kind === "now" ? "step" : undefined} className="flex items-start gap-2">
              <Icon size={ICON_SIZE} aria-hidden="true" className={`mt-1 shrink-0 ${classes}`} />
              <span className={kind === "todo" ? "text-ink-muted" : "font-medium"}>
                <span className="sr-only">{spoken}: </span>
                {text}
              </span>
            </li>
          );
        })}
      </ol>
      {link.status === "pending" && overview && <p className="text-sm text-ink-muted">{contactText(overview)}</p>}
      {link.status === "created" && !link.error_code && !link.st_error_code && <p className="text-sm text-ink-muted">It will be marked as Sent in StockTrim shortly.</p>}
      {stockTrimReason && (
        <p className="text-sm">
          {stockTrimReason.explanation} {stockTrimReason.next_step}
        </p>
      )}
      {reason && !cancelled && (
        <p className="text-sm">
          {reason.explanation} {reason.next_step}
        </p>
      )}
      {(canRetry || canCancel) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {canRetry && (
            <Button variant="secondary" onClick={() => run("retry")} disabled={action.isPending || blocked !== null} aria-label={`Try again: order ${link.client_ref}`}>
              {action.isPending ? "Trying…" : "Try again"}
            </Button>
          )}
          {canCancel && (
            <Button variant="secondary" onClick={() => run("cancel")} disabled={action.isPending} aria-label={`Cancel sending order ${link.client_ref}`}>
              {action.isPending ? "Cancelling…" : "Cancel"}
            </Button>
          )}
          {canRetry && blocked && <p className="text-sm text-ink-muted">{blocked}</p>}
        </div>
      )}
      {action.isError && (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm">
          {refusalText(action.error)}
        </p>
      )}
    </li>
  );
}

/** Orders sent from here, newest first; anything unfinished or failed is never hidden behind "Show all". */
export function ProgressPanel({ links, orders, overview, blocked }: { links: PoLink[]; orders: PoOrder[]; overview: Overview | undefined; blocked: string | null }) {
  const [all, setAll] = useState(false);
  const byRef = new Map(orders.map((o) => [linkKey(o.client_ref), o]));
  const shown = all ? links : links.filter((l, i) => i < SHOWN || isWaiting(l.status) || l.status === "failed");
  return (
    <Panel title="Sent to QuickBooks">
      <ul className="divide-y divide-line">
        {shown.map((link) => (
          <ProgressItem key={link.id} link={link} order={byRef.get(linkKey(link.client_ref))} overview={overview} blocked={blocked} />
        ))}
      </ul>
      {shown.length < links.length && (
        <Button variant="ghost" className="mt-3" onClick={() => setAll(true)}>
          Show all {links.length}
        </Button>
      )}
    </Panel>
  );
}
