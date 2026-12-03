import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderApp } from "../test/render";
import { http, HttpResponse, liveData, me, server, signedIn, token } from "../test/server";

const header = () => within(screen.getByRole("banner"));

describe("app shell", () => {
  it("renders landmarks, a skip link, five sections and one h1", async () => {
    server.use(...signedIn());
    renderApp("/");
    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("main")).toHaveAttribute("id", "main");
    const links = within(screen.getByRole("navigation", { name: "Main" })).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual(["Overview", "Purchase orders", "History", "Issues", "Settings"]);
    expect(links[0]).toHaveAttribute("aria-current", "page");
    expect(header().getByText("StockTrim Sync")).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe("Overview · StockTrim Sync"));
    expect(screen.getByRole("link", { name: "Skip to main content" })).toHaveAttribute("href", "#main");
  });

  it("a live account that sends shows no extra label at all", async () => {
    server.use(...signedIn({ environment: "production", stocktrim_writes_enabled: true }));
    renderApp("/");
    await screen.findByRole("button", { name: /ada/ });
    await screen.findByRole("button", { name: "Sync now" });
    expect(header().queryByText("Test account")).not.toBeInTheDocument();
    expect(header().queryByText("Sending paused")).not.toBeInTheDocument();
  });

  it("a test account with sending off says both", async () => {
    server.use(...signedIn());
    renderApp("/");
    expect(await screen.findByText("Test account")).toBeInTheDocument();
    expect(header().getByText("Sending paused")).toBeInTheDocument();
  });

  it("treats anything that is not exactly 'test' as the live account", async () => {
    server.use(...signedIn({ environment: "staging" as "test" }));
    renderApp("/");
    expect(await screen.findByText("Sending paused")).toBeInTheDocument();
    expect(screen.queryByText("Test account")).not.toBeInTheDocument();
  });

  it("claims nothing when the settings cannot be loaded, and says so", async () => {
    server.use(
      http.post("*/api/v1/auth/refresh", () => HttpResponse.json(token("t1"))),
      http.get("*/api/v1/auth/me", () => HttpResponse.json(me())),
      http.get("*/api/v1/settings", () => HttpResponse.json({ detail: "boom" }, { status: 500 })),
      ...liveData(),
    );
    renderApp("/");
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load settings.");
    expect(header().queryByText("Test account")).not.toBeInTheDocument();
    expect(header().queryByText("Sending paused")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sync now" })).toBeDisabled();
  });

  it("sends the old operations address to settings", async () => {
    server.use(...signedIn());
    renderApp("/operations");
    expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent("/settings");
  });

  it("shows a 404 page inside the shell", async () => {
    server.use(...signedIn());
    renderApp("/nowhere");
    expect(await screen.findByRole("heading", { level: 1, name: "Page not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to overview" })).toHaveAttribute("href", "/");
  });
});
