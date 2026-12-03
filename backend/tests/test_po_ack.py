"""PO write-back stage 5: marking the StockTrim order Sent once QuickBooks has it. Fake StockTrim (orderDate required for Sent, as verified live), synthetic data only."""
import json
import time
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional
from urllib.parse import unquote

import httpx
import pytest
from fastapi.testclient import TestClient

from app.db import session_scope
from app.models import PoLink, SyncCycle
from app.po_writeback import ack
from app.po_writeback.ack import MAX_ATTEMPTS, Acknowledger
from app.stocktrim.target import stocktrim_target
from app.sync import engine

from .test_po_qb import LINKS, PO, H
from .test_po_writeback import add, line, link, po, seed, wire

LINES = [{"productId": "SKU1", "quantity": 5, "unitPrice": 2.5, "etaDate": "2026-12-20T00:00:00"}, {"productId": "BOXED", "quantity": 2}]
T0 = datetime(2026, 12, 3, 12, 0, tzinfo=timezone.utc)


class StockTrim:
    """Holds orders by clientReferenceNumber. `fail`: what the next POSTs do ('timeout' = done, then the answer is lost); `ignore`: 200 without changing."""

    def __init__(self, *orders: dict):
        self.orders = {o["clientReferenceNumber"]: o for o in orders}
        self.posts: list[dict] = []
        self.fail: list[Any] = []
        self.ignore = False
        self.calls = 0

    def __call__(self, req: httpx.Request) -> httpx.Response:
        self.calls += 1
        path = req.url.path
        if req.method == "GET" and path.startswith("/api/V2/PurchaseOrders/"):  # as observed: exact, any case, client reference OR referenceNumber
            wanted = unquote(path.rsplit("/", 1)[1]).casefold()
            found = next((o for key in ("clientReferenceNumber", "referenceNumber") for o in self.orders.values() if (o.get(key) or "").casefold() == wanted), None)
            return httpx.Response(200, json=found) if found else httpx.Response(404)
        if req.method == "GET" and path == "/api/PurchaseOrders":  # v1 as observed: does not find API-keyed orders by their referenceNumber
            return httpx.Response(404)
        assert req.method == "POST" and path == "/api/PurchaseOrders"
        body = json.loads(req.content)
        self.posts.append(body)
        what = self.fail.pop(0) if self.fail else None
        if isinstance(what, int):
            return httpx.Response(what, json={"title": "SENTINEL-error"})
        if body.get("status") == "Sent" and not body.get("orderDate"):
            return httpx.Response(400, json={"title": "OrderDate is required when Status is Sent"})
        stored = self.orders[body["clientReferenceNumber"]]
        if not self.ignore:
            stored.update({k: v for k, v in body.items() if k not in ("supplier", "purchaseOrderLineItems")})
        if what == "timeout":
            raise httpx.ReadTimeout("lost", request=req)
        return httpx.Response(200, json=stored)


class Ack:
    def __init__(self, make_env, *orders: dict, snapshot: bool = True, **link_values: Any):
        self.env = make_env()
        self.env.settings.stocktrim_writes_enabled = True
        self.env.settings.stocktrim_max_rps = 50
        self.st = StockTrim(*(orders or (po("PO-1", lines=[dict(x) for x in LINES]),)))
        wire(self.env, self.st)
        if snapshot:
            seed(("PurchaseOrder", "T1", {"TxnID": "T1", "RefNumber": "1042", "TxnNumber": "7", "TxnDate": "2026-12-02", "Other1": "ST:PO-1",
                                          "VendorRef": {"ListID": "V1"}, "PurchaseOrderLineRet": {"TxnLineID": "1", "ItemRef": {"ListID": "I1"}, "Quantity": "5"}}))
        self.id = add(link(stocktrim_target(self.env.settings), **{"status": "created", "qb_txn_id": "T1", "qb_ref_number": "1042", "qb_txn_date": date(2026, 12, 2), **link_values}))
        self.now = T0
        self.ack = Acknowledger(self.env.settings, {"transport": httpx.MockTransport(self.st), "max_attempts": 1}, clock=lambda: self.now)

    def run(self, after: timedelta = timedelta()) -> PoLink:
        self.now += after
        self.ack.run_once()
        with session_scope() as s:
            return s.get(PoLink, self.id)


def test_success_posts_once_as_read_with_order_date_and_number(make_env):
    t = Ack(make_env)
    row = t.run()
    assert (row.status, row.st_error_code, row.st_attempts) == ("stocktrim_sent", None, 0) and row.stocktrim_sent_at == T0
    (body,) = t.st.posts
    assert body == {"clientReferenceNumber": "PO-1", "supplier": {"supplierCode": "Acme"}, "status": "Sent", "orderDate": "2026-12-02T00:00:00Z", "referenceNumber": "1042",
                    "purchaseOrderLineItems": [{"productId": "SKU1", "quantity": 5.0, "unitPrice": 2.5, "etaDate": "2026-12-20T00:00:00Z"}, {"productId": "BOXED", "quantity": 2.0}]}
    calls = t.st.calls
    t.run(timedelta(days=1))
    assert t.st.calls == calls  # done: never looked at again
    out = t.env.client.get(LINKS, headers=H).json()["links"][0]
    assert (out["status"], out["st_error_code"], out["st_next_attempt_at"]) == ("stocktrim_sent", None, None)


def test_shared_quickbooks_number_is_suffixed_like_the_sync(make_env):
    t = Ack(make_env)
    seed_other = {"TxnID": "T2", "RefNumber": "1042", "TxnNumber": "8"}
    from app.models import QBRecord  # noqa: PLC0415
    with session_scope() as s:
        s.add(QBRecord(entity="PurchaseOrder", qb_id="T2", payload=seed_other))
    t.run()
    assert t.st.posts[0]["referenceNumber"] == "1042-7"


def test_500_backs_off_then_succeeds(make_env):
    t = Ack(make_env)
    t.st.fail = [500]
    row = t.run()
    assert (row.status, row.st_error_code, row.st_attempts, row.st_next_attempt_at) == ("created", "stocktrim_unavailable", 1, T0 + timedelta(minutes=1))
    t.run(timedelta(seconds=30))
    assert len(t.st.posts) == 1  # not due
    assert t.run(timedelta(seconds=30)).status == "stocktrim_sent" and len(t.st.posts) == 2


def test_timeout_after_success_is_not_posted_again(make_env):
    t = Ack(make_env)
    t.st.fail = ["timeout"]
    assert t.run().status == "created"
    row = t.run(timedelta(minutes=1))
    assert (row.status, row.st_error_code) == ("stocktrim_sent", None) and len(t.st.posts) == 1 and len(t.st.orders) == 1


def test_400_backoff_steps_and_gives_up(make_env):
    t = Ack(make_env)
    t.st.fail = [400] * (MAX_ATTEMPTS + 5)
    waits, after = [], timedelta()
    for _ in range(MAX_ATTEMPTS):
        row = t.run(after)
        after = timedelta(hours=3)
        waits.append(row.st_next_attempt_at and (row.st_next_attempt_at - t.now) // timedelta(minutes=1))
    assert waits == [1, 5, 30, *[120] * (MAX_ATTEMPTS - 4), None]
    assert (row.status, row.st_error_code, row.st_attempts) == ("created", "stocktrim_rejected", MAX_ATTEMPTS)
    t.run(timedelta(days=30))
    assert len(t.st.posts) == MAX_ATTEMPTS


def test_404_is_recorded_and_stops(make_env):
    t = Ack(make_env, po("OTHER"))
    row = t.run()
    assert (row.status, row.st_error_code, row.st_next_attempt_at) == ("created", "stocktrim_po_missing", None)
    calls = t.st.calls
    t.run(timedelta(days=2))
    assert t.st.calls == calls and not t.st.posts


def nightly_number(t: "Ack") -> Optional[str]:
    """The referenceNumber the nightly sync would send for PO-1 now."""
    return dict(engine.build_plan(t.env.settings, ("purchase_orders",)).plan.purchase_orders)["PO-1"].reference_number


@pytest.mark.parametrize("status", ["Sent", "Received"])
def test_already_sent_is_not_posted_and_a_free_number_is_left_to_the_nightly_sync(make_env, status):
    t = Ack(make_env, {**po("PO-1"), "status": status})
    assert nightly_number(t) is None  # `created`: not yet checked
    row = t.run()
    assert (row.status, row.st_error_code) == ("stocktrim_sent", None) and not t.st.posts
    assert nightly_number(t) == "1042"


def test_already_sent_with_a_taken_number_warns_and_the_sync_never_sends_it(make_env):
    t = Ack(make_env, {**po("PO-1"), "status": "Sent"}, {**po("UI-9"), "referenceNumber": "1042"})
    row = t.run()
    assert (row.status, row.st_error_code) == ("stocktrim_sent", "stocktrim_reference_in_use") and not t.st.posts
    assert nightly_number(t) is None


def test_another_order_answering_to_our_reference_is_not_reported_as_missing(make_env):
    t = Ack(make_env, {**po("UI-9"), "referenceNumber": "PO-1"})
    row = t.run()
    assert (row.status, row.st_error_code) == ("created", "stocktrim_update_failed") and row.st_next_attempt_at and not t.st.posts


def test_reference_number_in_use_is_left_out_with_a_warning(make_env):
    t = Ack(make_env, po("PO-1"), {**po("UI-9"), "referenceNumber": "1042"})
    row = t.run()
    assert (row.status, row.st_error_code) == ("stocktrim_sent", "stocktrim_reference_in_use") and "referenceNumber" not in t.st.posts[0]


def test_our_own_order_already_holding_the_number_is_not_in_use(make_env):
    t = Ack(make_env, {**po("PO-1"), "referenceNumber": "1042"})
    row = t.run()
    assert (row.status, row.st_error_code) == ("stocktrim_sent", None) and t.st.posts[0]["referenceNumber"] == "1042"


def test_read_back_not_sent_is_a_failure(make_env):
    t = Ack(make_env)
    t.st.ignore = True
    row = t.run()
    assert (row.status, row.st_error_code, row.st_attempts) == ("created", "stocktrim_not_marked", 1)


def test_order_missing_from_the_snapshot_is_not_written(make_env):
    t = Ack(make_env, snapshot=False)
    assert t.run().st_error_code == "qb_order_not_in_snapshot" and not t.st.posts


@pytest.mark.parametrize("values", [
    {"status": "failed", "error_code": "po_deleted"}, {"status": "pending"}, {"status": "sent_to_qb"}, {"status": "stocktrim_sent"},
    {"error_code": "qb_marker_mismatch"}, {"error_code": "qb_vendor_mismatch"}, {"error_code": "qb_duplicate_marker"}])
def test_rows_that_are_never_acknowledged(make_env, values):
    t = Ack(make_env, **values)
    t.run()
    assert t.st.calls == 0


def test_writes_off_and_other_target_do_nothing(make_env):
    t = Ack(make_env)
    t.env.settings.stocktrim_writes_enabled = False
    t.run()
    t.env.settings.stocktrim_writes_enabled = True
    t.env.settings.stocktrim_environment = "production"  # the row belongs to the test account
    t.run()
    assert t.st.calls == 0


def test_nothing_happens_while_syncing(make_env):
    t = Ack(make_env)
    with session_scope() as s:
        s.add(SyncCycle(trigger="manual", status="running"))
    assert t.run().status == "created" and t.st.calls == 0


@pytest.mark.parametrize("change", ["deleted", "syncing"])
def test_last_look_before_the_post(make_env, monkeypatch, change):
    """A CLI delete or a sync that starts during the reads: nothing is posted and no attempt is counted."""
    t = Ack(make_env)
    real = ack._reference_number

    def meanwhile(*a: Any) -> Optional[str]:
        with session_scope() as s:
            if change == "deleted":
                row = s.get(PoLink, t.id)
                row.status, row.error_code = "failed", "po_deleted"
            else:
                s.add(SyncCycle(trigger="manual", status="running"))
        return real(*a)

    monkeypatch.setattr(ack, "_reference_number", meanwhile)
    assert t.run().st_attempts == 0 and not t.st.posts


def test_send_to_quickbooks_then_stocktrim_is_marked(make_env):
    """The real path: the add confirms the order (TxnDate and snapshot come from it), the loop does the rest."""
    t = PO(make_env, [po("PO-1", id=11, lines=[line("SKU1", 5, 2.5)])])
    t.queued("PO-1")
    ack._wake.clear()
    t.run()
    assert ack._wake.is_set()  # the end of the update wakes the loop
    st = StockTrim(po("PO-1", lines=[line("SKU1", 5, 2.5)]))
    Acknowledger(t.env.settings, {"transport": httpx.MockTransport(st), "max_attempts": 1}).run_once()
    assert t.link().status == "stocktrim_sent"
    assert (st.posts[0]["referenceNumber"], st.posts[0]["orderDate"]) == (t.orders_in_qb()[0]["RefNumber"], "2026-12-03T00:00:00Z")


def test_loop_runs_with_the_app_and_stops_promptly(make_env):
    env = make_env()
    env.settings.stocktrim_writes_enabled = True
    with TestClient(env.app):
        assert env.app.state.acknowledger.running
        started = time.monotonic()
    assert not env.app.state.acknowledger.running and time.monotonic() - started < 5
    off = make_env()
    with TestClient(off.app):
        assert not off.app.state.acknowledger.running
