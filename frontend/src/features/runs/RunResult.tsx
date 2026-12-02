import { StatusStamp } from "../../components/StatusStamp";
import { stampFor } from "../../lib/status";

/** How an update ended. A preview that worked is just "Preview"; one that did not shows what went wrong and says it was a preview. */
export function RunResult({ dryRun, status }: { dryRun: boolean; status: string }) {
  if (dryRun && status === "done") return <StatusStamp status="dry-run" />;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <StatusStamp status={stampFor(status)} />
      {dryRun && <span className="text-sm text-ink-muted">Preview</span>}
    </span>
  );
}
