"""Stage 5: once QuickBooks has confirmed a purchase order (po_link `created`), mark the StockTrim order Sent.
A small loop that only ever looks at `created` rows of the current StockTrim account (it never discovers orders). Logs ids and codes only."""
import logging
import threading
from collections.abc import Callable
from contextlib import closing
from datetime import datetime, time, timedelta, timezone
from typing import Any, Optional

from sqlalchemy import or_, select

from ..config import Settings
from ..db import session_scope
from ..domain.from_qb import stream_payloads
from ..models import PoLink, utcnow
from ..stocktrim.api import StockTrimApi
from ..stocktrim.client import StockTrimClient
from ..stocktrim.dto import PurchaseOrderLine, PurchaseOrderRequest, PurchaseOrderResponse, PurchaseOrderSupplier
from ..stocktrim.errors import StockTrimBadResponse, StockTrimError, StockTrimRejected, StockTrimUnavailable
from ..stocktrim.target import stocktrim_target
from ..sync.mappers import po_identities
from .qbjobs import syncing
from .states import WRONG_PO_CODES, StUpdateCode, link_refs, transition

log = logging.getLogger("app.po_writeback.ack")
POLL_SECONDS = 60
BACKOFF = tuple(timedelta(minutes=m) for m in (1, 5, 30, 120))  # the last one repeats
MAX_ATTEMPTS = 20
DONE = ("Sent", "Received")
NEVER_ACK = ("qb_marker_mismatch", *WRONG_PO_CODES)
CODE_OF: tuple[tuple[type[Exception], StUpdateCode], ...] = ((StockTrimUnavailable, "stocktrim_unavailable"), (StockTrimRejected, "stocktrim_rejected"),
                                                             (StockTrimBadResponse, "stocktrim_bad_response"), (StockTrimError, "stocktrim_unavailable"))
_wake = threading.Event()


def wake() -> None:
    """Something may have become `created`: look now instead of at the next poll."""
    _wake.set()


class _Failed(Exception):
    def __init__(self, code: StUpdateCode):
        super().__init__(code)
        self.code = code


class _Postponed(Exception):
    """Not the moment (a sync started, or the row moved on): nothing is counted."""


def _same(a: Optional[str], b: str) -> bool:
    return (a or "").casefold() == b.casefold()


def _aware(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    at = datetime.fromisoformat(value)
    return at if at.tzinfo else at.replace(tzinfo=timezone.utc)


def _due(target: str, now: datetime) -> Any:
    return select(PoLink).where(
        PoLink.target == target, PoLink.status == "created", PoLink.st_attempts < MAX_ATTEMPTS,
        or_(PoLink.error_code.is_(None), PoLink.error_code.notin_(NEVER_ACK)), PoLink.st_error_code.is_distinct_from("stocktrim_po_missing"),
        or_(PoLink.st_next_attempt_at.is_(None), PoLink.st_next_attempt_at <= now)).order_by(PoLink.id)


def _reference_number(target: str, txn_id: str) -> Optional[str]:
    """Exactly what the nightly sync would send: po_identities() over the whole purchase-order snapshot."""
    with session_scope() as s:
        ids = po_identities(list(stream_payloads(s, "PurchaseOrder")), link_refs(s, target))
    if txn_id not in ids:
        raise _Failed("qb_order_not_in_snapshot")
    return ids[txn_id].reference_number


def _sent_request(found: PurchaseOrderResponse, link: PoLink, reference: Optional[str]) -> PurchaseOrderRequest:
    """The order as StockTrim holds it now (supplier and lines as read), as Sent. StockTrim requires orderDate for that: QuickBooks' TxnDate."""
    lines = [PurchaseOrderLine(product_id=x.product_id, quantity=x.quantity, unit_price=x.unit_price, eta_date=_aware(x.eta_date), received_date=_aware(x.received_date))
             for x in found.purchase_order_line_items]
    return PurchaseOrderRequest(
        client_reference_number=found.client_reference_number, supplier=PurchaseOrderSupplier(supplier_code=found.supplier and found.supplier.supplier_code),
        purchase_order_line_items=lines, status="Sent", reference_number=reference,
        order_date=datetime.combine(link.qb_txn_date, time(), tzinfo=timezone.utc) if link.qb_txn_date else None)


class Acknowledger:
    def __init__(self, settings: Settings, client_kw: Optional[dict[str, Any]] = None, clock: Callable[[], datetime] = utcnow):
        self.settings, self.kw, self.clock = settings, client_kw or {}, clock
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None

    def start(self) -> None:
        if self.settings.stocktrim_writes_enabled and not self._thread:
            self._stop.clear()
            self._thread = threading.Thread(target=self._loop, name="po-ack", daemon=True)  # daemon: a repeated POST is safe
            self._thread.start()

    def stop(self, timeout: float = 2.0) -> None:
        self._stop.set()
        _wake.set()
        if self._thread:
            self._thread.join(timeout)

    @property
    def running(self) -> bool:
        return bool(self._thread and self._thread.is_alive())

    def _loop(self) -> None:
        while True:
            _wake.clear()
            if self._stop.is_set():
                return
            try:
                self.run_once()
            except Exception as e:  # noqa: BLE001 - a DB blip must not end the loop
                log.error("po ack pass failed: %s", type(e).__name__)
            _wake.wait(POLL_SECONDS)

    def run_once(self) -> None:
        s_ = self.settings
        if not (s_.stocktrim_writes_enabled and s_.stocktrim_auth_id and s_.stocktrim_auth_signature) or syncing():
            return
        target = stocktrim_target(s_)
        with session_scope() as s:
            ids = [x.id for x in s.scalars(_due(target, self.clock()))]
        if not ids:
            return
        # the process-wide rate limiter; retry sleeps end at once on shutdown
        with closing(StockTrimClient.from_settings(s_, **{"sleep": self._stop.wait, **self.kw})) as client:
            for link_id in ids:
                if self._stop.is_set() or syncing():
                    return
                self._one(StockTrimApi(client), target, link_id)

    def _one(self, api: StockTrimApi, target: str, link_id: int) -> None:
        with session_scope() as s:
            link = s.scalar(_due(target, self.clock()).where(PoLink.id == link_id))
        if link is None:
            return
        try:
            warning = self._mark_sent(api, target, link)
        except _Postponed:
            return
        except Exception as e:  # noqa: BLE001 - every failure is recorded on the row and backed off
            code = e.code if isinstance(e, _Failed) else next((c for t, c in CODE_OF if isinstance(e, t)), "stocktrim_update_failed")
            self._failed(link_id, code)
            log.warning("po ack: link=%d failed=%s (%s)", link_id, code, type(e).__name__)
            return
        with session_scope() as s:
            done = transition(s, link_id, "created", "stocktrim_sent", stocktrim_sent_at=self.clock(), st_error_code=warning, st_next_attempt_at=None)
        log.info("po ack: link=%d sent=%s warning=%s", link_id, done, warning)

    def _mark_sent(self, api: StockTrimApi, target: str, link: PoLink) -> Optional[StUpdateCode]:
        """Returns a warning code (or None) once StockTrim shows the order as Sent/Received; raises otherwise."""
        ref = link.st_client_ref
        found = api.get_purchase_order(ref)
        if found is None:
            raise _Failed("stocktrim_po_missing")
        if not _same(found.client_reference_number, ref):  # another order's referenceNumber equals our reference: ours may well exist, so keep trying
            raise _Failed("stocktrim_update_failed")
        reference, warning = _reference_number(target, link.qb_txn_id), None  # already suffixed when QuickBooks orders share a number
        if reference and (other := api.get_purchase_order(reference)) and not _same(other.client_reference_number, ref):
            reference, warning = None, "stocktrim_reference_in_use"  # StockTrim merges orders that share a referenceNumber
        if found.status in DONE:  # never re-POSTed (it could take Received back to Sent); once `stocktrim_sent` the nightly sync sends a free number
            return warning
        with session_scope() as s:  # last look before writing: a CLI delete (po_deleted) or a sync may have happened during the reads
            if s.scalar(_due(target, self.clock()).where(PoLink.id == link.id)) is None or syncing() or self._stop.is_set():
                raise _Postponed
        api.post_purchase_order(_sent_request(found, link, reference))
        after = api.get_purchase_order(ref)
        if after is None or after.status not in DONE:
            raise _Failed("stocktrim_not_marked")
        return warning

    def _failed(self, link_id: int, code: StUpdateCode) -> None:
        with session_scope() as s:
            link = s.get(PoLink, link_id, with_for_update=True)
            if link is None or link.status != "created":
                return
            link.st_attempts += 1
            link.st_error_code = code
            final = code == "stocktrim_po_missing" or link.st_attempts >= MAX_ATTEMPTS
            link.st_next_attempt_at = None if final else self.clock() + BACKOFF[min(link.st_attempts, len(BACKOFF)) - 1]
