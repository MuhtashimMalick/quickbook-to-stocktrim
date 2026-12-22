import type { SettingsOut } from "../../api/types";
import { Def, DefList } from "../../components/DefList";
import { Disclosure } from "../../components/Disclosure";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { Loading } from "../../components/Loading";
import { Page } from "../../components/Page";
import { Panel } from "../../components/Panel";
import { StatusStamp } from "../../components/StatusStamp";
import { DataTable, RowTh, Td, Th } from "../../components/Table";
import { Time } from "../../components/Time";
import { plural, stockPolicyLabel, typeList } from "../../lib/labels";
import { SchedulePanel } from "../operations/SchedulePanel";
import { useSettings } from "./useSettings";

const yesNo = (b: boolean) => (b ? "Yes" : "No");

function Users({ users }: { users: SettingsOut["users"] }) {
  if (users.length === 0) return <EmptyState title="No users yet" hint="Users are added on the server." />;
  return (
    <DataTable caption="Users">
      <thead>
        <tr>
          <Th>Name</Th>
          <Th>Status</Th>
          <Th>Last signed in</Th>
        </tr>
      </thead>
      <tbody>
        {users.map((u) => (
          <tr key={u.username}>
            <RowTh>{u.username}</RowTh>
            <Td>{u.is_active ? <StatusStamp status="done" label="Active" /> : <StatusStamp status="cancelled" label="Disabled" />}</Td>
            <Td>{u.last_login_at ? <Time at={u.last_login_at} /> : "Never"}</Td>
          </tr>
        ))}
      </tbody>
    </DataTable>
  );
}

/** How the server is set up: read only, closed until someone needs it. */
function TechnicalDetails({ s }: { s: SettingsOut }) {
  return (
    <Disclosure summary="Server settings (read only)">
      <DefList>
        <Def term="StockTrim account">{s.environment === "test" ? "Test" : "Live"}</Def>
        <Def term="Sending to StockTrim">{s.stocktrim_writes_enabled ? "On" : "Paused"}</Def>
        <Def term="Automatic syncs">{s.scheduler_enabled ? "Allowed" : "Turned off"}</Def>
        <Def term="Automatic syncs can update your live account">{yesNo(s.scheduler_allow_production)}</Def>
        <Def term="Safety limit (changes per sync)">{s.sync_max_planned_calls.toLocaleString("en-GB")}</Def>
        <Def term="StockTrim address">{s.stocktrim_host ?? "Not set"}</Def>
        <Def term="Speed limit (requests per second)">{s.stocktrim_max_rps}</Def>
        <Def term="QuickBooks data read">{s.read_jobs.length > 0 ? typeList(s.read_jobs) : "None"}</Def>
        <Def term="Sales history">{plural(s.sales_history_years, "year")}</Def>
        <Def term="Negative stock">{stockPolicyLabel(s.negative_stock_policy)}</Def>
        <Def term="Failure alerts">{s.alert_webhook_configured ? "On" : "Off"}</Def>
        <Def term="Daily status email">{s.status_email_enabled ? "On" : "Off"}</Def>
        <Def term="History kept">{plural(s.history_retention_days, "day")}</Def>
        {s.version && <Def term="Version">{s.version}</Def>}
      </DefList>
    </Disclosure>
  );
}

export default function SettingsPage() {
  const q = useSettings();
  return (
    <Page title="Settings">
      <SchedulePanel />
      {q.isPending && <Loading label="Loading the settings" />}
      {q.isError && !q.data && <ErrorState message="Couldn't load settings." onRetry={() => void q.refetch()} />}
      {q.data && (
        <>
          <Panel title="Users">
            <Users users={q.data.users} />
          </Panel>
          <TechnicalDetails s={q.data} />
        </>
      )}
    </Page>
  );
}
