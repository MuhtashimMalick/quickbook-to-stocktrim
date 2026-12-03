import type { PoLink, PoOrder } from "../../api/types";

/** Still on its way: not yet created in QuickBooks and not failed. */
export const isWaiting = (status: string): boolean => status === "pending" || status === "sent_to_qb";

const IN_QUICKBOOKS = ["created", "stocktrim_sent"];

export const linkKey = (clientRef: string) => clientRef.toLowerCase();

export interface OrderView {
  order: PoOrder;
  link: PoLink | undefined;
  state: PoOrder["state"];
  qbNumber: string | null;
  /** Only these may be ticked. */
  selectable: boolean;
}

/** The checked orders, brought up to date by the (polled) progress so the slow StockTrim read need not be repeated. */
export function orderViews(orders: PoOrder[], links: PoLink[]): OrderView[] {
  const byRef = new Map(links.map((l) => [linkKey(l.client_ref), l]));
  return orders.map((order) => {
    const link = byRef.get(linkKey(order.client_ref));
    let { state, qb_ref_number: qbNumber } = order;
    if (link && isWaiting(link.status)) state = "in_progress";
    else if (link && IN_QUICKBOOKS.includes(link.status)) {
      state = "already_sent";
      qbNumber = link.qb_ref_number ?? qbNumber;
    } else if (link?.status === "failed" && (state === "in_progress" || state === "already_sent")) {
      state = order.problems.length ? "blocked" : "failed_before";
      qbNumber = null;
    }
    return { order, link, state, qbNumber, selectable: state === "ready" || state === "failed_before" };
  });
}

/** What is ticked: only what the user chose and can still be sent, never more than one send allows. */
export function selectedOrders(views: OrderView[], chosen: ReadonlySet<string>, max: number): PoOrder[] {
  return views
    .filter((v) => v.selectable && chosen.has(v.order.client_ref))
    .slice(0, max)
    .map((v) => v.order);
}

export const supplierName = (order: PoOrder): string => order.supplier_code || "No supplier";

/** The sum of the orders; null when any of them has no value. */
export const totalValue = (orders: PoOrder[]): number | null => orders.reduce<number | null>((sum, o) => (sum === null || o.total_value === null ? null : sum + o.total_value), 0);
