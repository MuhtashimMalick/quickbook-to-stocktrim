"""Screenshots of the web app for the client guide, then guide.html -> guide.pdf. Runs inside the pinned Playwright image (see README.md).

Read-only: every request other than login/refresh and the readiness check (POST /preflight) is aborted by a route guard, so nothing can be sent, saved or created.
Product codes, supplier and customer names, order numbers and amounts are blurred (CSS filter) before each shot; the header's account area is hidden.
The password comes from the environment (GUIDE_PW) and is never written anywhere."""
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

from playwright.sync_api import Page, Route, sync_playwright

# Caddy only serves a certificate for its own name ("localhost"), so that name is mapped to the Docker host (host.docker.internal) in the browser.
BASE = os.environ.get("GUIDE_BASE", "https://localhost:8443")
HOST_MAP = "--host-resolver-rules=MAP localhost host.docker.internal"
OUT = Path("/work/out")
ALLOWED_POST = ("/api/v1/auth/login", "/api/v1/auth/refresh", "/api/v1/preflight")
blocked: list[str] = []

BLUR_CSS = ".qb-blur{filter:blur(7px)!important;user-select:none!important}" \
    "header .ml-auto{display:none!important}html{scrollbar-width:none}"  # the account area (user menu, test pill) is never shown

# Blur every cell of a column whose header names sensitive data, plus the record links, the drawer's description and the order cards.
BLUR_JS = r"""
() => {
  const SENSITIVE = /^(item|items|supplier|suppliers|vendor|customer|customers|name|order|orders|reference|product|amount|value|total|unit price|quantity)$/i;
  const mark = (el) => el && el.classList.add('qb-blur');
  document.querySelectorAll('table').forEach((t) => {
    const heads = [...t.querySelectorAll('thead th')];
    heads.forEach((h, i) => {
      if (!SENSITIVE.test(h.textContent.trim())) return;
      t.querySelectorAll('tbody tr').forEach((r) => mark(r.children[i]));
    });
  });
  document.querySelectorAll('[data-entry-id]').forEach((b) => mark(b.closest('th,td') || b));
  document.querySelectorAll('[role=dialog] p.font-semibold').forEach((p) => {  // the StockTrim address in the Sync now box
    p.innerHTML = p.textContent.replace(/\(([^)]*)\)/, (m) => '<span class="qb-blur">' + m + '</span>');
  });
  document.querySelectorAll('[role=dialog]').forEach((d) => { if (d.querySelector('dt')) d.querySelectorAll('h2 + p').forEach(mark); });
  document.querySelectorAll('[role=dialog] dt').forEach((dt) => {
    if (/^(item|quickbooks id|quickbooks name|supplier|customer|order|name)$/i.test(dt.textContent.trim())) mark(dt.nextElementSibling);
  });
  document.querySelectorAll('[aria-label^="Order "] h3, [aria-label^="Order "] p, [aria-label^="Progress of order"] h3, [aria-label^="Select order"]').forEach(mark);
}
"""


def guard(route: Route) -> None:
    req = route.request
    path = req.url.split("//", 1)[1].split("/", 1)[-1]
    if req.method not in ("GET", "HEAD", "OPTIONS") and not any(("/" + path).startswith(p) for p in ALLOWED_POST):
        blocked.append(f"{req.method} /{path}")
        route.abort()
    else:
        route.fallback()


def _ago(**kw) -> str:
    return (datetime.now(timezone.utc) - timedelta(**kw)).isoformat()


def _slot(days_ago: int) -> datetime:
    """The scheduled 02:00 (UTC) slot `days_ago` days before the latest one that has passed."""
    now = datetime.now(timezone.utc)
    last = now.replace(hour=2, minute=0, second=0, microsecond=0)
    return (last if last <= now else last - timedelta(days=1)) - timedelta(days=days_ago)


def _cycle(i: int, status: str, reason: str | None, trigger: str, days: int, **_) -> dict:
    start = _slot(days)
    return {"id": f"00000000-0000-4000-8000-00000000000{i}", "status": status, "reason": reason, "trigger": trigger, "push_run_id": None, "summary": None,
            "started_at": start.isoformat(), "finished_at": (start + timedelta(minutes=14)).isoformat()}


# The local copy of the data is a dev database (syncing off, last sync weeks old, QuickBooks never connected). The guide shows a running system, so
# these GET responses are adjusted in the browser only: nothing is written anywhere, and the cycle list is a made-up illustration (no client data).
SYNCS = [_cycle(1, "done", None, "schedule", 0), _cycle(2, "done_with_failures", "push_done_with_failures", "schedule", 1),
         _cycle(3, "aborted", "read_timeout", "manual", 2), _cycle(4, "interrupted", "restart", "schedule", 3), _cycle(5, "done", None, "schedule", 4)]


def showcase(route: Route) -> None:
    path = route.request.url.split("?")[0].split("/api/v1", 1)[1]
    resp = route.fetch()
    if not resp.ok or path not in ("/overview", "/cycles", "/settings", "/schedule", "/po-writeback/preview"):
        return route.fulfill(response=resp)
    d = resp.json()
    if path == "/cycles":
        d = SYNCS
    elif path == "/overview":
        d["last_cycle"] = SYNCS[0]
        d["scheduler"].update(enabled=True, schedule_enabled=True, next_run_at=(_slot(-1)).isoformat())
        d.update(last_qbwc_contact=_ago(minutes=4), last_qbwc_contact_age_seconds=240, last_qbwc_auth_refused=None, running_cycle=None, running_push=None)
    elif path == "/settings":
        d.update(stocktrim_writes_enabled=True, scheduler_enabled=True, scheduler_allow_production=True, environment="production")
    elif path == "/schedule":
        d.update(enabled=True, ceiling_enabled=True, allow_production=True, next_runs=[{"utc": t, "local": t} for t in (_slot(-1 - k).isoformat() for k in range(3))])
    else:
        d["gates"] = {k: True for k in d["gates"]}
        d["target_label"] = None
        d["snapshot_age"] = 900
        for o in d["orders"]:
            o["warnings"] = [w for w in o["warnings"] if w != "snapshot_old"]
    route.fulfill(response=resp, json=d)


def settle(page: Page, ms: int = 700) -> None:
    page.wait_for_load_state("networkidle")
    page.wait_for_timeout(ms)


def shot(page: Page, name: str, full: bool = True, clip_to: str | None = None, height: int | None = None) -> None:
    page.add_style_tag(content=BLUR_CSS)  # CSP is bypassed by the context
    page.evaluate(BLUR_JS)
    page.wait_for_timeout(150)
    path = str(OUT / f"{name}.png")
    if clip_to and height:
        box = page.locator(clip_to).first.bounding_box()
        page.screenshot(path=path, clip={**box, "height": min(height, box["height"])})
    elif clip_to:
        page.locator(clip_to).first.screenshot(path=path)
    elif height:
        page.screenshot(path=path, full_page=True, clip={"x": 0, "y": 0, "width": 1200, "height": height})
    else:
        page.screenshot(path=path, full_page=full)
    print("shot", name)


def main() -> None:
    OUT.mkdir(exist_ok=True)
    user, pw = os.environ["GUIDE_USER"], os.environ["GUIDE_PW"]
    with sync_playwright() as p:
        browser = p.chromium.launch(args=[HOST_MAP])
        ctx =browser.new_context(viewport={"width": 1200, "height": 800}, device_scale_factor=2, ignore_https_errors=True, bypass_csp=True, reduced_motion="reduce", locale="en-GB")
        page = ctx.new_page()
        page.route("**/api/v1/**", showcase)
        page.route("**/api/v1/**", guard)  # registered last, so it runs first

        # 1. sign-in page, empty (nothing typed, so no username is shown)
        page.set_viewport_size({"width": 560, "height": 620})
        page.goto(f"{BASE}/login")
        page.wait_for_selector("form")
        settle(page)
        shot(page, "01-login", full=False)
        page.set_viewport_size({"width": 1200, "height": 800})

        page.fill("input[name=username]", user)
        page.fill("input[name=password]", pw)
        page.click("button[type=submit]")
        page.wait_for_selector("text=QuickBooks connection", timeout=30000)
        settle(page, 1500)

        # 2. overview
        shot(page, "02-overview", height=790)
        shot(page, "02a-status", clip_to="section[aria-label=Status]")
        shot(page, "02b-connection", clip_to="section:has(h2:text('QuickBooks connection')), div:has(> h2:text('QuickBooks connection'))")
        page.click("text=Sync now")
        page.wait_for_selector("[role=dialog]")
        settle(page, 400)
        shot(page, "03-sync-now", clip_to="[role=dialog]")
        page.click("[role=dialog] >> text=Cancel")
        page.wait_for_selector("[role=dialog]", state="detached")

        page.click("button:has-text('Check readiness')")
        page.wait_for_selector("[role=dialog]")
        settle(page, 400)
        shot(page, "04-readiness", clip_to="[role=dialog]", height=170)
        if os.environ.get("GUIDE_PREFLIGHT"):
            page.click("[role=dialog] >> text=Run check")
            page.wait_for_selector("[role=dialog] >> text=Run check", timeout=400000)  # button is disabled while it runs; wait for the report
            settle(page, 800)
            shot(page, "04a-readiness-result", full=False)
        page.keyboard.press("Escape")
        page.wait_for_selector("[role=dialog]", state="detached")

        # 3. history
        page.goto(f"{BASE}/runs")
        settle(page, 1200)
        shot(page, "05-history", height=490)

        # 4. issues
        page.goto(f"{BASE}/entries")
        settle(page, 1500)
        shot(page, "06-issues-empty")
        if page.locator("text=Show left-out records").count():  # a URL filter only
            page.click("text=Show left-out records")
            page.wait_for_selector("[data-entry-id]", timeout=20000)
            settle(page, 800)
        rows = page.locator("tbody tr")
        page.evaluate(BLUR_JS)
        bottom = rows.nth(min(5, rows.count() - 1)).bounding_box()
        page.screenshot(path=str(OUT / "06-issues.png"), full_page=True, clip={"x": 0, "y": 0, "width": 1200, "height": bottom["y"] + bottom["height"] + 24})
        print("shot 06-issues")
        shot(page, "06a-filters", clip_to="section:has(table), section:has([aria-label=Status])")
        row = page.locator("[data-entry-id]").first
        if row.count():
            row.click()
            page.wait_for_selector("[role=dialog]")
            settle(page, 600)
            shot(page, "07-issue-drawer", clip_to="[role=dialog]", height=620)
            page.keyboard.press("Escape")
            page.wait_for_selector("[role=dialog]", state="detached")

        # 5. purchase orders (reads StockTrim, can take a minute)
        page.goto(f"{BASE}/purchase-orders")
        page.wait_for_selector("text=Reading your approved orders", state="detached", timeout=180000)
        settle(page, 1200)
        shot(page, "08-purchase-orders", height=500)

        # 6. settings: the schedule panel only (users and server settings are never shown)
        page.goto(f"{BASE}/settings")
        settle(page, 1200)
        panel = "main > div > section:first-of-type, main section:has(h2:text('Schedule'))"
        shot(page, "09-settings-schedule", clip_to=panel)
        browser.close()
    print("blocked requests:", blocked or "none")


def pdf() -> None:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.goto("file:///work/guide.html")
        page.wait_for_load_state("networkidle")
        page.evaluate("document.fonts.ready")
        page.pdf(path=str(OUT / "guide.pdf"), format="A4", print_background=True, prefer_css_page_size=True)
        browser.close()
    print("pdf written")


def email_shot() -> None:
    """out/email.html (made by email_preview.py) -> out/10-email.png"""
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 680, "height": 800}, device_scale_factor=2)
        page.goto("file:///work/out/email.html")
        page.wait_for_load_state("networkidle")
        page.screenshot(path=str(OUT / "10-email.png"), full_page=True, clip={"x": 0, "y": 0, "width": 680, "height": 640})
        browser.close()
    print("shot 10-email")


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "all"
    if mode in ("all", "shots"):
        main()
    if mode in ("all", "email"):
        email_shot()
    if mode in ("all", "pdf"):
        pdf()
