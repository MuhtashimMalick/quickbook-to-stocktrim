import { CirclePause, CloudOff, RefreshCw, TriangleAlert } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { PoPreview, SettingsOut } from "../../api/types";
import { Button } from "../../components/Button";
import { CopyCommand } from "../../components/CopyCommand";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { Loading } from "../../components/Loading";
import { Notice } from "../../components/Notice";
import { Page } from "../../components/Page";
import { Panel } from "../../components/Panel";
import { SupportDetails } from "../../components/SupportDetails";
import { ICON_SIZE } from "../../lib/icons";
import { accountLabel, amount, plural } from "../../lib/labels";
import { formatRelativeSeconds } from "../../lib/time";
import { useOverview } from "../overview/api";
import { useReasonCodes } from "../runs/api";
import { useSettings } from "../settings/useSettings";
import { usePoLinks, usePoPreview } from "./api";
import { MARKER_BLOCK, refusalText } from "./messages";
import { OrderList } from "./OrderList";
import { orderViews, selectedOrders, totalValue, type OrderView } from "./orderState";
import { ProgressPanel } from "./ProgressPanel";
import { SendDialog, type Confirmation } from "./SendDialog";
import { SendOutcome, type Outcome } from "./SendOutcome";

const SWITCHED_OFF = "Sending to QuickBooks is switched off";

/** The switches that must all be on, with the setting support turns on. */
const SWITCHES: [keyof PoPreview["gates"], string][] = [
  ["writes", "WRITES_ENABLED"],
  ["po_writeback", "PO_WRITEBACK_ENABLED"],
  ["company_file_configured", "PO_WRITEBACK_COMPANY_FILE"],
  ["stocktrim_writes", "STOCKTRIM_WRITES_ENABLED"],
];

interface ApprovedProps {
  views: OrderView[];
  settings: SettingsOut | undefined;
  /** Why nothing can be sent right now. */
  blocked: string | null;
  onReload: () => void;
}

/** The checked orders, the selection, and the one button that sends them. */
function Approved({ views, settings, blocked, onReload }: ApprovedProps) {
  const max = settings?.po_writeback_max_per_send ?? 0; // limit not known yet: nothing can be ticked
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set()); // nothing is ticked until the user does it
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const result = useRef<HTMLDivElement>(null);
  const hintId = useId();

  const orders = selectedOrders(views, chosen, max);
  const selected = new Set(orders.map((o) => o.client_ref));
  const sendable = views.filter((v) => v.selectable).length;
  const ready = views.filter((v) => v.state === "ready").map((v) => v.order.client_ref);
  const value = totalValue(orders);

  const hint = (): string => {
    if (blocked) return blocked;
    if (!settings) return "Checking how many can be sent…";
    if (sendable === 0) return "No order is ready to send.";
    if (orders.length === 0) return "Tick the orders you want to send.";
    return sendable > max ? `You can send up to ${max} at a time.` : "";
  };

  const toggle = (ref: string) => {
    const next = new Set(selected);
    if (!next.delete(ref)) next.add(ref);
    setChosen(next);
  };
  const finish = (next: Outcome) => {
    setConfirmation(null);
    setChosen(new Set());
    setOutcome(next);
  };
  const reload = () => {
    setOutcome(null);
    setChosen(new Set());
    onReload();
  };

  return (
    <div className="space-y-4">
      {outcome && <SendOutcome ref={result} outcome={outcome} onReload={reload} />}
      <Panel
        title="Approved in StockTrim"
        actions={
          <div className="flex flex-wrap gap-1">
            {ready.length > 0 && max > 0 && selected.size === 0 && (
              <Button variant="ghost" onClick={() => setChosen(new Set(ready.slice(0, max)))}>
                {ready.length > max ? `Select first ${max} ready` : "Select all ready"}
              </Button>
            )}
            {selected.size > 0 && (
              <Button variant="ghost" onClick={() => setChosen(new Set())}>
                Clear selection
              </Button>
            )}
          </div>
        }
      >
        <OrderList views={views} selected={selected} max={max} onToggle={toggle} />
        <div className="sticky bottom-0 -mx-5 -mb-5 flex flex-wrap items-center justify-between gap-3 rounded-b-lg border-t border-line bg-surface px-5 py-4">
          <div className="min-w-0">
            <p className="font-semibold tabular-nums">
              {plural(orders.length, "order")} selected{orders.length > 0 && value !== null ? ` · ${amount(value)}` : ""}
            </p>
            <p id={hintId} className="text-sm text-ink-muted">
              {hint()}
            </p>
          </div>
          <Button
            ref={trigger}
            className="w-full sm:w-auto"
            aria-describedby={hintId}
            disabled={blocked !== null || orders.length === 0}
            onClick={() => {
              setOutcome(null);
              setConfirmation({ requestId: crypto.randomUUID(), orders });
            }}
          >
            Send purchase orders to QuickBooks
          </Button>
        </div>
      </Panel>
      {confirmation && (
        <SendDialog
          confirmation={confirmation}
          onClose={() => setConfirmation(null)}
          onSent={(results) => finish({ results })}
          onRefused={(refused) => finish({ refused })}
          returnFocus={() => result.current ?? trigger.current}
        />
      )}
    </div>
  );
}

export default function PurchaseOrdersPage() {
  const preview = usePoPreview();
  const progress = usePoLinks();
  const settings = useSettings().data;
  const overview = useOverview().data;
  const catalog = useReasonCodes().data;

  const data = preview.data;
  const links = progress.data?.links ?? [];
  const off = data ? SWITCHES.filter(([gate]) => !data.gates[gate]) : [];
  const unkept = links.filter((l) => l.error_code === "qb_marker_mismatch");
  const coded = links.filter((l) => l.error_code);
  const syncing = Boolean(overview?.running_cycle ?? overview?.running_push);
  const blocked = off.length ? `${SWITCHED_OFF}.` : unkept.length ? "Sending is blocked." : syncing ? "A sync is running. You can send when it has finished." : null;
  const oldData = data?.orders.some((o) => o.warnings.includes("snapshot_old"));
  const showProgress = links.length > 0 || progress.isError;
  const reload = () => {
    void preview.refetch();
    void progress.refetch();
  };

  return (
    <Page
      title="Purchase orders"
      purpose="Create QuickBooks purchase orders from the orders you've approved in StockTrim."
      actions={
        <Button variant="secondary" onClick={reload} disabled={preview.isFetching}>
          <RefreshCw size={ICON_SIZE} aria-hidden="true" />
          {preview.isFetching ? "Checking…" : "Check again"}
        </Button>
      }
    >
      {off.length > 0 && (
        <Notice tone="warn" icon={CirclePause} title={SWITCHED_OFF}>
          <p>You can still check your orders here. Contact support when you're ready to turn sending on.</p>
        </Notice>
      )}
      {unkept.length > 0 && (
        <Notice tone="warn" icon={TriangleAlert} title="Sending is blocked">
          <p>{MARKER_BLOCK}</p>
        </Notice>
      )}
      {oldData && (
        <Notice tone="warn" icon={CloudOff} title={catalog?.snapshot_old?.title ?? "QuickBooks data may be out of date"}>
          <p>
            {catalog?.snapshot_old?.explanation} {catalog?.snapshot_old?.next_step}
          </p>
        </Notice>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-3">
        <div className={`min-w-0 space-y-4 ${showProgress ? "lg:col-span-2" : "lg:col-span-3"}`}>
          {preview.isError && <ErrorState title="Couldn't check your orders" message={refusalText(preview.error)} onRetry={reload} />}
          {preview.isPending && (
            <Panel title="Approved in StockTrim">
              <p className="text-ink-muted">Reading your approved orders from StockTrim. This can take a minute.</p>
              <Loading label="Checking your orders" />
            </Panel>
          )}
          {data && data.orders.length === 0 && (
            <Panel>
              <EmptyState title="No approved orders waiting" hint="Approve a purchase order in StockTrim, then press Check again." />
            </Panel>
          )}
          {data && data.orders.length > 0 && <Approved views={orderViews(data.orders, links)} settings={settings} blocked={blocked} onReload={reload} />}
          {data && (
            <p className="text-sm text-ink-muted">
              {data.target_label && `${accountLabel(data.target_label)}. `}
              {data.snapshot_age === null ? "No QuickBooks data has been read yet." : `Checked against QuickBooks data read ${formatRelativeSeconds(-data.snapshot_age)}.`}
            </p>
          )}
        </div>
        {showProgress && (
          <div className="min-w-0 space-y-4">
            {progress.isError && <ErrorState title="Couldn't load progress" message="Try again in a moment." onRetry={() => void progress.refetch()} />}
            {links.length > 0 && <ProgressPanel links={links} orders={data?.orders ?? []} overview={overview} blocked={blocked} />}
          </div>
        )}
      </div>

      {(off.length > 0 || coded.length > 0) && (
        <SupportDetails>
          {off.length > 0 && <p className="text-sm">Switched off: {off.map(([, name]) => name).join(", ")}</p>}
          {unkept.map((l) => (
            <CopyCommand key={l.id} label={`After checking order ${l.client_ref} in QuickBooks, unblock sending`} command={`docker compose exec -T app python -m app.cli po unblock ST:${l.client_ref}`} />
          ))}
          <ul className="text-sm">
            {coded.map((l) => (
              <li key={l.id} className="break-all font-mono">
                {l.client_ref}: {l.error_code}
                {l.qb_status_code !== null && ` (QuickBooks ${l.qb_status_code})`}
              </li>
            ))}
          </ul>
        </SupportDetails>
      )}
    </Page>
  );
}
