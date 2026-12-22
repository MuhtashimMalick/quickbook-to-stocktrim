import { STATUS, type Status } from "../components/statusMeta";

const MAP: Record<string, Status> = {
  running: "running",
  done: "done",
  done_with_failures: "partial",
  failed: "failed",
  aborted: "aborted",
  dry_run_only: "dry-run",
  interrupted: "interrupted",
  cancelled: "cancelled",
};

/** Cycle and push-run statuses (plain strings in the API) to a status pill; anything new shows as "Unknown" rather than as a wrong word. */
export const stampFor = (status: string): Status => MAP[status] ?? "unknown";

/** The same word the pill shows, for sentences and option lists. */
export const statusWord = (status: string): string => STATUS[stampFor(status)].label;

/** A push run that stopped early and may still have records left (real runs only). */
export const RESUMABLE = ["interrupted", "cancelled", "failed", "done_with_failures"];
