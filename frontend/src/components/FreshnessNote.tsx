import { CloudOff } from "lucide-react";
import { STALE_AFTER_FAILURES } from "../lib/live";
import { useFormatters } from "../lib/useFormatters";
import { Button } from "./Button";
import { Notice } from "./Notice";

/** Silent while the page is current; after three failed refreshes in a row it says plainly that it may be out of date. */
export function FreshnessNote({ updatedAt, failures, onRetry }: { updatedAt: number; failures: number; onRetry?: () => void }) {
  const f = useFormatters();
  if (!updatedAt || failures < STALE_AFTER_FAILURES) return null;
  return (
    <div role="alert">
      <Notice tone="warn" icon={CloudOff} title="Connection lost">
        <p>This page may be out of date. Showing information from {f.clock(updatedAt)}.</p>
        {onRetry && (
          <Button variant="secondary" className="mt-2" onClick={onRetry}>
            Try again
          </Button>
        )}
      </Notice>
    </div>
  );
}
