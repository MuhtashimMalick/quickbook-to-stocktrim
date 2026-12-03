import { CircleAlert, Info } from "lucide-react";
import type { PoOrder } from "../../api/types";
import { Checkbox } from "../../components/Checkbox";
import { Disclosure } from "../../components/Disclosure";
import { Mono } from "../../components/Mono";
import { StatusStamp, type Status } from "../../components/StatusStamp";
import { DataTable, RowTh, Td, Th } from "../../components/Table";
import { ICON_SIZE } from "../../lib/icons";
import { amount, humanize, plural, quantity } from "../../lib/labels";
import { useReasonCodes } from "../runs/api";
import { supplierName, type OrderView } from "./orderState";

const PILL: Record<PoOrder["state"], { status: Status; label: string }> = {
  ready: { status: "done", label: "Ready to send" },
  blocked: { status: "aborted", label: "Needs fixing" },
  in_progress: { status: "running", label: "Being sent" },
  already_sent: { status: "past", label: "In QuickBooks" },
  already_in_quickbooks: { status: "past", label: "Already in QuickBooks" },
  failed_before: { status: "failed", label: "Failed before" },
};

function Lines({ order }: { order: PoOrder }) {
  const catalog = useReasonCodes().data;
  return (
    <DataTable caption={`Lines of order ${order.client_ref}`}>
      <thead>
        <tr>
          <Th>Item</Th>
          <Th align="right">Quantity</Th>
          <Th align="right">Unit price</Th>
          <Th align="right">Value</Th>
        </tr>
      </thead>
      <tbody>
        {order.lines.map((line, i) => (
          <tr key={`${line.product_code}-${i}`}>
            <RowTh>
              <Mono className="break-all">{line.product_code}</Mono>
              {line.problem && <span className="block font-medium text-warning">{catalog?.[line.problem]?.title ?? humanize(line.problem)}</span>}
            </RowTh>
            <Td align="right">{quantity(line.quantity)}</Td>
            <Td align="right">{line.unit_price ? amount(line.unit_price) : "No price"}</Td>
            <Td align="right">{line.unit_price ? amount(line.quantity * line.unit_price) : "-"}</Td>
          </tr>
        ))}
      </tbody>
    </DataTable>
  );
}

function Problems({ codes }: { codes: PoOrder["problems"] }) {
  const catalog = useReasonCodes().data;
  return (
    <ul aria-label="What to fix" className="space-y-2 rounded-md bg-warning-soft px-3 py-2">
      {codes.map((code) => {
        const reason = catalog?.[code];
        return (
          <li key={code} className="flex items-start gap-2">
            <CircleAlert size={ICON_SIZE} aria-hidden="true" className="mt-1 shrink-0 text-warning" />
            <p>
              <span className="font-semibold">{reason?.title ?? humanize(code)}.</span> {reason && `${reason.explanation} ${reason.next_step}`}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

function OrderRow({ view, checked, full, onToggle }: { view: OrderView; checked: boolean; full: boolean; onToggle: () => void }) {
  const catalog = useReasonCodes().data;
  const { order, state, qbNumber, selectable, link } = view;
  const inQuickBooks = state === "already_sent" || state === "already_in_quickbooks";
  const failure = state === "failed_before" && link?.error_code ? catalog?.[link.error_code]?.title : undefined;
  const facts = [plural(order.line_count, "line"), `Quantity ${quantity(order.total_quantity)}`, order.total_value === null ? "Not fully priced" : `Value ${amount(order.total_value)}`];
  return (
    <li aria-label={`Order ${order.client_ref}`} className="flex gap-1 py-4 first:pt-0 sm:gap-2">
      <div className="-ml-3 -mt-2.5">
        <Checkbox label={`Select order ${order.client_ref} from ${supplierName(order)}`} checked={checked} disabled={!selectable || (full && !checked)} onChange={onToggle} />
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <div className="min-w-0">
            <h3 className="break-words font-semibold">{supplierName(order)}</h3>
            <p className="text-sm text-ink-muted">
              Order <Mono className="break-all">{order.client_ref || "without a reference"}</Mono>
            </p>
          </div>
          <StatusStamp {...PILL[state]} />
        </div>
        <p className="flex flex-wrap gap-x-5 text-sm tabular-nums">
          {facts.map((fact) => (
            <span key={fact}>{fact}</span>
          ))}
        </p>
        {inQuickBooks && <p className="font-medium">{qbNumber ? `QuickBooks purchase order ${qbNumber}` : "In QuickBooks (number not known yet)"}</p>}
        {failure && <p className="text-sm text-danger">Last attempt: {failure}.</p>}
        {!inQuickBooks && order.problems.length > 0 && <Problems codes={order.problems} />}
        {!inQuickBooks && order.warnings.includes("price_missing") && (
          <p className="flex items-start gap-2 text-sm text-ink-muted">
            <Info size={ICON_SIZE} aria-hidden="true" className="mt-0.5 shrink-0" />
            {catalog?.price_missing?.explanation ?? "A line has no price, so QuickBooks fills in its own cost."}
          </p>
        )}
        {order.line_count > 0 && (
          <Disclosure variant="plain" summary="Show lines">
            <Lines order={order} />
          </Disclosure>
        )}
      </div>
    </li>
  );
}

export function OrderList({ views, selected, max, onToggle }: { views: OrderView[]; selected: ReadonlySet<string>; max: number; onToggle: (ref: string) => void }) {
  return (
    <ul className="divide-y divide-line">
      {views.map((view, i) => (
        <OrderRow key={`${view.order.client_ref}-${i}`} view={view} checked={selected.has(view.order.client_ref)} full={selected.size >= max} onToggle={() => onToggle(view.order.client_ref)} />
      ))}
    </ul>
  );
}
