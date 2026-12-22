"""Daily status email: digest content, the send/retry state machine, SMTP wiring, MJML output and the CLI. No network: smtplib is replaced by a fake."""
import logging
from datetime import datetime, timedelta, timezone

import pytest
from pydantic import SecretStr

from app import cli
from app.appstate import get_state, set_state
from app.db import session_scope
from app.models import SyncCycle
from app.notify import status_email as se
from app.notify.status_email import KEY, StatusMailer

NOW = datetime(2026, 12, 22, 9, 5, tzinfo=timezone.utc)  # slot 09:00 (UTC) has passed
START = NOW - timedelta(hours=24)
PASSWORD = "SMTP-SECRET-pw"


class FakeSMTP:
    sent: list = []
    calls: list = []
    fail: "Exception | None" = None

    def __init__(self, host, port, **kw):
        FakeSMTP.calls.append(("connect", host, port, kw.get("timeout"), "context" in kw))

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def starttls(self, context=None):
        FakeSMTP.calls.append(("starttls", context is not None))

    def login(self, user, password):
        FakeSMTP.calls.append(("login", user, password))

    def send_message(self, msg):
        if FakeSMTP.fail:
            raise FakeSMTP.fail
        FakeSMTP.sent.append(msg)


class FakeLib:
    SMTP = FakeSMTP
    SMTP_SSL = FakeSMTP


@pytest.fixture(autouse=True)
def smtp(monkeypatch):
    FakeSMTP.sent, FakeSMTP.calls, FakeSMTP.fail = [], [], None
    monkeypatch.setattr(se, "smtplib", FakeLib)


@pytest.fixture
def st(make_env):
    return make_env().settings.model_copy(update=dict(
        scheduler_enabled=True, email_enabled=True, smtp_host="smtp.example.com", smtp_user="u", smtp_password=SecretStr(PASSWORD), emails_from_email="from@example.com",
        email_to="to@example.com", email_cc="c1@example.com,c2@example.com"))


def cycle(status="done", reason=None, finished=NOW - timedelta(hours=7), trigger="schedule"):
    with session_scope() as s:
        s.add(SyncCycle(status=status, reason=reason, trigger=trigger, started_at=finished - timedelta(minutes=5), finished_at=None if status == "running" else finished))


def digest(st):
    return se.build_digest(st, START, NOW)


def mailer(st, clock):
    return StatusMailer(st, clock=clock)


def test_headlines_and_notes(st):
    d = digest(st)
    assert (d["headline"], d["tone"], d["note"], d["lines"]) == ("No sync ran", "neutral", se.NOTE_NONE, [])
    assert d["subject"] == "StockTrim sync: No sync ran - 22 Dec 2026"
    assert se.build_digest(st.model_copy(update={"scheduler_enabled": False}), START, NOW)["note"] == se.NOTE_OFF
    assert se.build_digest(st, NOW - timedelta(hours=3), NOW)["note"] == se.NOTE_NOT_DUE  # the 02:00 slot is before that window
    cycle()
    d = digest(st)
    assert (d["headline"], d["tone"], d["lines"][0]["result"], d["lines"][0]["detail"]) == ("Sync completed successfully", "ok", "Done", "")
    cycle("done", "restart")
    assert digest(st)["headline"] == "Sync needs attention"


def test_reason_titles_in_lines(st):
    cycle("aborted", "read_timeout")
    cycle("interrupted", "restart", finished=NOW - timedelta(hours=2))
    cycle("done", finished=NOW - timedelta(days=3))  # outside the window
    lines = digest(st)["lines"]
    assert [(x["result"], x["detail"]) for x in lines] == [("Interrupted", "Stopped by a restart"), ("Stopped", "QuickBooks did not answer in time")]
    assert "Stopped - QuickBooks did not answer in time" in se.render_text(digest(st))


def test_running_manual_and_more(st):
    cycle("running")
    cycle("done", trigger="manual")
    d = digest(st)
    assert {x["result"] for x in d["lines"]} == {"Still running", "Done"}
    for i in range(11):
        cycle("done", finished=NOW - timedelta(minutes=10 + i))
    d = digest(st)
    assert len(d["lines"]) == 10 and d["more_count"] == 3  # 13 in all


def tick(m, st_before=None):
    m.tick()
    return get_state(KEY)


def seed():
    """An earlier email went out a day ago, so the mailer is past its silent first start."""
    at = START.isoformat()
    set_state(KEY, {"slot": "earlier", "window_start": at, "window_end": at, "status": "sent", "attempts": 0, "error_type": None, "in_flight": False, "next_try_at": None})


def test_first_start_sends_nothing_then_next_slot_covers_from_then(st):
    cycle()  # finished before the mailer first ran
    mailer(st, lambda: NOW).tick()
    assert not FakeSMTP.sent and get_state(KEY)["window_end"] == NOW.isoformat()
    cycle("aborted", "read_timeout", finished=NOW + timedelta(hours=16))
    mailer(st, lambda: NOW + timedelta(days=1)).tick()
    assert len(FakeSMTP.sent) == 1 and get_state(KEY)["window_start"] == NOW.isoformat()


def test_two_ticks_send_once(st):
    seed()
    cycle()
    m = mailer(st, lambda: NOW)
    assert tick(m)["status"] == "sent"
    m.tick()
    assert len(FakeSMTP.sent) == 1
    msg = FakeSMTP.sent[0]
    assert msg["To"] == "to@example.com" and msg["Cc"] == "c1@example.com, c2@example.com"
    assert msg["Subject"] == "StockTrim sync: Sync completed successfully - 22 Dec 2026"
    assert ("starttls", True) in FakeSMTP.calls and ("login", "u", PASSWORD) in FakeSMTP.calls and ("connect", "smtp.example.com", 2525, 30, False) in FakeSMTP.calls
    # the next day's slot sends again, from the previous window_end
    m2 = mailer(st, lambda: NOW + timedelta(days=1))
    m2.tick()
    assert len(FakeSMTP.sent) == 2 and get_state(KEY)["window_start"] == NOW.isoformat()


def test_smtp_failure_retries_and_never_escapes(st, caplog):
    seed()
    FakeSMTP.fail = OSError(PASSWORD)
    t = [NOW]
    m = mailer(st, lambda: t[0])
    with caplog.at_level(logging.DEBUG):
        for wait in (2, 10, 30, 60):
            s = tick(m)
            assert (s["status"], s["in_flight"], s["error_type"]) == ("sending", False, "OSError")
            assert datetime.fromisoformat(s["next_try_at"]) == t[0] + timedelta(minutes=wait)
            m.tick()  # too early: no new attempt
            assert get_state(KEY)["attempts"] == s["attempts"]
            t[0] += timedelta(minutes=wait)
        s = tick(m)
        assert s["status"] == "failed" and s["attempts"] == 5
        m.tick()
    assert [r.levelname for r in caplog.records].count("ERROR") == 1 and "OSError" in caplog.text and PASSWORD not in caplog.text
    FakeSMTP.fail = None
    assert get_state(KEY)["status"] == "failed" and not FakeSMTP.sent


def test_loop_swallows_errors(st, monkeypatch, caplog):
    m = mailer(st, lambda: NOW)
    monkeypatch.setattr(m, "tick", lambda: 1 / 0)
    monkeypatch.setattr(m._stop, "wait", lambda s: m._stop.set())
    m._loop()  # returns; no exception
    assert "ZeroDivisionError" in caplog.text


def test_stale_claim_is_retried(st):
    slot = datetime(2026, 12, 22, 9, 0, tzinfo=timezone.utc)
    claim = {"slot": slot.isoformat(), "window_start": START.isoformat(), "window_end": NOW.isoformat(), "status": "sending", "attempts": 0, "error_type": None, "in_flight": True,
             "next_try_at": (NOW + se.STALE).isoformat()}
    set_state(KEY, claim)
    m = mailer(st, lambda: NOW + timedelta(minutes=5))
    m.tick()
    assert not FakeSMTP.sent  # still in flight
    mailer(st, lambda: NOW + timedelta(minutes=11)).tick()
    s = get_state(KEY)
    assert len(FakeSMTP.sent) == 1 and s["status"] == "sent" and s["attempts"] == 1


def test_missed_slot_is_skipped(st):
    seed()
    cycle()
    mailer(st, lambda: NOW + timedelta(hours=5)).tick()  # app started 5 h after the slot
    assert not FakeSMTP.sent
    mailer(st, lambda: NOW + timedelta(days=3)).tick()  # later: on time again, but not the skipped days
    assert len(FakeSMTP.sent) == 1 and get_state(KEY)["window_start"] == (NOW + timedelta(days=3) - se.MAX_WINDOW).isoformat()


def test_disabled_and_incomplete(st, caplog):
    off = StatusMailer(st.model_copy(update={"email_enabled": False}))
    off.start()
    assert off._thread is None
    bad = StatusMailer(st.model_copy(update={"smtp_host": ""}))
    with caplog.at_level(logging.ERROR):
        bad.start()
    assert bad._thread is None and [r.levelname for r in caplog.records] == ["ERROR"]
    assert st.status_email_enabled and not st.model_copy(update={"smtp_host": ""}).status_email_enabled


def test_app_starts_with_incomplete_settings(make_env, caplog):
    from fastapi.testclient import TestClient  # noqa: PLC0415

    e = make_env()
    e.app.state.status_mailer = StatusMailer(e.settings.model_copy(update={"email_enabled": True}))
    with caplog.at_level(logging.ERROR), TestClient(e.app) as c:
        assert c.get("/qbwc?wsdl").status_code == 200
    assert sum("incomplete" in r.message for r in caplog.records) == 1


def test_enabled_starts_one_daemon_thread(st):
    m = StatusMailer(st, clock=lambda: NOW)
    m.start()
    try:
        assert m._thread and m._thread.daemon
    finally:
        m.stop()


def test_config_validation(make_env):
    from app.config import Settings  # noqa: PLC0415

    base = make_env().settings.model_dump()
    base["smtp_password"] = ""
    with pytest.raises(ValueError, match="cannot both"):
        Settings(_env_file=None, **{**base, "smtp_tls": True, "smtp_ssl": True})
    with pytest.raises(ValueError, match="email_cc"):
        Settings(_env_file=None, **{**base, "email_cc": "ok@example.com,nope"})
    with pytest.raises(ValueError):
        Settings(_env_file=None, **{**base, "email_daily_at": "9am"})
    s = Settings(_env_file=None, **{**base, "email_enabled": "", "smtp_port": "", "smtp_tls": "", "email_daily_at": "", "email_to": " a@example.com , b@example.com "})
    assert (s.email_enabled, s.smtp_port, s.smtp_tls, s.email_daily_at, s.to_addresses) == (False, 2525, True, "09:00", ["a@example.com", "b@example.com"])
    assert s.dashboard_url == "http://localhost:8000"


def test_ssl_mode(st):
    msg = se.build_message(st, digest(st), ["to@example.com"], [])
    se.deliver(st.model_copy(update={"smtp_tls": False, "smtp_ssl": True, "smtp_user": ""}), msg)
    assert ("connect", "smtp.example.com", 2525, 30, True) in FakeSMTP.calls and not any(c[0] in ("starttls", "login") for c in FakeSMTP.calls)


def test_message_has_html_with_inline_logo(st):
    cycle("aborted", "read_timeout")
    msg = se.build_message(st, digest(st), ["to@example.com"], [])
    plain, html = msg.get_body(("plain",)).get_content(), msg.get_body(("html",)).get_content()
    assert "Sync needs attention" in html and "{{" not in html and "{%" not in html and "support" not in (plain + html).lower()
    assert "QuickBooks did not answer in time" in html and "cid:segwayz-logo" in html
    related = msg.get_body(("html",))
    assert related.get_content_type() == "text/html"
    parts = [p for p in msg.walk() if p.get_content_type() == "image/png"]
    assert len(parts) == 1 and parts[0]["Content-ID"] == "<segwayz-logo>" and parts[0].get_payload(decode=True)[:4] == b"\x89PNG"
    assert [p.get_content_type() for p in msg.walk()][:4] == ["multipart/alternative", "text/plain", "multipart/related", "text/html"]
    assert "Open StockTrim Sync: http://localhost:8000" in plain


def test_html_is_escaped(st):
    d = {**digest(st), "headline": "<b>x</b>"}
    assert "<b>x</b>" not in se.render_html(d)


def test_cli_test_sends_to_one_no_cc_state_untouched(st, monkeypatch, capsys):
    cycle()
    set_state(KEY, {"slot": "x", "status": "sent", "window_end": START.isoformat()})
    before = get_state(KEY)
    monkeypatch.setattr("app.config.Settings", lambda: st)
    monkeypatch.setattr("app.db.init_engine", lambda url: None)
    cli.main(["email", "test", "--to", "me@example.com"])
    msg = FakeSMTP.sent[0]
    assert msg["To"] == "me@example.com" and msg["Cc"] is None and msg["Subject"].startswith("[Test] StockTrim sync: ")
    assert get_state(KEY) == before
    assert "test email sent" in capsys.readouterr().out
    with pytest.raises(SystemExit):
        cli.main(["email", "test", "--to", "a@example.com,b@example.com"])
    with pytest.raises(SystemExit):
        cli.main(["email", "test"])


def test_cli_preview_prints_html_with_data_uri(st, monkeypatch, capsys):
    cycle()
    monkeypatch.setattr("app.config.Settings", lambda: st)
    monkeypatch.setattr("app.db.init_engine", lambda url: None)
    cli.main(["email", "preview"])
    out = capsys.readouterr().out
    assert "data:image/png;base64," in out and "Sync completed successfully" in out and not FakeSMTP.calls


def test_settings_flag_exposes_no_recipients(make_env):
    e = make_env()
    from app.api.v1.reads import SettingsOut  # noqa: PLC0415

    assert "status_email_enabled" in SettingsOut.model_fields and e.settings.status_email_enabled is False and not hasattr(SettingsOut, "email_to")
