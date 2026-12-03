"""StockTrim's Approved purchase orders checked against the QuickBooks snapshot and po_link (preview, read only), and send / retry / cancel: they only
write po_link and queue a QuickBooks job (nothing is written to StockTrim here). Logs counts and codes only."""
import logging
from collections import Counter
from contextlib import closing
from datetime import datetime, timedelta
from typing import Any, Literal, NamedTuple, Optional
from uuid import UUID, uuid4

from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..config import Settings
from ..db import session_scope
from ..domain.from_qb import load_snapshot, stream_payloads
from ..domain.keys import norm, resolve_products, resolve_suppliers
from ..models import Job, PoLink, QBRecord, utcnow
from ..preflight.report import preflight_client
from ..preflight.stocktrim_inventory import MAX_PAGES
from ..stocktrim.api import StockTrimApi
from ..stocktrim.dto import PurchaseOrderResponse
from ..stocktrim.target import stocktrim_target
from ..sync.engine import target_label
from .identity import PREFIX, idempotency_key, other1_marker, payload_hash
from .qbjobs import ADD_JOB, OPEN_JOB_STATUSES, UNSENT_OR_UNKNOWN, fail_link, marker_not_kept, set_job, switched_off, syncing
from .states import IN_QUICKBOOKS, WRONG_PO_CODES, PreviewState, ProblemCode, WarningCode, transition
from .validate import ItemStatus, Lookups, Validation, VendorStatus, validate

log = logging.getLogger("app.po_writeback")
PAGE_SIZE = 100
SNAPSHOT_OLD_AFTER = timedelta(hours=36)  # a daily sync plus slack
SNAPSHOT_ENTITIES = ("Vendor", "ItemInventory", "ItemInventoryAssembly", "PurchaseOrder")  # what the checks (and the duplicate check) rely on


class _M(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PreviewLine(_M):
    product_code: str
    quantity: float
    unit_price: Optional[float]
    item_status: ItemStatus
    problem: Optional[ProblemCode]


class PreviewOrder(_M):
    client_ref: str
    supplier_code: Optional[str]
    vendor_status: VendorStatus
    lines: list[PreviewLine]
    line_count: int
    total_quantity: float
    total_value: Optional[float]  # null when any line has no price
    problems: list[ProblemCode]
    warnings: list[WarningCode]
    state: PreviewState
    qb_ref_number: Optional[str]
    preview_hash: str


class Gates(_M):
    writes: bool
    po_writeback: bool
    company_file_configured: bool
    stocktrim_writes: bool


class Preview(_M):
    generated_at: datetime
    target_label: Optional[str]
    snapshot_age: Optional[int]  # seconds since the oldest QuickBooks data the checks use; null = nothing read yet
    gates: Gates
    orders: list[PreviewOrder]


def approved_orders(api: StockTrimApi) -> list[PurchaseOrderResponse]:
    """Every Approved PO (pages are 1-based). Stops at the first page that brings nothing new, so a short page or an ignored `page` cannot lose or repeat orders."""
    found: dict[Any, PurchaseOrderResponse] = {}
    for page in range(1, MAX_PAGES + 1):
        before = len(found)
        for po in api.list_purchase_orders(page=page, page_size=PAGE_SIZE, status="Approved"):
            found.setdefault(po.id if po.id is not None else po.client_reference_number, po)
        if len(found) == before:
            break
    else:
        log.warning("po preview: stopped after %d pages", MAX_PAGES)
    return [po for po in found.values() if po.status == "Approved"]  # never trust the filter alone


def _snapshot(s: Session, settings: Settings, now: datetime) -> tuple[Lookups, Optional[int]]:
    synced = list(s.scalars(select(func.max(QBRecord.synced_at)).where(QBRecord.entity.in_(SNAPSHOT_ENTITIES)).group_by(QBRecord.entity)))
    age = now - min(synced) if synced else None
    # an entity with no rows was never read (or came back empty): never let the checks, above all the duplicate check, pass silently
    old = len(synced) < len(SNAPSHOT_ENTITIES) or age > SNAPSHOT_OLD_AFTER
    snap = load_snapshot(s, settings.product_key_field)
    sup = resolve_suppliers(snap.suppliers)
    lookups = Lookups.build(sup, resolve_products(snap.products, sup), stream_payloads(s, "UnitOfMeasureSet"), old)
    return lookups, None if age is None else max(0, int(age.total_seconds()))


def _marked_in_quickbooks(s: Session, markers: list[str]) -> dict[str, Optional[str]]:
    """lower-cased marker -> RefNumber of the stored QuickBooks purchase orders whose Other1 is that marker, ignoring case (over-matching only blocks)."""
    other1 = func.lower(QBRecord.payload["Other1"].astext)
    return dict(s.execute(select(other1, QBRecord.payload["RefNumber"].astext).where(QBRecord.entity == "PurchaseOrder", other1.in_([m.lower() for m in markers]))).tuples().all())


def _state(link: Optional[PoLink], in_quickbooks: bool, check: Validation) -> PreviewState:
    if link and link.status in ("created", "stocktrim_sent"):
        return "already_sent"
    if link and link.status in ("pending", "sent_to_qb"):
        return "in_progress"
    if in_quickbooks:
        return "already_in_quickbooks"
    if check.problems:
        return "blocked"
    return "failed_before" if link else "ready"


def _order(po: PurchaseOrderResponse, check: Validation, lookups: Lookups, link: Optional[PoLink], marked: dict[str, Optional[str]]) -> PreviewOrder:
    ref = po.client_reference_number or ""
    code = po.supplier.supplier_code if po.supplier else None
    lines = po.purchase_order_line_items
    marker = None if {"reference_invalid", "reference_too_long"} & set(check.problems) else other1_marker(ref).lower()
    priced = all(x.unit_price is not None and x.unit_price > 0 for x in lines)
    return PreviewOrder(
        client_ref=ref, supplier_code=code, vendor_status=lookups.vendor_status(code),
        lines=[PreviewLine(product_code=x.product_id, quantity=x.quantity, unit_price=x.unit_price, item_status=c.item_status, problem=c.problem) for x, c in zip(lines, check.lines)],
        line_count=len(lines), total_quantity=round(sum(x.quantity for x in lines), 5), total_value=round(sum(x.quantity * x.unit_price for x in lines), 2) if lines and priced else None,
        problems=check.problems, warnings=check.warnings, state=_state(link, marker in marked, check),
        qb_ref_number=(link.qb_ref_number if link and link.status in IN_QUICKBOOKS else None) or marked.get(marker),
        preview_hash=payload_hash(check.params or po.model_dump(mode="json")))


class _Read(NamedTuple):
    po: PurchaseOrderResponse
    check: Validation
    view: PreviewOrder


def _read_orders(settings: Settings, client_kw: dict[str, Any]) -> tuple[list[_Read], Optional[int]]:
    """Every Approved order as StockTrim holds it now (GET only; the client refuses anything else), checked; plus the snapshot age."""
    with closing(preflight_client(settings, client_kw)) as client:
        orders = approved_orders(StockTrimApi(client))
    target, now = stocktrim_target(settings), utcnow()
    shared = {r for r, n in Counter(norm(po.client_reference_number or "") for po in orders).items() if r and n > 1}
    refs = [po.client_reference_number or "" for po in orders]
    with session_scope() as s:
        s.connection(execution_options={"isolation_level": "REPEATABLE READ"})  # one consistent snapshot
        lookups, age = _snapshot(s, settings, now)
        links = {x.st_client_ref.lower(): x for x in s.scalars(select(PoLink).where(PoLink.target == target, func.lower(PoLink.st_client_ref).in_([r.lower() for r in refs])))}
        marked = _marked_in_quickbooks(s, [PREFIX + r for r in refs if r])
        out = []
        for po in orders:
            check = validate(po, lookups)
            if norm(po.client_reference_number or "") in shared:  # two orders would get the same marker
                check = check._replace(params=None, problems=list(dict.fromkeys([*check.problems, "reference_invalid"])))
            out.append(_Read(po, check, _order(po, check, lookups, links.get((po.client_reference_number or "").lower()), marked)))
    return out, age


def preview(settings: Settings, client_kw: dict[str, Any]) -> Preview:
    """Works with every write switch off."""
    read, age = _read_orders(settings, client_kw)
    out = [r.view for r in read]
    log.info("po preview: orders=%d states=%s", len(out), dict(Counter(o.state for o in out)))
    gates = Gates(writes=settings.writes_enabled, po_writeback=settings.po_writeback_enabled, company_file_configured=bool(settings.po_writeback_company_file),
                  stocktrim_writes=settings.stocktrim_writes_enabled)
    return Preview(generated_at=utcnow(), target_label=target_label(stocktrim_target(settings)), snapshot_age=age, gates=gates, orders=out)


# ---- send / retry / cancel / list ---------------------------------------------------------------

class SendOrder(_M):
    client_ref: str = Field(min_length=1, max_length=64, pattern=r"^[^\x00-\x1f\x7f]+$")
    preview_hash: str = Field(pattern=r"^[0-9a-f]{64}$")


class SendRequest(_M):
    request_id: UUID  # one per click: repeating it creates nothing new
    orders: list[SendOrder] = Field(min_length=1, max_length=100)  # the real limit is PO_WRITEBACK_MAX_PER_SEND

    @field_validator("orders")
    @classmethod
    def _unique(cls, v: list[SendOrder]) -> list[SendOrder]:
        if len({norm(o.client_ref) for o in v}) != len(v):
            raise ValueError("an order is listed twice")
        return v


SendOutcome = Literal["queued", "in_progress", "already_sent", "failed", "already_in_quickbooks", "blocked", "changed", "not_approved", "marker_in_use"]


class SendResult(_M):
    client_ref: str
    outcome: SendOutcome
    link_id: Optional[int] = None
    job_id: Optional[int] = None
    problems: list[ProblemCode] = []


class SendResponse(_M):
    results: list[SendResult]


class LinkOut(_M):
    id: int
    client_ref: str
    status: str
    error_code: Optional[str]
    qb_status_code: Optional[int]
    qb_ref_number: Optional[str]
    qb_txn_id: Optional[str]
    attempts: int
    job_id: Optional[int]
    job_status: Optional[str]
    requested_by: str
    created_at: datetime
    updated_at: datetime
    st_error_code: Optional[str]  # why StockTrim is not marked Sent (yet); on `stocktrim_sent` a warning
    st_next_attempt_at: Optional[datetime]  # null with an error on a `created` row = no further tries


class Links(_M):
    links: list[LinkOut]


class PoError(Exception):
    def __init__(self, status: int, code: str):
        super().__init__(code)
        self.status, self.code = status, code


def _link_out(link: PoLink, job_status: Optional[str]) -> LinkOut:
    return LinkOut(client_ref=link.st_client_ref, job_status=job_status,
                   **{k: getattr(link, k) for k in LinkOut.model_fields if k not in ("client_ref", "job_status")})


def _refuse_while_syncing() -> None:
    if syncing():
        raise PoError(409, "sync_running")


def _gates(settings: Settings) -> None:
    """403 with the first switch that is off; 409 while a sync cycle or push is running, or after QuickBooks failed to keep a marker."""
    if off := switched_off(settings) or (None if settings.stocktrim_writes_enabled else "stocktrim_writes_disabled"):
        raise PoError(403, off)
    _refuse_while_syncing()
    with session_scope() as s:
        if marker_not_kept(s, stocktrim_target(settings)):
            raise PoError(409, "marker_not_kept")


def _read_for_writing(settings: Settings, client_kw: dict[str, Any]) -> list[_Read]:
    read, _ = _read_orders(settings, client_kw)
    _refuse_while_syncing()  # again: the StockTrim reads take a while, and nothing has been written yet
    return read


def _job_open(s: Session, link: PoLink) -> bool:
    return bool(link.job_id and (job := s.get(Job, link.job_id, with_for_update=True)) and job.status in OPEN_JOB_STATUSES)


def _wrong_order_may_remain(s: Session, link: PoLink, item: _Read) -> bool:
    """Sending again clears the error code, and with it the sync's distrust of the marker. So after a wrong-order failure that needs a full purchase-order
    read made SINCE the failure which no longer holds the marker."""
    if link.error_code not in WRONG_PO_CODES:
        return False
    oldest = s.scalar(select(func.min(QBRecord.synced_at)).where(QBRecord.entity == "PurchaseOrder"))
    return item.view.state == "already_in_quickbooks" or oldest is None or oldest <= link.updated_at


def _queue(s: Session, target: str, item: _Read, link: Optional[PoLink], request_id: UUID, actor: str) -> SendResult:
    """po_link `pending` + its QuickBooks job, in the caller's ONE transaction."""
    ref = item.view.client_ref
    job = Job(job_type=ADD_JOB, idempotency_key=idempotency_key(target, ref.lower(), str(request_id)), params={})
    s.add(job)
    s.flush()
    values: dict[str, Any] = {"st_client_ref": ref, "st_po_id": item.po.id, "qb_other1": other1_marker(ref), "payload_hash": item.view.preview_hash,
                              "job_id": job.id, "request_id": request_id, "requested_by": actor}
    if link is None:
        link = PoLink(target=target, status="pending", **values)
        s.add(link)
        s.flush()
    else:  # failed -> pending; what an earlier attempt learnt is forgotten, created_at (the duplicate-search window) is kept
        cleared = ("error_code", "qb_status_code", "qb_txn_id", "qb_ref_number", "qb_txn_number", "qb_edit_sequence", "qb_txn_date", "sent_to_qb_at", "created_in_qb_at")
        if not transition(s, link.id, "failed", "pending", attempts=0, **dict.fromkeys(cleared), **values):
            raise PoError(409, "link_changed")
    job.params = {"link_id": link.id, "order": item.check.params, "st_created": item.po.created_date}
    return SendResult(client_ref=ref, outcome="queued", link_id=link.id, job_id=job.id)


def _existing(link: PoLink, ref: str) -> SendResult:
    outcome = "in_progress" if link.status in UNSENT_OR_UNKNOWN else "already_sent" if link.status in IN_QUICKBOOKS else "failed"
    return SendResult(client_ref=ref, outcome=outcome, link_id=link.id, job_id=link.job_id)


def _link_of(s: Session, target: str, ref: str) -> Optional[PoLink]:
    return s.scalar(select(PoLink).where(PoLink.target == target, func.lower(PoLink.st_client_ref) == ref.lower()).with_for_update())


def _send_one(target: str, wanted: SendOrder, found: list[_Read], request_id: UUID, actor: str) -> SendResult:
    ref = wanted.client_ref
    try:
        with session_scope() as s:
            link = _link_of(s, target, ref)
            if link and (link.status != "failed" or link.request_id == request_id):
                return _existing(link, ref)
            if not found:
                return SendResult(client_ref=ref, outcome="not_approved")
            item = found[0]
            if item.view.state == "already_in_quickbooks":
                return SendResult(client_ref=ref, outcome="already_in_quickbooks", link_id=link and link.id)
            if item.view.problems or item.check.params is None:
                return SendResult(client_ref=ref, outcome="blocked", problems=item.view.problems)
            if item.view.preview_hash != wanted.preview_hash:
                return SendResult(client_ref=ref, outcome="changed")
            if link and _wrong_order_may_remain(s, link, item):
                return SendResult(client_ref=ref, outcome="already_in_quickbooks", link_id=link.id)
            if link and _job_open(s, link):
                return _existing(link, ref).model_copy(update={"outcome": "in_progress"})
            return _queue(s, target, item, link, request_id, actor)
    except IntegrityError:  # a concurrent send got there first, or the marker belongs to another StockTrim account's ledger
        with session_scope() as s:
            if link := _link_of(s, target, ref):
                return _existing(link, ref)
            if s.scalar(select(PoLink.id).where(func.lower(PoLink.qb_other1) == (PREFIX + ref).lower())):
                return SendResult(client_ref=ref, outcome="marker_in_use")
        raise


def send(settings: Settings, client_kw: dict[str, Any], body: SendRequest, actor: str) -> SendResponse:
    """Queue the QuickBooks job of every listed order that is still Approved, valid and unchanged since the preview."""
    _gates(settings)
    if len(body.orders) > settings.po_writeback_max_per_send:
        raise PoError(422, "too_many_orders")
    read = _read_for_writing(settings, client_kw)
    target = stocktrim_target(settings)
    results = [_send_one(target, o, [r for r in read if norm(r.view.client_ref) == norm(o.client_ref)], body.request_id, actor) for o in body.orders]
    log.info("po send: orders=%d outcomes=%s", len(results), dict(Counter(r.outcome for r in results)))
    return SendResponse(results=results)


def _own_link(s: Session, settings: Settings, link_id: int, lock: bool = True) -> PoLink:
    link = s.get(PoLink, link_id, with_for_update=True if lock else None)
    if link is None or link.target != stocktrim_target(settings):
        raise PoError(404, "link_not_found")
    return link


def retry(settings: Settings, client_kw: dict[str, Any], link_id: int, actor: str) -> LinkOut:
    """A `failed` order again, only if it is still Approved and would send exactly what it sent before (otherwise: preview and send). The job looks
    the order up in QuickBooks before it adds."""
    _gates(settings)
    with session_scope() as s:
        link = _own_link(s, settings, link_id, lock=False)
    if link.status != "failed":
        raise PoError(409, "not_retryable")
    if link.error_code == "po_deleted":  # somebody deleted it on purpose: only a fresh send from the preview may create it again
        raise PoError(409, "po_deleted")
    read = _read_for_writing(settings, client_kw)
    found = [r for r in read if norm(r.view.client_ref) == norm(link.st_client_ref)]
    if not found:
        raise PoError(409, "not_approved")
    if found[0].view.problems or found[0].check.params is None:
        raise PoError(409, "blocked")
    if found[0].view.preview_hash != link.payload_hash:
        raise PoError(409, "payload_changed")
    with session_scope() as s:
        link = _own_link(s, settings, link_id)
        if link.status != "failed" or link.error_code == "po_deleted":
            raise PoError(409, "not_retryable")
        if _wrong_order_may_remain(s, link, found[0]):
            raise PoError(409, link.error_code)
        if _job_open(s, link):
            raise PoError(409, "job_open")
        queued = _queue(s, link.target, found[0], link, uuid4(), actor)
        s.refresh(link)
        log.info("po retry: link=%d job=%d", link.id, queued.job_id)
        return _link_out(link, "queued")


def cancel(settings: Settings, link_id: int) -> LinkOut:
    """Give up on an order that is not known to be in QuickBooks. A running job cannot be cancelled; a queued one is, in the same transaction."""
    with session_scope() as s:
        link = _own_link(s, settings, link_id)
        if link.status not in UNSENT_OR_UNKNOWN:
            raise PoError(409, "not_cancellable")
        job = s.get(Job, link.job_id, with_for_update=True) if link.job_id else None
        if job and job.status == "running":
            raise PoError(409, "job_running")
        if job and job.status == "queued":
            set_job(s, job.id, "error", "cancelled")
        fail_link(s, link, "po_cancelled")
        s.refresh(link)
        log.info("po cancel: link=%d", link.id)
        return _link_out(link, job and job.status)


def links(settings: Settings, limit: int) -> Links:
    """This StockTrim account's ledger, newest first."""
    with session_scope() as s:
        q = select(PoLink, Job.status).outerjoin(Job, Job.id == PoLink.job_id).where(PoLink.target == stocktrim_target(settings)).order_by(PoLink.id.desc()).limit(limit)
        return Links(links=[_link_out(link, status) for link, status in s.execute(q)])
