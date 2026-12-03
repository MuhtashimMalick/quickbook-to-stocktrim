"""Pure: StockTrim purchase order + QuickBooks snapshot lookups -> QuickBooks PurchaseOrderAdd parameters, or the problems that block it.
No TxnDate, ExpectedDate, RefNumber, Memo, site or currency: QuickBooks fills those in itself."""
import math
from collections.abc import Iterable
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Literal, NamedTuple, Optional

from ..domain.from_qb import first_dict
from ..domain.keys import norm
from ..domain.models import Product, QuarantineResult, Supplier
from ..stocktrim.dto import PurchaseOrderResponse
from .identity import MAX_CLIENT_REF, QB_PREFIX, REF_CHARS, other1_marker
from .states import ProblemCode, WarningCode

ItemStatus = Literal["ok", "unknown", "inactive", "ambiguous"]
VendorStatus = Literal["ok", "unknown", "inactive"]
_QB_PLACES = Decimal("0.00001")  # QuickBooks keeps 5 decimals for quantities and rates


@dataclass(frozen=True)
class Lookups:
    vendors: dict[str, tuple[VendorStatus, str]]  # norm(supplier code) -> (status, vendor ListID)
    items: dict[str, tuple[ItemStatus, Product]]  # norm(SKU = StockTrim productId) -> (status, item)
    base_units: dict[str, str]  # unit-of-measure set ListID -> base unit name
    snapshot_old: bool = False

    @classmethod
    def build(cls, suppliers: QuarantineResult[Supplier], products: QuarantineResult[Product], unit_sets: Iterable[dict[str, Any]], snapshot_old: bool = False) -> "Lookups":
        """From resolve_suppliers / resolve_products (the resolution the sync uses). Later entries win: an active record always beats a set-aside inactive twin."""
        vendors: dict[str, tuple[VendorStatus, str]] = {norm(s.code): ("inactive", s.list_id) for s in suppliers.inactive}
        vendors |= {norm(s.code): ("ok", s.list_id) for s in suppliers.ok}
        items: dict[str, tuple[ItemStatus, Product]] = {norm(q.record.sku): ("ambiguous", q.record) for q in products.quarantined if any(i.code == "duplicate_key" for i in q.issues)}
        items |= {norm(p.sku): ("inactive", p) for p in products.inactive}
        items |= {norm(p.sku): ("ok" if p.is_active else "inactive", p) for p in products.ok}
        units = {s["ListID"]: name for s in unit_sets if (name := first_dict(s.get("BaseUnit")).get("Name"))}
        return cls(vendors, items, units, snapshot_old)

    def vendor_status(self, code: Optional[str]) -> VendorStatus:
        return self.vendors.get(norm(code or ""), ("unknown", ""))[0]


class LineCheck(NamedTuple):
    item_status: ItemStatus
    problem: Optional[ProblemCode]


class Validation(NamedTuple):
    params: Optional[dict[str, Any]]  # for qbxml.add("PurchaseOrder", ...), in schema order; None when blocked
    problems: list[ProblemCode]
    warnings: list[WarningCode]
    lines: list[LineCheck]  # one per StockTrim line


def _number(value: Optional[float]) -> Optional[Decimal]:
    """A positive number at QuickBooks precision, else None."""
    if value is None or not math.isfinite(value) or not 0 < value < 1e12:
        return None
    return Decimal(str(value)).quantize(_QB_PLACES, ROUND_HALF_UP) or None


def _text(value: Decimal) -> str:
    return f"{value.normalize():f}"


def validate(po: PurchaseOrderResponse, lookups: Lookups) -> Validation:
    problems: list[ProblemCode] = []
    warnings: list[WarningCode] = ["snapshot_old"] if lookups.snapshot_old else []
    ref = po.client_reference_number or ""
    if not REF_CHARS.fullmatch(ref):
        problems.append("reference_invalid")
    elif len(ref) > MAX_CLIENT_REF:
        problems.append("reference_too_long")
    if ref.upper().startswith(QB_PREFIX):
        problems.append("quickbooks_origin")
    code = po.supplier.supplier_code if po.supplier else None
    if (vendor := lookups.vendor_status(code)) != "ok":
        problems.append("vendor_unknown" if vendor == "unknown" else "vendor_inactive")
    if not po.purchase_order_line_items:
        problems.append("no_lines")
    checks: list[LineCheck] = []
    adds: list[dict[str, Any]] = []
    for line in po.purchase_order_line_items:
        status, item = lookups.items.get(norm(line.product_id), ("unknown", None))
        quantity, price = _number(line.quantity), _number(line.unit_price)
        unit = lookups.base_units.get(item.unit_set_list_id) if item and item.unit_set_list_id else None
        problem: Optional[ProblemCode] = None
        if status != "ok":
            problem = f"item_{status}"  # type: ignore[assignment]
        elif quantity is None:
            problem = "bad_quantity"
        elif item.unit_set_list_id and not unit:
            problem = "unit_unknown"
        checks.append(LineCheck(status, problem))
        if price is None:
            warnings.append("price_missing")
        if problem:
            problems.append(problem)
        else:
            adds.append({"ItemRef": {"ListID": item.list_id}, "Quantity": _text(quantity), **({"UnitOfMeasure": unit} if unit else {}),
                         **({"Rate": _text(price)} if price is not None else {})})
    params = None if problems else {"VendorRef": {"ListID": lookups.vendors[norm(code)][1]}, "Other1": other1_marker(ref), "PurchaseOrderLineAdd": adds}
    return Validation(params, list(dict.fromkeys(problems)), list(dict.fromkeys(warnings)), checks)
