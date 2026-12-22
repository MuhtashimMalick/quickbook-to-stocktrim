import asyncio
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import FastAPI
from qbwc_kit.server import create_app

from . import jobs
from .api.v1.auth import router as auth_router
from .api.v1.router import public, router
from .config import Settings, get_settings
from .db import init_engine
from .logging_config import setup_logging
from .notify.status_email import StatusMailer
from .po_writeback.ack import Acknowledger
from .qbwc.auth import DbAuthenticator, end_session
from .qbwc.gate import QBWC_PATH, TunnelGate, hide_cli_only
from .qbwc.service import LoggingQBWCService, setup_file_log
from .quickbooks.tasks import REQUEUE_JOB_TYPES
from .scheduler import Scheduler, recover_cycles
from .sync.engine import recover_push_runs

setup_logging()


@asynccontextmanager
async def lifespan(app: FastAPI):
    jobs.recover_interrupted(REQUEUE_JOB_TYPES)
    recover_push_runs()
    recover_cycles()
    app.state.scheduler.start()  # only when SCHEDULER_ENABLED
    app.state.acknowledger.start()  # only when STOCKTRIM_WRITES_ENABLED
    app.state.status_mailer.start()  # only when EMAIL_ENABLED and configured; never blocks or breaks the app
    yield
    await asyncio.to_thread(app.state.status_mailer.stop)  # at most 2 s; an unsent digest is retried after the restart
    await asyncio.to_thread(app.state.acknowledger.stop)  # at most 2 s; an unfinished StockTrim update is repeated after the restart
    await asyncio.to_thread(app.state.scheduler.stop)  # one shared deadline (25 s < stop_grace_period): scheduler thread, then the push worker is cancelled (resumable)


def build_app(settings: Optional[Settings] = None) -> FastAPI:
    settings = settings or get_settings()
    init_engine(settings.database_url)
    setup_file_log(settings.log_dir, settings.log_retention_days)
    app = FastAPI(lifespan=lifespan, redirect_slashes=False, title="QuickBooks <-> StockTrim POC (QuickBooks side)")
    app.state.settings = settings
    app.state.scheduler = Scheduler(settings)
    app.state.acknowledger = Acknowledger(settings)
    app.state.status_mailer = StatusMailer(settings)
    service = LoggingQBWCService(DbAuthenticator(settings), on_session_end=end_session, company_file=settings.qbwc_company_file)
    app.state.qbwc_service = service
    create_app(service, endpoint_url=settings.app_url, path=QBWC_PATH, app=app)
    app.add_middleware(TunnelGate)
    app.include_router(auth_router, prefix="/api/v1")
    app.include_router(router, prefix="/api/v1")
    app.include_router(public, prefix="/api/v1")
    hide_cli_only(app)
    return app


def __getattr__(name: str) -> FastAPI:
    # Lazy `app` so importing this module (tests) doesn't require a .env; uvicorn does getattr(module, "app").
    if name == "app":
        return build_app()
    raise AttributeError(name)
