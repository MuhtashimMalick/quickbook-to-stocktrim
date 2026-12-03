"""Pure identity rules. QuickBooks assigns the RefNumber and no memo is written: the header field Other1 = 'ST:<clientReferenceNumber>' is the only marker."""
import hashlib
import json
import re
from typing import Any, NamedTuple, Optional

PREFIX = "ST:"
QB_PREFIX = "QB-"  # the sync's own StockTrim keys: never a StockTrim-origin reference
REF_CHARS = re.compile(r"[\x21-\x7E]+")  # printable ASCII without spaces: all QuickBooks is sure to keep exactly
MAX_OTHER1 = 25
MAX_CLIENT_REF = MAX_OTHER1 - len(PREFIX)


def other1_marker(client_ref: str) -> str:
    if not 0 < len(client_ref) <= MAX_CLIENT_REF:
        raise ValueError(f"client reference must be 1-{MAX_CLIENT_REF} characters")
    return PREFIX + client_ref


class PoLinkRef(NamedTuple):
    """What the nightly sync needs of a po_link row. txn_id / ref_number are None until the order is known to exist in QuickBooks."""

    client_ref: str
    txn_id: Optional[str] = None
    ref_number: Optional[str] = None
    hold_number: bool = False  # the sync must not send a referenceNumber for this order (yet)


def parse_marker(other1: Any) -> Optional[str]:
    """The client reference of a marker ('ST:' in any case); None for anything that is not one of ours."""
    if not isinstance(other1, str) or other1[:len(PREFIX)].upper() != PREFIX:
        return None
    ref = other1[len(PREFIX):]
    return ref if len(ref) <= MAX_CLIENT_REF and REF_CHARS.fullmatch(ref) and not ref.upper().startswith(QB_PREFIX) else None


def payload_hash(payload: Any) -> str:
    """sha256 of a JSON-serialisable payload, independent of key order."""
    return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def idempotency_key(target: str, client_ref: str, request_id: str) -> str:
    """jobs.idempotency_key (64 characters, UNIQUE) of one send of this order: a later retry has another request id, so another key."""
    return payload_hash(["po_writeback", target, client_ref, request_id])
