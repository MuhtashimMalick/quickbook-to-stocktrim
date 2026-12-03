"""Statuses and codes of the PO write-back, the only writer of po_link.status, and what the sync reads from po_link."""
from typing import Any, Literal

from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session

from ..models import PO_LINK_ERROR_CODES, PO_LINK_STATUSES, PoLink, utcnow
from .identity import PoLinkRef

__all__ = ["ALLOWED", "PO_LINK_ERROR_CODES", "PO_LINK_STATUSES", "PreviewState", "ProblemCode", "WarningCode", "transition"]

ProblemCode = Literal["no_lines", "vendor_unknown", "vendor_inactive", "item_unknown", "item_inactive", "item_ambiguous", "bad_quantity", "unit_unknown",
                      "reference_too_long", "reference_invalid", "quickbooks_origin"]
WarningCode = Literal["price_missing", "snapshot_old"]
PreviewState = Literal["ready", "blocked", "in_progress", "already_sent", "failed_before", "already_in_quickbooks"]
# po_link.st_error_code: why StockTrim is not marked Sent yet (stocktrim_reference_in_use: a warning, it was marked without the number)
StUpdateCode = Literal["stocktrim_po_missing", "stocktrim_unavailable", "stocktrim_rejected", "stocktrim_bad_response", "stocktrim_not_marked",
                       "qb_order_not_in_snapshot", "stocktrim_reference_in_use", "stocktrim_update_failed"]

ALLOWED = frozenset({("pending", "sent_to_qb"), ("sent_to_qb", "created"), ("created", "stocktrim_sent"), ("pending", "created"),
                     ("pending", "failed"), ("sent_to_qb", "failed"), ("failed", "pending"),
                     ("created", "failed"), ("stocktrim_sent", "failed"),  # these two: only the CLI delete (po_deleted)
                     ("failed", "created")})  # only the CLI adopt (the order proved to be in QuickBooks)


IN_QUICKBOOKS = ("created", "stocktrim_sent")  # only then are a row's TxnID and RefNumber trusted


# The marker was found on an order that is not (provably) ours: such a row must not make the sync send that order under the StockTrim reference
WRONG_PO_CODES = ("qb_vendor_mismatch", "qb_duplicate_marker")


def link_refs(session: Session, target: str) -> list[PoLinkRef]:
    """Every po_link row of this StockTrim account (any status: it knows StockTrim's casing of the reference), except those with a WRONG_PO_CODES error.
    The sync may send the order's number only once the status update has found it free: `stocktrim_sent` without the in-use warning (else hold_number)."""
    trusted = or_(PoLink.error_code.is_(None), PoLink.error_code.notin_(WRONG_PO_CODES))
    columns = (PoLink.st_client_ref, PoLink.status, PoLink.qb_txn_id, PoLink.qb_ref_number, PoLink.st_error_code)
    rows = session.execute(select(*columns).where(PoLink.target == target, trusted).order_by(PoLink.id))
    return [PoLinkRef(ref, *((txn, number) if status in IN_QUICKBOOKS else (None, None)), status != "stocktrim_sent" or st_error == "stocktrim_reference_in_use")
            for ref, status, txn, number, st_error in rows]


def transition(session: Session, link_id: int, frm: str, to: str, **values: Any) -> bool:
    """Compare-and-set: move the row from `frm` to `to` (plus `values`). False = it was no longer in `frm`, so nothing changed."""
    if (frm, to) not in ALLOWED:
        raise ValueError(f"po_link transition not allowed: {frm} -> {to}")
    stmt = update(PoLink).where(PoLink.id == link_id, PoLink.status == frm).values(status=to, updated_at=utcnow(), **values)
    return session.execute(stmt).rowcount == 1
