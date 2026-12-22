import { TriangleAlert } from "lucide-react";
import { useState } from "react";
import type { PreflightReport } from "../../api/types";
import { Button } from "../../components/Button";
import { Disclosure } from "../../components/Disclosure";
import { Mono } from "../../components/Mono";
import { Notice } from "../../components/Notice";
import { StatusStamp } from "../../components/StatusStamp";
import { TechnicalDetails } from "../../components/TechnicalDetails";
import { DataTable, RowTh, Td, Th } from "../../components/Table";
import { plural, typeLabel } from "../../lib/labels";
import { formatDuration } from "../../lib/time";
import { useReasonCodes } from "../runs/api";
import { orderFindings, type Row } from "./findings";

const COLLAPSED = 5;

/** Yes-or-no results: their count (1, or a number of steps) does not count records. See backend `preflight/report.py`. */
const FLAGS = new Set([
  "qb_snapshot_empty",
  "stocktrim_skipped",
  "stocktrim_not_configured",
  "stocktrim_unreachable_or_bad_credentials",
  "stocktrim_suppliers_not_checked",
  "sales_orders_not_checked",
  "stocktrim_incomplete",
]);

function FindingItem({ row }: { row: Row }) {
  const { data } = useReasonCodes();
  const reason = data?.[row.finding.code];
  return (
    <li className="space-y-1 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StatusStamp status={row.blocking ? "failed" : "aborted"} label={row.blocking ? "Must fix" : "Warning"} />
        {!FLAGS.has(row.finding.code) && <span className="text-sm text-ink-muted">{plural(row.finding.count, "record")}</span>}
      </div>
      <p className="font-semibold">{reason?.title ?? "Something needs attention"}</p>
      {reason ? (
        <>
          <p>{reason.explanation}</p>
          <p className="text-ink-muted">What to do: {reason.next_step}</p>
        </>
      ) : (
        <p className="text-ink-muted">This check has no description yet. Its code is under Technical details.</p>
      )}
    </li>
  );
}

function Findings({ rows }: { rows: Row[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, COLLAPSED);
  return (
    <div>
      <ul className="divide-y divide-line border-y border-line" aria-label="Results, must-fix first">
        {shown.map((row) => (
          <FindingItem key={`${row.blocking}-${row.finding.code}`} row={row} />
        ))}
      </ul>
      {rows.length > COLLAPSED && (
        <Button variant="secondary" className="mt-3" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </Button>
      )}
    </div>
  );
}

const ENTITIES = ["products", "suppliers", "customers"] as const;

export function PreflightReportView({ report }: { report: PreflightReport }) {
  const rows = orderFindings(report.verdict);
  const { quickbooks, stocktrim, plan, verdict } = report;
  const checked = stocktrim.status === "ok";
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <StatusStamp status={verdict.ok_to_push ? "done" : "failed"} label={verdict.ok_to_push ? "Ready" : "Not ready"} />
        <span>
          {verdict.blocking.length} to fix, {plural(verdict.warnings.length, "warning")}.
        </span>
      </div>
      {!checked && (
        <Notice tone="warn" icon={TriangleAlert} title="Couldn't check StockTrim">
          <p>{stocktrim.status === "not_configured" ? "The StockTrim connection is set in the server settings, not on this site." : "Try again in a few minutes. If it keeps happening, sign in to StockTrim to check it's working."}</p>
        </Notice>
      )}
      {rows.length > 0 ? <Findings rows={rows} /> : checked && <p>Everything looks good.</p>}
      <Disclosure variant="plain" summary="Show details">
        <div className="space-y-3">
          <DataTable caption="QuickBooks records by type">
            <thead>
              <tr>
                <Th>Type</Th>
                <Th align="right">Read</Th>
                <Th align="right">Ready to send</Th>
                <Th align="right">Held back</Th>
                <Th align="right">Couldn't read</Th>
                <Th align="right">Warnings</Th>
              </tr>
            </thead>
            <tbody>
              {ENTITIES.map((name) => {
                const c = quickbooks.entities[name];
                return (
                  <tr key={name}>
                    <RowTh>{typeLabel(name)}</RowTh>
                    {[c.parsed, c.ok, c.quarantined, c.parse_errors, c.warnings].map((n, i) => (
                      <Td key={i} align="right">
                        {n.toLocaleString("en-GB")}
                      </Td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
          {/* an upper bound: it counts sending every record, not only what changed */}
          <p className="text-ink-muted">Sending every product, supplier, customer and assembly line would take at most about {formatDuration(plan.eta_seconds * 1000)}.</p>
        </div>
      </Disclosure>
      {(rows.length > 0 || !checked) && (
        <TechnicalDetails>
          <ul className="space-y-1 text-xs">
            {!checked && (
              <li>
                <Mono>
                  StockTrim: {stocktrim.status}
                  {stocktrim.error ? ` ${stocktrim.error}` : ""}
                </Mono>
              </li>
            )}
            {rows.map(({ finding, blocking }) => (
              <li key={`${blocking}-${finding.code}`}>
                <Mono className="break-all">
                  {[finding.code, ...Object.entries(finding.detail ?? {}).map(([key, n]) => `${key}: ${n}`)].join(", ")}
                </Mono>
              </li>
            ))}
          </ul>
        </TechnicalDetails>
      )}
    </div>
  );
}
