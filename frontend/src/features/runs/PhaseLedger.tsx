import { Circle, CircleCheck, CircleMinus, CircleX, LoaderCircle, type LucideIcon } from "lucide-react";
import { Time } from "../../components/Time";
import { ICON_SIZE } from "../../lib/icons";
import { Counts } from "./Counts";
import type { LedgerStep, StepState } from "./ledger";

// Every state is icon + word + colour.
const STATE: Record<StepState, { word: string; icon: LucideIcon; classes: string }> = {
  done: { word: "Done", icon: CircleCheck, classes: "text-success" },
  current: { word: "In progress", icon: LoaderCircle, classes: "text-info" },
  pending: { word: "Waiting", icon: Circle, classes: "text-ink-muted" },
  failed: { word: "Stopped here", icon: CircleX, classes: "text-danger" },
  skipped: { word: "Not run", icon: CircleMinus, classes: "text-ink-muted" },
};

/** The steps of a sync on a vertical line, ticked as they happen. */
export function PhaseLedger({ steps, label }: { steps: LedgerStep[]; label: string }) {
  return (
    <ol aria-label={label} className="ml-2 border-l border-line">
      {steps.map((s) => {
        const { word, icon: Icon, classes } = STATE[s.state];
        return (
          <li key={s.id} className={`relative py-2 ${s.nested ? "pl-12" : "pl-6"}`}>
            <span className={`absolute top-3 flex -translate-x-1/2 bg-surface py-0.5 ${s.nested ? "left-6" : "left-0"} ${classes}`}>
              <Icon size={ICON_SIZE} aria-hidden="true" />
            </span>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4">
              <span className={s.state === "pending" || s.state === "skipped" ? "text-ink-muted" : "font-medium"}>{s.title}</span>
              <span className="flex items-baseline gap-2 text-sm">
                <span className={classes}>{word}</span>
                {s.at && (
                  <span className="text-ink-muted">
                    <Time at={s.at} format="clock" />
                  </span>
                )}
              </span>
            </div>
            {(s.note || s.counts) && (
              <div className="text-sm text-ink-muted">
                {s.note}
                {s.counts && <Counts counts={s.counts} />}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
