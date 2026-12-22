"""Admin API call from inside the container (the only place TunnelGate accepts it): python -m app.cli GET /jobs
PUT/POST with a body: echo '{...}' | python -m app.cli POST /preflight --json
Purchase orders by their marker (CLI only; runs at the next Web Connector update): python -m app.cli po get ST:<ref> [--since YYYY-MM-DD] | po delete ST:<ref> [--confirm <TxnID>] | po adopt ST:<ref> --confirm <TxnID> | po unblock ST:<ref>
Daily status email: python -m app.cli email test --to <one address> | email preview
Admin-UI users (direct DB access, no HTTP; the password is prompted, never an argument): python -m app.cli users add|passwd|disable|enable <username> / users list
OpenAPI of the proxy-reachable routes: python -m app.cli openapi"""
import argparse
import getpass
import os
import re
import sys
import urllib.error
import urllib.request
from datetime import date


def users(argv):
    from sqlalchemy import select  # noqa: PLC0415 - the HTTP commands need neither the DB nor JWT_SECRET

    from . import auth  # noqa: PLC0415
    from .config import DatabaseSettings  # noqa: PLC0415
    from .db import init_engine, session_scope  # noqa: PLC0415
    from .models import AppUser  # noqa: PLC0415

    ap = argparse.ArgumentParser(prog="python -m app.cli users")
    ap.add_argument("action", choices=["add", "passwd", "disable", "enable", "list"])
    ap.add_argument("username", nargs="?")
    a = ap.parse_args(argv)
    if (a.action == "list") == bool(a.username):
        ap.error("list takes no username; every other action needs one")
    init_engine(DatabaseSettings().database_url)
    name = auth.norm_username(a.username or "")
    with session_scope() as s:
        if a.action == "list":
            for u in s.scalars(select(AppUser).order_by(AppUser.username)):
                locked = "yes" if u.locked_until and u.locked_until > auth.now() else "no"
                print(f"{u.username}	active={u.is_active}	locked={locked}	last_login={u.last_login_at.isoformat() if u.last_login_at else '-'}")
            return
        user = s.scalar(select(AppUser).where(AppUser.username == name))
        if a.action == "add":
            if user or not auth.USERNAME_RE.match(name):
                sys.exit("user exists" if user else "username must be 3-40 chars of a-z 0-9 . _ -")
        elif user is None:
            sys.exit("no such user")
        if a.action in ("add", "passwd"):
            pw = getpass.getpass("Password: ")
            if pw != getpass.getpass("Repeat: "):
                sys.exit("passwords differ")
            try:
                auth.check_password(name, pw)
            except ValueError as e:
                sys.exit(str(e))
            if a.action == "add":
                s.add(AppUser(username=name, password_hash=auth.hash_password(pw)))
            else:
                user.password_hash, user.failed_logins, user.locked_until, user.tokens_valid_after = auth.hash_password(pw), 0, None, auth.now()
                auth.revoke_all_refresh(s, user.id)
        else:
            user.is_active = a.action == "enable"
            if a.action == "disable":
                user.tokens_valid_after = auth.now()
                auth.revoke_all_refresh(s, user.id)
            else:
                user.failed_logins, user.locked_until, user.last_failed_at = 0, None, None
    print(f"{a.action} {name}: ok")


def po(argv):
    """get / delete / adopt queue a Web Connector job directly in the database; unblock clears the 'Other1 not kept' stop. There is no HTTP route for any of them."""
    from sqlalchemy import func, update  # noqa: PLC0415

    from . import jobs  # noqa: PLC0415
    from .config import DatabaseSettings  # noqa: PLC0415
    from .db import init_engine, session_scope  # noqa: PLC0415
    from .models import PoLink  # noqa: PLC0415
    from .po_writeback.identity import parse_marker  # noqa: PLC0415
    from .po_writeback.qbjobs import ADOPT_JOB, DELETE_JOB, GET_JOB  # noqa: PLC0415

    ap = argparse.ArgumentParser(prog="python -m app.cli po", description="Look up, delete or adopt ONE QuickBooks purchase order by its ST:<ref> marker (header Other1).")
    ap.add_argument("action", choices=["get", "delete", "adopt", "unblock"])
    ap.add_argument("marker", help="the whole value, e.g. ST:PO-123")
    ap.add_argument("--confirm", metavar="TxnID", help="delete: really delete this TxnID (without it: preview); adopt: required")
    ap.add_argument("--since", metavar="YYYY-MM-DD", help="get only: the add's own query, purchase orders modified since this day")
    a = ap.parse_args(argv)
    if a.since is not None:
        try:
            valid = a.action == "get" and date.fromisoformat(a.since).isoformat() == a.since
        except ValueError:
            valid = False
        if not valid:
            ap.error("--since is for get only and takes a date, YYYY-MM-DD")
    if parse_marker(a.marker) is None or set("*?%,;") & set(a.marker):
        ap.error("give one whole ST:<ref> value (no wildcards, lists or RefNumbers)")
    if a.confirm is not None and (a.action not in ("delete", "adopt") or not re.fullmatch(r"[0-9A-Za-z-]{1,36}", a.confirm)):
        ap.error("--confirm is for delete and adopt only and takes one TxnID")
    if a.action == "adopt" and a.confirm is None:
        ap.error("adopt needs --confirm <TxnID> (take it from po get)")
    init_engine(DatabaseSettings().database_url)
    if a.action == "unblock":
        with session_scope() as s:  # a person has checked that order in QuickBooks; the row stays `created`
            stmt = update(PoLink).where(func.lower(PoLink.qb_other1) == a.marker.lower(), PoLink.error_code == "qb_marker_mismatch").values(error_code=None)
            if not s.execute(stmt).rowcount:
                sys.exit("nothing to clear for this value")
        print(f"cleared the marker block of {a.marker}")
        return
    if a.action == "adopt":
        job = jobs.create_job(ADOPT_JOB, {"marker": a.marker, "confirm": a.confirm})
    elif a.confirm is not None:
        job = jobs.create_job(DELETE_JOB, {"marker": a.marker, "confirm": a.confirm})
    else:
        job = jobs.create_job(GET_JOB, {"marker": a.marker, "preview_delete": a.action == "delete", **({"since": a.since} if a.since else {})})
    print(f"queued job {job.id} ({'DELETE' if a.confirm and a.action == 'delete' else 'adopt: changes only our records' if a.action == 'adopt' else 'read only'}). It runs at the next Web Connector update.")
    print(f"result: docker compose exec -T app python -m app.cli GET /jobs/{job.id}")


def prune(argv):
    from .config import Settings  # noqa: PLC0415
    from .db import init_engine  # noqa: PLC0415
    from .runlog import prune as run_prune  # noqa: PLC0415

    argparse.ArgumentParser(prog="python -m app.cli prune", description="Apply the run-log retention now (HISTORY_RETENTION_DAYS).").parse_args(argv)
    settings = Settings()
    init_engine(settings.database_url)
    print(run_prune(settings))


def openapi(argv):
    import json  # noqa: PLC0415

    from fastapi import FastAPI  # noqa: PLC0415

    from .api.v1.auth import router as auth_router  # noqa: PLC0415
    from .api.v1.router import public  # noqa: PLC0415

    argparse.ArgumentParser(prog="python -m app.cli openapi", description="Print the OpenAPI JSON of the proxy-reachable routes only (no settings or database needed).").parse_args(argv)
    app = FastAPI(title="QuickBook admin API", redirect_slashes=False)
    app.include_router(auth_router, prefix="/api/v1")
    app.include_router(public, prefix="/api/v1")
    print(json.dumps(app.openapi(), indent=1, sort_keys=True))


def email(argv):
    """test --to <ONE address>: send the current digest to exactly that address (no Cc, ignores EMAIL_ENABLED, the daily-email state is untouched). preview: print the HTML (logo inline), send nothing."""
    from datetime import datetime, timezone  # noqa: PLC0415

    from email_validator import EmailNotValidError, validate_email  # noqa: PLC0415

    from .appstate import get_state  # noqa: PLC0415
    from .config import Settings  # noqa: PLC0415
    from .db import init_engine  # noqa: PLC0415
    from .notify import status_email as se  # noqa: PLC0415

    ap = argparse.ArgumentParser(prog="python -m app.cli email")
    ap.add_argument("action", choices=["test", "preview"])
    ap.add_argument("--to", metavar="ADDRESS", help="test only: exactly one recipient")
    a = ap.parse_args(argv)
    if (a.action == "test") != bool(a.to):
        ap.error("test needs --to <one address>; preview takes none")
    if a.to:
        try:
            validate_email(a.to, check_deliverability=False)
        except EmailNotValidError:
            ap.error("--to must be ONE valid email address")
    settings = Settings()
    init_engine(settings.database_url)
    end = datetime.now(timezone.utc)
    start = se.window_start(get_state(se.KEY), end)
    if a.action == "preview":
        print(se.preview_html(settings, start, end))
        return
    if not (settings.smtp_host and settings.emails_from_email):
        sys.exit("set SMTP_HOST and EMAILS_FROM_EMAIL first")
    try:
        se.deliver(settings, se.build_message(settings, se.build_digest(settings, start, end), [a.to], [], "[Test] "))
    except Exception as e:  # noqa: BLE001 - the type only: the message can carry addresses
        sys.exit(f"sending failed: {type(e).__name__}")
    print("test email sent")


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if argv[:1] == ["openapi"]:
        return openapi(argv[1:])
    if argv[:1] == ["po"]:
        return po(argv[1:])
    if argv[:1] == ["prune"]:
        return prune(argv[1:])
    if argv[:1] == ["email"]:
        return email(argv[1:])
    if argv[:1] == ["users"]:
        return users(argv[1:])
    ap = argparse.ArgumentParser(prog="python -m app.cli", description="Call /api/v1<path> with the ADMIN_TOKEN from the environment.")
    ap.add_argument("method", choices=["GET", "POST", "PUT"])
    ap.add_argument("path", help="starts with /, e.g. /jobs")
    ap.add_argument("--json", action="store_true", help="send stdin as a JSON body")
    ap.add_argument("--timeout", type=float, default=600, help="seconds to wait for the response (default 600; /preflight with supplier checks takes minutes)")
    a = ap.parse_args(argv)
    if not a.path.startswith("/"):
        ap.error("path must start with /")
    headers = {"X-Admin-Token": os.environ["ADMIN_TOKEN"]}
    if a.json:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(f"http://127.0.0.1:8000/api/v1{a.path}", method=a.method, headers=headers, data=sys.stdin.buffer.read() if a.json else None)
    try:
        sys.stdout.buffer.write(urllib.request.urlopen(req, timeout=a.timeout).read())
    except urllib.error.HTTPError as e:
        sys.exit(f"HTTP {e.code}: {e.read().decode()}")


if __name__ == "__main__":
    main()
