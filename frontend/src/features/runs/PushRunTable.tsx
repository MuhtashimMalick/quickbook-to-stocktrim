import type { RunListItem } from "../../api/types";
import { DataTable, Td, Th } from "../../components/Table";
import { TextLink } from "../../components/TextLink";
import { Time } from "../../components/Time";
import { modeLabel, requesterLabel } from "../../lib/labels";
import { Counts } from "./Counts";
import { RunResult } from "./RunResult";

/** StockTrim updates, newest first. A preview is always marked, so it is never mistaken for an update that sent something. */
export function PushRunTable({ runs }: { runs: RunListItem[] }) {
  return (
    <DataTable caption="StockTrim updates, newest first">
      <thead>
        <tr>
          <Th>Started</Th>
          <Th>Result</Th>
          <Th>Type</Th>
          <Th>Records</Th>
          <Th>Started by</Th>
        </tr>
      </thead>
      <tbody>
        {runs.map((r) => (
          <tr key={r.id}>
            <Td>
              <TextLink to={`/runs/push/${r.id}`}>
                <Time at={r.started_at} />
              </TextLink>
            </Td>
            <Td>
              <RunResult dryRun={r.dry_run} status={r.status} />
            </Td>
            <Td className="whitespace-nowrap">{r.mode ? modeLabel(r.mode) : null}</Td>
            <Td className="min-w-40">
              <Counts counts={r.counts} />
            </Td>
            <Td>{r.requested_by ? requesterLabel(r.requested_by) : null}</Td>
          </tr>
        ))}
      </tbody>
    </DataTable>
  );
}
