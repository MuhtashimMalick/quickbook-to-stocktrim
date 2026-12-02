import { Clock } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { endSession, getSessionEnd, onSessionEnd } from "../../api/session";
import { Notice } from "../../components/Notice";
import { useFormatters } from "../../lib/useFormatters";

export const SESSION_WARNING_MS = 5 * 60_000;
const MAX_TIMER_MS = 2 ** 31 - 1; // a larger delay would fire at once

/** Calm heads-up shortly before the 24 h session ends; at the absolute end the user is signed out like any other expiry. */
export function SessionEndNotice() {
  const end = useSyncExternalStore(onSessionEnd, getSessionEnd);
  const [warnFor, setWarnFor] = useState<number | null>(null);
  const f = useFormatters();

  useEffect(() => {
    if (end === null) return;
    const left = end - Date.now();
    const warn = setTimeout(() => setWarnFor(end), Math.min(MAX_TIMER_MS, Math.max(0, left - SESSION_WARNING_MS)));
    const stop = setTimeout(endSession, Math.min(MAX_TIMER_MS, Math.max(0, left)));
    return () => {
      clearTimeout(warn);
      clearTimeout(stop);
    };
  }, [end]);

  if (end === null || warnFor !== end) return null;
  return (
    <div role="status" className="mx-auto w-full max-w-page px-4 pt-4 sm:px-6">
      <Notice tone="warn" icon={Clock} title={`You'll be signed out at ${f.clock(end)}`}>
        <p>Save any changes before then. You can sign straight back in.</p>
      </Notice>
    </div>
  );
}
