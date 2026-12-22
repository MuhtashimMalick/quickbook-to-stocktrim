"""Renders the daily email with made-up sample lines (no database, nothing sent) to /work/out/email.html. Runs in the app image, see README.md."""
import base64
from app.notify import status_email as se

ctx = {"headline": "Sync needs attention", "tone": "attention", "date_label": "22 Dec 2026", "schedule_label": "09:00 (UTC)", "more_count": 0, "note": "",
       "dashboard_url": "https://sa-qbxst.segwayz.app", "subject": "StockTrim sync: Sync needs attention - 22 Dec 2026",
       "logo_src": "data:image/png;base64," + base64.b64encode(se.LOGO.read_bytes()).decode(),
       "lines": [{"time": "22 Dec, 02:00", "result": "Done", "tone": "ok", "detail": ""},
                 {"time": "21 Dec, 02:00", "result": "Completed with issues", "tone": "attention", "detail": "Finished with issues"},
                 {"time": "20 Dec, 08:00", "result": "Stopped", "tone": "attention", "detail": "QuickBooks did not answer in time"},
                 {"time": "19 Dec, 03:00", "result": "Interrupted", "tone": "attention", "detail": "Stopped by a restart"}]}
open("/work/out/email.html", "w", encoding="utf-8").write(se.render_html(ctx))
