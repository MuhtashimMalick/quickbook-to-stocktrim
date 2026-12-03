"""PO write-back ledger: replaces the never-used po_link table (refused unless it is empty, both ways). qb_app gets DML via the default privileges of docker/db/init-app-role.sh.

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-03
"""
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None

TS = sa.DateTime(timezone=True)
# Frozen copies of PO_LINK_STATUSES / PO_LINK_ERROR_CODES (app/models.py) as of this revision: a new code needs a new migration.
STATUSES = ("pending", "sent_to_qb", "created", "stocktrim_sent", "failed")
ERROR_CODES = ("qb_rejected", "qb_outcome_unknown", "qb_attempts_exhausted", "po_writes_disabled", "wrong_company_file", "payload_changed", "validation_failed", "po_cancelled",
               "qb_reference_invalid", "qb_locked", "qb_duplicate_marker", "qb_marker_mismatch", "po_deleted", "qb_vendor_mismatch")


def _in(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


def _drop_empty_po_link() -> None:
    op.execute("LOCK TABLE po_link IN ACCESS EXCLUSIVE MODE")
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM po_link)")):
        raise RuntimeError("po_link is not empty: refusing to drop it (this ledger must never be lost)")
    op.drop_table("po_link")


def upgrade() -> None:
    _drop_empty_po_link()
    op.create_table(
        "po_link",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("target", sa.Text(), nullable=False),
        sa.Column("st_client_ref", sa.String(22), nullable=False),
        sa.Column("st_po_id", sa.BigInteger()),
        sa.Column("qb_other1", sa.String(25), nullable=False),
        sa.Column("qb_ref_number", sa.Text()),
        sa.Column("qb_txn_id", sa.Text(), unique=True),
        sa.Column("qb_txn_number", sa.Text()),
        sa.Column("qb_edit_sequence", sa.Text()),
        sa.Column("qb_txn_date", sa.Date()),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("error_code", sa.Text()),
        sa.Column("qb_status_code", sa.Integer()),
        sa.Column("payload_hash", sa.CHAR(64), nullable=False),
        sa.Column("job_id", sa.Integer(), sa.ForeignKey("jobs.id", ondelete="SET NULL")),
        sa.Column("request_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("requested_by", sa.Text(), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("sent_to_qb_at", TS),
        sa.Column("created_in_qb_at", TS),
        sa.Column("st_attempts", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("st_next_attempt_at", TS),
        sa.Column("st_error_code", sa.Text()),
        sa.Column("stocktrim_sent_at", TS),
        sa.Column("created_at", TS, nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", TS, nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint(_in("status", STATUSES), name="ck_po_link_status"),
        sa.CheckConstraint(_in("error_code", ERROR_CODES), name="ck_po_link_error_code"),
        sa.CheckConstraint("attempts >= 0 AND st_attempts >= 0", name="ck_po_link_attempts_nonneg"),
    )
    # case-insensitive like StockTrim; the marker is unique across targets (one QuickBooks company file)
    op.create_index("ux_po_link_target_ref", "po_link", ["target", sa.text("lower(st_client_ref)")], unique=True)
    op.create_index("ux_po_link_other1", "po_link", [sa.text("lower(qb_other1)")], unique=True)
    op.create_index("ix_po_link_open", "po_link", ["target", "status"], postgresql_where=sa.text(_in("status", ("pending", "sent_to_qb", "created"))))


def downgrade() -> None:
    _drop_empty_po_link()
    op.create_table(  # the 0001 shape
        "po_link",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("stocktrim_po_id", sa.String(64), nullable=False, unique=True),
        sa.Column("stocktrim_reference", sa.String(64)),
        sa.Column("qb_ref_number", sa.String(11), nullable=False, unique=True),
        sa.Column("qb_txn_id", sa.String(64), unique=True),
        sa.Column("qb_edit_sequence", sa.String(32)),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("reason", sa.Text()),
        sa.Column("payload_hash", sa.String(64)),
        sa.Column("job_id", sa.Integer(), sa.ForeignKey("jobs.id")),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("created_at", TS, nullable=False),
        sa.Column("updated_at", TS, nullable=False),
    )
