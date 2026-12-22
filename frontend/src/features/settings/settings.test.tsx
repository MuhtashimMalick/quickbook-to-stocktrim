import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { openSettings } from "../../test/open";
import { renderApp } from "../../test/render";
import { http, HttpResponse, liveData, server, signedIn } from "../../test/server";

const SECRET = "https://hooks.example.test/services/T000/B000/XXXX";
const technical = () => screen.findByText("Server settings (read only)");

describe("settings", () => {
  it("shows every technical setting in plain words, closed by default", async () => {
    openSettings({
      settings: {
        environment: "production",
        stocktrim_writes_enabled: true,
        scheduler_enabled: true,
        scheduler_allow_production: false,
        sync_max_planned_calls: 2000,
        stocktrim_host: "api.stocktrim.example",
        stocktrim_max_rps: 5,
        read_jobs: ["customers", "vendors", "items", "unit_of_measure_sets"],
        sales_history_years: 3,
        negative_stock_policy: "as_is",
        alert_webhook_configured: true,
        status_email_enabled: true,
        history_retention_days: 90,
        qbwc_company_file_configured: true,
        po_writeback_enabled: false,
        po_writeback_company_file_configured: false,
        po_writeback_max_per_send: 25,
        po_qb_max_attempts: 5,
        version: "abc1234",
      },
    });
    expect((await technical()).closest("details")).not.toHaveAttribute("open");
    const dt = (name: string) => screen.getByText(name, { selector: "dt" }).nextElementSibling as HTMLElement;
    expect(dt("StockTrim account")).toHaveTextContent("Live");
    expect(dt("Sending to StockTrim")).toHaveTextContent("On");
    expect(dt("Automatic syncs")).toHaveTextContent("Allowed");
    expect(dt("Automatic syncs can update your live account")).toHaveTextContent("No");
    expect(dt("Safety limit (changes per sync)")).toHaveTextContent("2,000");
    expect(dt("StockTrim address")).toHaveTextContent("api.stocktrim.example");
    expect(dt("Speed limit (requests per second)")).toHaveTextContent("5");
    expect(dt("QuickBooks data read")).toHaveTextContent("Customers, Vendors, Inventory items, Units of measure");
    expect(dt("Sales history")).toHaveTextContent("3 years");
    expect(dt("Negative stock")).toHaveTextContent("Sent as is");
    expect(dt("Failure alerts")).toHaveTextContent("On");
    expect(dt("Daily status email")).toHaveTextContent("On");
    expect(dt("History kept")).toHaveTextContent("90 days");
    expect(dt("Version")).toHaveTextContent("abc1234");
    expect(screen.getByRole("main").textContent).not.toMatch(/SCHEDULER_|STOCKTRIM_|docker|as_is/);
  });

  it("sending and automatic syncs off read as such", async () => {
    openSettings();
    await technical();
    expect(screen.getByText("Sending to StockTrim", { selector: "dt" }).nextElementSibling).toHaveTextContent("Paused");
    expect(screen.getByText("Automatic syncs", { selector: "dt" }).nextElementSibling).toHaveTextContent("Turned off");
    expect(screen.getByText("Daily status email", { selector: "dt" }).nextElementSibling).toHaveTextContent("Off");
  });

  it("never shows a secret: alerts are only on/off and the address is a bare host name", async () => {
    openSettings({ settings: { alert_webhook_configured: true, stocktrim_host: "api.stocktrim.example" } });
    await technical();
    expect(document.body.textContent).not.toMatch(/https?:\/\//);
    expect(document.body.textContent).not.toContain(SECRET);
    expect(screen.queryByText(/signature|token/i)).not.toBeInTheDocument();
  });

  it("lists the users with their status and last sign-in", async () => {
    openSettings({
      settings: {
        users: [
          { username: "ada", is_active: true, last_login_at: "2026-11-18T09:15:00Z" },
          { username: "bob", is_active: false, last_login_at: null },
        ],
      },
    });
    const table = await screen.findByRole("table", { name: "Users" });
    const rows = within(table).getAllByRole("row");
    expect(rows[1]).toHaveTextContent(/ada\s*Active\s*18 Nov/);
    expect(rows[2]).toHaveTextContent(/bob\s*Disabled\s*Never/);
  });

  it("with no users it says users are added on the server, not a terminal", async () => {
    openSettings();
    expect(await screen.findByText("Users are added on the server.")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("docker");
  });

  it("a failed load offers a retry, and the schedule still works", async () => {
    server.use(http.get("*/api/v1/settings", () => HttpResponse.json({ detail: "boom" }, { status: 500 })), ...liveData(), ...signedIn());
    renderApp("/settings");
    expect(await screen.findByText("Couldn't load settings.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(await screen.findByLabelText("Time")).toBeInTheDocument();
  });
});

describe("settings page accessibility and motion", () => {
  it("every control has a visible label, the radio group has a legend, and live regions exist", async () => {
    openSettings();
    const group = await screen.findByRole("group", { name: "How often" });
    expect(group.tagName).toBe("FIELDSET");
    expect(screen.getByLabelText("Time")).toBeInTheDocument();
    expect(screen.getByLabelText("Time zone")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /Sync automatically/ })).toBeInTheDocument();
    expect(screen.getAllByRole("status").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("reduced motion: the page's children are in their final state at once", async () => {
    openSettings();
    const heading = await screen.findByRole("heading", { level: 1, name: "Settings" });
    for (const child of Array.from(heading.parentElement?.parentElement?.children ?? [])) {
      expect((child as HTMLElement).style.visibility).toBe("");
      expect((child as HTMLElement).style.opacity).toBe("");
    }
  });
});
