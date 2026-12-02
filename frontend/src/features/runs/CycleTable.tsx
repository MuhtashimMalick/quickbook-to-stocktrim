import type { CycleOut } from "../../api/types";
import { StatusStamp } from "../../components/StatusStamp";
import { DataTable, Td, Th } from "../../components/Table";
import { Time } from "../../components/Time";
import { TextLink } from "../../components/TextLink";
import { triggerLabel } from "../../lib/labels";
import { useNow } from "../../lib/live";
import { stampFor } from "../../lib/status";
import { durationBetween } from "../../lib/time";
import { useReasonTitle } from "./api";

/** Syncs, newest first. `compact` drops the duration (used on the overview). */
export function CycleTable({ cycles, compact = false, caption = "Syncs, newest first" }: { cycles: CycleOut[]; compact?: boolean; caption?: string }) {
  const now = useNow();
  const title = useReasonTitle();
  return (
    <DataTable caption={caption}>
      <thead>
        <tr>
          <Th>{compact ? "When" : "Started"}</Th>
          <Th>Result</Th>
          <Th>Started by</Th>
          {!compact && <Th>Took</Th>}
          <Th>Details</Th>
        </tr>
      </thead>
      <tbody>
        {cycles.map((c) => (
          <tr key={c.id}>
            <Td>
              <TextLink to={`/runs/${c.id}`}>
                <Time at={c.started_at} />
              </TextLink>
            </Td>
            <Td>
              <StatusStamp status={stampFor(c.status)} />
            </Td>
            <Td>{triggerLabel(c.trigger)}</Td>
            {!compact && <Td className="whitespace-nowrap tabular-nums">{durationBetween(c.started_at, c.finished_at, now)}</Td>}
            <Td className="min-w-40">{c.reason ? title(c.reason) : null}</Td>
          </tr>
        ))}
      </tbody>
    </DataTable>
  );
}
