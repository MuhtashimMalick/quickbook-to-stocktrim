import { Hourglass, SearchCheck } from "lucide-react";
import { ApiError } from "../../api/client";
import { Button } from "../../components/Button";
import { ErrorState } from "../../components/ErrorState";
import { Notice } from "../../components/Notice";
import { ICON_SIZE } from "../../lib/icons";
import { usePreflight } from "./api";
import { PreflightReportView } from "./PreflightReportView";

export function PreflightPanel() {
  const check = usePreflight();
  const busy = check.error instanceof ApiError && check.error.status === 409;
  return (
    <div className="space-y-4">
      <Button onClick={() => check.mutate()} disabled={check.isPending}>
        <SearchCheck size={ICON_SIZE} aria-hidden="true" />
        {check.isPending ? "Checking…" : "Run check"}
      </Button>
      <div role="status" aria-live="polite">
        {check.isPending && <p className="text-ink-muted">Checking… this can take a few minutes. You can keep this open.</p>}
      </div>
      {busy && (
        <Notice tone="info" icon={Hourglass} title="A check is already running">
          <p>Try again in a few minutes.</p>
        </Notice>
      )}
      {check.isError && !busy && <ErrorState title="Couldn't finish the check" message="Nothing was changed. Try again." onRetry={() => check.mutate()} />}
      {check.data && <PreflightReportView report={check.data} />}
    </div>
  );
}
