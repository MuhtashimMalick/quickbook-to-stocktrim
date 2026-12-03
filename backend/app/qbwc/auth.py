import logging
import secrets

from qbwc_kit import Session

from .. import jobs
from ..config import Settings
from ..po_writeback import ack
from ..po_writeback.qbjobs import ADD_JOB, requeue_open, syncing
from ..quickbooks.tasks import JOB_TYPES, WRITE_JOB_TYPES, JobTask

logger = logging.getLogger(__name__)


def _eq(a: str, b: str) -> bool:
    return secrets.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


class DbAuthenticator:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings

    def authenticate(self, username: str, password: str) -> bool:
        user_ok = _eq(username, self.settings.qbwc_username)
        pass_ok = _eq(password, self.settings.qbwc_password.get_secret_value())
        return user_ok and pass_ok

    def tasks_for(self, username: str) -> list[JobTask]:
        """Queued jobs, write jobs first, then by id; purchase-order adds are left queued while a sync runs. (Single connector assumed.)"""
        tasks: list[JobTask] = []
        try:
            requeue_open(self.settings)
        except Exception:  # noqa: BLE001 - the reads of this session must still run
            logger.exception("purchase order re-queue failed")
        hold_adds = syncing()  # an add waits, queued, for the nightly cycle or push to finish
        for job in sorted(jobs.queued_jobs(), key=lambda j: (j.job_type not in WRITE_JOB_TYPES, j.id)):
            cls = JOB_TYPES.get(job.job_type)
            if cls is None:
                jobs.set_job_status(job.id, "error", f"unknown job type {job.job_type!r}")
            elif cls.is_write and not self.settings.writes_enabled:
                cls.refused(job.id, "writes disabled")
            elif hold_adds and job.job_type == ADD_JOB:
                continue
            else:
                tasks.append(cls(job.id, job.params, self.settings))
        return tasks


def end_session(session: Session) -> None:
    """L3 workaround: a QB hresult leaves the task suspended forever; fail whatever is still running."""
    ids = [t.job_id for t in session.tasks if isinstance(t, JobTask) and t.started]
    jobs.fail_running_jobs(ids, session.last_error() or "session ended before task completed")
    ack.wake()  # an order confirmed in this update is marked Sent in StockTrim now
