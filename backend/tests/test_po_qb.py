"""PO write-back stage 4: the QuickBooks add / get / delete jobs and send / retry / cancel. Fake Web Connector + fake QuickBooks, mocked StockTrim, synthetic data.
The point of most tests: in every doubtful or refused case NO PurchaseOrderAddRq / TxnDelRq ever reaches QuickBooks."""
import re
import threading
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

import pytest
from qbwc_kit import soap
from sqlalchemy import func, select

from app import cli, jobs
from app.db import session_scope
from app.models import Job, PoLink, PushRun, QBRecord, SyncCycle
from app.po_writeback.qbjobs import ADD_JOB, ADOPT_JOB, DELETE_JOB, GET_JOB
from app.quickbooks.tasks import REQUEUE_JOB_TYPES
from app.quickbooks.tasks.po_writeback import add_fields, search_since
from app.stocktrim.target import stocktrim_target

from .conftest import PASSWORD, QB, USER, Env, rs_error
from .test_po_writeback import StockTrim, add, line, link, po, seed, wire

COMPANY = r"C:\QuickBooks\Test.QBW"  # what FakeWebConnector reports
SEND, LINKS, PREVIEW = "/api/v1/po-writeback/send", "/api/v1/po-writeback/links", "/api/v1/po-writeback/preview"
H = {"X-Admin-Token": "admin-tok"}


class PO:
    """An env with every gate on, a seeded snapshot, a mocked StockTrim holding Approved orders and a fake QuickBooks."""

    def __init__(self, make_env, orders: Optional[list[dict]] = None, **settings: Any):
        self.env: Env = make_env(writes=True)
        s = self.env.settings
        s.po_writeback_enabled, s.po_writeback_company_file, s.stocktrim_writes_enabled = True, COMPANY.lower(), True
        for k, v in settings.items():
            setattr(s, k, v)
        seed()
        self.stocktrim = StockTrim(orders if orders is not None else [po("PO-1", id=11, createdDate="2026-11-20T23:30:00Z", lines=[line("SKU1", 5, 2.5), line("BOXED", 2, None)])])
        wire(self.env, self.stocktrim)
        self.qb = QB()

    def hashes(self) -> dict[str, str]:
        return {o["client_ref"]: o["preview_hash"] for o in self.env.get(PREVIEW).json()["orders"]}

    def send(self, *refs: str, request_id: Optional[str] = None, preview_hash: Optional[str] = None):
        hashes = self.hashes()
        orders = [{"client_ref": r, "preview_hash": preview_hash or hashes.get(r, "0" * 64)} for r in refs or ("PO-1",)]
        return self.env.client.post(SEND, json={"request_id": request_id or str(uuid.uuid4()), "orders": orders}, headers=H)

    def queued(self, *refs: str) -> list[dict]:
        r = self.send(*refs)
        assert r.status_code == 200 and all(x["outcome"] == "queued" for x in r.json()["results"]), r.text
        return r.json()["results"]

    def run(self, responder=None, company: str = COMPANY):
        connector = self.env.connector()
        connector.company_file = company
        return connector.run_update(responder or self.qb)

    def link(self, ref: str = "PO-1") -> PoLink:
        with session_scope() as s:
            return s.scalar(select(PoLink).where(PoLink.st_client_ref == ref))

    def post(self, path: str):
        return self.env.client.post(f"{LINKS}/{path}", headers=H)

    def orders_in_qb(self) -> list[dict]:
        return self.qb.entities.get("PurchaseOrder", [])

    def lose_add(self, request: str) -> str:
        """QuickBooks does the add, the answer never arrives."""
        answer = self.qb(request)
        return "" if "<PurchaseOrderAddRq" in request else answer


def in_qb(txn: str, other1: Optional[str] = "ST:PO-1", received: str = "0", **extra: Any) -> dict:
    return {"TxnID": txn, "TxnNumber": "5", "EditSequence": "1", "RefNumber": f"R-{txn}", "TimeModified": "2026-12-01T10:00:00", "TxnDate": "2026-12-01",
            "VendorRef": {"ListID": "V1", "FullName": "Acme"}, "IsFullyReceived": "false", "IsManuallyClosed": "false",
            "PurchaseOrderLineRet": {"TxnLineID": "1", "ItemRef": {"ListID": "I1", "FullName": "SKU1"}, "Quantity": "5", "ReceivedQuantity": received},
            **({"Other1": other1} if other1 is not None else {}), **extra}


def count(model) -> int:
    with session_scope() as s:
        return s.scalar(select(func.count()).select_from(model))


class Session:
    """One Web Connector update driven callback by callback."""

    def __init__(self, t: PO):
        self.svc = t.env.app.state.qbwc_service
        self.ticket = re.findall(r"<string>(.*?)</string>", self.call("authenticate", strUserName=USER, strPassword=PASSWORD))[0]

    def call(self, method: str, **params: str) -> str:
        return self.svc.dispatch(soap.build_request(method, list(params.items())))

    def request(self, company: str = COMPANY) -> str:
        out = self.call("sendRequestXML", ticket=self.ticket, strHCPResponse="", strCompanyFileName=company, qbXMLCountry="US", qbXMLMajorVers="13", qbXMLMinorVers="0")
        found = re.search(r"<sendRequestXMLResult>(.*?)</sendRequestXMLResult>", out, re.S)
        return found.group(1).replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", '"').replace("&amp;", "&") if found else ""

    def respond(self, response: str, hresult: str = "") -> None:
        self.call("receiveResponseXML", ticket=self.ticket, response=response, hresult=hresult, message="boom" if hresult else "")

    def close(self) -> None:
        self.call("closeConnection", ticket=self.ticket)


# ---- the add ------------------------------------------------------------------------------------

def test_send_creates_one_order_with_exactly_these_fields(make_env):
    t = PO(make_env)
    request_id = str(uuid.uuid4())
    (result,) = t.send(request_id=request_id).json()["results"]
    assert result["outcome"] == "queued"
    job = t.env.job(result["job_id"])
    assert job["job_type"] == ADD_JOB and job["status"] == "queued" and len(job["idempotency_key"]) == 64
    assert t.link().status == "pending" and t.link().st_po_id == 11
    again = t.send(request_id=request_id).json()["results"][0]  # a second click creates nothing
    assert (again["outcome"], again["job_id"]) == ("in_progress", result["job_id"])
    assert t.send().json()["results"][0]["outcome"] == "in_progress" and count(Job) == 1 and count(PoLink) == 1

    assert t.run().close_message == "OK"
    query, added = t.qb.seen
    assert ('<PurchaseOrderQueryRq iterator="Start"><MaxReturned>100</MaxReturned><ModifiedDateRangeFilter><FromModifiedDate>2026-11-18</FromModifiedDate>'
            "</ModifiedDateRangeFilter><IncludeLineItems>true</IncludeLineItems></PurchaseOrderQueryRq>") in query
    assert ("<PurchaseOrderAddRq><PurchaseOrderAdd><VendorRef><ListID>V1</ListID></VendorRef><Other1>ST:PO-1</Other1>"
            "<PurchaseOrderLineAdd><ItemRef><ListID>I1</ListID></ItemRef><Quantity>5</Quantity><Rate>2.5</Rate></PurchaseOrderLineAdd>"
            "<PurchaseOrderLineAdd><ItemRef><ListID>I5</ListID></ItemRef><Quantity>2</Quantity><UnitOfMeasure>each</UnitOfMeasure></PurchaseOrderLineAdd>"
            "</PurchaseOrderAdd></PurchaseOrderAddRq>") in added
    for never in ("RefNumber", "Memo", "Other2", "TxnDate", "ExpectedDate", "IsToBe", "SiteRef", "CurrencyRef"):
        assert never not in added
    row = t.link()
    assert (row.status, row.qb_txn_id, row.qb_ref_number, row.qb_txn_number, row.qb_edit_sequence, str(row.qb_txn_date), row.attempts, row.error_code) == (
        "created", "TXN-PurchaseOrder-1", "901", "1701", "1", "2026-12-03", 1, None)
    assert row.sent_to_qb_at and row.created_in_qb_at
    assert t.env.job(result["job_id"])["result"] == {"txn_id": "TXN-PurchaseOrder-1", "ref_number": "901"}
    with session_scope() as s:
        stored = s.scalar(select(QBRecord).where(QBRecord.entity == "PurchaseOrder", QBRecord.qb_id == "TXN-PurchaseOrder-1"))
        assert stored.payload["Other1"] == "ST:PO-1"
    assert t.send().json()["results"][0]["outcome"] == "already_sent"
    assert t.run().last_error == "none" and len(t.orders_in_qb()) == 1
    (listed,) = t.env.get(LINKS).json()["links"]
    assert (listed["client_ref"], listed["status"], listed["job_status"], listed["requested_by"]) == ("PO-1", "created", "done", "cli")


def test_search_window():
    link_at = datetime(2026, 12, 3, 8, 0, tzinfo=timezone.utc)
    assert search_since("2026-11-20T23:30:00-05:00", link_at) == "2026-11-19"  # the UTC day, minus 2
    assert search_since("2026-12-09T00:00:00Z", link_at) == "2026-12-01"  # never later than the link
    for unknown in (None, "", "not a date", "0001-01-01T00:00:00"):
        assert search_since(unknown, link_at) == "2026-11-03"


def test_add_fields_restores_schema_order_and_drops_anything_else():
    order = {"PurchaseOrderLineAdd": [{"Rate": "1", "Quantity": "2", "ItemRef": {"ListID": "I1"}, "Desc": "x"}], "Other1": "ST:a", "Memo": "x", "VendorRef": {"ListID": "V1"}}
    out = add_fields(order)
    assert list(out) == ["VendorRef", "Other1", "PurchaseOrderLineAdd"] and list(out["PurchaseOrderLineAdd"][0]) == ["ItemRef", "Quantity", "Rate"]


@pytest.mark.parametrize("existing,page_size,status,code", [
    ([in_qb("X1", "st:po-1")], 100, "created", None),  # adopted, ignoring case
    ([in_qb("X0", "ST:PO-12"), in_qb("X2", None), in_qb("X1")], 1, "created", None),  # on a later page; a longer value is another order
    ([in_qb("X1"), in_qb("X9", "ST:po-1", VendorRef={"ListID": "V9"})], 1, "failed", "qb_duplicate_marker"),  # no vendor filter
])
def test_the_live_query_prevents_a_second_order(make_env, existing, page_size, status, code):
    t = PO(make_env, page_size=page_size)
    t.queued()
    t.qb.entities["PurchaseOrder"] = list(existing)
    t.run()
    assert not t.qb.sent("PurchaseOrderAddRq")
    row = t.link()
    assert (row.status, row.error_code, row.qb_txn_id) == (status, code, "X1" if status == "created" else None)


@pytest.mark.parametrize("broken", ["error_status", "second_page_error", "no_iterator_count", "empty", "unrelated"])
def test_no_add_without_a_complete_duplicate_check(make_env, broken):
    t = PO(make_env, page_size=1)
    t.queued()
    t.qb.entities["PurchaseOrder"] = [in_qb("X0", "other"), in_qb("X2", "other")]

    def responder(request: str) -> str:
        answer = t.qb(request)
        if broken == "error_status" or (broken == "second_page_error" and 'iterator="Continue"' in request):
            return rs_error("PurchaseOrderQueryRs", 3120)
        if broken == "no_iterator_count":
            return re.sub(r' iteratorRemainingCount="\d+"', "", answer)
        if broken == "empty":
            return ""
        return rs_error("VendorQueryRs", 1) if broken == "unrelated" else answer

    t.run(responder)
    assert not t.qb.sent("PurchaseOrderAddRq")
    row = t.link()
    assert row.status == "pending" and t.env.job(row.job_id)["status"] == "error"


def test_attempts_run_out_and_nothing_is_added_or_deleted_from_the_ledger(make_env):
    t = PO(make_env, po_qb_max_attempts=2)
    job_id = t.queued()[0]["job_id"]
    failing = lambda request: rs_error("PurchaseOrderQueryRs", 3120)  # noqa: E731
    t.run(failing)
    t.run(failing)  # re-queued at session start
    assert (t.link().status, t.link().attempts, t.env.job(job_id)["attempts"]) == ("pending", 2, 2)
    assert t.run().last_error == "none"
    row = t.link()
    assert (row.status, row.error_code, count(PoLink), count(Job)) == ("failed", "qb_attempts_exhausted", 1, 1)
    assert not t.qb.seen


@pytest.mark.parametrize("how", ["lost_response", "hresult", "session_end", "restart"])
def test_unanswered_add_is_adopted_not_repeated(make_env, how):
    t = PO(make_env)
    job_id = t.queued()[0]["job_id"]
    if how == "lost_response":
        t.run(t.lose_add)
    else:
        session = Session(t)
        session.respond(t.qb(session.request()))  # the duplicate query
        add_request = session.request()
        assert "<PurchaseOrderAddRq" in add_request and t.link().status == "sent_to_qb"  # committed before it was handed out
        t.qb(add_request)  # QuickBooks creates it; we never hear
        if how == "hresult":
            session.respond("", hresult="0x80040400")
            session.close()
        elif how == "session_end":
            session.close()
        else:
            assert jobs.recover_interrupted(REQUEUE_JOB_TYPES) == 1
    assert t.link().status == "sent_to_qb" and t.env.job(job_id)["status"] == ("queued" if how == "restart" else "error")
    assert t.send().json()["results"][0]["outcome"] == "in_progress"
    t.run()
    row = t.link()
    assert (row.status, row.qb_txn_id, row.error_code, row.job_id) == ("created", "TXN-PurchaseOrder-1", None, job_id)
    assert len(t.qb.sent("PurchaseOrderAddRq")) == 1 and len(t.orders_in_qb()) == 1
    assert t.env.job(job_id)["status"] == "done" and "adopted" in t.env.job(job_id)["status_message"]


def test_a_request_that_never_arrived_is_sent_again_after_a_new_check(make_env):
    t = PO(make_env)
    t.queued()
    t.run(lambda request: "" if "<PurchaseOrderAddRq" in request else t.qb(request))
    assert t.link().status == "sent_to_qb" and not t.orders_in_qb()
    t.run()
    assert t.link().status == "created" and len(t.orders_in_qb()) == 1
    assert [("Query" in r) for r in t.qb.seen] == [True, True, False]


def test_two_updates_holding_the_same_job_add_once(make_env):
    t = PO(make_env)
    t.queued()
    first, second = Session(t), Session(t)
    request = first.request()
    assert second.request() == ""  # the job is taken: this update asks QuickBooks nothing
    second.close()
    assert t.env.job(t.link().job_id)["status"] == "running"  # closing the other update does not fail it
    first.respond(t.qb(request))
    first.respond(t.qb(first.request()))
    first.close()
    assert t.link().status == "created" and len(t.orders_in_qb()) == 1


@pytest.mark.parametrize("code,status,error", [(3140, "failed", "qb_reference_invalid"), (3120, "failed", "qb_rejected"), (3175, "sent_to_qb", "qb_locked"), (3176, "sent_to_qb", "qb_locked")])
def test_add_status_codes(make_env, code, status, error):
    t = PO(make_env)
    job_id = t.queued()[0]["job_id"]
    t.qb.add_status = code
    t.run()
    row = t.link()
    assert (row.status, row.error_code, row.qb_status_code) == (status, error, code) and t.env.job(job_id)["status"] == "error"
    t.qb.add_status = None
    t.run()
    assert t.link().status == ("created" if status == "sent_to_qb" else "failed")
    assert len(t.orders_in_qb()) == (1 if status == "sent_to_qb" else 0)


def test_marker_not_kept_is_recorded_and_stops_further_adds(make_env, monkeypatch):
    t = PO(make_env, [po("PO-1", id=1), po("PO-2", id=2)])
    first, second = t.queued("PO-1", "PO-2")
    t.qb.drop_other1 = True
    t.run()
    row, other = t.link("PO-1"), t.link("PO-2")
    assert (row.status, row.error_code, row.qb_txn_id) == ("created", "qb_marker_mismatch", "TXN-PurchaseOrder-1")
    assert t.env.job(first["job_id"])["status"] == "error" and "do NOT send" in t.env.job(first["job_id"])["status_message"]
    assert (other.status, other.error_code) == ("failed", "po_writes_disabled") and len(t.qb.sent("PurchaseOrderAddRq")) == 1
    t.qb.drop_other1 = False
    # permanent: send and retry are refused, and a job queued anyway sends nothing at a later update
    for response in (t.send("PO-2"), t.post(f"{other.id}/retry")):
        assert (response.status_code, response.json()) == (409, {"detail": "marker_not_kept"})
    for status in ("pending", "sent_to_qb"):
        job_id = jobs.create_job(ADD_JOB, {"link_id": other.id}).id
        with session_scope() as s:
            held = s.get(PoLink, other.id)
            held.status, held.job_id = status, job_id
        t.run()
        assert (t.link("PO-2").status, t.env.job(job_id)["status"]) == ("failed" if status == "pending" else "sent_to_qb", "error")
    assert t.run().last_error == "none"  # the unknown one is not re-queued either
    assert len(t.qb.sent("PurchaseOrderAddRq")) == 1 and len(t.orders_in_qb()) == 1

    _set = t.link("PO-2").id
    with session_scope() as s:
        s.get(PoLink, _set).status = "failed"
    monkeypatch.setenv("DATABASE_URL", t.env.settings.database_url)
    with pytest.raises(SystemExit):
        cli.main(["po", "unblock", "ST:PO-2"])  # only the order QuickBooks did not mark clears the block
    cli.main(["po", "unblock", "ST:PO-1"])
    assert (t.link("PO-1").status, t.link("PO-1").error_code) == ("created", None)
    t.queued("PO-2")
    t.run()
    assert t.link("PO-2").status == "created"


@pytest.mark.parametrize("change,code", [({"po_writeback_enabled": False}, "po_writes_disabled"), ({"writes_enabled": False}, "po_writes_disabled"),
                                         ({"po_writeback_company_file": ""}, "po_writes_disabled"), ({"po_writeback_company_file": r"C:\Other.QBW"}, "wrong_company_file")])
def test_the_job_checks_the_gates_again_and_sends_nothing(make_env, change, code):
    t = PO(make_env)
    job_id = t.queued()[0]["job_id"]
    for k, v in change.items():
        setattr(t.env.settings, k, v)
    t.run()
    row = t.link()
    assert (row.status, row.error_code, t.env.job(job_id)["status"]) == ("failed", code, "error") and not t.qb.seen


def test_an_unknown_outcome_waits_while_the_wrong_file_is_open_or_writes_are_off(make_env):
    t = PO(make_env, po_qb_max_attempts=3)
    t.queued()
    t.run(t.lose_add)
    seen = len(t.qb.seen)
    t.run(company=r"C:\Other.QBW")
    t.env.settings.writes_enabled = False
    t.run()
    assert (t.link().status, t.link().attempts, len(t.qb.seen)) == ("sent_to_qb", 2, seen)
    t.env.settings.writes_enabled = True
    t.run()
    assert t.link().status == "created" and len(t.orders_in_qb()) == 1


@pytest.mark.parametrize("first,later,added", [(COMPANY, "", 1), ("", "", 0), (COMPANY, r"C:\Other.QBW", 0)])
def test_company_file_across_the_calls_of_one_update(make_env, first, later, added):
    t = PO(make_env)
    t.queued()
    session = Session(t)
    request = session.request(first)
    if request:
        session.respond(t.qb(request))
        if follow_up := session.request(later):
            session.respond(t.qb(follow_up))
    session.close()
    assert len(t.orders_in_qb()) == added


def test_the_wrong_company_file_does_not_re_queue_an_unknown_outcome_for_ever(make_env):
    t = PO(make_env, po_qb_max_attempts=3)
    t.queued()
    t.run(t.lose_add)
    seen = len(t.qb.seen)
    for _ in range(2):
        t.run(company=r"C:\Other.QBW")
    assert t.run(company=r"C:\Other.QBW").last_error == "none"
    assert (t.link().status, t.link().error_code, len(t.qb.seen)) == ("failed", "qb_attempts_exhausted", seen)


@pytest.mark.parametrize("vendor", [{"ListID": "V9"}, {"FullName": "Acme"}, None])
def test_a_match_on_another_vendor_is_not_adopted(make_env, vendor):
    t = PO(make_env)
    job_id = t.queued()[0]["job_id"]
    t.qb.entities["PurchaseOrder"] = [in_qb("X1", VendorRef=vendor)]
    t.run()
    row = t.link()
    assert (row.status, row.error_code, row.qb_txn_id, t.env.job(job_id)["status"]) == ("failed", "qb_vendor_mismatch", None, "error")
    assert not t.qb.sent("PurchaseOrderAddRq")


def test_a_warning_status_with_a_txn_id_counts_as_created(make_env):
    t = PO(make_env)
    t.queued()

    def warned(request: str) -> str:
        answer = t.qb(request)
        return answer.replace('statusCode="0" statusSeverity="Info"', 'statusCode="530" statusSeverity="Warn"') if "<PurchaseOrderAddRq" in request else answer

    t.run(warned)
    assert (t.link().status, t.link().qb_txn_id, t.link().error_code) == ("created", TXN, None)
    assert t.run().last_error == "none" and len(t.orders_in_qb()) == 1


@pytest.mark.parametrize("how", ["error_status", "hresult"])
def test_a_failed_search_with_reads_queued_behind(make_env, how):
    t = PO(make_env)
    add_id = t.queued()[0]["job_id"]
    read_id = t.env.queue("customers").json()["id"]
    session = Session(t)
    assert "<PurchaseOrderQueryRq" in session.request()
    if how == "error_status":  # only that job fails; the update carries on with the reads
        session.respond(rs_error("PurchaseOrderQueryRs", 3120))
        assert "<CustomerQueryRq" in session.request()
        session.respond(t.qb('<QBXML><QBXMLMsgsRq><CustomerQueryRq/></QBXMLMsgsRq></QBXML>'))
    else:  # the update aborts: the read was never started and stays queued
        session.respond("", hresult="0x80040400")
    session.close()
    assert (t.env.job(add_id)["status"], t.env.job(read_id)["status"], t.link().status) == ("error", "done" if how == "error_status" else "queued", "pending")
    t.run()
    assert (t.env.job(read_id)["status"], t.link().status) == ("done", "created") and len(t.orders_in_qb()) == 1


@pytest.mark.parametrize("busy", ["cycle", "push"])
def test_during_a_sync_the_reads_run_and_the_add_stays_queued(make_env, busy):
    t = PO(make_env)
    add_id = t.queued()[0]["job_id"]
    read_id = t.env.queue("customers").json()["id"]
    row = SyncCycle(trigger="manual", status="running") if busy == "cycle" else PushRun(target="x", status="running", options={}, requested_by="x")
    with session_scope() as s:
        s.add(row)
    t.run()
    assert (t.env.job(read_id)["status"], t.env.job(add_id)["status"], t.link().status) == ("done", "queued", "pending")
    assert not t.qb.sent("PurchaseOrderQueryRq") and not t.qb.sent("PurchaseOrderAddRq")
    jobs.set_job_status(add_id, "error", "interrupted")  # an unfinished add is not re-queued during a sync either
    assert t.run().last_error == "none" and t.env.job(add_id)["status"] == "error"
    with session_scope() as s:
        s.get(type(row), row.id).status = "done"
    t.run()
    assert t.link().status == "created"


# ---- send ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("change,detail", [
    ({"writes_enabled": False, "po_writeback_enabled": False}, "writes_disabled"), ({"po_writeback_enabled": False}, "po_writeback_disabled"),
    ({"po_writeback_company_file": ""}, "po_writeback_company_file_missing"), ({"stocktrim_writes_enabled": False}, "stocktrim_writes_disabled")])
def test_send_gates(make_env, change, detail):
    t = PO(make_env)
    for k, v in change.items():
        setattr(t.env.settings, k, v)
    r = t.send()
    assert (r.status_code, r.json()["detail"], count(Job), count(PoLink)) == (403, detail, 0, 0)


def test_send_refused_while_syncing_and_for_bad_bodies(make_env):
    t = PO(make_env, [po("PO-1", id=1), po("PO-2", id=2)], po_writeback_max_per_send=1)
    one = {"client_ref": "PO-1", "preview_hash": "0" * 64}
    for body in ({}, {"request_id": "x", "orders": [one]}, {"request_id": str(uuid.uuid4()), "orders": []}, {"request_id": str(uuid.uuid4()), "orders": [one, one | {"client_ref": "po-1"}]},
                 {"request_id": str(uuid.uuid4()), "orders": [one], "force": True}, {"request_id": str(uuid.uuid4()), "orders": [one | {"vendor": "V9"}]},
                 {"request_id": str(uuid.uuid4()), "orders": [one | {"client_ref": "a\x00b"}]}):
        assert t.env.client.post(SEND, json=body, headers=H).status_code == 422, body
    assert t.send("PO-1", "PO-2").json() == {"detail": "too_many_orders"}
    with session_scope() as s:
        s.add(SyncCycle(trigger="manual", status="running"))
    assert (t.send().status_code, t.send().json()["detail"], count(Job), count(PoLink)) == (409, "sync_running", 0, 0)
    assert t.env.client.post(SEND, json={}).status_code in (401, 422) and t.env.client.get(LINKS).status_code == 401


def test_send_outcomes_that_queue_nothing(make_env):
    t = PO(make_env, [po("PO-1", id=1), po("PO-bad", id=2, supplier="Nobody"), po("PO-line", id=3, lines=[line("NOPE")]), po("PO-qb", id=4), po("PO-held", id=5),
                      po("PO-sent", id=6, status="Sent")])
    with session_scope() as s:
        s.add(QBRecord(entity="PurchaseOrder", qb_id="Q1", payload={"TxnID": "Q1", "Other1": "ST:PO-qb"}))
    add(link("another-account", "PO-held", "failed"))
    r = t.send("PO-bad", "PO-line", "PO-qb", "PO-held", "PO-sent", "PO-gone").json()["results"]
    assert [(x["outcome"], x["problems"]) for x in r] == [("blocked", ["vendor_unknown"]), ("blocked", ["item_unknown"]), ("already_in_quickbooks", []),
                                                          ("marker_in_use", []), ("not_approved", []), ("not_approved", [])]
    assert t.send(preview_hash="f" * 64).json()["results"][0]["outcome"] == "changed"
    assert count(Job) == 0 and count(PoLink) == 1


def test_concurrent_sends_create_one_link_and_one_job(make_env):
    t = PO(make_env)
    body = [{"client_ref": "PO-1", "preview_hash": t.hashes()["PO-1"]}]
    answers: list = []
    threads = [threading.Thread(target=lambda: answers.append(t.env.client.post(SEND, json={"request_id": str(uuid.uuid4()), "orders": body}, headers=H))) for _ in range(4)]
    for th in threads:
        th.start()
    for th in threads:
        th.join(30)
    assert sorted(a.json()["results"][0]["outcome"] for a in answers) == ["in_progress"] * 3 + ["queued"]
    assert count(Job) == 1 and count(PoLink) == 1


# ---- retry / cancel -----------------------------------------------------------------------------

def test_cancel_then_retry_with_a_new_job(make_env):
    t = PO(make_env)
    request_id = str(uuid.uuid4())
    first = t.send(request_id=request_id).json()["results"][0]
    link_id = first["link_id"]
    assert t.post(f"{link_id}/retry").json() == {"detail": "not_retryable"}
    r = t.post(f"{link_id}/cancel").json()
    assert (r["status"], r["error_code"]) == ("failed", "po_cancelled") and t.env.job(first["job_id"])["status"] == "error"
    assert t.post(f"{link_id}/cancel").json() == {"detail": "not_cancellable"}
    assert t.send(request_id=request_id).json()["results"][0]["outcome"] == "failed"  # replaying the old click does nothing
    assert t.run().last_error == "none" and not t.qb.seen

    retried = t.post(f"{link_id}/retry").json()
    assert (retried["status"], retried["attempts"], retried["error_code"]) == ("pending", 0, None) and retried["job_id"] != first["job_id"]
    t.run()
    assert t.link().status == "created" and len(t.orders_in_qb()) == 1
    assert t.post(f"{link_id}/cancel").status_code == 409 and t.post(f"{link_id}/retry").status_code == 409
    assert t.post("999/cancel").json() == {"detail": "link_not_found"} and t.post("99999999999/cancel").status_code == 422


def test_retry_refuses_a_changed_or_unapproved_order_and_a_new_send_replaces_it(make_env):
    t = PO(make_env, [po("PO-1", id=1)])
    t.queued()
    link_id = t.link().id
    t.post(f"{link_id}/cancel")
    t.stocktrim.orders = [po("PO-1", id=1, lines=[line("SKU1", 9)])]
    assert t.post(f"{link_id}/retry").json() == {"detail": "payload_changed"}
    t.stocktrim.orders = []
    assert t.post(f"{link_id}/retry").json() == {"detail": "not_approved"}
    t.stocktrim.orders = [po("PO-1", id=1, lines=[line("SKU1", 9)])]
    assert t.queued()[0]["link_id"] == link_id and count(PoLink) == 1 and count(Job) == 2
    t.run()
    assert "<Quantity>9</Quantity>" in t.qb.sent("PurchaseOrderAddRq")[0]


def test_retry_after_an_unknown_outcome_adopts(make_env):
    t = PO(make_env, po_qb_max_attempts=1)
    t.queued()
    t.run(t.lose_add)
    assert t.run().last_error == "none"
    assert (t.link().status, t.link().error_code) == ("failed", "qb_attempts_exhausted")
    t.post(f"{t.link().id}/retry")
    t.run()
    assert t.link().status == "created" and len(t.orders_in_qb()) == 1 and len(t.qb.sent("PurchaseOrderAddRq")) == 1


def test_retry_with_nothing_in_quickbooks_adds_a_new_order(make_env):
    t = PO(make_env, po_qb_max_attempts=1)
    t.queued()
    t.run(lambda request: "" if "<PurchaseOrderAddRq" in request else t.qb(request))  # never reached QuickBooks
    assert t.run().last_error == "none" and t.link().error_code == "qb_attempts_exhausted" and not t.orders_in_qb()
    t.post(f"{t.link().id}/retry")
    t.run()
    assert t.link().status == "created" and len(t.orders_in_qb()) == 1  # retry is a real send: use `po adopt` when the order exists


@pytest.mark.parametrize("flags_off_first", [False, True])
def test_adopt_records_an_unanswered_add_without_adding_then_delete_works(make_env, monkeypatch, capsys, flags_off_first):
    t = PO(make_env, po_qb_max_attempts=1)
    t.queued()
    t.run(t.lose_add)
    if flags_off_first:  # nothing re-queues or exhausts it: still sent_to_qb, job finished
        t.env.settings.po_writeback_enabled = False
    else:
        assert t.run().last_error == "none"
        assert t.link().error_code == "qb_attempts_exhausted"
        t.env.settings.po_writeback_enabled = False
    t.env.settings.writes_enabled = False  # adopting writes nothing to QuickBooks
    t.qb.seen.clear()
    done = run_cli(t, monkeypatch, capsys, "adopt", "ST:PO-1", "--confirm", TXN)
    assert done["status"] == "done", done
    row = t.link()
    assert (row.status, row.qb_txn_id, row.qb_ref_number, row.error_code) == ("created", TXN, "901", None)
    assert len(t.qb.seen) == 1 and "<PurchaseOrderQueryRq" in t.qb.seen[0]
    with session_scope() as s:
        assert s.scalar(select(QBRecord).where(QBRecord.qb_id == TXN)).payload["Other1"] == "ST:PO-1"
    t.env.settings.writes_enabled = True
    assert run_cli(t, monkeypatch, capsys, "delete", "ST:PO-1", "--confirm", TXN)["status"] == "done"
    assert not t.orders_in_qb() and t.link().error_code == "po_deleted"


ADOPT_REFUSALS = {
    "zero_matches": (lambda t: t.orders_in_qb().clear(), "no_match"),
    "two_matches": (lambda t: t.orders_in_qb().append(in_qb("TWIN", "st:po-1")), "several_matches"),
    "wrong_txn_id": (lambda t: _order(t, TxnID="ELSE"), "confirm_is_another_txn_id"),
    "no_link": (lambda t: _drop_link(), "no_link"),
    "other_target": (lambda t: _set_link(target="another-account"), "no_link"),
    "already_created": (lambda t: _set_link(status="created", qb_txn_id="X"), "link_already_created"),
    "other_vendor": (lambda t: _order(t, VendorRef={"ListID": "V9"}), "vendor_mismatch"),
    "vendor_unverifiable": (lambda t: _set_link(job_id=None), "vendor_mismatch"),
    "wrong_company": (lambda t: setattr(t.env.settings, "po_writeback_company_file", r"C:\Other.QBW"), "wrong_company_file"),
}


@pytest.mark.parametrize("case", ADOPT_REFUSALS)
def test_adopt_refusals_change_nothing(make_env, case):
    t = PO(make_env)
    t.queued()
    t.run(t.lose_add)
    t.env.settings.po_writeback_enabled = False
    change, reason = ADOPT_REFUSALS[case]
    change(t)
    snapshot_of = lambda: [(x.status, x.qb_txn_id) for x in [t.link()] if x]  # noqa: E731
    before = snapshot_of()
    t.qb.seen.clear()
    job_id = jobs.create_job(ADOPT_JOB, {"marker": "ST:PO-1", "confirm": TXN}).id
    t.run()
    job = t.env.job(job_id)
    assert job["status"] == "error" and reason in job["status_message"], job
    assert snapshot_of() == before and not t.qb.sent("PurchaseOrderAddRq") and not t.qb.sent("TxnDelRq")


@pytest.mark.parametrize("kind", ["vendor", "duplicate"])
def test_after_a_wrong_order_failure_sending_again_needs_a_new_read_without_it(make_env, kind):
    t = PO(make_env, [po("PO-1", id=1)])
    t.queued()
    t.qb.entities["PurchaseOrder"] = [in_qb("X1", VendorRef={"ListID": "V9"})] if kind == "vendor" else [in_qb("X1"), in_qb("X2")]
    t.run()
    code, link_id = t.link().error_code, t.link().id
    assert code == ("qb_vendor_mismatch" if kind == "vendor" else "qb_duplicate_marker")
    # the snapshot has not been read since: neither retry nor send may clear the code
    assert t.post(f"{link_id}/retry").json() == {"detail": code}
    assert t.send().json()["results"][0]["outcome"] == "already_in_quickbooks" and count(Job) == 1
    t.qb.entities["PurchaseOrder"] = [in_qb("T0", None)]  # removed in QuickBooks, then a full read
    t.env.queue("purchase_orders")
    t.run()
    assert t.post(f"{link_id}/retry").status_code == 200
    t.run()
    assert t.link().status == "created"


def test_a_running_job_cannot_be_cancelled_and_an_unknown_one_can(make_env):
    t = PO(make_env)
    t.queued()
    session = Session(t)
    session.respond(t.qb(session.request()))
    assert t.post(f"{t.link().id}/cancel").json() == {"detail": "job_running"}
    session.close()
    r = t.post(f"{t.link().id}/cancel").json()
    assert (r["status"], r["error_code"]) == ("failed", "po_cancelled")
    assert t.run().last_error == "none"  # a cancelled order is not re-queued


# ---- get / delete (CLI) -------------------------------------------------------------------------

def run_cli(t: PO, monkeypatch, capsys, *argv: str) -> dict:
    monkeypatch.setenv("DATABASE_URL", t.env.settings.database_url)
    cli.main(["po", *argv])
    out = capsys.readouterr().out
    job_id = int(re.search(r"queued job (\d+)", out).group(1))
    assert f"GET /jobs/{job_id}" in out
    t.run()
    return t.env.job(job_id)


def created(make_env) -> PO:
    t = PO(make_env)
    t.queued()
    t.run()
    t.qb.entities["PurchaseOrder"] += [in_qb("OTHER-1", "ST:PO-12"), in_qb("OTHER-2", None)]
    t.qb.seen.clear()
    return t


TXN = "TXN-PurchaseOrder-1"


def test_get_then_preview_then_delete_removes_exactly_that_order(make_env, monkeypatch, capsys):
    t = created(make_env)
    got = run_cli(t, monkeypatch, capsys, "get", "st:po-1")["result"]
    assert got["count"] == 1 and got["link"]["txn_id"] == TXN and "refusals" not in got
    assert got["matches"][0] == {"txn_id": TXN, "ref_number": "901", "other1": "ST:PO-1", "vendor": "V1", "txn_date": "2026-12-03", "fully_received": "false",
                                 "manually_closed": "false", "linked_transactions": 0, "lines": [{"item": "I1", "quantity": "5", "received": "0"},
                                                                                                {"item": "I5", "quantity": "2", "received": "0"}]}
    preview = run_cli(t, monkeypatch, capsys, "delete", "ST:PO-1")
    assert preview["result"]["would_delete"] == TXN and preview["result"]["refusals"] == []
    assert not t.qb.sent("TxnDelRq") and len(t.orders_in_qb()) == 3
    assert "<IncludeLineItems>true</IncludeLineItems><IncludeLinkedTxns>true</IncludeLinkedTxns>" in t.qb.seen[0] and "ModifiedDateRangeFilter" not in t.qb.seen[0]

    done = run_cli(t, monkeypatch, capsys, "delete", "ST:PO-1", "--confirm", TXN)
    assert done["status"] == "done", done
    (sent,) = t.qb.sent("TxnDelRq")
    assert f"<TxnDelRq><TxnDelType>PurchaseOrder</TxnDelType><TxnID>{TXN}</TxnID></TxnDelRq>" in sent
    assert "<TxnDeletedQueryRq><TxnDelType>PurchaseOrder</TxnDelType><DeletedDateRangeFilter><FromDeletedDate>" in t.qb.sent("TxnDeletedQueryRq")[0]
    assert done["result"]["deleted_purchase_order_txn_ids"] == [TXN] and done["result"]["marker_matches_after"] == 0
    assert [p["TxnID"] for p in t.orders_in_qb()] == ["OTHER-1", "OTHER-2"]
    row = t.link()
    assert (row.status, row.error_code, row.qb_txn_id) == ("failed", "po_deleted", TXN)
    with session_scope() as s:
        assert s.scalar(select(QBRecord).where(QBRecord.qb_id == TXN)) is None
    (order,) = t.env.get(PREVIEW).json()["orders"]
    assert (order["state"], order["qb_ref_number"]) == ("failed_before", None)  # sending it again is a person's decision
    assert t.run().last_error == "none"
    retried = t.post(f"{row.id}/retry")
    assert (retried.status_code, retried.json()) == (409, {"detail": "po_deleted"}) and t.run().last_error == "none"
    t.queued()  # only a fresh send from the preview creates it again
    t.run()
    assert t.link().status == "created" and len(t.orders_in_qb()) == 3


def _set_link(**values: Any) -> None:
    with session_scope() as s:
        row = s.scalar(select(PoLink))
        for k, v in values.items():
            setattr(row, k, v)


def _drop_link() -> None:
    with session_scope() as s:
        s.delete(s.scalar(select(PoLink)))


def _order(t: PO, **values: Any) -> None:
    t.orders_in_qb()[0].update(values)


def _line(t: PO, **values: Any) -> None:
    t.orders_in_qb()[0]["PurchaseOrderLineRet"][1].update(values)


REFUSALS = {
    "zero_matches": (lambda t: _order(t, Other1="ST:PO-1x"), "no_match"),
    "two_matches": (lambda t: t.orders_in_qb().append(in_qb("TWIN", "st:po-1")), "several_matches"),
    "wrong_txn_id": (lambda t: None, "confirm_is_another_txn_id"),
    "no_link": (lambda t: _drop_link(), "no_link"),
    "other_target": (lambda t: _set_link(target="another-account"), "no_link"),
    "link_other_txn": (lambda t: _set_link(qb_txn_id="SOMETHING"), "link_has_another_txn_id"),
    "link_not_created": (lambda t: _set_link(status="failed", error_code="po_deleted"), "link_not_created"),
    "received_line": (lambda t: _line(t, ReceivedQuantity="1"), "received"),
    "received_unknown": (lambda t: t.orders_in_qb()[0]["PurchaseOrderLineRet"][0].pop("ReceivedQuantity"), "lines_unverifiable"),
    "no_lines": (lambda t: _order(t, PurchaseOrderLineRet=[]), "lines_unverifiable"),
    "fully_received": (lambda t: _order(t, IsFullyReceived="true"), "received"),
    "closed": (lambda t: _order(t, IsManuallyClosed="true"), "manually_closed"),
    "linked_txn": (lambda t: _order(t, LinkedTxn={"TxnID": "B1", "TxnType": "ItemReceipt"}), "linked_transactions"),
    "writes_off": (lambda t: setattr(t.env.settings, "writes_enabled", False), "writes disabled"),
    "wrong_company": (lambda t: setattr(t.env.settings, "po_writeback_company_file", r"C:\Other.QBW"), "wrong_company_file"),
    "no_company": (lambda t: setattr(t.env.settings, "po_writeback_company_file", ""), "wrong_company_file"),
}


@pytest.mark.parametrize("case", REFUSALS)
def test_delete_refusals_never_send_a_delete(make_env, case):
    t = created(make_env)
    change, reason = REFUSALS[case]
    change(t)
    before = [dict(p) for p in t.orders_in_qb()]
    status = t.link().status if count(PoLink) else None
    job_id = jobs.create_job(DELETE_JOB, {"marker": "ST:PO-1", "confirm": "OTHER-2" if case == "wrong_txn_id" else TXN}).id
    t.run()
    job = t.env.job(job_id)
    assert job["status"] == "error" and reason in job["status_message"], job
    assert not t.qb.sent("TxnDelRq") and not t.qb.sent("PurchaseOrderAddRq") and t.orders_in_qb() == before
    assert (t.link().status if count(PoLink) else None) == status


@pytest.mark.parametrize("marker", ["PO-1", "901", "ST:", "ST:QB-1", ""])
def test_delete_job_refuses_a_value_that_is_not_ours(make_env, marker):
    t = created(make_env)
    _order(t, Other1=marker)
    job_id = jobs.create_job(DELETE_JOB, {"marker": marker, "confirm": TXN}).id
    t.run()
    assert t.env.job(job_id)["status"] == "error" and not t.qb.seen and len(t.orders_in_qb()) == 3


def test_get_since_sends_the_same_query_as_the_add(make_env, monkeypatch, capsys):
    t = PO(make_env)
    t.queued()
    t.run()
    add_query = t.qb.sent("PurchaseOrderQueryRq")[0]
    t.qb.seen.clear()
    got = run_cli(t, monkeypatch, capsys, "get", "ST:PO-1", "--since", "2026-11-18")
    assert t.qb.seen == [add_query]
    assert (got["status"], got["result"]["since"], got["result"]["count"], got["result"]["company_file"]) == ("done", "2026-11-18", 1, COMPANY)


@pytest.mark.parametrize("argv", [["get", "ST:PO-1", "--since", "2026-1-1"], ["get", "ST:PO-1", "--since", "20261118"], ["get", "ST:PO-1", "--since", ""],
                                  ["delete", "ST:PO-1", "--since", "2026-11-18"], ["unblock", "PO-1"], ["adopt", "ST:PO-1"], ["adopt", "PO-1", "--confirm", "T1"], ["get", "PO-1"], ["get", "ST:PO-*"], ["delete", "ST:PO-1,ST:PO-2"], ["delete", "ST:PO-%"], ["delete", "901"],
                                  ["delete", "ST:PO-1", "ST:PO-2"], ["delete", "ST:PO-1", "--confirm", "a,b"], ["delete", "ST:PO-1", "--confirm", ""],
                                  ["get", "ST:PO-1", "--confirm", TXN], ["delete"]])
def test_cli_refuses_anything_but_one_exact_value(env, monkeypatch, argv):
    monkeypatch.setenv("DATABASE_URL", env.settings.database_url)
    with pytest.raises(SystemExit):
        cli.main(["po", *argv])
    assert count(Job) == 0


@pytest.mark.parametrize("how", ["lost_delete_response", "lost_verification", "deleted_by_hand"])
def test_rerunning_delete_closes_the_link_only_when_quickbooks_proves_it(make_env, how):
    t = created(make_env)
    confirm = {"marker": "ST:PO-1", "confirm": TXN}
    first = jobs.create_job(DELETE_JOB, confirm).id
    if how == "deleted_by_hand":
        t.orders_in_qb().pop(0)
        jobs.set_job_status(first, "error", "not run")
        t.run()  # nothing queued
    else:
        lost = "<TxnDelRq" if how == "lost_delete_response" else "<TxnDeletedQueryRq"

        def responder(request: str) -> str:
            answer = t.qb(request)
            return "" if lost in request else answer

        t.run(responder)
        assert t.env.job(first)["status"] == "error" and t.link().status == "created"
    second = jobs.create_job(DELETE_JOB, confirm).id
    t.run()
    if how == "deleted_by_hand":  # QuickBooks does not list it as deleted (here): leave our row alone
        assert t.env.job(second)["status"] == "error" and t.link().status == "created" and not t.qb.sent("TxnDelRq")
        t.qb.deleted.append({"TxnDelType": "PurchaseOrder", "TxnID": TXN})
        second = jobs.create_job(DELETE_JOB, confirm).id
        t.run()
    assert t.env.job(second)["status"] == "done", t.env.job(second)
    assert t.link().status == "failed" and len(t.qb.sent("TxnDelRq")) == (0 if how == "deleted_by_hand" else 1)


def test_rejected_delete_keeps_the_link_and_a_restart_does_not_repeat_a_delete(make_env):
    t = created(make_env)
    job_id = jobs.create_job(DELETE_JOB, {"marker": "ST:PO-1", "confirm": TXN}).id
    t.run(lambda request: rs_error("TxnDelRs", 3175) if "<TxnDelRq" in request else t.qb(request))
    assert t.env.job(job_id)["status"] == "error" and t.link().status == "created"
    job_id = jobs.create_job(DELETE_JOB, {"marker": "ST:PO-1", "confirm": TXN}).id
    jobs.mark_running(job_id)
    jobs.recover_interrupted(REQUEUE_JOB_TYPES)
    assert t.env.job(job_id)["status"] == "error"


def test_get_with_nothing_found_and_no_link(make_env):
    t = PO(make_env)
    job_id = jobs.create_job(GET_JOB, {"marker": "ST:PO-7", "preview_delete": True}).id
    t.run()
    result = t.env.job(job_id)["result"]
    assert (result["count"], result["matches"], result["link"], result["would_delete"], result["refusals"]) == (0, [], None, None, ["no_match"])
    assert stocktrim_target(t.env.settings)
