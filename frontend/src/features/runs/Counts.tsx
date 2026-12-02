import { countLabel } from "../../lib/labels";

const ORDER = ["done", "failed", "skipped", "pending"];

/** Record counts by status ("Sent 12, Failed 1"), in a fixed order; zero counts are left out. */
export function Counts({ counts }: { counts: Record<string, number> | null | undefined }) {
  const entries = Object.entries(counts ?? {})
    .filter(([, n]) => n > 0)
    .sort(([a], [b]) => (ORDER.indexOf(a) + 1 || ORDER.length + 1) - (ORDER.indexOf(b) + 1 || ORDER.length + 1));
  if (entries.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-x-3">
      {entries.map(([status, n]) => (
        <span key={status} className="whitespace-nowrap">
          {countLabel(status)} <span className="tabular-nums">{n.toLocaleString("en-GB")}</span>
        </span>
      ))}
    </span>
  );
}
