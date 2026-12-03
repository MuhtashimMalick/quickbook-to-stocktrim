import { useRef } from "react";
import type { PoOrder, PoSendResult } from "../../api/types";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { ErrorState } from "../../components/ErrorState";
import { amount, plural } from "../../lib/labels";
import { useSendOrders } from "./api";
import { isRefusal, refusalText } from "./messages";
import { supplierName, totalValue } from "./orderState";

/** One confirmation: its orders and request id are fixed when the dialog opens, so repeating the click can't send twice. */
export interface Confirmation {
  requestId: string;
  orders: PoOrder[];
}

interface Props {
  confirmation: Confirmation;
  onClose: () => void;
  onSent: (results: PoSendResult[]) => void;
  onRefused: (message: string) => void;
  returnFocus: () => HTMLElement | null;
}

export function SendDialog({ confirmation, onClose, onSent, onRefused, returnFocus }: Props) {
  const send = useSendOrders();
  const busy = useRef(false); // a second click can arrive before the button has re-rendered as disabled
  const { orders, requestId } = confirmation;
  const count = plural(orders.length, "purchase order");
  const value = totalValue(orders);

  const confirm = () => {
    if (busy.current) return;
    busy.current = true;
    send.mutate(
      { request_id: requestId, orders: orders.map((o) => ({ client_ref: o.client_ref, preview_hash: o.preview_hash })) },
      {
        onSuccess: (out) => onSent(out.results),
        onError: (error) => {
          if (isRefusal(error)) onRefused(refusalText(error));
        },
        onSettled: () => {
          busy.current = false;
        },
      },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !send.isPending && onClose()} returnFocus={returnFocus} title={`Send ${count} to QuickBooks?`}>
      <p>
        {orders.length === 1 ? "It will appear in QuickBooks as an open purchase order." : "They will appear in QuickBooks as open purchase orders."} This usually takes a few minutes, until QuickBooks next
        connects. {orders.length === 1 ? "The order will then be marked Sent in StockTrim. We don't email or print it." : "The orders will then be marked Sent in StockTrim. We don't email or print them."}
      </p>
      <ul tabIndex={0} aria-label="Orders to send" className="max-h-48 divide-y divide-line overflow-y-auto rounded-md bg-subtle px-4 text-sm">
        {orders.map((o) => (
          <li key={o.client_ref} className="flex justify-between gap-3 py-2">
            <span className="min-w-0 break-words">
              {supplierName(o)} <span className="text-ink-muted">({o.client_ref})</span>
            </span>
            <span className="tabular-nums">{o.total_value === null ? plural(o.line_count, "line") : amount(o.total_value)}</span>
          </li>
        ))}
      </ul>
      {value !== null && orders.length > 1 && <p className="text-right font-semibold tabular-nums">Total {amount(value)}</p>}
      {send.isError && !isRefusal(send.error) && <ErrorState title="Couldn't send the orders" message={refusalText(send.error)} />}
      <div role="status" aria-live="polite" className="sr-only">
        {send.isPending ? "Sending…" : ""}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={send.isPending}>
          Cancel
        </Button>
        <Button onClick={confirm} disabled={send.isPending}>
          {send.isPending ? "Sending…" : send.isError ? "Try again" : `Send ${count}`}
        </Button>
      </div>
    </Dialog>
  );
}
