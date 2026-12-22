import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Finding, ReasonOut } from "../../api/types";
import { preflightReport } from "../../test/fixtures";
import { openOverview } from "../../test/open";
import { delay, http, HttpResponse, server } from "../../test/server";
import { orderFindings } from "../operations/findings";
import { READINESS_INTRO } from "./ReadinessCheck";

const CATALOG: Record<string, ReasonOut> = {
  stocktrim_not_empty: { title: "StockTrim account is not empty", explanation: "The account already holds data.", next_step: "Check the StockTrim account." },
  purchase_orders_present: { title: "StockTrim already has purchase orders", explanation: "It has purchase orders from somewhere else.", next_step: "Review them in StockTrim." },
};
const f = (code: string, count = 1, detail?: Record<string, number>): Finding => ({ code, count, ...(detail ? { detail } : {}) });
const reply = (body: ReturnType<typeof preflightReport>) => http.post("*/api/v1/preflight", () => HttpResponse.json(body));
type User = ReturnType<typeof userEvent.setup>;
const openDrawer = async (user: User) => {
  await user.click(await screen.findByRole("button", { name: "Check readiness" }));
  return screen.findByRole("dialog", { name: "Readiness check" });
};
const run = async (user: User) => {
  await openDrawer(user);
  await user.click(screen.getByRole("button", { name: "Run check" }));
};

describe("readiness check", () => {
  it("opening it only explains that nothing changes: no request until 'Run check' is clicked", async () => {
    const user = userEvent.setup();
    openOverview(); // no POST handler: a request would fail the suite
    const drawer = await openDrawer(user);
    expect(drawer).toHaveAccessibleDescription(READINESS_INTRO);
    expect(READINESS_INTRO).toContain("Nothing is changed.");
    expect(within(drawer).getByRole("button", { name: "Run check" })).toBeEnabled();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Check readiness" })).toHaveFocus();
  });

  it("ready: a pill, nothing to fix, and the counts and time under details", async () => {
    const user = userEvent.setup();
    server.use(reply(preflightReport()));
    openOverview();
    await run(user);
    expect(await screen.findByText("Ready")).toBeInTheDocument();
    expect(screen.getByText("Everything looks good.")).toBeInTheDocument();
    const table = screen.getByRole("table", { name: "QuickBooks records by type" });
    expect(within(table).getByRole("row", { name: /Products 300 298 1 1 0/ })).toBeInTheDocument();
    expect(screen.getByText(/would take at most about 1m 32s/).closest("details")).not.toHaveAttribute("open");
    expect(screen.queryByText("Technical details")).not.toBeInTheDocument();
  });

  it("not ready: must-fix results come first, with catalog words, counts and a fallback for unknown codes", async () => {
    const user = userEvent.setup();
    server.use(
      reply(
        preflightReport({
          ok_to_push: false,
          blocking: [f("stocktrim_not_empty", 3), f("brand_new_code", 1)],
          warnings: [f("purchase_orders_present", 2, { open: 2 })],
        }),
      ),
    );
    openOverview({ catalog: CATALOG });
    await run(user);
    expect(await screen.findByText("Not ready")).toBeInTheDocument();
    const items = within(screen.getByRole("list", { name: "Results, must-fix first" })).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("Must fix3 records");
    expect(items[0]).toHaveTextContent("The account already holds data.");
    expect(items[0]).not.toHaveTextContent("stocktrim_not_empty");
    expect(items[1]).toHaveTextContent("This check has no description yet. Its code is under Technical details.");
    expect(items[2]).toHaveTextContent("Warning2 records");
    const support = screen.getByText("Technical details").closest("details") as HTMLElement;
    expect(support).not.toHaveAttribute("open");
    expect(support).toHaveTextContent("purchase_orders_present, open: 2");
  });

  it("orders must-fix first even when the API lists warnings with larger counts", () => {
    const rows = orderFindings({ ok_to_push: false, blocking: [f("a", 1)], warnings: [f("b", 99)] });
    expect(rows.map((r) => r.finding.code)).toEqual(["a", "b"]);
  });

  it("keeps long lists collapsed behind 'Show all'", async () => {
    const user = userEvent.setup();
    server.use(reply(preflightReport({ ok_to_push: false, blocking: ["a", "b", "c", "d"].map((c) => f(c)), warnings: ["e", "f", "g"].map((c) => f(c)) })));
    openOverview();
    await run(user);
    const list = await screen.findByRole("list", { name: "Results, must-fix first" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(5);
    const more = screen.getByRole("button", { name: "Show all 7" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    await user.click(more);
    expect(within(list).getAllByRole("listitem")).toHaveLength(7);
    expect(screen.getByRole("button", { name: "Show fewer" })).toHaveAttribute("aria-expanded", "true");
  });

  it("shows only codes and counts: nothing beyond what the report carries", async () => {
    const user = userEvent.setup();
    const report = preflightReport({ ok_to_push: false, blocking: [f("quarantined_records", 4)] });
    report.quickbooks.issues = { quarantined_records: { severity: "blocking", count: 4, samples: [{ ref: "80000001-1700000000", code: "missing_name" }] } };
    server.use(reply(report));
    openOverview();
    await run(user);
    await screen.findByText("Not ready");
    expect(document.body).not.toHaveTextContent("80000001-1700000000");
  });

  it("an unfinished StockTrim check is called out, never as 'everything looks good'", async () => {
    const user = userEvent.setup();
    const report = preflightReport();
    report.stocktrim = { status: "aborted", error: "stocktrim_unreachable" };
    server.use(reply(report));
    openOverview();
    await run(user);
    expect(await screen.findByText("Couldn't check StockTrim")).toBeInTheDocument();
    expect(screen.queryByText("Everything looks good.")).not.toBeInTheDocument();
    expect(screen.getByText(/stocktrim_unreachable/).closest("details")).toHaveTextContent("Technical details");
  });

  it("yes-or-no results show no record count", async () => {
    const user = userEvent.setup();
    const flags = ["qb_snapshot_empty", "stocktrim_skipped", "stocktrim_not_configured", "stocktrim_unreachable_or_bad_credentials", "stocktrim_incomplete"];
    const more = ["stocktrim_suppliers_not_checked", "sales_orders_not_checked"];
    server.use(reply(preflightReport({ ok_to_push: false, blocking: flags.map((c) => f(c)), warnings: more.map((c) => f(c)) })));
    openOverview();
    await run(user);
    await user.click(await screen.findByRole("button", { name: "Show all 7" }));
    const list = screen.getByRole("list", { name: "Results, must-fix first" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(7);
    expect(list).not.toHaveTextContent(/\d records?/);
  });

  it("StockTrim not set up: set on the server, not on this site", async () => {
    const user = userEvent.setup();
    const report = preflightReport({ ok_to_push: false, blocking: [f("stocktrim_not_configured")] });
    report.stocktrim = { status: "not_configured" };
    server.use(reply(report));
    openOverview();
    await run(user);
    expect((await screen.findByText("Couldn't check StockTrim")).parentElement).toHaveTextContent("The StockTrim connection is set in the server settings, not on this site.");
    expect(screen.queryByText(/Try again in a few minutes/)).not.toBeInTheDocument();
  });

  it("while it runs: the button is disabled and a live region says 'Checking…'", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/v1/preflight", async () => {
        await delay(150);
        return HttpResponse.json(preflightReport());
      }),
    );
    openOverview();
    await run(user);
    expect(screen.getByRole("button", { name: "Checking…" })).toBeDisabled();
    expect(screen.getByText(/this can take a few minutes/).closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
    expect(await screen.findByText("Ready")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run check" })).toBeEnabled();
  });

  it("a 409 is a calm 'already running', not an error", async () => {
    const user = userEvent.setup();
    server.use(http.post("*/api/v1/preflight", () => HttpResponse.json({ detail: "preflight_running" }, { status: 409 })));
    openOverview();
    await run(user);
    expect(await screen.findByText("A check is already running")).toBeInTheDocument();
    expect(screen.queryByText("Couldn't finish the check")).not.toBeInTheDocument();
  });

  it("any other failure offers a retry that works", async () => {
    const user = userEvent.setup();
    let calls = 0;
    server.use(http.post("*/api/v1/preflight", () => (++calls === 1 ? HttpResponse.json({ detail: "boom" }, { status: 500 }) : HttpResponse.json(preflightReport()))));
    openOverview();
    await run(user);
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Ready")).toBeInTheDocument();
  });
});
