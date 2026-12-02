import type { PushRunOut } from "../../api/types";
import { ProgressBar } from "../../components/ProgressBar";
import { countLabel, typeLabel } from "../../lib/labels";
import { formatDuration } from "../../lib/time";
import { useReasonTitle } from "./api";

const sum = (c: Record<string, number>) => Object.values(c).reduce((a, b) => a + b, 0);

/** Records sent for one type out of all its records (sent + failed + skipped + waiting). */
export function EntityProgress({ entity, counts, errors }: { entity: string; counts: Record<string, number>; errors?: Record<string, number> }) {
  const title = useReasonTitle();
  const total = sum(counts);
  const done = counts.done ?? 0;
  const rest = ["failed", "skipped", "pending"].filter((k) => (counts[k] ?? 0) > 0).map((k) => `${(counts[k] ?? 0).toLocaleString("en-GB")} ${countLabel(k).toLowerCase()}`);
  return (
    <li className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <span className="font-medium">{typeLabel(entity)}</span>
        <span className="text-sm tabular-nums text-ink-muted">
          {done.toLocaleString("en-GB")} of {total.toLocaleString("en-GB")} sent
        </span>
      </div>
      <ProgressBar value={done} max={total} label={`${typeLabel(entity)} progress`} />
      {rest.length > 0 && <p className="text-sm tabular-nums text-ink-muted">{rest.join(" · ")}</p>}
      {errors && Object.keys(errors).length > 0 && (
        <ul className="text-sm text-danger">
          {Object.entries(errors).map(([code, n]) => (
            <li key={code}>
              {title(code)} ({n.toLocaleString("en-GB")})
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** Per-type progress rows of an update, with the time left while it runs. */
export function RunProgress({ run }: { run: PushRunOut }) {
  const entities = Object.keys(run.counts);
  if (entities.length === 0) return <p className="text-ink-muted">Nothing to send.</p>;
  return (
    <div className="space-y-3">
      <ul className="space-y-4">
        {entities.map((e) => (
          <EntityProgress key={e} entity={e} counts={run.counts[e] ?? {}} errors={run.error_codes[e]} />
        ))}
      </ul>
      {run.status === "running" && run.eta_seconds !== null && <p className="text-sm text-ink-muted">About {formatDuration(run.eta_seconds * 1000)} left.</p>}
    </div>
  );
}
