import logging
import re

import pytest
from qbwc_kit import soap

from app import jobs
from app.qbwc.auth import DbAuthenticator
from app.quickbooks.tasks import READ_JOB_TYPES

from .conftest import ADMIN_ROUTES, PASSWORD, QB, USER, make_records

# ---- auth / session -------------------------------------------------------

def test_wrong_password_and_no_jobs(env):
    env.queue("customers")
    assert env.connector(password="nope").run_update(QB()).last_error == "nvu"
    env.run(QB())  # drains the queue
    assert env.run(QB()).last_error == "none"


def test_write_jobs_first(make_env):
    env = make_env(writes=True)
    env.queue("customers")
    jobs.create_job("stocktrim_po_add")
    env.queue("vendors")
    tasks = DbAuthenticator(env.settings).tasks_for(USER)
    assert [t.job_type for t in tasks] == ["stocktrim_po_add", "customers", "vendors"]


@pytest.mark.parametrize("job_type", ["create_test_po", "stocktrim_po_add", "stocktrim_po_get", "stocktrim_po_delete", "stocktrim_po_adopt"])
def test_purchase_order_jobs_cannot_be_queued_over_http(make_env, job_type):
    env = make_env(writes=True)
    assert env.queue(job_type, {"marker": "ST:PO-1", "confirm": "T1"}).status_code == 404
    assert env.get("/api/v1/jobs").json() == []


def test_qb_hresult_marks_running_job_error(env):
    job_id = env.queue("customers").json()["id"]
    svc = env.app.state.qbwc_service
    call = lambda m, p: svc.dispatch(soap.build_request(m, p))  # noqa: E731
    ticket = re.findall(r"<string>(.*?)</string>", call("authenticate", [("strUserName", USER), ("strPassword", PASSWORD)]))[0]
    call("sendRequestXML", [("ticket", ticket), ("strHCPResponse", ""), ("strCompanyFileName", "x"), ("qbXMLCountry", "US"), ("qbXMLMajorVers", "13"), ("qbXMLMinorVers", "0")])
    assert env.job(job_id)["status"] == "running"
    call("receiveResponseXML", [("ticket", ticket), ("response", ""), ("hresult", "0x80040400"), ("message", "parse error")])
    call("closeConnection", [("ticket", ticket)])
    job = env.job(job_id)
    assert job["status"] == "error" and "0x80040400" in job["status_message"]


def test_callbacks_logged_without_password(env, caplog):
    caplog.set_level(logging.INFO)
    env.queue("customers")
    res = env.run(QB(entities={"Customer": make_records("Customer", 1)}), http=True)
    env.connector(http=True).last_error(res.ticket)
    for method in ("authenticate", "sendRequestXML", "receiveResponseXML", "getLastError", "closeConnection"):
        assert f"QBWC -> {method}" in caplog.text, method
    assert PASSWORD not in caplog.text


# ---- admin API ------------------------------------------------------------

@pytest.mark.parametrize("method,path", ADMIN_ROUTES)
@pytest.mark.parametrize("headers", [{}, {"X-Admin-Token": "wrong"}])
def test_admin_requires_token(env, method, path, headers):
    assert getattr(env.client, method)(path, headers=headers).status_code == 401


def test_qwc_download(env):
    r = env.get("/api/v1/qwc")
    s = env.settings
    assert r.headers["content-disposition"] == 'attachment; filename="SpecialtyArchery-StockTrim.qwc"'
    assert "<AppURL>http://localhost:8000/qbwc</AppURL>" in r.text
    assert "<OwnerID>{%s}</OwnerID>" % str(s.qwc_owner_id).upper() in r.text
    assert "<FileID>{%s}</FileID>" % str(s.qwc_file_id).upper() in r.text
    assert "<RunEveryNSeconds>120</RunEveryNSeconds>" in r.text and f"<UserName>{USER}</UserName>" in r.text


def test_jobs_records_log_endpoints(env):
    assert env.queue("nonsense").status_code == 404
    jobs = env.queue("all-reads").json()
    assert [j["job_type"] for j in jobs] == READ_JOB_TYPES
    env.run(QB(entities={"Customer": make_records("Customer", 3)}))
    assert len(env.records("customers")) == len(env.records("Customer")) == 3
    assert len(env.get("/api/v1/jobs").json()) == 9
    assert len(env.get("/api/v1/jobs?status=done").json()) == 9
    assert env.get(f"/api/v1/log?job_id={jobs[0]['id']}").json()
    assert env.get("/api/v1/jobs/999").status_code == 404
