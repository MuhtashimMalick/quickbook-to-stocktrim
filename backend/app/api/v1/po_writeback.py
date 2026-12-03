"""PO write-back API (any signed-in user): preview, send, the ledger, retry and cancel. Looking up and deleting in QuickBooks is CLI only (app/cli.py)."""
from collections.abc import Callable
from typing import Any, TypeVar

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request

from ...po_writeback import service
from ...stocktrim.errors import StockTrimConfigError, StockTrimError
from .preflight import get_stocktrim_client_kw

router = APIRouter(prefix="/po-writeback")
LinkId = Path(ge=1, le=2_147_483_647)
T = TypeVar("T")


def _call(fn: Callable[..., T], *args: Any) -> T:
    try:
        return fn(*args)
    except service.PoError as e:
        raise HTTPException(e.status, e.code) from None
    except StockTrimConfigError:
        raise HTTPException(503, "stocktrim_not_configured") from None
    except StockTrimError:
        raise HTTPException(502, "stocktrim_unreachable_or_bad_credentials") from None


@router.get("/preview", response_model=service.Preview)
def get_preview(request: Request, client_kw: dict[str, Any] = Depends(get_stocktrim_client_kw)) -> Any:
    """StockTrim's Approved purchase orders and whether each could be created in QuickBooks. Reads only."""
    return _call(service.preview, request.app.state.settings, client_kw)


@router.post("/send", response_model=service.SendResponse)
def send(request: Request, body: service.SendRequest, client_kw: dict[str, Any] = Depends(get_stocktrim_client_kw)) -> Any:
    """Queue the QuickBooks job for orders of a preview. 403 names the first write switch that is off; 409 while a sync is running."""
    return _call(service.send, request.app.state.settings, client_kw, body, request.state.actor)


@router.get("/links", response_model=service.Links)
def get_links(request: Request, limit: int = Query(100, ge=1, le=500)) -> Any:
    return _call(service.links, request.app.state.settings, limit)


@router.post("/links/{link_id}/retry", response_model=service.LinkOut)
def retry(request: Request, link_id: int = LinkId, client_kw: dict[str, Any] = Depends(get_stocktrim_client_kw)) -> Any:
    return _call(service.retry, request.app.state.settings, client_kw, link_id, request.state.actor)


@router.post("/links/{link_id}/cancel", response_model=service.LinkOut)
def cancel(request: Request, link_id: int = LinkId) -> Any:
    return _call(service.cancel, request.app.state.settings, link_id)
