import type { CycleDetail } from "../../api/types";

/** How many records a real update has already sent. */
export function sentCount(run: CycleDetail["push_run"]): number {
  if (!run || run.dry_run) return 0;
  return Object.values(run.counts).reduce((n, c) => n + (c.done ?? 0), 0);
}
