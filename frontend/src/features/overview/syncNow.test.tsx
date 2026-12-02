import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { cycleDetail, CYCLE_ID, overview, RUN_ID } from "../../test/fixtures";
import { openOverview } from "../../test/open";
import { http, HttpResponse, server } from "../../test/server";
import { writesSentence } from "./writesSentence";

const trigger = () => screen.getByRole("button", { name: "Sync now" });
const started = () => HttpResponse.json({ cycle_id: CYCLE_ID, status: "running" }, { status: 202 });
const detail = [http.get("*/api/v1/cycles/:id", () => HttpResponse.json(cycleDetail({ status: "running" }))), http.get("*/api/v1/events", () => HttpResponse.json({ items: [], last_id: 0 }))];

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await waitFor(() => expect(trigger()).toBeEnabled());
  await user.click(trigger());
  return screen.findByRole("dialog", { name: "Start a sync now?" });
}

describe("sync now", () => {
  it("explains the wait, the last connection and the safety checks; sending off says nothing changes", async () => {
    const user = userEvent.setup();
    openOverview({ settings: { stocktrim_writes_enabled: false } });
    const dialog = await openDialog(user);
    expect(dialog).toHaveTextContent("starts the next time QuickBooks Web Connector connects, which can take a while. QuickBooks last connected 2 minutes ago.");
    expect(dialog).toHaveTextContent("Sending is paused, so this sync checks everything but won't change StockTrim.");
    expect(dialog).toHaveTextContent("If a safety check fails, nothing is sent.");
  });

  it("sending on names the StockTrim account and host that will be updated", async () => {
    const user = userEvent.setup();
    openOverview({ settings: { stocktrim_writes_enabled: true } });
    expect(await openDialog(user)).toHaveTextContent("If every safety check passes, this sync updates your StockTrim test account (api.example.test).");
    expect(writesSentence(true, "production", false, "api.example.test")).toMatch(/won't change StockTrim/);
    expect(writesSentence(true, "production", true, "api.stocktrim.example")).toBe("If every safety check passes, this sync updates your StockTrim account (api.stocktrim.example).");
    expect(writesSentence(false, "production", true)).toMatch(/Sending is paused/);
  });

  it("says so when QuickBooks has never connected", async () => {
    const user = userEvent.setup();
    openOverview({ overview: overview({ last_qbwc_contact: null, last_qbwc_contact_age_seconds: null }) });
    expect(await openDialog(user)).toHaveTextContent("QuickBooks hasn't connected yet.");
  });

  it("nothing is requested until the sync is confirmed", async () => {
    const user = userEvent.setup();
    openOverview(); // no POST handler: a request would fail the suite
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("a 202 navigates to the new sync", async () => {
    const user = userEvent.setup();
    server.use(http.post("*/api/v1/scheduler/run-now", started), ...detail);
    openOverview();
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Start sync" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Sync details" })).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent(`/runs/${CYCLE_ID}`);
  });

  it("a 409 closes the dialog; once the overview shows the running sync the button is disabled and progress is linked", async () => {
    const user = userEvent.setup();
    let posted = false;
    const idle = overview();
    const busy = overview({ running_cycle: { id: CYCLE_ID, since: new Date().toISOString(), phase: "reads_queued" } });
    server.use(
      http.post("*/api/v1/scheduler/run-now", () => {
        posted = true;
        return HttpResponse.json({ detail: "cycle_running" }, { status: 409 });
      }),
    );
    openOverview({ overviewNow: () => (posted ? busy : idle) });
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Start sync" }));
    expect(await screen.findByRole("heading", { level: 2, name: "Syncing now" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger()).toBeDisabled();
    expect(screen.getByRole("link", { name: "View progress" })).toHaveAttribute("href", `/runs/${CYCLE_ID}`);
  });

  it("after a 409 with nothing running any more, the button is enabled again", async () => {
    const user = userEvent.setup();
    server.use(http.post("*/api/v1/scheduler/run-now", () => HttpResponse.json({ detail: "cycle_running" }, { status: 409 })));
    openOverview();
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Start sync" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(trigger()).toBeEnabled());
  });

  it("a 403 explains that syncing is off; the button stays visible but disabled", async () => {
    const user = userEvent.setup();
    server.use(http.post("*/api/v1/scheduler/run-now", () => HttpResponse.json({ detail: "scheduler_disabled" }, { status: 403 })));
    openOverview();
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Start sync" }));
    expect(await screen.findByText("Syncing is turned off")).toBeInTheDocument();
    expect(trigger()).toBeDisabled();
  });

  it("knows up front when syncing is off", async () => {
    openOverview({ overview: overview({ scheduler: { ...overview().scheduler, enabled: false } }) });
    expect(await screen.findByText("Syncing is turned off")).toBeInTheDocument();
    expect(trigger()).toBeDisabled();
  });

  it("is disabled while an update runs, and so is the readiness check", async () => {
    server.use(http.get("*/api/v1/push/runs/:id", () => HttpResponse.json({ detail: "run_not_found" }, { status: 404 })));
    openOverview({ overview: overview({ running_push: { id: RUN_ID, since: new Date().toISOString(), phase: "step_started" } }) });
    expect(await screen.findByRole("link", { name: "View progress" })).toHaveAttribute("href", `/runs/push/${RUN_ID}`);
    expect(trigger()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Check readiness" })).toBeDisabled();
  });

  it("a network error keeps the dialog open with a retry that works", async () => {
    const user = userEvent.setup();
    let calls = 0;
    server.use(http.post("*/api/v1/scheduler/run-now", () => (++calls === 1 ? HttpResponse.error() : started())), ...detail);
    openOverview();
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Start sync" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Couldn't start the syncCheck your internet connection and try again.");
    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Sync details" })).toBeInTheDocument();
    expect(calls).toBe(2);
  });

  it("a server error asks to try again, without blaming the internet connection", async () => {
    const user = userEvent.setup();
    server.use(http.post("*/api/v1/scheduler/run-now", () => HttpResponse.json({ detail: "boom" }, { status: 500 })));
    openOverview();
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Start sync" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Try again in a moment.");
    expect(dialog).not.toHaveTextContent("internet");
  });

  it("dialog: focus moves inside, Escape closes it and focus returns to the button", async () => {
    const user = userEvent.setup();
    openOverview();
    const dialog = await openDialog(user);
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(trigger()).toHaveFocus());
  });
});
