import { CircleAlert, Clock } from "lucide-react";
import type { Ref } from "react";
import type { PoSendResult } from "../../api/types";
import { Button } from "../../components/Button";
import { Notice } from "../../components/Notice";
import { plural } from "../../lib/labels";
import { useReasonCodes } from "../runs/api";
import { OUTCOME_TEXT } from "./messages";

export type Outcome = { results: PoSendResult[] } | { refused: string };

/** What happened to the last "send": takes focus, so it is read out and in view. */
export function SendOutcome({ outcome, onReload, ref }: { outcome: Outcome; onReload: () => void; ref: Ref<HTMLDivElement> }) {
  const catalog = useReasonCodes().data;
  const refused = "refused" in outcome ? outcome.refused : null;
  const results = "results" in outcome ? outcome.results : [];
  const queued = results.filter((r) => r.outcome === "queued").length;
  const others = results.flatMap((r) => (r.outcome === "queued" ? [] : [{ ...r, outcome: r.outcome }]));
  const allGood = refused === null && others.length === 0;
  const title = refused !== null ? "Nothing was sent" : queued ? `${plural(queued, "order is", "orders are")} on the way to QuickBooks` : "No new orders were sent";

  return (
    <div ref={ref} tabIndex={-1} role="status">
      <Notice tone={allGood ? "info" : "warn"} icon={allGood ? Clock : CircleAlert} title={title}>
        {refused !== null && <p>{refused}</p>}
        {queued > 0 && <p>You can leave this page. The progress here updates by itself.</p>}
        {others.length > 0 && (
          <ul className="space-y-1">
            {others.map((r) => (
              <li key={r.client_ref}>
                <span className="font-medium">{r.client_ref}:</span> {OUTCOME_TEXT[r.outcome]} {(r.problems ?? []).map((code) => catalog?.[code]?.title).join(", ")}
              </li>
            ))}
          </ul>
        )}
        {!allGood && (
          <Button variant="secondary" className="mt-2" onClick={onReload}>
            Reload list
          </Button>
        )}
      </Notice>
    </div>
  );
}
