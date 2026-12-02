import { renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import type { CycleDetail, CycleOut, EventOut, RunListItem } from "../../api/types";
import { cycle, cycleDetail, CYCLE_ID, event, pushRun, runItem, RUN_ID } from "../../test/fixtures";
import { renderApp } from "../../test/render";
import { http, HttpResponse, server, signedIn, token } from "../../test/server";
import { useEvents } from "./api";

const cycleId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** An /events handler that behaves like the API: filter by cycle/run, ascending, only ids after `after_id`. */
function eventsHandler(all: () => EventOut[], calls: string[] = []) {
  return http.get("*/api/v1/events", ({ request }) => {
    const u = new URL(request.url);
    calls.push(u.search);
    const after = Number(u.searchParams.get("after_id") ?? 0);
    const cid = u.searchParams.get("cycle_id");
    const rid = u.searchParams.get("run_id");
    const items = all().filter((e) => e.id > after && (!cid || e.cycle_id === cid) && (!rid || e.run_id === rid));
    return HttpResponse.json({ items, last_id: items.at(-1)?.id ?? after });
  });
}

function openCycle(detail: CycleDetail, events: EventOut[] = []) {
  server.use(http.get("*/api/v1/cycles/:id", () => HttpResponse.json(detail)), eventsHandler(() => events), ...signedIn());
  return renderApp(`/runs/${detail.id}`);
}

const ABORTED_EVENTS = [
  event({ code: "cycle_started", title: "Sync started" }),
  event({ code: "reads_queued", title: "Requested data from QuickBooks" }),
  event({ code: "waiting_for_web_connector", title: "Waiting for QuickBooks", level: "warning" }),
  event({ code: "cycle_finished", title: "Sync finished", level: "error" }),
];

describe("cycles list", () => {
  it("pages with the `before` cursor (the id of the last row) until a short page ends the list", async () => {
    const seen: (string | null)[] = [];
    const page1: CycleOut[] = Array.from({ length: 25 }, (_, i) => cycle({ id: cycleId(100 - i), started_at: `2026-11-19T06:${String(59 - i).padStart(2, "0")}:00Z` }));
    const page2: CycleOut[] = [cycle({ id: cycleId(70) }), cycle({ id: cycleId(69) })];
    server.use(
      http.get("*/api/v1/cycles", ({ request }) => {
        const before = new URL(request.url).searchParams.get("before");
        seen.push(before);
        return HttpResponse.json(before === null ? page1 : page2);
      }),
      ...signedIn(),
    );
    renderApp("/runs");
    const table = await screen.findByRole("table", { name: "Syncs, newest first" });
    expect(within(table).getAllByRole("row")).toHaveLength(26);
    await userEvent.setup().click(screen.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(28));
    expect(seen).toEqual([null, cycleId(76)]);
    expect(screen.queryByRole("button", { name: "Show more" })).not.toBeInTheDocument();
  });

  it("has an empty state and a switch to StockTrim updates", async () => {
    server.use(http.get("*/api/v1/cycles", () => HttpResponse.json([])), ...signedIn());
    renderApp("/runs");
    expect(await screen.findByText("No syncs yet")).toBeInTheDocument();
    const views = screen.getByRole("navigation", { name: "History views" });
    expect(within(views).getByRole("link", { name: "Syncs" })).toHaveAttribute("aria-current", "page");
    expect(within(views).getByRole("link", { name: "StockTrim updates" })).toHaveAttribute("href", "/runs?view=push");
  });

  it("shows updates in words, a preview as one pill", async () => {
    const runs: RunListItem[] = [runItem({ dry_run: true, mode: "sync", requested_by: "admin-cli", counts: { done: 0, pending: 12 } })];
    server.use(http.get("*/api/v1/push/runs", () => HttpResponse.json(runs)), ...signedIn());
    renderApp("/runs?view=push");
    const table = await screen.findByRole("table", { name: "StockTrim updates, newest first" });
    expect(within(table).getByText("Preview")).toBeInTheDocument();
    expect(within(table).queryByText("Done")).not.toBeInTheDocument();
    expect(within(table).getByText("Changes only")).toBeInTheDocument();
    expect(within(table).getByText("Support")).toBeInTheDocument();
    expect(table).toHaveTextContent("Waiting 12");
    expect(within(table).getByRole("link")).toHaveAttribute("href", `/runs/push/${RUN_ID}`);
  });

  it("a preview that failed still says it failed", async () => {
    server.use(http.get("*/api/v1/push/runs", () => HttpResponse.json([runItem({ dry_run: true, status: "failed" })])), ...signedIn());
    renderApp("/runs?view=push");
    const table = await screen.findByRole("table", { name: "StockTrim updates, newest first" });
    expect(within(table).getByText("Failed")).toBeInTheDocument();
    expect(within(table).getByText("Preview")).toBeInTheDocument();
  });

  it("an a11y smoke: one h1, scoped headers, and the h1 takes focus after navigating to a sync", async () => {
    server.use(
      http.get("*/api/v1/cycles", () => HttpResponse.json([cycle()])),
      http.get("*/api/v1/cycles/:id", () => HttpResponse.json(cycleDetail())),
      eventsHandler(() => []),
      ...signedIn(),
    );
    renderApp("/runs");
    const table = await screen.findByRole("table");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    within(table).getAllByRole("columnheader").forEach((th) => expect(th).toHaveAttribute("scope", "col"));
    await userEvent.setup().click(within(table).getAllByRole("link")[0]!);
    const h1 = await screen.findByRole("heading", { level: 1, name: "Sync details" });
    await waitFor(() => expect(h1).toHaveFocus());
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });
});

const card = async (title: string) => (await screen.findByRole("heading", { name: title })).closest("section") as HTMLElement;
const log = () => screen.findByRole("table", { name: "Activity, newest first" });

describe("sync detail", () => {
  it("builds the steps in order from events (unknown codes tolerated) and lists every event in the closed activity log", async () => {
    const events = [...ABORTED_EVENTS, event({ code: "from_the_future", title: "From the future", entity: "sales_order_line" })].reverse(); // arrives scrambled
    openCycle(cycleDetail({ status: "aborted", reason: "read_timeout", wrote_to_stocktrim: "no", push_run: null, push_run_id: null }), events.map((e, i) => ({ ...e, id: i + 1 })));
    const steps = await screen.findByRole("list", { name: "Steps of this sync" });
    await waitFor(() => expect(within(steps).getByText("Waiting for QuickBooks")).toBeInTheDocument());
    const text = within(steps).getAllByRole("listitem").map((li) => li.textContent ?? "");
    const at = (t: string) => text.findIndex((x) => x.includes(t));
    expect(at("Sync started")).toBeLessThan(at("Requested data from QuickBooks"));
    expect(at("Requested data from QuickBooks")).toBeLessThan(at("Waiting for QuickBooks"));
    expect(at("Waiting for QuickBooks")).toBeLessThan(at("Received QuickBooks data"));
    expect(within(steps).getByText("Received QuickBooks data").closest("li")).toHaveTextContent("Stopped here");
    expect(text.join(" ")).not.toContain("From the future");
    const table = await log();
    expect(table.closest("details")).not.toHaveAttribute("open");
    expect(within(table).getByText("From the future")).toHaveTextContent("Sales orders");
    expect(table).not.toHaveTextContent(/from_the_future|sales_order_line/);
  });

  it("stopped: catalog explanation and what to do, nothing changed, the code only for support", async () => {
    openCycle(
      cycleDetail({
        status: "aborted",
        reason: "read_timeout",
        reason_info: { title: "QuickBooks did not answer in time", explanation: "The data did not arrive in time.", next_step: "Check Web Connector." },
        wrote_to_stocktrim: "no",
        push_run: null,
        push_run_id: null,
      }),
    );
    const why = await card("What happened");
    expect(within(why).getByText("QuickBooks did not answer in time")).toBeInTheDocument();
    expect(within(why).getByText("The data did not arrive in time.")).toBeInTheDocument();
    expect(within(why).getByText(/Check Web Connector/)).toBeInTheDocument();
    const support = within(why).getByText("read_timeout").closest("details") as HTMLElement;
    expect(support).toHaveTextContent("Details for support");
    expect(support).not.toHaveAttribute("open");
    expect(screen.getByText("Nothing was changed in StockTrim.")).toBeInTheDocument();
  });

  it("preview only: nothing changed, with the catalog reason", async () => {
    openCycle(
      cycleDetail({
        status: "dry_run_only",
        reason: "writes_disabled",
        reason_info: { title: "Sending is paused", explanation: "Everything was checked.", next_step: "Contact support." },
        wrote_to_stocktrim: "no",
        push_run: pushRun({ dry_run: true }),
      }),
    );
    expect(await screen.findByText("Nothing was changed in StockTrim.")).toBeInTheDocument();
    expect(within(await card("What happened")).getByText("Everything was checked.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Send the remaining records")).not.toBeInTheDocument();
  });

  it("failed after sending: says records WERE updated, and keeps the command inside the support details", async () => {
    openCycle(cycleDetail({ status: "failed", reason: "push_done_with_failures", wrote_to_stocktrim: "yes", push_run: pushRun({ status: "done_with_failures" }) }));
    expect(await screen.findByText("8 records updated in StockTrim.")).toBeInTheDocument();
    expect(screen.queryByText("Nothing was changed in StockTrim.")).not.toBeInTheDocument();
    const command = screen.getByLabelText("Send the remaining records");
    expect(command).toHaveTextContent(`/push/runs/${RUN_ID}/resume`);
    expect(command.closest("details")).not.toHaveAttribute("open");
  });

  it("unknown outcome: not certain (never 'nothing changed'), no promise of success, and a link to the failed records", async () => {
    openCycle(cycleDetail({ status: "failed", reason: "push_done_with_failures", wrote_to_stocktrim: "unknown", push_run: pushRun({ status: "done_with_failures" }) }));
    const line = (await screen.findByText(/may not have reached StockTrim/)).closest("p") as HTMLElement;
    expect(line).toHaveTextContent("They will be tried again. If a later sync stops because StockTrim has records from somewhere else, contact support.");
    expect(within(line).getByRole("link", { name: "See issues" })).toHaveAttribute("href", `/entries?run=${RUN_ID}&outcome=failed`);
    expect(screen.queryByText("Nothing was changed in StockTrim.")).not.toBeInTheDocument();
    expect(screen.queryByText(/updated in StockTrim/)).not.toBeInTheDocument();
  });

  it("interrupted: a plain explanation, the command for support, no resume button", async () => {
    openCycle(cycleDetail({ status: "interrupted", reason: "restart", wrote_to_stocktrim: "yes", push_run: pushRun({ status: "interrupted" }) }));
    expect(await screen.findByText("This sync was interrupted")).toBeInTheDocument();
    expect(screen.getByLabelText("Send the remaining records")).toHaveTextContent("docker compose exec -T app python -m app.cli POST /push/runs/");
    expect(screen.queryByRole("button", { name: /resume|remaining/i })).not.toBeInTheDocument();
  });

  it("done: says so, links to its issues and its update", async () => {
    openCycle(cycleDetail());
    expect(await screen.findByRole("link", { name: "View issues" })).toHaveAttribute("href", `/entries?run=${RUN_ID}`);
    expect(screen.getByRole("link", { name: "View StockTrim update" })).toHaveAttribute("href", `/runs/push/${RUN_ID}`);
    expect(screen.getByText("Every step completed.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "What happened" })).not.toBeInTheDocument();
    expect(screen.getByRole("main")).not.toHaveTextContent(RUN_ID.slice(0, 8));
  });

  it("running: no result line yet, per-type progress and the time left", async () => {
    openCycle(cycleDetail({ status: "running", finished_at: null, push_run: pushRun({ status: "running", eta_seconds: 90 }) }), [event({ code: "cycle_started" })]);
    expect(await screen.findByRole("progressbar", { name: "Products progress" })).toBeInTheDocument();
    expect(screen.queryByText(/in StockTrim\./)).not.toBeInTheDocument();
    expect(screen.getByText("About 1m 30s left.")).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("an unknown sync (404) shows a not-found page", async () => {
    server.use(http.get("*/api/v1/cycles/:id", () => HttpResponse.json({ detail: "cycle_not_found" }, { status: 404 })), ...signedIn());
    renderApp(`/runs/${CYCLE_ID}`);
    expect(await screen.findByRole("heading", { level: 1, name: "Sync not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to history" })).toHaveAttribute("href", "/runs");
  });

  it("filters the activity log by level", async () => {
    openCycle(cycleDetail({ status: "aborted", reason: "read_timeout", push_run: null, push_run_id: null, wrote_to_stocktrim: "no" }), ABORTED_EVENTS.map((e, i) => ({ ...e, id: i + 1 })));
    const user = userEvent.setup();
    expect(within(await log()).getAllByRole("row")).toHaveLength(5);
    await user.click(screen.getByText("Activity log"));
    await user.click(screen.getByRole("button", { name: "Warnings" }));
    expect(within(await log()).getAllByRole("row")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Errors" }));
    expect(within(await log()).getByText("Sync finished")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Errors" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("StockTrim update detail", () => {
  const openRun = (over: Parameters<typeof pushRun>[0], events: EventOut[] = []) => {
    server.use(http.get("*/api/v1/push/runs/:id", () => HttpResponse.json(pushRun(over))), eventsHandler(() => events), ...signedIn());
    renderApp(`/runs/push/${RUN_ID}`);
  };

  it("while it runs: steps, progress, and the stop command only in the support details", async () => {
    openRun({ status: "running", dry_run: false, finished_at: null }, [event({ cycle_id: null, run_id: RUN_ID, code: "run_started", title: "Update started" })]);
    expect(await screen.findByRole("heading", { level: 1, name: "StockTrim update" })).toBeInTheDocument();
    const command = await screen.findByLabelText("Stop this update");
    expect(command).toHaveTextContent(`/push/runs/${RUN_ID}/cancel`);
    expect(command.closest("details")).not.toHaveAttribute("open");
    expect(screen.getByRole("list", { name: "Steps of this update" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View issues" })).toHaveAttribute("href", `/entries?run=${RUN_ID}`);
  });

  it("a preview says nothing was sent", async () => {
    openRun({ dry_run: true });
    expect(await screen.findByText("Preview: nothing sent")).toBeInTheDocument();
    expect(screen.getByText("This update checked what would change. Nothing was sent to StockTrim.")).toBeInTheDocument();
  });

  it("interrupted: reassures, and sends the person to support", async () => {
    openRun({ status: "interrupted" });
    expect(await screen.findByText("This update was interrupted")).toBeInTheDocument();
    expect(screen.getByLabelText("Send the remaining records").closest("details")).not.toHaveAttribute("open");
  });

  it("keeps the ID, type and account under 'More details', in words", async () => {
    openRun({ mode: "sync", requested_by: "scheduler", target: "test @ api.example.test" });
    const more = (await screen.findByText("More details")).closest("details") as HTMLElement;
    expect(more).not.toHaveAttribute("open");
    expect(more).toHaveTextContent("Changes only");
    expect(more).toHaveTextContent("Suppliers, Products");
    expect(more).toHaveTextContent("Test account (api.example.test)");
    expect(more).toHaveTextContent(RUN_ID);
    expect(screen.getByText("Automatic")).toBeInTheDocument();
    expect(screen.getByRole("main")).not.toHaveTextContent("scheduler");
  });

  it("a missing update is not found", async () => {
    server.use(http.get("*/api/v1/push/runs/:id", () => HttpResponse.json({ detail: "run_not_found" }, { status: 404 })), ...signedIn());
    renderApp(`/runs/push/${RUN_ID}`);
    expect(await screen.findByRole("heading", { level: 1, name: "StockTrim update not found" })).toBeInTheDocument();
  });
});

describe("incremental events", () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

  it("asks only for ids after the last one seen, appends them and never duplicates", async () => {
    server.use(http.post("*/api/v1/auth/refresh", () => HttpResponse.json(token("t1"))));
    const calls: string[] = [];
    let all = [1, 2, 3].map((id) => event({ id }));
    server.use(eventsHandler(() => all, calls));
    const { result } = renderHook(() => useEvents({ cycle_id: CYCLE_ID }, false), { wrapper });
    await waitFor(() => expect(result.current.data?.items.map((e) => e.id)).toEqual([1, 2, 3]));
    all = [...all, event({ id: 4 }), event({ id: 5 })];
    await result.current.refetch();
    await waitFor(() => expect(result.current.data?.items.map((e) => e.id)).toEqual([1, 2, 3, 4, 5]));
    expect(calls.map((c) => new URLSearchParams(c).get("after_id"))).toEqual(["0", "3"]);
  });

  it("keeps the events it has when a later poll fails (a cursor error), and recovers", async () => {
    let fail = false;
    const all = [event({ id: 1 }), event({ id: 2 })];
    server.use(
      http.get("*/api/v1/events", ({ request }) => {
        if (fail) return HttpResponse.json({ detail: "invalid" }, { status: 422 });
        const after = Number(new URL(request.url).searchParams.get("after_id"));
        const items = all.filter((e) => e.id > after);
        return HttpResponse.json({ items, last_id: items.at(-1)?.id ?? after });
      }),
    );
    const { result } = renderHook(() => useEvents({ cycle_id: "33333333-3333-4333-8333-333333333333" }, false), { wrapper });
    await waitFor(() => expect(result.current.data?.items).toHaveLength(2));
    expect(result.current.isError).toBe(false); // read it once: react-query only re-renders for the fields that were read
    fail = true;
    await result.current.refetch();
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data?.items).toHaveLength(2);
    fail = false;
    await result.current.refetch();
    await waitFor(() => expect(result.current.isError).toBe(false));
    expect(result.current.data?.items).toHaveLength(2);
  });
});
