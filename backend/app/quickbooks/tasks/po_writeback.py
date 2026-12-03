"""The only code that writes purchase orders to QuickBooks: add (StockTrim order -> PO) and delete (CLI only, our own PO); get (look up by marker) and
adopt (CLI only: record an order that is already there) only read QuickBooks. When anything is unclear: send nothing that writes and record why."""
from collections.abc import Generator
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from typing import Any, Optional

from qbwc_kit import TaskContext, qbxml
from sqlalchemy import delete, select

from ... import jobs
from ...db import session_scope
from ...models import Job, PoLink, QBRecord, utcnow
from ...po_writeback.identity import parse_marker, payload_hash
from ...po_writeback.qbjobs import (
    ADD_JOB,
    ADOPT_JOB,
    DELETE_JOB,
    GET_JOB,
    OPEN_JOB_STATUSES,
    UNSENT_OR_UNKNOWN,
    fail_link,
    find_link,
    marker_not_kept,
    refuse_add,
    right_company,
    set_job,
    switched_off,
)
from ...po_writeback.states import IN_QUICKBOOKS, transition
from ...stocktrim.target import stocktrim_target
from .. import snapshot
from .base import MAX_PAGES, Flow, JobTask, Outcome, as_list

LOCKED_CODES = {3175, 3176}  # a record or list is in use in QuickBooks: nothing was created, try again
REFERENCE_CODE = 3140  # the vendor or item ListID does not exist any more

Scan = Generator[Any, Any, "tuple[Optional[Outcome], list[dict[str, Any]]]"]


def scan_marker(task: JobTask, ctx: TaskContext, marker: str, since: Optional[str] = None, linked: bool = False) -> Scan:
    """Every purchase order whose header Other1 IS `marker` (whole string, ignoring case), over all pages, no vendor filter.
    Anything short of a complete answer is a failure: the caller must then neither add nor delete."""
    extra: dict[str, Any] = {"ModifiedDateRangeFilter": {"FromModifiedDate": since}} if since else {}
    extra["IncludeLineItems"] = True
    if linked:
        extra["IncludeLinkedTxns"] = True
    request = qbxml.query("PurchaseOrder", extra=extra, max_returned=task.settings.page_size, iterator="Start")
    found: dict[str, dict[str, Any]] = {}
    for page in range(MAX_PAGES):
        rs = yield from task.send(ctx, request, "PurchaseOrder_marker")
        if rs is None or rs.name != "PurchaseOrderQueryRs":
            return Outcome("error", "no answer to the purchase order query"), []
        if rs.status_code == 1 and page == 0:
            return None, []
        if rs.status_code != 0:
            return task.failure("PurchaseOrder", rs), []
        if rs.iterator_remaining_count is None:
            break
        for po in rs.records:
            if str(po.get("Other1") or "").casefold() == marker.casefold():
                if not po.get("TxnID"):
                    return Outcome("error", "a matching purchase order has no TxnID"), []
                found[po["TxnID"]] = po
        if not rs.has_more:
            return None, list(found.values())
        if not rs.iterator_id:
            break
        request.iterator, request.iterator_id = "Continue", rs.iterator_id
    return Outcome("error", "incomplete purchase order query"), []


def _day(value: Any) -> Optional[date]:
    """The UTC day of an ISO date or date-time; None when unreadable (or a .NET 'no date', year 1)."""
    try:
        at = datetime.fromisoformat(str(value))
    except ValueError:
        return None
    if at.year <= 2000:
        return None
    return (at.astimezone(timezone.utc) if at.tzinfo else at).date()


def search_since(st_created: Any, link_created: datetime) -> str:
    """FromModifiedDate of the duplicate query, as a date only (QuickBooks reads it in its own time zone; the margin covers that):
    2 days before the StockTrim order was created (never later than 2 days before our link), else 30 days before the link."""
    linked = link_created.astimezone(timezone.utc).date()
    created = _day(st_created)
    return (min(created, linked) - timedelta(days=2) if created else linked - timedelta(days=30)).isoformat()


def add_fields(order: dict[str, Any]) -> dict[str, Any]:
    """The stored parameters in qbXML schema order (JSONB does not keep key order). Only these fields can ever be sent."""
    lines = [{"ItemRef": {"ListID": x["ItemRef"]["ListID"]}, "Quantity": x["Quantity"], **{k: x[k] for k in ("UnitOfMeasure", "Rate") if k in x}}
             for x in order["PurchaseOrderLineAdd"]]
    return {"VendorRef": {"ListID": order["VendorRef"]["ListID"]}, "Other1": order["Other1"], "PurchaseOrderLineAdd": lines}


def record_created(s, link: PoLink, po: dict[str, Any], job_id: int, error_code: Optional[str] = None) -> bool:
    """The link becomes `created` with what QuickBooks answered, and the order enters qb_records, in the caller's transaction. False: the link moved."""
    if not transition(s, link.id, link.status, "created", qb_txn_id=po["TxnID"], qb_ref_number=po.get("RefNumber"), qb_txn_number=po.get("TxnNumber"),
                      qb_edit_sequence=po.get("EditSequence"), qb_txn_date=_day(po.get("TxnDate")), created_in_qb_at=utcnow(), error_code=error_code, qb_status_code=None,
                      st_attempts=0, st_next_attempt_at=None, st_error_code=None, stocktrim_sent_at=None):  # the StockTrim update starts afresh
        return False
    snapshot.upsert_records("PurchaseOrder", [po], job_id, session=s)
    return True


def _vendor_of(po: dict[str, Any]) -> Optional[str]:
    return (po.get("VendorRef") or {}).get("ListID")


class StockTrimPOAddTask(JobTask):
    """One po_link row -> at most one QuickBooks purchase order. QuickBooks numbers it; Other1 = 'ST:<clientRef>' is the only marker."""

    job_type = ADD_JOB
    is_write = True

    @classmethod
    def refused(cls, job_id: int, message: str) -> None:
        refuse_add(job_id, message)

    def _link(self, s, lock: bool = True) -> Optional[PoLink]:
        """The po_link row this job belongs to (None: another job took it over, or the StockTrim account changed)."""
        link = s.get(PoLink, int(self.params.get("link_id") or 0), with_for_update=True if lock else None)
        return link if link and link.job_id == self.job_id and link.target == stocktrim_target(self.settings) else None

    def _end(self, outcome: Outcome, code: Optional[str] = None, fail: bool = False, qb_status_code: Optional[int] = None, count: bool = False) -> Outcome:
        """Record an unsuccessful run; link and job change in ONE transaction."""
        with session_scope() as s:
            link = self._link(s)
            if link and link.status in UNSENT_OR_UNKNOWN:
                link.attempts += int(count)
                if fail:
                    fail_link(s, link, code, qb_status_code=qb_status_code)
                elif code:
                    link.error_code, link.qb_status_code = code, qb_status_code
            set_job(s, self.job_id, outcome.status, outcome.message, outcome.result)
        return outcome

    def _blocked(self, ctx: TaskContext, status: str) -> Optional[Outcome]:
        """The gates. A `pending` link fails (nothing was ever handed out); an unknown outcome stays `sent_to_qb`. A wrong company file counts as an
        attempt for the latter, so it is not re-queued for ever."""
        if off := switched_off(self.settings):
            return self._end(Outcome("error", off), "po_writes_disabled", fail=status == "pending")
        if not right_company(self.settings, ctx.company_file):
            return self._end(Outcome("error", "wrong company file open: nothing was sent"), "wrong_company_file", fail=status == "pending", count=status == "sent_to_qb")
        with session_scope() as s:
            broken = marker_not_kept(s, stocktrim_target(self.settings))
        if broken:
            return self._end(Outcome("error", "blocked: QuickBooks did not keep Other1 on an earlier order; nothing was sent"), "po_writes_disabled", fail=status == "pending")
        return None

    def execute(self, ctx: TaskContext) -> Flow:
        with session_scope() as s:
            link = self._link(s, lock=False)
        if link is None:
            return Outcome("error", "no purchase order link for this job")
        if link.status in IN_QUICKBOOKS:
            return Outcome("done", "already in QuickBooks; not added", {"txn_id": link.qb_txn_id, "ref_number": link.qb_ref_number})
        if link.status not in UNSENT_OR_UNKNOWN:
            return Outcome("error", f"link is {link.status}; not added")
        if blocked := self._blocked(ctx, link.status):
            return blocked
        if link.attempts >= self.settings.po_qb_max_attempts:
            return self._end(Outcome("error", "attempts exhausted"), "qb_attempts_exhausted", fail=True)
        order = self.params.get("order") or {}
        if payload_hash(order) != link.payload_hash or str(order.get("Other1", "")).casefold() != link.qb_other1.casefold():
            return self._end(Outcome("error", "stored order does not match the link; nothing was sent"), "payload_changed", fail=link.status == "pending")
        fields = add_fields(order)
        marker = fields["Other1"]
        with session_scope() as s:
            row = self._link(s)
            if row is None:
                return Outcome("error", "the link changed; nothing was sent")
            row.attempts += 1  # only a run that really asks QuickBooks counts
            mine = row.attempts

        failure, matches = yield from scan_marker(self, ctx, marker, since=search_since(self.params.get("st_created"), link.created_at))
        if failure:  # never add on an unanswered duplicate check
            return self._end(failure)
        if len(matches) > 1:
            ids = ", ".join(str(p["TxnID"]) for p in matches)
            return self._end(Outcome("error", f"{len(matches)} purchase orders already carry {marker} ({ids}); nothing was added"), "qb_duplicate_marker", fail=True)
        if matches:
            found = matches[0]
            if _vendor_of(found) != fields["VendorRef"]["ListID"]:
                message = f"TxnID {found['TxnID']} carries {marker} but has another vendor: not adopted, nothing added"
                return self._end(Outcome("error", message), "qb_vendor_mismatch", fail=True)
            return self._created(found, "found in QuickBooks; adopted, not added")
        if blocked := self._blocked(ctx, link.status):
            return blocked

        # committed BEFORE the request is handed out: from here the order may exist in QuickBooks whatever happens to us
        with session_scope() as s:
            row = self._link(s)
            if row is None or row.status not in UNSENT_OR_UNKNOWN or row.attempts != mine:
                return Outcome("error", "the link changed while QuickBooks was asked; nothing was added")
            values = {"sent_to_qb_at": utcnow(), "error_code": None, "qb_status_code": None}
            if row.status == "pending":
                if not transition(s, row.id, "pending", "sent_to_qb", **values):
                    return Outcome("error", "the link changed while QuickBooks was asked; nothing was added")
            else:
                for key, value in values.items():
                    setattr(row, key, value)

        rs = yield from self.send(ctx, qbxml.add("PurchaseOrder", fields), "PurchaseOrderAdd")
        if rs is None or rs.name != "PurchaseOrderAddRs":
            return self._end(Outcome("error", "add response lost; the next update looks the order up before adding"), "qb_outcome_unknown")
        po = rs.records[0] if rs.records else {}
        if po.get("TxnID"):  # it exists, even if QuickBooks attached a warning status
            if po.get("Other1") != marker:
                return self._created(po, f"created, but QuickBooks did not keep Other1 = {marker}: check it by hand; do NOT send it again", "qb_marker_mismatch")
            return self._created(po, "created")
        if rs.status_code == 0:
            return self._end(Outcome("error", "add reported success without a TxnID"), "qb_outcome_unknown")
        outcome = self.failure("PurchaseOrder", rs)
        if rs.status_code in LOCKED_CODES:
            return self._end(outcome, "qb_locked", qb_status_code=rs.status_code)
        return self._end(outcome, "qb_reference_invalid" if rs.status_code == REFERENCE_CODE else "qb_rejected", fail=True, qb_status_code=rs.status_code)

    def _created(self, po: dict[str, Any], message: str, error_code: Optional[str] = None) -> Outcome:
        """TxnID known: link `created`, the order in qb_records and the job, in ONE transaction."""
        result = {"txn_id": po["TxnID"], "ref_number": po.get("RefNumber")}
        outcome = Outcome("error" if error_code else "done", message, result)
        with session_scope() as s:
            row = self._link(s)
            if row is None or row.status not in UNSENT_OR_UNKNOWN or not record_created(s, row, po, self.job_id, error_code):
                return Outcome("error", f"{message}; TxnID {po['TxnID']} could not be recorded on the link", result)
            set_job(s, self.job_id, outcome.status, outcome.message, result)
        return outcome


# ---- get / delete (CLI only) --------------------------------------------------------------------

def _po_lines(po: dict[str, Any]) -> list[dict[str, Any]]:
    groups = [g for g in as_list(po.get("PurchaseOrderLineGroupRet")) if isinstance(g, dict)]
    lines = [*as_list(po.get("PurchaseOrderLineRet")), *(x for g in groups for x in as_list(g.get("PurchaseOrderLineRet")))]
    return [x for x in lines if isinstance(x, dict)]


def _name(ref: Any) -> Optional[str]:
    return (ref.get("FullName") or ref.get("ListID")) if isinstance(ref, dict) else None


def summary(po: dict[str, Any]) -> dict[str, Any]:
    return {"txn_id": po.get("TxnID"), "ref_number": po.get("RefNumber"), "other1": po.get("Other1"), "vendor": _name(po.get("VendorRef")),
            "txn_date": po.get("TxnDate"), "fully_received": po.get("IsFullyReceived"), "manually_closed": po.get("IsManuallyClosed"),
            "linked_transactions": len(as_list(po.get("LinkedTxn"))),
            "lines": [{"item": _name(x.get("ItemRef")), "quantity": x.get("Quantity"), "received": x.get("ReceivedQuantity")} for x in _po_lines(po)]}


def _untouched(po: dict[str, Any]) -> list[str]:
    """Why this order may not be deleted for what has happened to it. Unreadable = refuse."""
    reasons = []
    lines = _po_lines(po)
    try:  # QuickBooks answers ReceivedQuantity on every item line; only a text line may lack it
        received = [Decimal(x["ReceivedQuantity"] if "ItemRef" in x else x.get("ReceivedQuantity", "0")) for x in lines]
    except (KeyError, InvalidOperation, TypeError):
        received = None
    if not lines or received is None:
        reasons.append("lines_unverifiable")
    elif any(q != 0 for q in received):
        reasons.append("received")
    if po.get("IsFullyReceived") != "false":
        reasons.append("received")
    if po.get("IsManuallyClosed") != "false":
        reasons.append("manually_closed")
    if po.get("LinkedTxn"):
        reasons.append("linked_transactions")
    return list(dict.fromkeys(reasons))


def delete_refusals(task: JobTask, ctx: TaskContext, marker: str, matches: list[dict[str, Any]], link: Optional[PoLink]) -> list[str]:
    """Every reason not to delete, judged on what QuickBooks answered just now. Empty = the one match may be deleted."""
    reasons = [] if task.settings.writes_enabled else ["writes_disabled"]
    if not right_company(task.settings, ctx.company_file):
        reasons.append("wrong_company_file")
    if parse_marker(marker) is None:
        reasons.append("not_a_stocktrim_marker")
    if len(matches) != 1:
        return [*reasons, "no_match" if not matches else "several_matches"]
    if link is None:
        reasons.append("no_link")
    elif link.qb_txn_id != matches[0]["TxnID"]:
        reasons.append("link_has_another_txn_id")
    elif link.status not in IN_QUICKBOOKS:
        reasons.append("link_not_created")
    return reasons + _untouched(matches[0])


def _link_info(link: Optional[PoLink]) -> Optional[dict[str, Any]]:
    return {"id": link.id, "status": link.status, "error_code": link.error_code, "txn_id": link.qb_txn_id} if link else None


class _MarkerTask(JobTask):
    def _stored_link(self, marker: str) -> Optional[PoLink]:
        with session_scope() as s:
            return find_link(s, stocktrim_target(self.settings), marker)


class StockTrimPOGetTask(_MarkerTask):
    """Read only. With params.preview_delete it also says what `delete` would do. With params.since it sends the add's own windowed duplicate query."""

    job_type = GET_JOB

    def execute(self, ctx: TaskContext) -> Flow:
        marker = str(self.params.get("marker") or "")
        if parse_marker(marker) is None:
            return Outcome("error", "not an ST: reference")
        since = self.params.get("since")
        failure, matches = yield from scan_marker(self, ctx, marker, since=since, linked=not since)
        if failure:
            return failure
        link = self._stored_link(marker)
        result: dict[str, Any] = {"marker": marker, "since": since, "company_file": ctx.company_file, "count": len(matches), "matches": [summary(p) for p in matches],
                                  "link": _link_info(link)}
        message = f"{len(matches)} purchase order(s) with Other1 = {marker}"
        if self.params.get("preview_delete"):
            refusals = delete_refusals(self, ctx, marker, matches, link)
            would = None if refusals else matches[0]["TxnID"]
            result |= {"refusals": refusals, "would_delete": would}
            message += f"; delete would be refused: {', '.join(refusals)}" if refusals else f"; would delete TxnID {would}"
        return Outcome("done", message, result)


class StockTrimPODeleteTask(_MarkerTask):
    """Deletes ONE purchase order that this system created, by TxnID, after re-checking everything in the same session."""

    job_type = DELETE_JOB
    is_write = True

    def execute(self, ctx: TaskContext) -> Flow:
        marker, confirm = str(self.params.get("marker") or ""), str(self.params.get("confirm") or "")
        if not self.settings.writes_enabled:
            return Outcome("error", "refused: writes_disabled")
        if not right_company(self.settings, ctx.company_file):
            return Outcome("error", "refused: wrong_company_file")
        if parse_marker(marker) is None or not confirm:
            return Outcome("error", "refused: an ST: reference and a confirmed TxnID are required")
        failure, matches = yield from scan_marker(self, ctx, marker, linked=True)
        if failure:
            return failure
        link = self._stored_link(marker)
        result: dict[str, Any] = {"marker": marker, "confirm": confirm, "matches": [summary(p) for p in matches], "link": _link_info(link)}
        if not matches and link and link.qb_txn_id == confirm and link.status in IN_QUICKBOOKS:
            return (yield from self._verify(ctx, marker, confirm, link, result, "was already gone"))  # no TxnDelRq: closes our row only once proven
        refusals = delete_refusals(self, ctx, marker, matches, link)
        if not refusals and matches[0]["TxnID"] != confirm:
            refusals = ["confirm_is_another_txn_id"]
        if refusals:
            return Outcome("error", f"refused: {', '.join(refusals)}", result | {"refusals": refusals})
        if not right_company(self.settings, ctx.company_file):
            return Outcome("error", "refused: wrong_company_file", result)

        jobs.log_event(self.job_id, "warning", "PurchaseOrder", None, f"deleting purchase order TxnID {confirm} ({marker})")
        body = qbxml.builder.elements([("TxnDelType", "PurchaseOrder"), ("TxnID", confirm)])
        rs = yield from self.send(ctx, qbxml.builder.Request(name="TxnDelRq", body=body), "TxnDel")
        if rs is None or rs.name != "TxnDelRs":
            return Outcome("error", "delete response lost; run the same command again to check and close", result)
        if rs.status_code != 0:
            return Outcome("error", f"[{rs.status_code}] {rs.status_message}", result)
        return (yield from self._verify(ctx, marker, confirm, link, result, "deleted"))

    def _verify(self, ctx: TaskContext, marker: str, txn_id: str, link: PoLink, result: dict[str, Any], verb: str) -> Flow:
        """QuickBooks must list the TxnID as deleted AND no longer return the marker; only then is our row closed."""
        since = (min(link.created_at.astimezone(timezone.utc), utcnow()) - timedelta(days=2)).date().isoformat()
        body = qbxml.builder.elements([("TxnDelType", "PurchaseOrder"), ("DeletedDateRangeFilter", {"FromDeletedDate": since})])
        rs = yield from self.send(ctx, qbxml.builder.Request(name="TxnDeletedQueryRq", body=body), "TxnDeletedQuery")
        if rs is None or rs.name != "TxnDeletedQueryRs" or rs.status_code not in (0, 1):
            return Outcome("error", "not verified: no list of deleted transactions; run the same command again", result)
        deleted = [str(r.get("TxnID")) for r in rs.records]
        result |= {"deleted_since": since, "deleted_purchase_order_txn_ids": deleted}
        if txn_id not in deleted:
            why = "refused: no_match, and" if verb == "was already gone" else "not verified:"
            return Outcome("error", f"{why} {txn_id} is not listed as deleted; link left unchanged", result)
        failure, matches = yield from scan_marker(self, ctx, marker)
        if failure:
            return Outcome(failure.status, f"not verified: {failure.message}; run the same command again", result)
        result["marker_matches_after"] = len(matches)
        with session_scope() as s:
            s.execute(delete(QBRecord).where(QBRecord.entity == "PurchaseOrder", QBRecord.qb_id == txn_id))  # proven gone
            if matches:
                return Outcome("error", f"{txn_id} is deleted but {len(matches)} purchase order(s) still carry {marker}; link left unchanged", result)
            row = s.scalar(select(PoLink).where(PoLink.id == link.id, PoLink.qb_txn_id == txn_id).with_for_update())
            closed = row is not None and row.status in IN_QUICKBOOKS and fail_link(s, row, "po_deleted")
        return Outcome("done" if closed else "error", f"purchase order {txn_id} {verb}; link {'closed' if closed else 'NOT closed'}", result)


class StockTrimPOAdoptTask(_MarkerTask):
    """For an order whose add was never answered: record the ONE QuickBooks order carrying its marker on its link. Sends only the query, never an add."""

    job_type = ADOPT_JOB

    def execute(self, ctx: TaskContext) -> Flow:
        marker, confirm = str(self.params.get("marker") or ""), str(self.params.get("confirm") or "")
        if parse_marker(marker) is None or not confirm:
            return Outcome("error", "refused: an ST: reference and a confirmed TxnID are required")
        if not right_company(self.settings, ctx.company_file):
            return Outcome("error", "refused: wrong_company_file")
        failure, matches = yield from scan_marker(self, ctx, marker, linked=True)
        if failure:
            return failure
        result: dict[str, Any] = {"marker": marker, "confirm": confirm, "matches": [summary(p) for p in matches]}
        with session_scope() as s:
            found = find_link(s, stocktrim_target(self.settings), marker)
            link = s.get(PoLink, found.id, with_for_update=True) if found else None
            job = s.get(Job, link.job_id) if link and link.job_id else None
            vendor = (((job.params if job else {}).get("order") or {}).get("VendorRef") or {}).get("ListID")
            if len(matches) != 1:
                refusal = "no_match" if not matches else "several_matches"
            elif matches[0]["TxnID"] != confirm:
                refusal = "confirm_is_another_txn_id"
            elif link is None:
                refusal = "no_link"
            elif link.status in IN_QUICKBOOKS:
                refusal = "link_already_created"
            elif job and job.status in OPEN_JOB_STATUSES:
                refusal = "job_open"
            elif not vendor or _vendor_of(matches[0]) != vendor:
                refusal = "vendor_mismatch"
            elif not record_created(s, link, matches[0], self.job_id):
                refusal = "link_changed"
            else:
                return Outcome("done", f"adopted TxnID {confirm}; link created, nothing was added", result | {"txn_id": confirm, "ref_number": matches[0].get("RefNumber")})
        return Outcome("error", f"refused: {refusal}", result | {"refusals": [refusal]})
