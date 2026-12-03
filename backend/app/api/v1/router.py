"""Admin API. Every route requires a Bearer access token, or X-Admin-Token on a direct loopback call (the CLI). Unauthenticated: only /auth/login|refresh|logout (api/v1/auth.py).
Proxy exposure is default-deny: `router` (CLI only, `direct_only` => 404 when proxied) is where a new route goes; the few routes the web UI uses are on `public` (frozen by tests/test_exposure.py)."""
from datetime import datetime
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict

from ... import jobs
from ...qbwc.gate import direct_only
from ...qbwc.qwc import render_qwc
from ...quickbooks import snapshot
from ...quickbooks.tasks import ENTITY_ALIASES, READ_JOB_TYPES
from .auth import require_admin
from .entries import router as entries_router
from .ops import router as ops_router
from .po_writeback import router as po_writeback_router
from .preflight import router as preflight_router
from .push import router as push_router
from .push import runs_router
from .reads import router as reads_router
from .schedule import router as schedule_router

router = APIRouter(dependencies=[Depends(direct_only), Depends(require_admin)])  # CLI only
router.include_router(push_router)
public = APIRouter(dependencies=[Depends(require_admin)])  # reachable through the proxy with a Bearer token
public.include_router(ops_router)
public.include_router(preflight_router)
public.include_router(runs_router)
public.include_router(entries_router)
public.include_router(reads_router)
public.include_router(schedule_router)
public.include_router(po_writeback_router)


class _Out(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class JobOut(_Out):
    id: int
    job_type: str
    status: str
    status_message: Optional[str]
    idempotency_key: Optional[str]
    ref_number: Optional[str]
    params: dict[str, Any]
    result: Optional[dict[str, Any]]
    attempts: int
    created_at: datetime
    updated_at: datetime
    finished_at: Optional[datetime]


class RecordOut(_Out):
    id: int
    entity: str
    qb_id: str
    edit_sequence: Optional[str]
    time_modified: Optional[str]
    payload: dict[str, Any]
    job_id: Optional[int]
    synced_at: datetime


class LogOut(_Out):
    id: int
    created_at: datetime
    job_id: Optional[int]
    level: str
    entity: Optional[str]
    status_code: Optional[int]
    message: str


@router.get("/qwc")
def download_qwc(request: Request) -> Response:
    return Response(
        render_qwc(request.app.state.settings),
        media_type="application/xml",
        headers={"Content-Disposition": f'attachment; filename="{request.app.state.settings.qwc_filename}"'},
    )


@router.post("/jobs/all-reads", response_model=list[JobOut])  # must precede /jobs/{job_type}
def queue_all_reads() -> Any:
    return [jobs.create_job(t) for t in READ_JOB_TYPES]


@router.post("/jobs/{job_type}", response_model=JobOut)
def queue_job(job_type: str) -> Any:
    """Reads only. The purchase-order jobs are queued by the po-writeback routes and `python -m app.cli po`, never with free-form parameters."""
    if job_type not in READ_JOB_TYPES:
        raise HTTPException(404, f"unknown job type; use one of {READ_JOB_TYPES}")
    return jobs.create_job(job_type)


@public.get("/jobs", response_model=list[JobOut])
def list_jobs(status: Optional[str] = None, limit: int = Query(50, ge=1, le=500)) -> Any:
    return jobs.list_jobs(status, limit)


@public.get("/jobs/{job_id}", response_model=JobOut)
def get_job(job_id: int) -> Any:
    job = jobs.get_job(job_id)
    if job is None:
        raise HTTPException(404, "job not found")
    return job


@router.get("/records/{entity}", response_model=list[RecordOut])
def list_records(entity: str, limit: int = Query(100, ge=1, le=500), offset: int = Query(0, ge=0)) -> Any:
    return snapshot.list_records(ENTITY_ALIASES.get(entity, (entity,)), limit, offset)


@router.get("/log", response_model=list[LogOut])
def list_log(limit: int = Query(100, ge=1, le=1000), job_id: Optional[int] = None) -> Any:
    return jobs.list_log(limit, job_id)
