import { CircleAlert, Info, TriangleAlert, type LucideIcon } from "lucide-react";
import { useState } from "react";
import type { EventOut } from "../../api/types";
import { EmptyState } from "../../components/EmptyState";
import { SEGMENT_TRACK, segmentClass } from "../../components/segment";
import { DataTable, Td, Th } from "../../components/Table";
import { Time } from "../../components/Time";
import { ICON_SIZE } from "../../lib/icons";
import { humanize, typeLabel } from "../../lib/labels";
import { Counts } from "./Counts";

const FILTERS = [
  { value: "all", label: "All" },
  { value: "info", label: "Info" },
  { value: "warning", label: "Warnings" },
  { value: "error", label: "Errors" },
] as const;
type Filter = (typeof FILTERS)[number]["value"];

const LEVEL: Record<string, { icon: LucideIcon; classes: string }> = {
  info: { icon: Info, classes: "text-info" },
  warning: { icon: TriangleAlert, classes: "text-warning" },
  error: { icon: CircleAlert, classes: "text-danger" },
};

/** Activity, newest first, with a level filter. An unknown level is named by its own word and counts under "All" only. */
export function EventLog({ events }: { events: EventOut[] }) {
  const [filter, setFilter] = useState<Filter>("all");
  const shown = events.filter((e) => filter === "all" || e.level === filter).sort((a, b) => b.id - a.id);
  return (
    <div className="space-y-3">
      <div role="group" aria-label="Filter activity" className={SEGMENT_TRACK}>
        {FILTERS.map((f) => (
          <button key={f.value} type="button" className={segmentClass(filter === f.value)} aria-pressed={filter === f.value} onClick={() => setFilter(f.value)}>
            {f.label}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        events.length === 0 ? (
          <EmptyState title="No activity recorded" hint="Older activity is removed automatically." />
        ) : (
          <EmptyState title="Nothing to show for this filter" />
        )
      ) : (
        <DataTable caption="Activity, newest first">
          <thead>
            <tr>
              <Th>Time</Th>
              <Th>
                <span className="sr-only">Level</span>
              </Th>
              <Th>What happened</Th>
              <Th>Records</Th>
            </tr>
          </thead>
          <tbody>
            {shown.map((e) => {
              const lv = LEVEL[e.level];
              const Icon = lv?.icon ?? Info;
              return (
                <tr key={e.id}>
                  <Td>
                    <Time at={e.at} format="clock" />
                  </Td>
                  <Td className={lv?.classes ?? "text-ink-muted"}>
                    <Icon size={ICON_SIZE} aria-hidden="true" />
                    <span className="sr-only">{humanize(e.level)}</span>
                  </Td>
                  <Td className="min-w-48">
                    {e.title}
                    {e.entity && <span className="text-ink-muted"> · {typeLabel(e.entity)}</span>}
                  </Td>
                  <Td>{e.counts ? <Counts counts={e.counts} /> : null}</Td>
                </tr>
              );
            })}
          </tbody>
        </DataTable>
      )}
    </div>
  );
}
