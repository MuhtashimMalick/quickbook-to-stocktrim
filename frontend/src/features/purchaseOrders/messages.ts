import { ApiError } from "../../api/client";
import type { PoSendResult } from "../../api/types";

const OFF = "Sending to QuickBooks is switched off in the server settings.";
const MOVED_ON = "This order has moved on since the page was loaded. It has been refreshed.";
const MAY_EXIST = "QuickBooks may still hold a purchase order with this reference. Check it there, press Sync now on the Overview, then try again.";

export const MARKER_BLOCK = "QuickBooks didn't keep the StockTrim reference on an earlier order, so duplicates can't be detected. Check that order in QuickBooks. Sending stays blocked until the block is cleared on the server.";

/** The server's refusal codes, in words that say what to do. */
const REFUSALS: Record<string, string> = {
  writes_disabled: OFF,
  po_writeback_disabled: OFF,
  po_writeback_company_file_missing: OFF,
  stocktrim_writes_disabled: OFF,
  sync_running: "A sync is running. Wait for it to finish, then try again.",
  marker_not_kept: MARKER_BLOCK,
  too_many_orders: "That's more orders than can be sent at once. Select fewer and try again.",
  not_retryable: MOVED_ON,
  link_changed: MOVED_ON,
  not_cancellable: MOVED_ON,
  link_not_found: "This order is no longer on record. Reload the page.",
  job_running: "QuickBooks is working on this order right now, so it can't be cancelled. Check again in a few minutes.",
  job_open: "This order is still being processed. Try again in a few minutes.",
  not_approved: "This order is no longer Approved in StockTrim.",
  blocked: "Something on this order has to be fixed first. Press Check again to see what.",
  payload_changed: "This order has changed since it was first sent. Press Check again, review it, and send it from the list.",
  po_deleted: "This purchase order was deleted from QuickBooks. If it's still wanted, send it again from the list.",
  qb_vendor_mismatch: MAY_EXIST,
  qb_duplicate_marker: MAY_EXIST,
  stocktrim_not_configured: "The connection to StockTrim isn't set up on the server.",
  stocktrim_unreachable_or_bad_credentials: "StockTrim couldn't be reached. Try again in a few minutes.",
};

export function refusalText(error: unknown): string {
  if (!(error instanceof ApiError)) return "Check your internet connection and try again.";
  return (typeof error.detail === "string" ? REFUSALS[error.detail] : undefined) ?? "Try again in a moment.";
}

/** The server refused on purpose (403, 409, 422): repeating the same click would not help. */
export const isRefusal = (error: unknown): boolean => error instanceof ApiError && [403, 409, 422].includes(error.status);

export const OUTCOME_TEXT: Record<Exclude<PoSendResult["outcome"], "queued">, string> = {
  in_progress: "Already on its way to QuickBooks.",
  already_sent: "Already created in QuickBooks.",
  failed: "The earlier attempt failed. See its progress for why.",
  already_in_quickbooks: "QuickBooks already has this order, so nothing was added.",
  blocked: "Not sent: something on it has to be fixed first.",
  changed: "Not sent: it changed since you checked it. Reload the list and check it again.",
  not_approved: "Not sent: it's no longer Approved in StockTrim.",
  marker_in_use: "Not sent: this reference was already used with another StockTrim account. Give the order a new reference in StockTrim.",
};
