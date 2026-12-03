"""The QuickBooks side of a po_link row: gates, closing a link together with its job, and re-queueing an add whose outcome is unknown."""
from typing import Any, Optional

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import Settings
from ..db import session_scope
from ..models import Job, PoLink, PushRun, SyncCycle, utcnow
from ..stocktrim.target import stocktrim_target
from .states import transition

ADD_JOB, GET_JOB, DELETE_JOB, ADOPT_JOB = "stocktrim_po_add", "stocktrim_po_get", "stocktrim_po_delete", "stocktrim_po_adopt"
OPEN_JOB_STATUSES = ("queued", "running")
UNSENT_OR_UNKNOWN = ("pending", "sent_to_qb")


def switched_off(settings: Settings) -> Optional[str]:
    """The first switch that forbids writing a purchase order to QuickBooks (an empty company file = refuse), or None."""
    if not settings.writes_enabled:
        return "writes_disabled"
    if not settings.po_writeback_enabled:
        return "po_writeback_disabled"
    return None if settings.po_writeback_company_file else "po_writeback_company_file_missing"


def right_company(settings: Settings, reported: str) -> bool:
    """Is the company file the Web Connector reports the only one we may write to? Whole path, ignoring case; empty setting = never."""
    wanted = settings.po_writeback_company_file
    return bool(wanted) and reported.strip().casefold() == wanted.casefold()


def syncing() -> bool:
    """A nightly cycle or a push is running: no purchase order is queued or sent until it is over."""
    with session_scope() as s:
        return any(s.scalar(select(model.id).where(model.status == "running").limit(1)) for model in (SyncCycle, PushRun))


def marker_not_kept(s: Session, target: str) -> bool:
    """QuickBooks once created an order without keeping Other1, so the duplicate check cannot be relied on. PERMANENT: every add on this StockTrim
    account is refused until a person has looked and cleared it (`python -m app.cli po unblock ST:<ref>`)."""
    return s.scalar(select(PoLink.id).where(PoLink.target == target, PoLink.error_code == "qb_marker_mismatch").limit(1)) is not None


def find_link(s: Session, target: str, marker: str) -> Optional[PoLink]:
    return s.scalar(select(PoLink).where(PoLink.target == target, func.lower(PoLink.qb_other1) == marker.lower()))


def set_job(s: Session, job_id: int, status: str, message: Optional[str] = None, result: Optional[dict[str, Any]] = None) -> None:
    """Job status inside the caller's transaction (jobs.set_job_status opens its own)."""
    if job := s.get(Job, job_id, with_for_update=True):
        job.status, job.status_message, job.finished_at = status, message, utcnow()
        if result is not None:
            job.result = result


def fail_link(s: Session, link: PoLink, code: str, **values: Any) -> bool:
    return transition(s, link.id, link.status, "failed", error_code=code, **values)


def refuse_add(job_id: int, message: str) -> None:
    """The add job will never run: nothing was handed out for a `pending` link, so it fails; an unknown outcome (`sent_to_qb`) stays as it is."""
    with session_scope() as s:
        link = s.scalar(select(PoLink).where(PoLink.job_id == job_id).with_for_update())
        if link and link.status == "pending":
            fail_link(s, link, "po_writes_disabled")
        set_job(s, job_id, "error", message)


def requeue_open(settings: Settings) -> None:
    """Session start: an add that ended without an answer runs again (it looks the order up in QuickBooks before adding), PO_QB_MAX_ATTEMPTS runs at most;
    then the link is `failed`. Rows are never deleted. Nothing happens while writing is switched off, a sync is running or Other1 was not kept."""
    if switched_off(settings) or syncing():
        return
    with session_scope() as s:
        if marker_not_kept(s, stocktrim_target(settings)):
            return
        rows = s.execute(select(PoLink, Job).join(Job, Job.id == PoLink.job_id).where(
            PoLink.target == stocktrim_target(settings), PoLink.status.in_(UNSENT_OR_UNKNOWN), Job.status.notin_(OPEN_JOB_STATUSES)).with_for_update()).all()
        for link, job in rows:
            if link.attempts >= settings.po_qb_max_attempts:
                fail_link(s, link, "qb_attempts_exhausted")
                continue
            if link.status == "sent_to_qb" and not link.error_code:
                link.error_code = "qb_outcome_unknown"
            job.status, job.status_message, job.finished_at = "queued", "re-queued: not finished at the last update", None
