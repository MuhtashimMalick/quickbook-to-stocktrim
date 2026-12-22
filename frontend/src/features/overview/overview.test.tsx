import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { CycleOut, Overview } from "../../api/types";
import { cycle, overview, pushRun, RUN_ID } from "../../test/fixtures";
import { renderApp } from "../../test/render";
import { http, HttpResponse, liveData, server, signedIn } from "../../test/server";

const DAY_MS = 86_400_000;

function setup(o: Overview = overview(), cycles: CycleOut[] = [cycle()], settings: Parameters<typeof signedIn>[0] = {}) {
  server.use(...liveData(o, cycles), ...signedIn(settings)); // first handler wins: ours before the defaults
  return renderApp("/");
}

const status = () => screen.findByRole("region", { name: "Status" });
const headline = (name: string) => screen.findByRole("heading", { level: 2, name });

describe("overview states", () => {
  it("never run: says so, and shows empty states instead of blanks", async () => {
    setup(overview({ last_cycle: null, snapshot: {}, last_qbwc_contact: null, last_qbwc_contact_age_seconds: null }), []);
    expect(await headline("No syncs yet")).toBeInTheDocument();
    expect(await screen.findByText("Each sync is listed here once it starts.")).toBeInTheDocument();
    expect(screen.getByText("No QuickBooks data yet")).toBeInTheDocument();
    expect(screen.getByText("Not set up")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("after a good sync: headline, how long ago, the next sync, a connected pill and recent syncs", async () => {
    setup();
    expect(await headline("Up to date")).toBeInTheDocument();
    const region = await status();
    expect(region).toHaveTextContent(/Last sync .+\./);
    expect(region).toHaveTextContent("Next sync Fri 02:00.");
    expect(within(region).getByRole("link", { name: "Change schedule" })).toHaveAttribute("href", "/settings");
    expect(screen.getByText("Connected")).toBeInTheDocument();
    const table = await screen.findByRole("table", { name: "Recent syncs" });
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["When", "Result", "Started by", "Details"]);
    expect(within(table).getByText("Automatic")).toBeInTheDocument();
    expect(within(table).getByRole("link")).toHaveAttribute("href", expect.stringMatching(/^\/runs\/1{8}-/));
  });

  it("a sync that sent nothing says why, with the catalog title", async () => {
    setup(overview({ last_cycle: cycle({ status: "dry_run_only", reason: "writes_disabled" }) }));
    // registered last, so it wins over the empty default catalog; the page has not fetched it yet
    server.use(http.get("*/api/v1/reason-codes", () => HttpResponse.json({ writes_disabled: { title: "Sending is paused", explanation: "e", next_step: "n" } })));
    expect(await headline("Preview: nothing sent")).toBeInTheDocument();
    expect(await within(await status()).findByText(/^Sending is paused\. Last sync/)).toBeInTheDocument();
  });

  it.each([
    [1, 2, "Last sync finished"],
    [1, 1, "Up to date"],
    [7, 5, "Up to date"],
    [7, 8, "Last sync finished"],
  ])("every %i day(s), a good sync %i day(s) ago reads as '%s'", async (everyDays, daysAgo, title) => {
    const finished_at = new Date(Date.now() - daysAgo * DAY_MS).toISOString();
    setup(overview({ last_cycle: cycle({ finished_at }), scheduler: { ...overview().scheduler, every_days: everyDays } }));
    expect(await headline(title)).toBeInTheDocument();
  });

  it.each([
    ["aborted", "Last sync stopped", "Nothing was sent."],
    ["failed", "Last sync failed", "Last sync"],
    ["interrupted", "Last sync was interrupted", "The next sync starts fresh."],
  ])("a %s sync reads as '%s'", async (state, title, detail) => {
    setup(overview({ last_cycle: cycle({ status: state }) }));
    expect(await headline(title)).toBeInTheDocument();
    expect(await status()).toHaveTextContent(detail);
  });

  it("waiting for QuickBooks: plain sentence with its last connection", async () => {
    setup(
      overview({
        running_cycle: { id: cycle().id, since: new Date(Date.now() - 600_000).toISOString(), phase: "waiting_for_web_connector" },
        last_qbwc_contact_age_seconds: 840,
      }),
    );
    expect(await headline("Waiting for QuickBooks")).toBeInTheDocument();
    expect(await status()).toHaveTextContent("QuickBooks last connected 14 minutes ago. The sync continues the next time Web Connector connects");
    expect(screen.getByText("Connected")).toBeInTheDocument(); // 14 minutes is still inside the 15-minute window
    expect(screen.getByRole("link", { name: "View progress" })).toHaveAttribute("href", `/runs/${cycle().id}`);
    expect(screen.getByRole("button", { name: "Sync now" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Check readiness" })).toBeDisabled();
  });

  it("running: step, per-type progress from the running update, and a live region that announces the step", async () => {
    server.use(http.get("*/api/v1/push/runs/:id", () => HttpResponse.json(pushRun({ status: "running", finished_at: null }))));
    setup(overview({ running_push: { id: RUN_ID, since: new Date().toISOString(), phase: "step_started" } }));
    expect(await headline("Updating StockTrim")).toBeInTheDocument();
    expect(await screen.findByRole("progressbar", { name: "Suppliers progress" })).toHaveAttribute("aria-valuenow", "3");
    expect(screen.getByRole("progressbar", { name: "Products progress" })).toHaveAttribute("aria-valuemax", "8");
    expect(screen.getByRole("link", { name: "View progress" })).toHaveAttribute("href", `/runs/push/${RUN_ID}`);
    const live = screen.getAllByRole("status").find((el) => el.textContent === "Now: Sending");
    expect(live).toHaveAttribute("aria-live", "polite");
  });

  it("uses the API's phase_title for the running step, and falls back to the local title when it is absent", async () => {
    server.use(http.get("*/api/v1/push/runs/:id", () => HttpResponse.json(pushRun({ status: "running", finished_at: null }))));
    const running = { id: RUN_ID, since: new Date().toISOString(), phase: "step_started" };
    const first = setup(overview({ running_push: { ...running, phase_title: "Sending suppliers (server title)" } }));
    expect(await screen.findByText(/^Sending suppliers \(server title\)\. Started/)).toBeInTheDocument();
    first.unmount();
    setup(overview({ running_push: running }));
    expect(await screen.findByText(/^Sending\. Started/)).toBeInTheDocument();
  });

  it("says when Web Connector could not sign in, until a later successful connection", async () => {
    const refused = "2026-11-19T06:30:00Z";
    const first = setup(overview({ last_qbwc_auth_refused: refused, last_qbwc_contact: "2026-11-19T06:00:00Z" }));
    expect(await screen.findByText(/Web Connector couldn't sign in/)).toBeInTheDocument();
    first.unmount();
    const never = setup(overview({ last_qbwc_auth_refused: refused, last_qbwc_contact: null }));
    expect(await screen.findByText(/Web Connector couldn't sign in/)).toBeInTheDocument();
    never.unmount();
    setup(overview({ last_qbwc_auth_refused: refused, last_qbwc_contact: "2026-11-23T16:04:00Z" }));
    await screen.findByText("QuickBooks connection");
    expect(screen.queryByText(/couldn't sign in/)).not.toBeInTheDocument();
  });

  it("QuickBooks data details: closed by default, words instead of table names, out-of-date data flagged", async () => {
    setup(
      overview({
        snapshot: {
          ItemInventory: { synced_at_max: new Date(Date.now() - 5 * DAY_MS).toISOString(), records: 10 },
          Vendor: { synced_at_max: new Date().toISOString(), records: 3 },
        },
      }),
    );
    const table = await screen.findByRole("table", { name: "When each type of QuickBooks data was last read" });
    expect(table.closest("details")).not.toHaveAttribute("open");
    expect(within(within(table).getByRole("row", { name: /Inventory items/ })).getByText("Out of date")).toBeInTheDocument();
    expect(within(within(table).getByRole("row", { name: /Vendors/ })).getByText("Up to date")).toBeInTheDocument();
    expect(within(table).getAllByRole("columnheader")).toHaveLength(4);
  });

  it("overview error: a retry button that works", async () => {
    let fail = true;
    setup();
    server.use(http.get("*/api/v1/overview", () => (fail ? HttpResponse.json({ detail: "boom" }, { status: 500 }) : HttpResponse.json(overview()))));
    expect(await screen.findByText("Couldn't load this page.")).toBeInTheDocument();
    fail = false;
    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
    expect(await headline("Up to date")).toBeInTheDocument();
  });

  it("database down: says so first and does not pretend the data is current", async () => {
    setup(overview({ database: false }));
    expect(await headline("Status unavailable")).toBeInTheDocument();
    expect(screen.getByText("Some information is unavailable")).toBeInTheDocument();
  });

  it.each([
    [{ enabled: false }, "Automatic syncs are turned off."],
    [{ schedule_enabled: false }, "Automatic syncs are paused."],
  ])("scheduler %o is explained", async (over, text) => {
    setup(overview({ scheduler: { ...overview().scheduler, ...over } }));
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it.each([
    [60, "Connected"],
    [20 * 60, "Waiting"],
    [3 * 3600, "Not connected"],
  ])("a connection %i s ago reads as %s", async (age, word) => {
    setup(overview({ last_qbwc_contact: new Date(Date.now() - age * 1000).toISOString(), last_qbwc_contact_age_seconds: age }));
    expect(await screen.findByText(word)).toBeInTheDocument();
  });

  it("sending off: one plain notice", async () => {
    setup();
    expect(await screen.findByText("Sending to StockTrim is paused")).toBeInTheDocument();
  });

  it("sending on: no paused notice", async () => {
    setup(overview(), [cycle()], { environment: "production", stocktrim_writes_enabled: true });
    await headline("Up to date");
    expect(await screen.findByRole("button", { name: "Sync now" })).toBeEnabled();
    expect(screen.queryByText("Sending to StockTrim is paused")).not.toBeInTheDocument();
  });

  it("times are shown in the schedule zone with UTC on hover", async () => {
    setup(overview(), [cycle()], { schedule: { enabled: true, every_days: 1, source: "database", time: "02:00", tz: "America/Chicago" } });
    const t = await screen.findAllByText(/19 Nov.*00:00/); // 06:00 UTC is 00:00 in Chicago (CST)
    expect(t[0]).toHaveAttribute("title", expect.stringContaining("06:00:00 UTC"));
  });
});
