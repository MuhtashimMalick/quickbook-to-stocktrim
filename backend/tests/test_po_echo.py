"""PO write-back stage 3, no echo: a QuickBooks PO that started in StockTrim (po_link's TxnID, or the 'ST:' marker in Other1 backed by a po_link row) is synced under
StockTrim's own reference. With neither, the purchase-order plan must stay byte-identical (this path is live)."""
import ast
import json
import uuid
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import delete, func, select, update

import app
from app import jobs
from app.db import session_scope
from app.models import PoLink, PushedItem, PushExclusion, QBRecord
from app.po_writeback.identity import PoLinkRef
from app.po_writeback.states import link_refs
from app.quickbooks.tasks import READ_JOB_TYPES
from app.stocktrim.target import stocktrim_target
from app.sync import engine
from app.sync.mappers import PushPlan, po_identities, purchase_orders

from .test_push import finish, go, items, mk, resume
from .test_push_orders import ROWS, STEPS, Fake13, edit_order, po_line
from .test_push_orders import po as order
from .test_push_stage10 import ALL, dry
from .test_scheduler import H

SKUS = {"I1": "P1", "I2": "P2", "I4": "P4"}
SUPPLIERS = {"V1": "SUPA", "V2": "SUPB"}


def po(txn: str, vendor: str = "V1", lines: Any = None, **kw: Any) -> dict:
    """Fixed dates: GOLDEN depends on every value."""
    return {"TxnID": txn, "TxnNumber": txn[1:], "RefNumber": f"R-{txn}", "TxnDate": "2026-06-07", "ExpectedDate": "2026-06-20", "TimeCreated": f"2026-06-07T10:00:{int(txn[1:]) % 60:02d}+00:00",
            "VendorRef": {"ListID": vendor}, "IsManuallyClosed": "false", "IsFullyReceived": "false", "PurchaseOrderLineRet": lines or [po_line("1", "I1", "5", "0")], **kw}


# no usable marker anywhere: other text in Other1, an empty marker, an invalid reference and 'QB-' references are all ignored
GOLDEN_POS = [
    po("T1", lines=[po_line("1", "I1", "10", "4"), po_line("2", "I2", "3", "3"), po_line("3", "X1", "1", "0"), po_line("4", "I1", "2", "0", "2.345")]),
    po("T2", "V2", [po_line("1", "I4", "5", "5")], IsFullyReceived="true", Other1="call first"),
    po("T3", lines=[po_line("1", "I2", "8", "2")], IsManuallyClosed="true", Other1="ST:"),
    po("T4", "V9", Other1="ST:has space"),
    po("T5", lines=[po_line("1", "I1", "3", "3")], Other1="ST:QB-T1"),
    po("T6", RefNumber="100", Other1="st:qb-T1"),
    po("T7", RefNumber="100 "),
]
GOLDEN = "4f46743081d1c624e7fb4555f9a22dda77311131966ba6ce4c41be7a0de9a595"  # computed with the code BEFORE this stage


def plan(pos: list[dict], *links: PoLinkRef) -> dict[str, Any]:
    return dict(purchase_orders(pos, SKUS, SUPPLIERS, links=links)[0])


def refs(pos: list[dict], *links: PoLinkRef) -> dict[str, Any]:
    return {k: r.reference_number for k, r in plan(pos, *links).items()}


# ---- mapper ------------------------------------------------------------------------------------

def test_without_links_or_markers_the_plan_is_byte_identical_to_before():
    skipped: list = []
    txns: dict = {}
    out, st = purchase_orders(GOLDEN_POS, SKUS, SUPPLIERS, skipped, txn_ids=txns)
    assert engine.plan_fingerprint(PushPlan(purchase_orders=out), ["purchase_orders"]) == GOLDEN  # keys + payload hashes
    assert [(k, r.reference_number) for k, r in out] == [("QB-T1", "R-T1"), ("QB-T2", "R-T2"), ("QB-T3", "R-T3"), ("QB-T6", "100-6"), ("QB-T7", "100 -7")]
    assert st == {"lines_non_product": 1, "sent": 3, "received": 2, "vendor_not_pushed": 1, "no_lines": 1}
    assert [x.key for x in skipped] == ["QB-T1:3", "QB-T4", "QB-T5"] and txns == {k: k[3:] for k, _ in out}
    # a link that matches nothing in this snapshot changes nothing either
    assert purchase_orders(GOLDEN_POS, SKUS, SUPPLIERS, links=[PoLinkRef("PO-1")])[0] == out


def test_a_linked_or_marked_order_is_sent_under_the_stocktrim_reference():
    lines = [po_line("1", "I1", "10", "4"), po_line("2", "X1", "1", "0")]
    for marker in ("ST:PO-Ab1", "st:po-ab1"):  # a marker without a po_link row is ignored
        assert set(plan([po("T1", lines=lines, Other1=marker)])) == {"QB-T1"} == set(plan([po("T1", lines=lines, Other1=marker)], PoLinkRef("PO-other")))
    for pos, link in (([po("T1", lines=lines)], [PoLinkRef("PO-Ab1", "T1", "R-T1")]),  # TxnID known
                      ([po("T1", lines=lines, Other1="st:po-ab1")], [PoLinkRef("PO-Ab1")]),  # between the add and the TxnID: marker, casing from po_link
                      ([po("T1", lines=lines, Other1="ST:PO-Ab1")], [PoLinkRef("PO-Ab1")])):
        skipped: list = []
        txns: dict = {}
        out, _ = purchase_orders(pos, SKUS, SUPPLIERS, skipped, link, txns)
        (key, req), = out
        assert key == req.client_reference_number == "PO-Ab1" and txns == {"PO-Ab1": "T1"} and [x.key for x in skipped] == ["PO-Ab1:2"]
        assert (req.status, req.purchase_order_line_items[0].quantity, req.reference_number) == ("Sent", 6, "R-T1")
    done = plan([po("T1", lines=lines, IsFullyReceived="true", Other1="ST:PO-1")], PoLinkRef("PO-1"))["PO-1"]
    assert (done.status, done.purchase_order_line_items[0].quantity) == ("Received", 10)


def test_one_quickbooks_order_per_stocktrim_reference():
    original, copy, third = po("T1", Other1="ST:PO-1"), po("T2", Other1="st:po-1"), po("T3", Other1="ST:PO-1")
    row = PoLinkRef("PO-1")
    for pos in ([original, copy, third], [third, copy, original]):  # no TxnID in po_link: the first created, whatever the order of the snapshot
        assert set(plan(pos, row)) == {"PO-1", "QB-T2", "QB-T3"} and po_identities(pos, [row])["T1"].client_ref == "PO-1"
    # compared as instants, not as text: 01:30-05:00 (06:30Z) is later than 01:45-04:00 (05:45Z)
    dst = [po("T1", Other1="ST:PO-1", TimeCreated="2026-11-01T01:30:00-05:00"), po("T2", Other1="ST:PO-1", TimeCreated="2026-11-01T01:45:00-04:00")]
    assert po_identities(dst, [row])["T2"].client_ref == "PO-1"
    link = PoLinkRef("PO-1", "T2", None)
    assert po_identities([original, copy], [link])["T2"].client_ref == "PO-1" and set(plan([original, copy], link)) == {"PO-1", "QB-T1"}
    assert set(plan([original, third], link)) == {"QB-T1", "QB-T3"}  # the linked order was deleted: no copy takes its place
    assert set(plan([po("T1", "V9", Other1="ST:PO-1"), copy], row)) == {"QB-T2"}  # a skipped original still owns the reference
    # the TxnID wins over whatever the marker says now, and the other reference is then free for its own order
    assert set(plan([po("T1", Other1="ST:PO-2"), po("T2", Other1="ST:PO-2")], PoLinkRef("PO-1", "T1"), PoLinkRef("PO-2"))) == {"PO-1", "PO-2"}


def test_reference_numbers_never_merge_and_a_recorded_number_survives_a_rename():
    ours, plain = po("T1", RefNumber="100", Other1="ST:PO-1"), po("T2", RefNumber="100")
    assert refs([ours, plain], PoLinkRef("PO-1")) == {"PO-1": "100-1", "QB-T2": "100-2"}
    link = PoLinkRef("PO-1", "T1", "100")
    renamed = po("T1", RefNumber="777")
    assert refs([renamed], link) == {"PO-1": "100"}
    assert refs([renamed, plain], link) == {"PO-1": "100-1", "QB-T2": "100-2"}  # an ordinary order that takes the recorded number does not merge
    assert refs([renamed, po("T2", RefNumber="777")], link) == {"PO-1": "100", "QB-T2": "777"}  # the new name is not ours in StockTrim
    assert refs([plain], link) == {"QB-T2": "100-2"}  # deleted in QuickBooks: StockTrim keeps its PO, so the number stays taken
    assert refs([ours], PoLinkRef("PO-1", "T1", None)) == {"PO-1": "100"}


# ---- engine ------------------------------------------------------------------------------------

ECHO = [("PurchaseOrder", "E1", order("E1", "V1", [po_line("1", "I1", "4", "1"), po_line("2", "X1", "1", "0")], Other1="ST:po-77", TxnNumber="1")),
        ("PurchaseOrder", "E2", order("E2", "V1", [po_line("1", "I4", "2", "0")], Other1="ST:PO-88", TxnNumber="2")),
        ("PurchaseOrder", "E3", order("E3", "V1", [po_line("1", "I4", "1", "0")], Other1="ST:PO-55", TxnNumber="3"))]  # marker without a po_link row


def add_link(env, ref: str, status: str, txn: str | None = None, number: str | None = None) -> None:
    with session_scope() as s:
        s.add(PoLink(target=stocktrim_target(env.settings), st_client_ref=ref, qb_other1=f"ST:{ref}", status=status, qb_txn_id=txn, qb_ref_number=number,
                     payload_hash="a" * 64, request_id=uuid.uuid4(), requested_by="t"))


def ledger() -> dict[str, str]:
    with session_scope() as s:
        return dict(s.execute(select(PushedItem.key, PushedItem.ref).where(PushedItem.entity == "purchase_order")).tuples().all())


def test_sync_ledger_exclusions_views_and_a_deleted_linked_order(clean_db, tmp_path):
    fake = Fake13()
    env = mk(clean_db, tmp_path, fake, rows=ROWS)
    assert finish(env, go(env, (*ALL, *STEPS)).json()["run_id"])["status"] == "done"
    with session_scope() as s:  # the orders arrive after the first load, as they do in production
        s.add_all(QBRecord(entity=e, qb_id=i, payload=p) for e, i, p in ECHO)
    add_link(env, "PO-77", "stocktrim_sent", "E1", "R-E1")
    add_link(env, "PO-88", "sent_to_qb")
    def foreign(*refs: str) -> int:
        fake.po_store.update({ref: {"status": "Approved"} for ref in refs})  # forecast POs already in StockTrim that we have not pushed
        return {w["code"]: w["count"] for w in dry(env, STEPS)["verdict"]["warnings"]}.get("purchase_orders_present", 0)

    assert foreign("PO-77", "PO-88") == 0  # both in po_link
    assert foreign("PO-55") == 1  # only marked on a QuickBooks order: foreign
    assert foreign("PO-99") == 2  # neither: foreign, as before
    del fake.po_store["PO-55"], fake.po_store["PO-99"]

    out = finish(env, go(env, STEPS).json()["run_id"])
    assert out["status"] == "done" and out["counts"] == {"purchase_order": {"done": 3}}, out
    assert {"PO-77", "PO-88", "QB-E3"} <= set(fake.po_store) and not {"QB-E1", "QB-E2", "PO-55", "po-77"} & set(fake.po_store)
    assert fake.po_store["PO-77"]["status"] == "Sent" and fake.po_store["PO-77"]["referenceNumber"] == "R-E1"
    assert ledger()["PO-77"] == "E1" and ledger()["PO-88"] == "E2" and ledger()["QB-O1"] == "O1"
    assert {(i.key, i.ref) for i in items("purchase_order") if i.run_id == uuid.UUID(out["run_id"])} == {("PO-77", "E1"), ("PO-88", "E2"), ("QB-E3", "E3")}
    with session_scope() as s:
        assert s.scalar(select(PushExclusion.ref).where(PushExclusion.run_id == uuid.UUID(out["run_id"]), PushExclusion.key == "PO-77:2")) == "E1"
    entry = env.get(f"/api/v1/push/runs/{out['run_id']}/entries?key=PO-77:2").json()["items"][0]
    assert entry["qb_label"] == "R-E1"
    assert env.get(f"/api/v1/push/runs/{out['run_id']}/entries.csv").status_code == 200
    assert finish(env, go(env, STEPS).json()["run_id"])["counts"] == {}  # stable: nothing to resend

    with session_scope() as s:  # deleted in QuickBooks
        s.execute(delete(QBRecord).where(QBRecord.entity == "PurchaseOrder", QBRecord.qb_id == "E1"))
    d = dry(env, STEPS)
    assert d["plan"]["purchase_orders"]["linked_missing"] == 1 and d["planned_calls"] == 0
    assert d["sync"]["purchase_orders"]["vanished"] == 1 and d["sync"]["purchase_orders"]["vanished_list_ids"] == ["E1"]
    assert d["sync"]["purchase_orders"]["linked_missing_list_ids"] == ["E1"]
    posts = sum(fake.po_posts.values())
    after = finish(env, go(env, STEPS).json()["run_id"])
    assert after["status"] == "done" and sum(fake.po_posts.values()) == posts and ledger()["PO-77"] == "E1"
    assert after["summary"]["sync"]["purchase_orders"]["linked_missing"] == 1
    with session_scope() as s:
        assert s.scalar(select(func.count()).select_from(PoLink)) == 2 and not s.scalar(select(QBRecord.id).where(QBRecord.qb_id == "E1"))


@pytest.mark.parametrize("code,status,trusted", [("qb_vendor_mismatch", "failed", False), ("qb_duplicate_marker", "failed", False),
                                                 ("qb_duplicate_marker", "pending", False), ("qb_attempts_exhausted", "failed", True), (None, "failed", True)])
def test_a_marker_found_on_a_wrong_order_is_ignored(env, code, status, trusted):
    with session_scope() as s:
        s.add(PoLink(target="t", st_client_ref="PO-1", qb_other1="ST:PO-1", status=status, error_code=code, payload_hash="a" * 64, request_id=uuid.uuid4(), requested_by="x"))
    with session_scope() as s:
        links = link_refs(s, "t")  # what both the sync plan and the pre-flight read
    assert links == ([PoLinkRef("PO-1", hold_number=True)] if trusted else [])
    assert list(plan([po("T1", Other1="ST:PO-1")], *links)) == (["PO-1"] if trusted else ["QB-T1"])


def test_links_of_another_stocktrim_account_are_ignored(clean_db, tmp_path):
    fake = Fake13()
    env = mk(clean_db, tmp_path, fake, rows=ROWS)
    assert finish(env, go(env, (*ALL, *STEPS)).json()["run_id"])["status"] == "done"
    edit_order("PurchaseOrder", "O2", Other1="ST:PO-2")
    before = engine.build_plan(env.settings, STEPS).plan.purchase_orders
    add_link(env, "PO-1", "created", "O1", "X")
    add_link(env, "PO-2", "pending")  # backs O2's marker, but on another account
    with session_scope() as s:
        s.execute(update(PoLink).values(target="other"))
    assert engine.build_plan(env.settings, STEPS).plan.purchase_orders == before
    fake.po_store["PO-2"] = {"status": "Approved"}
    assert {w["code"]: w["count"] for w in dry(env, STEPS)["verdict"]["warnings"]}["purchase_orders_present"] == 1
    with session_scope() as s:
        s.execute(update(PoLink).where(PoLink.st_client_ref == "PO-1").values(target=stocktrim_target(env.settings), status="failed"))
    assert engine.build_plan(env.settings, STEPS).plan.purchase_orders == before  # only a created / stocktrim_sent row's TxnID counts


def po_keys(env) -> list[str]:
    return [k for k, _ in engine.build_plan(env.settings, STEPS).plan.purchase_orders]


def test_a_hand_typed_marker_keeps_the_qb_key_and_a_link_learning_its_txn_id_keeps_the_key(clean_db, tmp_path):
    env = mk(clean_db, tmp_path, Fake13(), rows=ROWS)
    assert finish(env, go(env, (*ALL, *STEPS)).json()["run_id"])["status"] == "done"
    edit_order("PurchaseOrder", "O1", Other1="ST:PO-5")  # typed by hand onto an order already sent as QB-O1
    assert po_keys(env) == ["QB-O1", "QB-O2", "QB-O3"] and dry(env, STEPS)["sync"]["purchase_orders"]["vanished"] == 0
    add_link(env, "PO-5", "pending")
    assert po_keys(env) == ["PO-5", "QB-O2", "QB-O3"]
    with session_scope() as s:
        s.execute(update(PoLink).values(status="created", qb_txn_id="O1", qb_ref_number="999"))
    (key, req), *_ = engine.build_plan(env.settings, STEPS).plan.purchase_orders
    assert (key, req.reference_number) == ("PO-5", None)  # the number waits until StockTrim has been checked
    with session_scope() as s:
        s.execute(update(PoLink).values(status="stocktrim_sent"))
    (key, req), *_ = engine.build_plan(env.settings, STEPS).plan.purchase_orders
    assert (key, req.client_reference_number, req.reference_number) == ("PO-5", "PO-5", "999")


class FailingPOs(Fake13):
    def __call__(self, req: httpx.Request) -> httpx.Response:
        if req.method == "POST" and req.url.path == "/api/PurchaseOrders":
            return httpx.Response(500, content=json.dumps({}))
        return super().__call__(req)


def test_resume_is_refused_when_a_link_appears_mid_run(clean_db, tmp_path):
    env = mk(clean_db, tmp_path, FailingPOs(), rows=ROWS)
    edit_order("PurchaseOrder", "O1", Other1="ST:PO-5")
    run_id = finish(env, go(env, (*ALL, *STEPS)).json()["run_id"])["run_id"]
    add_link(env, "PO-5", "sent_to_qb")
    assert resume(env, run_id, 409).json()["detail"] == "plan_fingerprint_mismatch"


# ---- isolation ---------------------------------------------------------------------------------

def test_a_full_cycle_never_writes_to_quickbooks_or_po_link(clean_db, tmp_path):
    h = H(clean_db, tmp_path, rows=[*ROWS, *ECHO], fake=Fake13())
    h.baseline()
    row = h.cycle()
    assert row.status == "done", (row.reason, row.summary)
    assert {"QB-E1", "QB-E2", "QB-E3"} <= set(h.fake.po_store) and not {"po-77", "PO-88", "PO-55"} & set(h.fake.po_store)  # markers without a po_link row
    assert {j.job_type for j in jobs.list_jobs(limit=500)} <= set(READ_JOB_TYPES)
    with session_scope() as s:
        assert s.scalar(select(func.count()).select_from(PoLink)) == 0


def test_the_scheduler_and_the_engine_cannot_reach_a_po_send_path():
    root = Path(app.__file__).parent
    for name in ("scheduler.py", "sync/engine.py", "sync/mappers.py", "preflight/report.py", "po_writeback/states.py", "po_writeback/identity.py"):
        used: set[str] = set()
        for node in ast.walk(ast.parse((root / name).read_text(encoding="utf-8"))):
            if isinstance(node, ast.ImportFrom):
                used |= {f"{node.module or ''}.{a.name}" for a in node.names}
            elif isinstance(node, ast.Import):
                used |= {a.name for a in node.names}
        bad = {u for u in used if "po_writeback" in u and not {"identity", "states"} & set(u.split("."))}
        if name.startswith("po_writeback/"):
            bad = {u for u in used if u.split(".")[0] in ("service", "send")}
        assert not bad, (name, bad)


@pytest.mark.parametrize("status,st_error,sent", [("stocktrim_sent", None, True), ("stocktrim_sent", "stocktrim_reference_in_use", False),
                                                  ("created", None, False), ("created", "stocktrim_unavailable", False), ("failed", None, False)])
def test_the_number_of_a_stocktrim_order_is_sent_only_once_checked(env, status, st_error, sent):
    with session_scope() as s:
        s.add(PoLink(target="t", st_client_ref="PO-1", qb_other1="ST:PO-1", status=status, qb_txn_id="T1", qb_ref_number="R-1", st_error_code=st_error,
                     payload_hash="a" * 64, request_id=uuid.uuid4(), requested_by="x"))
    with session_scope() as s:
        links = link_refs(s, "t")
    out = plan([po("T1", Other1="ST:PO-1"), po("T2")], *links)
    assert (out["PO-1"].reference_number is not None) is sent and out["QB-T2"].reference_number  # ordinary orders are unaffected
    assert ("referenceNumber" in out["PO-1"].payload()) is sent
