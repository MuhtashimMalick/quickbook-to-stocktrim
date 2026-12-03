"""PO write-back stages 1 and 2: identity, validation, po_link transitions and migration, the UoM read and the read-only preview. Synthetic data only."""
import logging
import uuid
from datetime import timedelta
from typing import Any, Optional, get_args

import httpx
import pytest
from pydantic import SecretStr, ValidationError
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError

from alembic import command
from app.api.v1.preflight import get_stocktrim_client_kw
from app.db import session_scope
from app.domain.keys import resolve_products, resolve_suppliers
from app.domain.models import Product, Supplier
from app.models import PoLink, QBRecord, utcnow
from app.po_writeback.identity import idempotency_key, other1_marker, parse_marker, payload_hash
from app.po_writeback.states import ALLOWED, PO_LINK_STATUSES, ProblemCode, WarningCode, transition
from app.po_writeback.validate import Lookups, validate
from app.stocktrim.dto import PurchaseOrderResponse
from app.stocktrim.target import stocktrim_target

from .conftest import QB, admin_engine, alembic_cfg, create_database, rs_error
from .test_scheduler import H

PREVIEW = "/api/v1/po-writeback/preview"


# ---- identity -----------------------------------------------------------------------------------

def test_marker_round_trip_and_limits():
    assert other1_marker("PO-1794414552") == "ST:PO-1794414552" and parse_marker("ST:PO-1794414552") == "PO-1794414552"
    assert len(other1_marker("x" * 22)) == 25 and parse_marker("st:PO-1") == "PO-1"  # the prefix in any case
    for bad in ("", "x" * 23):
        with pytest.raises(ValueError):
            other1_marker(bad)
    for other in (None, "", "ST:", "PO-1", "ST:" + "x" * 23, "ST:a b", "ST:QB-1", "ST:qb-1"):
        assert parse_marker(other) is None


def test_hash_and_idempotency_key():
    assert payload_hash({"a": 1, "b": [2]}) == payload_hash({"b": [2], "a": 1}) != payload_hash({"a": 2, "b": [2]})
    key = idempotency_key("t1", "PO-1", "r1")
    assert len(key) == 64 and key == idempotency_key("t1", "PO-1", "r1")
    assert key not in {idempotency_key("t2", "PO-1", "r1"), idempotency_key("t1", "PO-2", "r1"), idempotency_key("t1", "PO-1", "r2")}


# ---- validation ---------------------------------------------------------------------------------

def lookups(**over: Any) -> Lookups:
    s = lambda code, lid, active=True: Supplier(code=code, list_id=lid, name=code, is_active=active)  # noqa: E731
    p = lambda sku, lid, active=True, unit=None: Product(sku=sku, list_id=lid, kind="inventory", description=sku, is_active=active, unit_set_list_id=unit)  # noqa: E731
    suppliers = resolve_suppliers([s("Acme", "V1"), s("Gone", "V2", False), s("ACME ", "V3", False)])
    products = resolve_products([p("SKU1", "I1"), p("sku1", "I1-old", False), p("OLD", "I2", False), p("DUP", "I3"), p("dup", "I4"), p("BOXED", "I5", unit="U1"), p("NOUNIT", "I6", unit="U9")])
    return Lookups.build(suppliers, products, [{"ListID": "U1", "BaseUnit": {"Name": "each", "Abbreviation": "ea"}}], **over)


def line(product: str = "SKU1", quantity: float = 5, price: Optional[float] = 2.5) -> dict:
    return {"productId": product, "quantity": quantity, "unitPrice": price}


def po(ref: Optional[str] = "PO-1", supplier: Optional[str] = "Acme", lines: Optional[list] = None, **extra: Any) -> dict:
    return {"clientReferenceNumber": ref, "status": "Approved", "supplier": {"supplierCode": supplier},
            "purchaseOrderLineItems": [line()] if lines is None else lines, **extra}


def check(**kw: Any):
    return validate(PurchaseOrderResponse.model_validate(po(**kw)), lookups())


def test_vendor_with_two_active_twins_is_unknown():
    twins = resolve_suppliers([Supplier(code=c, list_id=i, name=c) for c, i in (("Acme", "V1"), ("ACME", "V2"))])
    v = validate(PurchaseOrderResponse.model_validate(po()), Lookups.build(twins, resolve_products([Product(sku="SKU1", list_id="I1", kind="inventory", description="x")]), []))
    assert v.problems == ["vendor_unknown"] and v.params is None


def test_valid_order_gives_the_add_parameters_in_schema_order():
    v = check(supplier="acme", lines=[line("sku1"), line("BOXED", 1.5, 0.123456)])  # active records beat their inactive twins
    assert v.problems == [] and v.warnings == []
    assert v.params == {"VendorRef": {"ListID": "V1"}, "Other1": "ST:PO-1", "PurchaseOrderLineAdd": [
        {"ItemRef": {"ListID": "I1"}, "Quantity": "5", "Rate": "2.5"},
        {"ItemRef": {"ListID": "I5"}, "Quantity": "1.5", "UnitOfMeasure": "each", "Rate": "0.12346"}]}
    assert list(v.params) == ["VendorRef", "Other1", "PurchaseOrderLineAdd"]  # no RefNumber, Memo, Other2 or dates
    assert list(v.params["PurchaseOrderLineAdd"][1]) == ["ItemRef", "Quantity", "UnitOfMeasure", "Rate"]


PROBLEMS = [
    ({"lines": []}, "no_lines"),
    ({"supplier": "Nobody"}, "vendor_unknown"),
    ({"supplier": None}, "vendor_unknown"),
    ({"supplier": "Gone"}, "vendor_inactive"),
    ({"lines": [line("NOPE")]}, "item_unknown"),
    ({"lines": [line("OLD")]}, "item_inactive"),
    ({"lines": [line("Dup")]}, "item_ambiguous"),
    ({"lines": [line(quantity=0)]}, "bad_quantity"),
    ({"lines": [line(quantity=-1)]}, "bad_quantity"),
    ({"lines": [line(quantity=0.000001)]}, "bad_quantity"),
    ({"lines": [line("NOUNIT")]}, "unit_unknown"),
    ({"ref": "P" * 23}, "reference_too_long"),
    ({"ref": None}, "reference_invalid"),
    ({"ref": " PO-1"}, "reference_invalid"),
    ({"ref": "PO 1"}, "reference_invalid"),
    ({"ref": "PO-\u00e9"}, "reference_invalid"),
    ({"ref": "PO-\uff11"}, "reference_invalid"),
    ({"ref": "PO-1\n"}, "reference_invalid"),
    ({"ref": "qb-123-1"}, "quickbooks_origin"),
]


@pytest.mark.parametrize("kw,code", PROBLEMS)
def test_every_problem_blocks(kw, code):
    v = check(**kw)
    assert v.problems == [code] and v.params is None


def test_every_problem_and_warning_code_is_exercised():
    assert {c for _, c in PROBLEMS} == set(get_args(ProblemCode))
    assert set(get_args(WarningCode)) == {"price_missing", "snapshot_old"}


@pytest.mark.parametrize("price", [None, 0])
def test_missing_price_warns_and_omits_the_rate(price):
    v = check(lines=[line(price=price)])
    assert v.warnings == ["price_missing"] and v.params["PurchaseOrderLineAdd"] == [{"ItemRef": {"ListID": "I1"}, "Quantity": "5"}]


def test_old_snapshot_warns_without_blocking():
    v = validate(PurchaseOrderResponse.model_validate(po()), lookups(snapshot_old=True))
    assert v.warnings == ["snapshot_old"] and v.params


# ---- po_link ------------------------------------------------------------------------------------

def link(target: str, ref: str = "PO-1", status: str = "pending", **extra: Any) -> PoLink:
    return PoLink(target=target, st_client_ref=ref, qb_other1=f"ST:{ref}", status=status, payload_hash="a" * 64,
                  request_id=uuid.uuid4(), requested_by="tester", **extra)


def add(row: PoLink) -> int:
    with session_scope() as s:
        s.add(row)
        s.flush()
        return row.id


def test_transitions_are_compare_and_set(env):
    for frm in PO_LINK_STATUSES:
        for to in PO_LINK_STATUSES:
            row = add(link("t", f"{frm}-{to}"[:22], frm))
            with session_scope() as s:
                if (frm, to) in ALLOWED:
                    assert transition(s, row, frm, to) is True and s.get(PoLink, row).status == to
                else:
                    with pytest.raises(ValueError):
                        transition(s, row, frm, to)
    row = add(link("t", "stale", "sent_to_qb"))
    with session_scope() as s:
        assert transition(s, row, "pending", "failed") is False  # somebody else moved it on
        assert s.get(PoLink, row).status == "sent_to_qb"
    assert len(ALLOWED) == 10


@pytest.mark.parametrize("bad", [
    {"target": "t", "ref": "PO-1"},  # (target, st_client_ref) is unique: a double click cannot send twice
    {"target": "t", "ref": "po-1"},  # ... ignoring case, as StockTrim does
    {"target": "other", "ref": "PO-1"},  # one QuickBooks file: the marker is unique across StockTrim accounts
    {"target": "other", "ref": "po-1"},
    {"target": "t", "ref": "PO-2", "status": "nonsense"},
    {"target": "t", "ref": "PO-2", "error_code": "nonsense"},
    {"target": "t", "ref": "PO-2", "attempts": -1},
])
def test_po_link_constraints(env, bad):
    add(link("t"))
    add(link("other", "PO-9"))
    with pytest.raises(IntegrityError):
        add(link(**bad))


def test_migration_0013_replaces_only_an_empty_po_link(db_url):
    name = f"qb_scratch_{uuid.uuid4().hex[:8]}"
    create_database(db_url, name)
    url = create_engine(db_url).url.set(database=name).render_as_string(hide_password=False)
    engine = create_engine(url)
    cols = lambda: {c["name"] for c in inspect(engine).get_columns("po_link")}  # noqa: E731

    def sql(statement: str) -> None:
        with engine.begin() as c:
            c.execute(text(statement))

    try:
        command.upgrade(alembic_cfg(url), "0012")
        old = cols()
        sql("INSERT INTO po_link (stocktrim_po_id, qb_ref_number, status, attempts, created_at, updated_at) VALUES ('1', 'R', 'pending', 0, now(), now())")
        with pytest.raises(RuntimeError, match="not empty"):
            command.upgrade(alembic_cfg(url), "0013")
        assert cols() == old
        sql("DELETE FROM po_link")
        command.upgrade(alembic_cfg(url), "0013")
        assert {"st_client_ref", "qb_other1", "target", "stocktrim_sent_at"} <= cols() and "stocktrim_po_id" not in cols()
        sql("INSERT INTO po_link (target, st_client_ref, qb_other1, status, payload_hash, request_id, requested_by) "
            "VALUES ('t', 'PO-1', 'ST:PO-1', 'pending', repeat('a', 64), gen_random_uuid(), 'x')")
        with pytest.raises(RuntimeError, match="not empty"):
            command.downgrade(alembic_cfg(url), "0012")
        assert "st_client_ref" in cols()
        sql("DELETE FROM po_link")
        command.downgrade(alembic_cfg(url), "0012")
        assert cols() == old
        command.upgrade(alembic_cfg(url), "head")
    finally:
        engine.dispose()
        with admin_engine(db_url).connect() as c:
            c.execute(text(f'DROP DATABASE "{name}" WITH (FORCE)'))


# ---- settings and the units-of-measure read -----------------------------------------------------

def test_writeback_settings_default_off_and_never_show_the_path(env):
    st = env.settings
    assert (st.po_writeback_enabled, st.po_writeback_company_file, st.po_writeback_max_per_send, st.po_qb_max_attempts) == (False, "", 25, 5)
    with pytest.raises(ValidationError, match="po_writeback_company_file"):
        type(st).model_validate(st.model_dump() | {"po_writeback_company_file": "a\nb"})
    st.po_writeback_company_file = "C:\\SECRET\\file.qbw"
    r = env.get("/api/v1/settings")
    assert r.json()["po_writeback_company_file_configured"] is True and r.json()["po_writeback_enabled"] is False and "SECRET" not in r.text


@pytest.mark.parametrize("code", [3250, 3120])
def test_a_failing_units_read_never_aborts_a_scheduled_cycle(clean_db, tmp_path, code):
    h = H(clean_db, tmp_path)
    h.baseline()
    h.on_poll = lambda h: h.connect(lambda rq: rs_error("UnitOfMeasureSetQueryRs", code) if "<UnitOfMeasureSetQueryRq" in rq else h.qb(rq)) if h.polls == 1 else None
    with session_scope() as s:  # a unit set read earlier and not rewritten now must not count as stale either
        s.add(QBRecord(entity="UnitOfMeasureSet", qb_id="U1", payload={"ListID": "U1"}, synced_at=utcnow() - timedelta(days=9)))
    row = h.cycle()
    assert (row.status, row.reason) == ("done", None)


# ---- preview ------------------------------------------------------------------------------------

class StockTrim:
    """Serves the Approved list in pages of 100; records every request."""

    def __init__(self, orders: list[dict], status: int = 200):
        self.orders, self.status, self.requests, self.same_page = orders, status, [], False

    def __call__(self, req: httpx.Request) -> httpx.Response:
        self.requests.append(req)
        if self.status != 200:
            return httpx.Response(self.status, json={"title": "SENTINEL-error"})
        page, size = 1 if self.same_page else int(req.url.params["page"]), int(req.url.params["pageSize"])
        return httpx.Response(200, json=self.orders[(page - 1) * size: page * size])


def wire(env, fake: StockTrim) -> None:
    env.settings.stocktrim_auth_id, env.settings.stocktrim_auth_signature = SecretStr("id-1"), SecretStr("sig-1")
    kw = {"transport": httpx.MockTransport(fake), "max_attempts": 1, "sleep": lambda s: None}
    env.app.dependency_overrides[get_stocktrim_client_kw] = lambda: kw


def seed(*records: tuple[str, str, dict], age: timedelta = timedelta(), never_read: str = "") -> None:
    base = [("Vendor", "V1", {"ListID": "V1", "Name": "Acme"}), ("ItemInventory", "I1", {"ListID": "I1", "Name": "SKU1"}),
            ("ItemInventory", "I5", {"ListID": "I5", "Name": "BOXED", "UnitOfMeasureSetRef": {"ListID": "U1"}}),
            ("UnitOfMeasureSet", "U1", {"ListID": "U1", "BaseUnit": {"Name": "each"}}),
            ("ItemInventoryAssembly", "A1", {"ListID": "A1", "Name": "ASM"}), ("PurchaseOrder", "T0", {"TxnID": "T0", "RefNumber": "1"})]
    with session_scope() as s:
        s.add_all(QBRecord(entity=e, qb_id=i, payload=p, synced_at=utcnow() - age) for e, i, p in [*base, *records] if e != never_read)


def test_preview_pages_through_every_approved_order_with_gets_only(env, caplog):
    caplog.set_level(logging.INFO)
    seed(("ItemInventory", "I9", {"ListID": "I9", "Name": "SENTINEL-sku"}))
    fake = StockTrim([po(f"PO-{i}", id=i, lines=[line(), line("SENTINEL-sku")]) for i in range(230)])
    wire(env, fake)
    d = env.get(PREVIEW).json()
    assert [o["client_ref"] for o in d["orders"]] == [f"PO-{i}" for i in range(230)]
    assert [r.url.params["page"] for r in fake.requests] == ["1", "2", "3", "4"]
    assert {(r.method, r.url.path, r.url.params["status"], r.url.params["pageSize"]) for r in fake.requests} == {("GET", "/api/V2/PurchaseOrders", "Approved", "100")}
    assert "orders=230" in caplog.text and "SENTINEL" not in caplog.text and "Acme" not in caplog.text
    with session_scope() as s:
        assert s.query(PoLink).count() == 0  # a preview records nothing


def test_preview_client_refuses_anything_but_get(env):
    from app.preflight.report import preflight_client  # noqa: PLC0415

    fake = StockTrim([])
    wire(env, fake)
    with pytest.raises(RuntimeError, match="read-only"):
        preflight_client(env.settings, env.app.dependency_overrides[get_stocktrim_client_kw]()).request("POST", "/api/PurchaseOrders", json={})
    assert fake.requests == []


def test_preview_states_fields_and_gates_with_every_write_flag_off(env):
    marked = [("PurchaseOrder", "T1", {"TxnID": "T1", "RefNumber": "881", "Other1": "ST:PO-qb"}),
              ("PurchaseOrder", "T2", {"TxnID": "T2", "RefNumber": "882", "Other1": "ST:PO-ready-not"}),
              ("PurchaseOrder", "T3", {"TxnID": "T3", "RefNumber": "883", "Other1": "st:po-cased"}),  # case is ignored
              ("PurchaseOrder", "T4", {"TxnID": "T4", "RefNumber": "884", "Other1": "ST:PO-lost"})]
    seed(*marked)
    wire(env, StockTrim([po(r, id=n) for n, r in enumerate(["PO-ready", "PO-qb", "PO-progress", "PO-sent", "PO-failed", "PO-done", "PO-Cased", "PO-lost"])]
                        + [po("PO-blocked", id=50, supplier="Nobody", lines=[line("BOXED", 3, None), line("NOPE", 1, 4)])]))
    target = stocktrim_target(env.settings)
    add(link(target, "po-PROGRESS", "sent_to_qb"))  # the ledger is matched ignoring case
    add(link(target, "PO-lost", "failed", error_code="qb_outcome_unknown"))  # it did get created after all
    add(link(target, "PO-sent", "created", qb_ref_number="900", qb_txn_id="X1"))
    add(link(target, "PO-done", "stocktrim_sent", qb_ref_number="901", qb_txn_id="X2"))
    add(link(target, "PO-failed", "failed", error_code="qb_rejected"))
    add(link("another-account", "PO-ready", "created"))  # another StockTrim account's ledger is ignored
    d = env.get(PREVIEW).json()
    orders = {o["client_ref"]: o for o in d["orders"]}
    assert {r: (o["state"], o["qb_ref_number"]) for r, o in orders.items()} == {
        "PO-ready": ("ready", None), "PO-qb": ("already_in_quickbooks", "881"), "PO-progress": ("in_progress", None), "PO-sent": ("already_sent", "900"),
        "PO-done": ("already_sent", "901"), "PO-failed": ("failed_before", None), "PO-blocked": ("blocked", None),
        "PO-Cased": ("already_in_quickbooks", "883"), "PO-lost": ("already_in_quickbooks", "884")}
    ready, blocked = orders["PO-ready"], orders["PO-blocked"]
    assert (ready["vendor_status"], ready["line_count"], ready["total_quantity"], ready["total_value"], ready["problems"]) == ("ok", 1, 5, 12.5, [])
    assert (blocked["vendor_status"], blocked["total_quantity"], blocked["total_value"], blocked["problems"], blocked["warnings"]) == (
        "unknown", 4, None, ["vendor_unknown", "item_unknown"], ["price_missing"])
    assert blocked["lines"] == [{"product_code": "BOXED", "quantity": 3, "unit_price": None, "item_status": "ok", "problem": None},
                                {"product_code": "NOPE", "quantity": 1, "unit_price": 4, "item_status": "unknown", "problem": "item_unknown"}]
    assert ready["preview_hash"] == payload_hash({"VendorRef": {"ListID": "V1"}, "Other1": "ST:PO-ready",
                                                  "PurchaseOrderLineAdd": [{"ItemRef": {"ListID": "I1"}, "Quantity": "5", "Rate": "2.5"}]})
    assert d["gates"] == {"writes": False, "po_writeback": False, "company_file_configured": False, "stocktrim_writes": False}
    assert d["target_label"] == "test @ api.stocktrim.com" and 0 <= d["snapshot_age"] < 60 and d["generated_at"]


def test_preview_old_snapshot_shared_reference_and_non_approved(env):
    seed(age=timedelta(days=3))
    wire(env, StockTrim([po("PO-1", id=1), po("po-1", id=2), po("PO-2", id=3), po("PO-3", id=4, status="Sent")]))
    d = env.get(PREVIEW).json()
    assert [(o["client_ref"], o["state"], o["problems"]) for o in d["orders"]] == [
        ("PO-1", "blocked", ["reference_invalid"]), ("po-1", "blocked", ["reference_invalid"]), ("PO-2", "ready", [])]
    assert d["snapshot_age"] >= 3 * 86400 and d["orders"][2]["warnings"] == ["snapshot_old"]


@pytest.mark.parametrize("entity", ["PurchaseOrder", "Vendor"])
def test_preview_data_never_read_counts_as_old(env, entity):
    seed(never_read=entity)
    wire(env, StockTrim([po(id=1)]))
    (order,) = env.get(PREVIEW).json()["orders"]
    assert "snapshot_old" in order["warnings"]


@pytest.mark.parametrize("ignores_status", [False, True])
def test_preview_survives_stocktrim_ignoring_page_or_status(env, ignores_status):
    seed()
    rows = [po(f"PO-{i}", id=i) for i in range(3)]
    if ignores_status:  # other statuses on every page: only Approved ones are listed
        rows = [po(f"PO-{i}", id=i) | {"status": "Approved" if i % 2 == 0 else "Sent"} for i in range(250)]
        fake = StockTrim(rows)
    else:  # the same page whatever `page` says
        fake = StockTrim(rows)
        fake.same_page = True
    wire(env, fake)
    refs = [o["client_ref"] for o in env.get(PREVIEW).json()["orders"]]
    assert refs == ([f"PO-{i}" for i in range(0, 250, 2)] if ignores_status else ["PO-0", "PO-1", "PO-2"])
    assert len(fake.requests) == (4 if ignores_status else 2)


def test_preview_with_no_snapshot_and_no_orders(env):
    wire(env, StockTrim([]))
    d = env.get(PREVIEW).json()
    assert d["orders"] == [] and d["snapshot_age"] is None


def test_preview_stocktrim_errors_carry_codes_only(env):
    assert (env.get(PREVIEW).status_code, env.get(PREVIEW).json()) == (503, {"detail": "stocktrim_not_configured"})
    wire(env, StockTrim([], status=401))
    r = env.get(PREVIEW)
    assert (r.status_code, r.json()) == (502, {"detail": "stocktrim_unreachable_or_bad_credentials"})
    assert env.client.get(PREVIEW).status_code == 401


def test_units_of_measure_read_is_stored(env):
    env.queue("unit_of_measure_sets")
    env.run(QB(entities={"UnitOfMeasureSet": [{"ListID": "U1", "Name": "Count", "BaseUnit": {"Name": "each", "Abbreviation": "ea"}}]}))
    (rec,) = env.records("unit_of_measure_sets")
    assert rec["payload"]["BaseUnit"]["Name"] == "each"
