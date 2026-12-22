"""Daily status email: ONE digest a day of the syncs that finished since the last one (the Overview's "Recent syncs", reason titles from reasons.describe).
Carries result words and reason titles only, never record contents. A daemon thread like the Acknowledger; nothing here may break a sync or the app.
State: app_state['status_email'] = {slot, window_start, window_end, status sending|sent|failed, attempts, next_try_at, error_type, in_flight}.
status 'sending' = a claim in flight (in_flight, next_try_at = when it counts as stale) or a retry waiting (not in_flight, next_try_at = when to retry)."""
import base64
import logging
import smtplib
import ssl
import threading
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import formataddr
from pathlib import Path
from typing import Any, Callable, Optional

from jinja2 import Environment, FileSystemLoader
from mjml import mjml_to_html
from sqlalchemy import func, or_, select, update
from sqlalchemy.dialects.postgresql import insert

from ..appstate import get_state, set_state
from ..config import Settings
from ..db import session_scope
from ..models import AppState, SyncCycle, utcnow
from ..reasons import describe
from ..scheduler import ENV_ANCHOR, Schedule, load_schedule, prev_run
from ..tz import tz_of

log = logging.getLogger("app.notify.status_email")
KEY = "status_email"
TICK_SECONDS = 60
RETRY = tuple(timedelta(minutes=m) for m in (2, 10, 30, 60))
STALE = timedelta(minutes=10)
MAX_LINES = 10
GRACE = timedelta(hours=1)  # a slot older than this is missed and skipped (no catch-up)
MAX_WINDOW = timedelta(hours=25)  # skipped days are not reported later either (25 h = a DST day)
CID = "segwayz-logo"
HERE = Path(__file__).parent
LOGO = HERE / "assets" / "segwayz-logo.png"
JINJA = Environment(loader=FileSystemLoader(HERE / "templates"), autoescape=True)
# cycle status -> (the word of the UI pill, tone); frontend/src/lib/status.ts + components/statusMeta.ts
WORDS = {"done": ("Done", "ok"), "done_with_failures": ("Completed with issues", "attention"), "aborted": ("Stopped", "attention"), "dry_run_only": ("Preview", "neutral"),
         "interrupted": ("Interrupted", "attention"), "failed": ("Failed", "attention"), "running": ("Still running", "neutral")}
NOTE_OFF, NOTE_NOT_DUE, NOTE_NONE = "Automatic syncs are turned off.", "No sync was due.", "No sync ran since the last email."


def email_schedule(settings: Settings, sch: Schedule) -> Schedule:
    """The daily send slots: every day at EMAIL_DAILY_AT in the sync schedule's time zone."""
    return sch.model_copy(update={"every_days": 1, "time": settings.email_daily_at, "start_date": ENV_ANCHOR, "enabled": True})


def window_start(st: Optional[dict[str, Any]], now: datetime) -> datetime:
    """Where the next digest starts: the previous email's window_end (an unsent one's own start), else the last 24 h (CLI test). The mailer caps it at MAX_WINDOW."""
    if not st:
        return now - timedelta(hours=24)
    return datetime.fromisoformat(st["window_end"] if st["status"] == "sent" else st["window_start"])


def build_digest(settings: Settings, start: datetime, end: datetime, logo_src: str = f"cid:{CID}") -> dict[str, Any]:
    """The template variables (see templates/status_email.mjml) plus `subject`."""
    sch = load_schedule(settings)[0]
    tz = tz_of(sch.tz)
    with session_scope() as s:
        rows = s.execute(select(SyncCycle.status, SyncCycle.reason, func.coalesce(SyncCycle.finished_at, SyncCycle.started_at)).where(
            or_(SyncCycle.status == "running", (SyncCycle.finished_at > start) & (SyncCycle.finished_at <= end))
        )).all()
    rows.sort(key=lambda r: r[2], reverse=True)
    lines = [{"time": at.astimezone(tz).strftime("%d %b, %H:%M"), "result": WORDS.get(st, ("Unknown", "neutral"))[0], "tone": WORDS.get(st, ("", "neutral"))[1], "detail": describe(reason)["title"] if reason else ""}
             for st, reason, at in rows[:MAX_LINES]]
    ok = bool(rows) and all(st == "done" and not reason for st, reason, _ in rows)
    note = ""
    if not rows:
        slot = prev_run(end, sch)
        note = NOTE_OFF if not (sch.enabled and settings.scheduler_enabled) else NOTE_NOT_DUE if slot is None or slot <= start else NOTE_NONE
    headline = "No sync ran" if not rows else "Sync completed successfully" if ok else "Sync needs attention"
    date_label = end.astimezone(tz).strftime("%d %b %Y")
    return {"headline": headline, "tone": "neutral" if not rows else "ok" if ok else "attention", "date_label": date_label, "schedule_label": f"{settings.email_daily_at} ({sch.tz})",
            "lines": lines, "more_count": max(0, len(rows) - MAX_LINES), "note": note, "dashboard_url": settings.dashboard_url, "logo_src": logo_src,
            "subject": f"StockTrim sync: {headline} - {date_label}"}


def render_html(ctx: dict[str, Any]) -> str:
    res = mjml_to_html(JINJA.get_template("status_email.mjml").render(**ctx))
    if res.errors:
        raise ValueError("mjml: " + "; ".join(str(e) for e in res.errors))
    return res.html


def render_text(ctx: dict[str, Any]) -> str:
    rows = [f"{ctx['headline']}", f"{ctx['date_label']}", ""]
    rows += [f"- {x['time']}  {x['result']}" + (f" - {x['detail']}" if x["detail"] else "") for x in ctx["lines"]]
    rows += [f"and {ctx['more_count']} more"] if ctx["more_count"] else []
    rows += [ctx["note"]] if ctx["note"] else []
    return "\n".join(rows + ["", f"Open StockTrim Sync: {ctx['dashboard_url']}", f"Sent automatically every day at {ctx['schedule_label']}."])


def preview_html(settings: Settings, start: datetime, end: datetime) -> str:
    return render_html(build_digest(settings, start, end, "data:image/png;base64," + base64.b64encode(LOGO.read_bytes()).decode()))


def build_message(settings: Settings, ctx: dict[str, Any], to: list[str], cc: list[str], prefix: str = "") -> EmailMessage:
    msg = EmailMessage()
    msg["Subject"], msg["From"], msg["To"] = prefix + ctx["subject"], formataddr((settings.emails_from_name, settings.emails_from_email)), ", ".join(to)
    if cc:
        msg["Cc"] = ", ".join(cc)
    msg.set_content(render_text(ctx))
    msg.add_alternative(render_html(ctx), subtype="html")
    msg.get_payload()[1].add_related(LOGO.read_bytes(), "image", "png", cid=f"<{CID}>", disposition="inline")
    return msg


def deliver(settings: Settings, msg: EmailMessage) -> None:
    """STARTTLS (SMTP_TLS) or implicit TLS (SMTP_SSL), certificates verified; send_message addresses To and Cc."""
    ctx = ssl.create_default_context()
    kw: dict[str, Any] = {"timeout": 30}
    if settings.smtp_ssl:
        kw["context"] = ctx
    with (smtplib.SMTP_SSL if settings.smtp_ssl else smtplib.SMTP)(settings.smtp_host, settings.smtp_port, **kw) as c:
        if settings.smtp_tls:
            c.starttls(context=ctx)
        if settings.smtp_user:
            c.login(settings.smtp_user, settings.smtp_password.get_secret_value())
        c.send_message(msg)


def _cas(old: Optional[dict[str, Any]], new: dict[str, Any]) -> bool:
    """Compare-and-set of the state row: only one claimant wins."""
    with session_scope() as s:
        if old is None:
            stmt = insert(AppState).values(key=KEY, value=new, updated_at=utcnow()).on_conflict_do_nothing()
        else:
            stmt = update(AppState).where(AppState.key == KEY, AppState.value == old).values(value=new, updated_at=utcnow())
        return s.execute(stmt.returning(AppState.key)).first() is not None


def _failed(st: dict[str, Any], now: datetime, error_type: str) -> dict[str, Any]:
    n = st["attempts"] + 1
    last = n > len(RETRY)
    return {**st, "attempts": n, "in_flight": False, "error_type": error_type, "status": "failed" if last else "sending", "next_try_at": None if last else (now + RETRY[n - 1]).isoformat()}


class StatusMailer:
    def __init__(self, settings: Settings, clock: Optional[Callable[[], datetime]] = None, sender: Callable[[Settings, EmailMessage], None] = deliver):
        self.settings, self.sender = settings, sender
        self.clock = clock or (lambda: datetime.now(timezone.utc))
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None

    def start(self) -> None:
        if not self.settings.email_enabled or self._thread:
            return
        if not self.settings.email_configured:
            log.error("the daily status email is enabled but incomplete: set SMTP_HOST, EMAILS_FROM_EMAIL and EMAIL_TO")
            return
        self._thread = threading.Thread(target=self._loop, name="status-mailer", daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 2.0) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout)

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.tick()
            except Exception as e:  # noqa: BLE001 - email must never break the app: type only (messages can carry addresses)
                log.error("status email tick failed: %s", type(e).__name__)
            self._stop.wait(TICK_SECONDS)

    def tick(self) -> None:
        now = self.clock()
        slot = prev_run(now, email_schedule(self.settings, load_schedule(self.settings)[0]))
        st = get_state(KEY)
        if slot is None:
            return
        slot_iso = slot.astimezone(timezone.utc).isoformat()
        if st is None:  # first start: send nothing, the first email is the next slot's and covers syncs from now on
            _cas(None, {"slot": slot_iso, "window_start": now.isoformat(), "window_end": now.isoformat(), "status": "sent", "attempts": 0, "error_type": None, "in_flight": False, "next_try_at": None})
            return
        if st["slot"] == slot_iso:
            if st["status"] != "sending":  # sent, or failed for good; 'sending' = a retry waiting or a claim in flight
                return
            if now < datetime.fromisoformat(st["next_try_at"]):
                return
            cur = _failed(st, now, "stale_claim") if st["in_flight"] else st  # a claim older than STALE died mid-send: it counts as a failed attempt
            if cur["status"] == "failed":
                log.error("status email gave up after %s attempts (%s)", cur["attempts"], cur["error_type"])
                _cas(st, cur)
                return
        elif now - slot > GRACE:  # the server was not running at send time
            return
        else:
            cur = {"slot": slot_iso, "window_start": max(window_start(st, now), now - MAX_WINDOW).isoformat(), "window_end": now.isoformat(), "attempts": 0, "error_type": None}
        claim = {**cur, "status": "sending", "in_flight": True, "next_try_at": (now + STALE).isoformat()}
        if not _cas(st, claim):
            return
        try:
            ctx = build_digest(self.settings, datetime.fromisoformat(claim["window_start"]), datetime.fromisoformat(claim["window_end"]))
            self.sender(self.settings, build_message(self.settings, ctx, self.settings.to_addresses, self.settings.cc_addresses))
        except Exception as e:  # noqa: BLE001
            res = _failed(claim, now, type(e).__name__)
            log.log(logging.ERROR if res["status"] == "failed" else logging.WARNING, "status email attempt %s failed: %s", res["attempts"], type(e).__name__)
        else:
            res = {**claim, "status": "sent", "in_flight": False, "next_try_at": None}
        set_state(KEY, res)
