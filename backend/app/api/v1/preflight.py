import threading
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request

from ...preflight.report import PreflightOptions, build_report
from ...preflight.schema import PreflightReport
from ...runlog import event
from ...stocktrim.target import stocktrim_target
from ...sync.engine import sync_ledger

router = APIRouter()
_RUNNING = threading.Lock()  # ponytail: one run per process; two runs would double the StockTrim request rate


def get_stocktrim_client_kw() -> dict[str, Any]:
    """Extra StockTrimClient arguments; tests override this dependency (transport, sleep, max_attempts)."""
    return {}


@router.post("/preflight", response_model=PreflightReport, response_model_exclude_none=True)
def preflight(request: Request, body: Optional[PreflightOptions] = None, client_kw: dict[str, Any] = Depends(get_stocktrim_client_kw)) -> PreflightReport:
    """Read-only dry run (QuickBooks snapshot + StockTrim GETs). Seconds by default; nothing is written anywhere. 409 while another run is in progress."""
    if not _RUNNING.acquire(blocking=False):
        raise HTTPException(409, "preflight_running")
    event("preflight_requested", actor=request.state.actor)
    try:
        settings = request.app.state.settings
        return build_report(settings, body or PreflightOptions(), client_kw, sync_ledger(stocktrim_target(settings)))  # judged like a sync: records we pushed are not "existing"
    finally:
        _RUNNING.release()
