import { ArrowRight, KeyRound } from "lucide-react";
import type { Overview } from "../../api/types";
import { ButtonLink } from "../../components/Button";
import { Disclosure } from "../../components/Disclosure";
import { EmptyState } from "../../components/EmptyState";
import { Panel } from "../../components/Panel";
import { StatusStamp } from "../../components/StatusStamp";
import { DataTable, RowTh, Td, Th } from "../../components/Table";
import { Relative, Time } from "../../components/Time";
import { ICON_SIZE } from "../../lib/icons";
import { typeLabel } from "../../lib/labels";
import { useNow } from "../../lib/live";
import { usePushRun } from "../runs/api";
import { EntityProgress } from "../runs/RunProgress";
import { agoText, classifyContact, isSnapshotStale } from "./status";

/** While something runs: per-type progress and the way to the step-by-step view. */
export function RunningProgress({ overview }: { overview: Overview }) {
  const running = overview.running_cycle ?? overview.running_push;
  const run = usePushRun(overview.running_push?.id);
  if (!running) return null;
  return (
    <div className="space-y-4">
      {run.data && Object.keys(run.data.counts).length > 0 && (
        <ul className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
          {Object.entries(run.data.counts).map(([entity, counts]) => (
            <EntityProgress key={entity} entity={entity} counts={counts} />
          ))}
        </ul>
      )}
      <ButtonLink to={overview.running_cycle ? `/runs/${overview.running_cycle.id}` : `/runs/push/${running.id}`}>
        View progress
        <ArrowRight size={ICON_SIZE} aria-hidden="true" />
      </ButtonLink>
    </div>
  );
}

const CONTACT = {
  recent: { status: "done", label: "Connected", text: (ago: string) => `QuickBooks connected ${ago}.` },
  late: { status: "aborted", label: "Waiting", text: (ago: string) => `QuickBooks last connected ${ago}. Web Connector connects on its own schedule.` },
  silent: {
    status: "failed",
    label: "Not connected",
    text: () => "QuickBooks hasn't connected for a while. Check that your QuickBooks computer is on, QuickBooks is open, and Auto-Run is ticked in Web Connector.",
  },
  never: { status: "skipped", label: "Not set up", text: () => "QuickBooks hasn't connected yet. Add the connection file (.qwc) to QuickBooks Web Connector on your QuickBooks computer." },
} as const;

export function ConnectionCard({ overview }: { overview: Overview }) {
  const age = overview.last_qbwc_contact_age_seconds;
  const c = CONTACT[classifyContact(age)];
  // A later successful sign-in makes an earlier refusal history, so it is only shown when it is the newest event.
  const { last_qbwc_auth_refused: refused, last_qbwc_contact: contact } = overview;
  const signInFailing = !!refused && (!contact || Date.parse(refused) > Date.parse(contact));
  return (
    <Panel title="QuickBooks connection" actions={<StatusStamp status={c.status} label={c.label} />}>
      <div className="space-y-3">
        <p>{c.text(age === null ? "" : agoText(age))}</p>
        {overview.last_qbwc_contact && (
          <p className="text-sm text-ink-muted">
            Last connected <Time at={overview.last_qbwc_contact} />
          </p>
        )}
        {signInFailing && (
          <p className="flex items-start gap-2 rounded-md bg-warning-soft px-3 py-2">
            <KeyRound size={ICON_SIZE} aria-hidden="true" className="mt-1 shrink-0 text-warning" />
            <span>
              Web Connector couldn't sign in (<Time at={refused} />
              ). Re-enter the password in Web Connector (the one set up with the connection file).
            </span>
          </p>
        )}
      </div>
    </Panel>
  );
}

export function DataDetails({ overview }: { overview: Overview }) {
  const now = useNow();
  const rows = Object.entries(overview.snapshot)
    .map(([key, value]) => ({ key, name: typeLabel(key), ...value }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Disclosure summary="QuickBooks data details">
      {rows.length === 0 ? (
        <EmptyState title="No QuickBooks data yet" hint="It's read the next time QuickBooks connects." />
      ) : (
        <DataTable caption="When each type of QuickBooks data was last read">
          <thead>
            <tr>
              <Th>Data</Th>
              <Th align="right">Records</Th>
              <Th>Last read</Th>
              <Th>Status</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <RowTh>{r.name}</RowTh>
                <Td align="right">{r.records.toLocaleString("en-GB")}</Td>
                <Td>
                  {r.synced_at_max ? (
                    <>
                      <Time at={r.synced_at_max} />{" "}
                      <span className="whitespace-nowrap text-ink-muted">
                        (<Relative at={r.synced_at_max} />)
                      </span>
                    </>
                  ) : (
                    <span className="text-ink-muted">Never</span>
                  )}
                </Td>
                <Td>{isSnapshotStale(r.synced_at_max, overview.scheduler.every_days, now) ? <StatusStamp status="aborted" label="Out of date" /> : <StatusStamp status="done" label="Up to date" />}</Td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      )}
    </Disclosure>
  );
}
