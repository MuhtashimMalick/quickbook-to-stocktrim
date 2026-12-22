from functools import lru_cache
from pathlib import Path
from typing import Any, Literal, Optional
from urllib.parse import urlparse
from uuid import UUID

from email_validator import EmailNotValidError, validate_email
from pydantic import Field, SecretStr, ValidationInfo, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from .domain.models import NegativeStockPolicy, ProductKeyField
from .qbwc.gate import QBWC_PATH
from .tz import tz_of


class DatabaseSettings(BaseSettings):
    """Just the DB URL, so Alembic can migrate with only DATABASE_URL set."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str  # postgresql+psycopg://user:pass@host:5432/db (no default on purpose)

    @field_validator("database_url")
    @classmethod
    def _check_database_url(cls, v: str) -> str:
        if not v.startswith("postgresql"):
            raise ValueError("database_url must be a PostgreSQL URL, e.g. postgresql+psycopg://user:pass@host:5432/db")
        return v


class Settings(DatabaseSettings):
    qbwc_username: str
    qbwc_password: SecretStr
    admin_token: SecretStr
    jwt_secret: SecretStr = Field(min_length=32)  # HS256 key for the admin-UI access tokens; required, no default (openssl rand -hex 32)
    access_token_minutes: int = Field(15, ge=1, le=60)
    refresh_token_hours: int = Field(24, ge=1, le=720)
    refresh_reuse_grace_seconds: int = Field(10, ge=0, le=60)  # a token rotated less than this ago and replayed = benign race, no revocation
    qwc_owner_id: UUID
    qwc_file_id: UUID
    qbwc_company_file: str = ""  # path the Web Connector opens by itself (authenticate slot 1); empty = whichever company file is open
    qwc_app_name: str = "Specialty Archery StockTrim"
    qwc_app_description: str = "Specialty Archery: QuickBooks Desktop <-> StockTrim sync"
    qwc_filename: str = Field("SpecialtyArchery-StockTrim.qwc", pattern=r"^[A-Za-z0-9._-]+\.qwc$")
    app_url: str = "http://localhost:8000" + QBWC_PATH
    qwc_support_url: Optional[str] = None
    run_every_n_seconds: int = Field(600, ge=60)
    writes_enabled: bool = False
    # PO write-back (StockTrim Approved PO -> QuickBooks PO): off by default; an empty company file = refuse to send
    po_writeback_enabled: bool = False
    po_writeback_company_file: str = ""  # exact path of the only company file POs may be written to
    po_writeback_max_per_send: int = Field(25, ge=1, le=100)
    po_qb_max_attempts: int = Field(5, ge=1, le=20)
    max_qbxml_version: str = "16.0"
    page_size: int = Field(100, ge=1, le=1000)
    fixtures_dir: Path = Path("fixtures/qbxml")
    save_fixtures: bool = True
    log_dir: Path = Path("logs")
    log_retention_days: int = Field(14, ge=1)
    history_retention_days: int = Field(90, ge=1)  # run_event rows (the run log); push runs have their own fixed windows, see app/runlog.py
    # Product SKU = QuickBooks item Name (decided: unique, short, matches PO lines); FullName only if the client ever changes the rule
    product_key_field: ProductKeyField = "Name"
    # Negative QuickBooks stock: send as-is first (A13); clamp = send 0. Read by the push mapper.
    negative_stock_policy: NegativeStockPolicy = "as_is"
    # StockTrim (optional at start; StockTrimClient.from_settings raises StockTrimConfigError when a call needs them)
    stocktrim_base_url: str = "https://api.stocktrim.com"
    stocktrim_auth_id: Optional[SecretStr] = None
    stocktrim_auth_signature: Optional[SecretStr] = None
    # Scopes the BOM ledger and push runs to one StockTrim account. PRODUCTION DEPLOYMENTS MUST SET stocktrim_environment=production.
    stocktrim_environment: Literal["test", "production"] = "test"
    # Gate for every non-dry-run StockTrim push (the QuickBooks-side writes_enabled is separate)
    stocktrim_writes_enabled: bool = False
    stocktrim_max_rps: float = Field(5, gt=0, le=50)
    sales_history_years: int = Field(3, ge=1, le=20)  # sales-order push window: orders with TxnDate in the last N years
    stocktrim_concurrency: int = Field(4, ge=1, le=32)
    stocktrim_max_call_seconds: float = Field(90, ge=10, le=600)
    # Daily scheduler (off by default; see README "Scheduler")
    scheduler_enabled: bool = False
    sync_daily_at: str = Field("02:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")  # HH:MM in scheduler_tz
    scheduler_tz: str = "UTC"
    scheduler_read_jobs: str = "customers,vendors,items,other_items,assemblies,sales_orders,purchase_orders,unit_of_measure_sets"  # comma-separated QuickBooks read job types (sites is unsupported on this client)
    scheduler_read_timeout_hours: float = Field(6, gt=0)
    scheduler_allow_production: bool = False  # production: the cycle's real run needs this, else it ends dry_run_only
    sync_max_planned_calls: int = Field(2000, ge=1)  # ~3x a normal daily volume; raise it only for a supervised run
    alert_webhook_url: Optional[SecretStr] = None  # Slack-compatible incoming webhook (the URL is a secret)

    # Daily status email (off by default; see README "Daily status email"). SMTP_PASSWORD is a secret: never logged
    email_enabled: bool = False
    smtp_host: str = ""
    smtp_port: int = Field(2525, ge=1, le=65535)
    smtp_user: str = ""
    smtp_password: SecretStr = SecretStr("")
    smtp_tls: bool = True  # STARTTLS
    smtp_ssl: bool = False  # implicit TLS; not together with smtp_tls
    emails_from_email: str = ""
    emails_from_name: str = "Segwayz"
    email_to: str = ""  # comma separated
    email_cc: str = ""  # comma separated
    email_daily_at: str = Field("09:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")  # HH:MM in the stored schedule's time zone

    @field_validator("email_enabled", "smtp_port", "smtp_tls", "smtp_ssl", "emails_from_name", "email_daily_at", mode="before")
    @classmethod
    def _empty_is_default(cls, v: Any, info: ValidationInfo) -> Any:
        return cls.model_fields[info.field_name].default if isinstance(v, str) and not v.strip() else v  # an empty value from compose = not set

    @field_validator("emails_from_email", "email_to", "email_cc")
    @classmethod
    def _check_addresses(cls, v: str, info: ValidationInfo) -> str:
        for a in (x.strip() for x in v.split(",") if x.strip()):
            try:
                validate_email(a, check_deliverability=False)
            except EmailNotValidError:
                raise ValueError(f"{info.field_name} holds an invalid email address") from None
        return ",".join(x.strip() for x in v.split(",") if x.strip())

    @model_validator(mode="after")
    def _check_smtp_mode(self) -> "Settings":
        if self.smtp_tls and self.smtp_ssl:
            raise ValueError("SMTP_TLS (STARTTLS) and SMTP_SSL cannot both be true")
        return self

    @property
    def to_addresses(self) -> list[str]:
        return [a for a in self.email_to.split(",") if a]

    @property
    def cc_addresses(self) -> list[str]:
        return [a for a in self.email_cc.split(",") if a]

    @property
    def email_configured(self) -> bool:
        return bool(self.smtp_host.strip() and self.emails_from_email and self.to_addresses)

    @property
    def status_email_enabled(self) -> bool:
        return self.email_enabled and self.email_configured

    @property
    def dashboard_url(self) -> str:
        return self.app_url.removesuffix(QBWC_PATH)

    @property
    def alert_webhook(self) -> Optional[str]:
        """The webhook URL, or None when unset, empty or whitespace: the one place that decides whether alerts can be sent."""
        return (self.alert_webhook_url.get_secret_value().strip() if self.alert_webhook_url else "") or None

    @model_validator(mode="after")
    def _check_secrets_differ(self) -> "Settings":
        if self.jwt_secret.get_secret_value() in (self.admin_token.get_secret_value(), self.qbwc_password.get_secret_value()):
            raise ValueError("jwt_secret must differ from admin_token and qbwc_password")
        if self.admin_token.get_secret_value() == "change-me-admin":
            raise ValueError("admin_token is still the example placeholder; generate one with openssl rand -hex 24")
        return self

    @field_validator("qbwc_company_file", "po_writeback_company_file")
    @classmethod
    def _check_company_file(cls, v: str, info: ValidationInfo) -> str:
        v = v.strip()
        if len(v) > 260 or any(ord(c) < 32 or ord(c) == 127 for c in v):
            raise ValueError(f"{info.field_name} must be at most 260 characters without control characters")
        return v

    @field_validator("scheduler_tz")
    @classmethod
    def _check_tz(cls, v: str) -> str:
        try:
            tz_of(v)
        except Exception:  # noqa: BLE001 - ZoneInfoNotFoundError, ModuleNotFoundError (no tzdata) or ValueError, all mean "unusable"
            raise ValueError(f"unknown time zone {v!r} (use an IANA name such as America/Toronto, or UTC)") from None
        return v

    @field_validator("stocktrim_base_url")
    @classmethod
    def _check_stocktrim_url(cls, v: str) -> str:
        u = urlparse(v)
        if not (u.scheme == "https" or (u.scheme == "http" and u.hostname in ("localhost", "127.0.0.1"))) or not u.hostname:
            raise ValueError("stocktrim_base_url must be https (http only for localhost): the API credentials travel in headers")
        return v

    @field_validator("app_url")
    @classmethod
    def _check_app_url(cls, v: str) -> str:
        u = urlparse(v)
        if not (u.scheme == "https" or (u.scheme == "http" and u.hostname in ("localhost", "127.0.0.1"))) or not u.path.endswith(QBWC_PATH):
            raise ValueError(f"app_url must be https (http only for localhost) and end with {QBWC_PATH}")
        return v


@lru_cache
def get_settings() -> Settings:
    return Settings()
