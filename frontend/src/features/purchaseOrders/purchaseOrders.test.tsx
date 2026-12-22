import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { PoLink, PoOrder, PoPreview, PoSendRequest, PoSendResult } from "../../api/types";
import { overview, T0 } from "../../test/fixtures";
import { renderApp } from "../../test/render";
import { delay, http, HttpResponse, liveData, server, signedIn } from "../../test/server";

const GATES_ON: PoPreview["gates"] = { writes: true, po_writeback: true, company_file_configured: true, stocktrim_writes: true };

const order = (client_ref: string, over: Partial<PoOrder> = {}): PoOrder => ({
  client_ref,
  supplier_code: "Acme Fixings",
  vendor_status: "ok",
  lines: [{ product_code: "BOLT-8", quantity: 10, unit_price: 2.5, item_status: "ok", problem: null }],
  line_count: 1,
  total_quantity: 10,
  total_value: 25,
  problems: [],
  warnings: [],
  state: "ready",
  qb_ref_number: null,
  preview_hash: "a".repeat(64),
  ...over,
});

const link = (client_ref: string, over: Partial<PoLink> = {}): PoLink => ({
  id: 7,
  client_ref,
  status: "pending",
  error_code: null,
  qb_status_code: null,
  qb_ref_number: null,
  qb_txn_id: null,
  attempts: 0,
  job_id: 1,
  job_status: "queued",
  requested_by: "ada",
  created_at: T0,
  updated_at: T0,
  st_error_code: null,
  st_next_attempt_at: null,
  ...over,
});

const reason = (title: string) => ({ title, explanation: `${title} explanation.`, next_step: "Do this next." });
const CATALOG = { stocktrim_unavailable: reason("StockTrim couldn't be reached"), item_unknown: reason("Item not found in QuickBooks"), qb_rejected: reason("QuickBooks refused the order"), po_deleted: reason("Deleted from QuickBooks") };

interface Opts {
  orders?: PoOrder[];
  gates?: Partial<PoPreview["gates"]>;
  /** Evaluated on every request, so a test can move an order on. */
  links?: () => PoLink[];
  max?: number;
  path?: string;
}

function open({ orders = [order("PO-1")], gates, links = () => [], max = 25, path = "/purchase-orders" }: Opts = {}) {
  const preview: PoPreview = { generated_at: T0, target_label: "test @ api.example.test", snapshot_age: 3600, gates: { ...GATES_ON, ...gates }, orders };
  server.use(
    http.get("*/api/v1/po-writeback/preview", () => HttpResponse.json(preview)),
    http.get("*/api/v1/po-writeback/links", () => HttpResponse.json({ links: links() })),
    http.get("*/api/v1/reason-codes", () => HttpResponse.json(CATALOG)),
    ...liveData(overview()),
    ...signedIn({ po_writeback_max_per_send: max }),
  );
  return renderApp(path);
}

/** Records each send; answers `outcome` for every order, after a short wait so a second click lands while sending. */
function sends(outcome: PoSendResult["outcome"] = "queued", onSend?: () => void) {
  const bodies: PoSendRequest[] = [];
  server.use(
    http.post("*/api/v1/po-writeback/send", async ({ request }) => {
      const body = (await request.json()) as PoSendRequest;
      bodies.push(body);
      await delay(50);
      onSend?.();
      return HttpResponse.json({ results: body.orders.map((o) => ({ client_ref: o.client_ref, outcome })) });
    }),
  );
  return bodies;
}

const sendButton = () => screen.findByRole("button", { name: "Send purchase orders to QuickBooks" });
const box = (ref: string) => screen.getByRole("checkbox", { name: new RegExp(`order ${ref} `) });
const progress = (ref: string) => screen.findByRole("listitem", { name: `Progress of order ${ref}` });

async function confirmDialog(user: ReturnType<typeof userEvent.setup>) {
  const selectReady = screen.queryByRole("button", { name: /^Select (all|first)/ });
  await user.click(selectReady ?? (await screen.findByRole("button", { name: /^Select (all|first)/ })));
  const button = await sendButton();
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
  return screen.findByRole("dialog");
}

describe("purchase orders: the list", () => {
  it("is in the navigation and shows each order's supplier, lines, quantity and value", async () => {
    open();
    const row = await screen.findByRole("listitem", { name: "Order PO-1" });
    expect(row).toHaveTextContent("Acme Fixings");
    expect(row).toHaveTextContent("1 lineQuantity 10Value 25.00");
    expect(within(row).getByRole("table", { name: "Lines of order PO-1" })).toHaveTextContent("BOLT-8102.5025.00");
    expect(within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: "Purchase orders" })).toHaveAttribute("aria-current", "page");
  });

  it("shows problems in words before sending; blocked and already-in-QuickBooks orders can't be ticked", async () => {
    open({
      orders: [
        order("PO-1"),
        order("PO-2", { state: "blocked", problems: ["item_unknown"] }),
        order("PO-3", { state: "already_in_quickbooks", qb_ref_number: "1042" }),
      ],
    });
    const blocked = await screen.findByRole("listitem", { name: "Order PO-2" });
    expect(await within(blocked).findByText("Item not found in QuickBooks.")).toBeInTheDocument();
    expect(blocked).toHaveTextContent("Do this next.");
    expect(box("PO-2")).toBeDisabled();
    expect(box("PO-3")).toBeDisabled();
    expect(screen.getByRole("listitem", { name: "Order PO-3" })).toHaveTextContent("QuickBooks purchase order 1042");
    for (const ref of ["PO-1", "PO-2", "PO-3"]) expect(box(ref)).not.toBeChecked(); // nothing is ticked for the user
    expect(await sendButton()).toBeDisabled();
    expect(await sendButton()).toHaveAccessibleDescription("Tick the orders you want to send.");
    await userEvent.setup().click(screen.getByRole("button", { name: "Select all ready" }));
    expect(box("PO-1")).toBeChecked();
    expect(box("PO-2")).not.toBeChecked();
  });

  it("ticks no more than the server allows per send, and sends no more", async () => {
    const user = userEvent.setup();
    const bodies = sends();
    open({ orders: [order("PO-1"), order("PO-2"), order("PO-3")], max: 2 });
    const selectFirst = await screen.findByRole("button", { name: "Select first 2 ready" });
    expect(box("PO-1")).not.toBeChecked();
    await user.click(selectFirst);
    expect(box("PO-2")).toBeChecked();
    expect(box("PO-3")).not.toBeChecked();
    expect(box("PO-3")).toBeDisabled();
    expect(screen.getByText("You can send up to 2 at a time.")).toBeInTheDocument();
    await user.click(box("PO-1"));
    await user.click(box("PO-3"));
    await user.click(await sendButton());
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("The orders will then be marked Sent in StockTrim. We don't email or print them.");
    await user.click(within(dialog).getByRole("button", { name: "Send 2 purchase orders" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]?.orders.map((o) => o.client_ref)).toEqual(["PO-2", "PO-3"]);
  });

  it.each(["writes", "po_writeback", "company_file_configured", "stocktrim_writes"] as const)("with %s off, says sending is switched off and disables the button", async (gate) => {
    open({ gates: { [gate]: false } });
    expect(await screen.findByText("Sending to QuickBooks is switched off")).toBeInTheDocument();
    expect(await sendButton()).toBeDisabled();
    expect(await sendButton()).toHaveAccessibleDescription("Sending to QuickBooks is switched off.");
  });

  it("explains loading, nothing to send, and StockTrim being unreachable", async () => {
    open();
    // added after open() so that it wins over the list open() serves
    server.use(http.get("*/api/v1/po-writeback/preview", () => HttpResponse.json({ detail: "stocktrim_unreachable_or_bad_credentials" }, { status: 502 })));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't check your ordersStockTrim couldn't be reached.");
  });

  it("an empty list says what to do next", async () => {
    open({ orders: [] });
    expect(await screen.findByText("No approved orders waiting")).toBeInTheDocument();
  });
});

describe("purchase orders: sending", () => {
  it("confirms first, in plain words, then sends the ticked orders once and shows progress", async () => {
    const user = userEvent.setup();
    let sent = false;
    const bodies = sends("queued", () => (sent = true));
    open({ links: () => (sent ? [link("PO-1")] : []) });
    const dialog = await confirmDialog(user);
    expect(dialog).toHaveAccessibleName("Send 1 purchase order to QuickBooks?");
    expect(dialog).toHaveTextContent(
      "It will appear in QuickBooks as an open purchase order. This usually takes a few minutes, until QuickBooks next connects. The order will then be marked Sent in StockTrim. We don't email or print it.",
    );
    expect(dialog).not.toHaveTextContent(/memo|draft/i);
    expect(bodies).toHaveLength(0);

    await user.dblClick(within(dialog).getByRole("button", { name: "Send 1 purchase order" }));
    expect(await screen.findByText("1 order is on the way to QuickBooks")).toBeInTheDocument();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.request_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(bodies[0]?.orders).toEqual([{ client_ref: "PO-1", preview_hash: "a".repeat(64) }]);
    const item = await progress("PO-1");
    expect(item).toHaveTextContent("Waiting for QuickBooks to connect");
    expect(item).toHaveTextContent("QuickBooks last connected 2 minutes ago.");
    expect(box("PO-1")).toBeDisabled(); // the row follows the progress without reading StockTrim again
  });

  it("cancelling the dialog sends nothing", async () => {
    const user = userEvent.setup();
    open(); // no POST handler: a request would fail the suite
    const dialog = await confirmDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("says when an order changed since it was checked, and offers a reload", async () => {
    const user = userEvent.setup();
    sends("changed");
    open();
    const dialog = await confirmDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Send 1 purchase order" }));
    expect(await screen.findByText("No new orders were sent")).toBeInTheDocument();
    expect(screen.getByText(/it changed since you checked it. Reload the list/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload list" })).toBeInTheDocument();
  });

  it.each([
    [403, "po_writeback_disabled", "Sending to QuickBooks is switched off in the server settings."],
    [409, "sync_running", "A sync is running. Wait for it to finish, then try again."],
    [409, "marker_not_kept", "didn't keep the StockTrim reference"],
  ])("a %i %s is explained calmly and closes the dialog", async (status, detail, text) => {
    const user = userEvent.setup();
    open();
    server.use(http.post("*/api/v1/po-writeback/send", () => HttpResponse.json({ detail }, { status })));
    const dialog = await confirmDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Send 1 purchase order" }));
    const title = await screen.findByText("Nothing was sent");
    expect(title.parentElement).toHaveTextContent(text);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("a lost connection keeps the dialog open and tries again with the same request id", async () => {
    const user = userEvent.setup();
    const ids: string[] = [];
    server.use(
      http.post("*/api/v1/po-writeback/send", async ({ request }) => {
        ids.push(((await request.json()) as PoSendRequest).request_id);
        return ids.length === 1 ? HttpResponse.error() : HttpResponse.json({ results: [{ client_ref: "PO-1", outcome: "queued" }] });
      }),
    );
    open();
    const dialog = await confirmDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Send 1 purchase order" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Check your internet connection");
    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("1 order is on the way to QuickBooks")).toBeInTheDocument();
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });
});

describe("purchase orders: progress", () => {
  it("polls while an order is waiting and stops once it is final", { timeout: 20_000 }, async () => {
    let reads = 0;
    open({ links: () => [++reads === 1 ? link("PO-1") : link("PO-1", { status: "created", qb_ref_number: "1042" })] });
    expect(await progress("PO-1")).toHaveTextContent("Waiting for QuickBooks to connect");
    await waitFor(() => expect(screen.getByRole("listitem", { name: "Progress of order PO-1" })).toHaveTextContent("Created in QuickBooks as P.O. 1042"));
    expect(screen.getByRole("listitem", { name: "Progress of order PO-1" })).not.toHaveTextContent("Marked as Sent");
    const settled = reads;
    await new Promise((r) => setTimeout(r, 2500)); // longer than the 2 s poll
    expect(reads).toBe(settled);
  });

  it("shows the StockTrim step only when the API reports it", async () => {
    open({ links: () => [link("PO-1", { status: "stocktrim_sent", qb_ref_number: "1042" })] });
    expect(await progress("PO-1")).toHaveTextContent("Marked as Sent in StockTrim");
  });

  it("says when the StockTrim update is failing, and when it has stopped", async () => {
    open({
      links: () => [
        link("PO-1", { status: "created", st_error_code: "stocktrim_unavailable", st_next_attempt_at: T0 }),
        link("PO-2", { id: 8, status: "created", st_error_code: "stocktrim_unavailable" }),
      ],
    });
    const retrying = await progress("PO-1");
    await waitFor(() => expect(retrying).toHaveTextContent("StockTrim couldn't be reached explanation."));
    expect(retrying).toHaveTextContent("StockTrim not updated yet, trying again");
    expect(await progress("PO-2")).not.toHaveTextContent("trying again");
    expect(await progress("PO-2")).toHaveTextContent("StockTrim not updated");
  });

  it("a failure says why and can be tried again; a 409 is explained", async () => {
    const user = userEvent.setup();
    open({ orders: [order("PO-1", { state: "failed_before" })], links: () => [link("PO-1", { status: "failed", error_code: "qb_rejected" })] });
    server.use(http.post("*/api/v1/po-writeback/links/:id/retry", () => HttpResponse.json({ detail: "payload_changed" }, { status: 409 })));
    const item = await progress("PO-1");
    await waitFor(() => expect(item).toHaveTextContent("Failed: QuickBooks refused the order"));
    expect(within(item).queryByRole("button", { name: /Cancel/ })).not.toBeInTheDocument();
    await user.click(within(item).getByRole("button", { name: "Try again: order PO-1" }));
    expect(await within(item).findByRole("alert")).toHaveTextContent("This order has changed since it was first sent.");
  });

  it("offers no retry for a deliberately deleted order, nor while sending is off", async () => {
    open({
      gates: { writes: false },
      links: () => [link("PO-1", { status: "failed", error_code: "po_deleted" }), link("PO-2", { id: 8, status: "failed", error_code: "qb_rejected" })],
    });
    const deleted = await progress("PO-1");
    expect(within(deleted).queryByRole("button")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Try again: order PO-2" })).toBeDisabled());
  });

  it("a waiting order can be cancelled", async () => {
    const user = userEvent.setup();
    let cancelled = false;
    open({ links: () => [cancelled ? link("PO-1", { status: "failed", error_code: "po_cancelled" }) : link("PO-1")] });
    server.use(
      http.post("*/api/v1/po-writeback/links/:id/cancel", () => {
        cancelled = true;
        return HttpResponse.json(link("PO-1", { status: "failed", error_code: "po_cancelled" }));
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Cancel sending order PO-1" }));
    await waitFor(() => expect(screen.getByRole("listitem", { name: "Progress of order PO-1" })).toHaveTextContent("Cancelled"));
  });

  it("Issues points to failed purchase orders, ignoring cancelled ones", async () => {
    server.use(http.get("*/api/v1/push/runs", () => HttpResponse.json([])));
    open({
      path: "/entries",
      links: () => [link("PO-1", { status: "failed", error_code: "qb_rejected" }), link("PO-2", { id: 8, status: "failed", error_code: "po_cancelled" })],
    });
    expect(await screen.findByText("1 purchase order didn't reach QuickBooks")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See why on Purchase orders" })).toHaveAttribute("href", "/purchase-orders");
  });
});
